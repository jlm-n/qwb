package library

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/jlm-n/qwb/internal/discovery"
	"github.com/jlm-n/qwb/internal/providers"
)

type MetadataProviders interface {
	HasTMDB() bool
	HasTVDB() bool
	SearchMovie(context.Context, string, *int) ([]discovery.MovieMetadata, error)
	Movie(context.Context, int64) (discovery.MovieMetadata, error)
	MovieRelease(context.Context, int64) (discovery.MovieRelease, error)
	SearchShow(context.Context, string, *int) ([]providers.ShowMetadata, error)
	Show(context.Context, int64, string) (providers.ShowMetadata, []providers.Episode, error)
	ShowHeader(context.Context, int64) (providers.Header, error)
	Episodes(context.Context, int64, string, *int) ([]providers.Episode, error)
	Languages(context.Context) ([]providers.Language, error)
}

type metadataOperations struct {
	mu   sync.Mutex
	busy map[string]bool
}

func (m *metadataOperations) acquire(keys ...string) (func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, key := range keys {
		if m.busy[key] {
			return nil, apiError{http.StatusConflict, "A metadata operation is already running for this title."}
		}
	}
	if m.busy == nil {
		m.busy = make(map[string]bool)
	}
	for _, key := range keys {
		m.busy[key] = true
	}
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, key := range keys {
			delete(m.busy, key)
		}
	}, nil
}

func (s *Service) registerMetadata(mux *http.ServeMux) {
	mux.HandleFunc("GET "+prefix+"/media/shows/search", endpoint(s.searchShows))
	mux.HandleFunc("POST "+prefix+"/media/shows", endpoint(s.addShow))
	mux.HandleFunc("GET "+prefix+"/media/watchlist/movies", endpoint(s.searchMovies))
	mux.HandleFunc("PUT "+prefix+"/media/titles/{key}/match", endpoint(s.matchTitle))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/refresh-metadata", endpoint(s.refreshMetadata))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/auto-match", endpoint(s.autoMatch))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/match-from-trackers", endpoint(s.matchFromTrackers))
}

func (s *Service) canUseProvider(kind string) bool {
	provider := s.opts.Providers
	if provider == nil {
		return false
	}
	if kind == "show" {
		return provider.HasTVDB()
	}
	if kind == "movie" {
		return provider.HasTMDB()
	}
	return false
}

func candidateFromMovie(movie discovery.MovieMetadata) candidate {
	aliases := movie.Aliases
	if aliases == nil {
		aliases = []string{}
	}
	return candidate{ID: movie.ID, Title: movie.Title, Year: movie.Year, Slug: movie.Slug, Aliases: aliases, PosterURL: movie.PosterURL, IMDBID: movie.IMDbID}
}

func candidateFromShow(show providers.ShowMetadata) candidate {
	aliases := show.Aliases
	if aliases == nil {
		aliases = []string{}
	}
	return candidate{ID: show.ID, Title: show.Title, Year: show.Year, Slug: show.Slug, Aliases: aliases,
		PosterURL: show.PosterURL, ShowStatus: show.ShowStatus, TMDBID: show.TMDBID, IMDBID: show.IMDbID}
}

func episodesFromProvider(episodes []providers.Episode) []providerEpisode {
	result := make([]providerEpisode, 0, len(episodes))
	known := make(map[int64]bool)
	for _, raw := range episodes {
		if raw.ID <= 0 || raw.Season < 0 || raw.Number < 0 || known[raw.ID] {
			continue
		}
		known[raw.ID] = true
		item := providerEpisode{ID: raw.ID, Season: raw.Season, Number: raw.Number, Title: raw.Title, Aliases: raw.Aliases, AirDate: raw.AirDate}
		if raw.AbsoluteNumber > 0 {
			item.AbsoluteNumber = &raw.AbsoluteNumber
		}
		result = append(result, item)
	}
	sortEpisodes(result)
	return result
}

func sortEpisodes(episodes []providerEpisode) {
	slices.SortFunc(episodes, func(a, b providerEpisode) int {
		if a.Season != b.Season {
			return a.Season - b.Season
		}
		if a.Number != b.Number {
			return a.Number - b.Number
		}
		if a.ID < b.ID {
			return -1
		}
		if a.ID > b.ID {
			return 1
		}
		return 0
	})
}

func providerFailure(kind string) error {
	if kind == "show" {
		return apiError{http.StatusBadGateway, "TVDB metadata is temporarily unavailable."}
	}
	return apiError{http.StatusBadGateway, "TMDB metadata is temporarily unavailable."}
}

func (s *Service) providerCandidates(ctx context.Context, kind, query string, year *int) ([]candidate, error) {
	if !s.canUseProvider(kind) {
		return nil, unavailable()
	}
	var result []candidate
	if kind == "movie" {
		items, err := s.opts.Providers.SearchMovie(ctx, query, year)
		if err != nil {
			return nil, providerFailure(kind)
		}
		result = make([]candidate, 0, len(items))
		for _, entry := range items {
			result = append(result, candidateFromMovie(entry))
		}
	} else {
		items, err := s.opts.Providers.SearchShow(ctx, query, year)
		if err != nil {
			return nil, providerFailure(kind)
		}
		result = make([]candidate, 0, len(items))
		for _, entry := range items {
			result = append(result, candidateFromShow(entry))
		}
	}
	return result, nil
}

func providerQuery(r *http.Request) (string, error) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(utf16.Encode([]rune(query))) > 200 {
		return "", bad("Enter a title of up to 200 characters.")
	}
	return query, nil
}

func (s *Service) searchTitles(kind string, r *http.Request) (any, error) {
	query, err := providerQuery(r)
	if err != nil {
		return nil, err
	}
	if query == "" {
		return nil, bad("Enter a title to search.")
	}
	matches, err := s.providerCandidates(r.Context(), kind, query, nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"candidates": matches[:min(20, len(matches))]}, nil
}

func (s *Service) searchShows(r *http.Request) (any, error)  { return s.searchTitles("show", r) }
func (s *Service) searchMovies(r *http.Request) (any, error) { return s.searchTitles("movie", r) }

func (s *Service) readLanguage(ctx context.Context, db reader, id int64) (string, error) {
	if !s.tables["media_tvdb_languages"] {
		return "", nil
	}
	var language string
	err := db.QueryRowContext(ctx, "SELECT language FROM media_tvdb_languages WHERE tvdb_id=?", id).Scan(&language)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return language, err
}

var errMetadataTitleMissing = errors.New("provider title could not be found")

func (s *Service) selectedMatch(ctx context.Context, kind string, id int64) (mediaMatch, error) {
	result, err := s.readSelectedMatch(ctx, kind, id)
	if errors.Is(err, errMetadataTitleMissing) {
		err = providerFailure(kind)
	}
	return result, err
}

func matchLookupError(err error, kind string) error {
	var status interface{ HTTPStatus() int }
	if errors.As(err, &status) && status.HTTPStatus() == http.StatusNotFound {
		return errMetadataTitleMissing
	}
	return providerFailure(kind)
}

func (s *Service) readSelectedMatch(ctx context.Context, kind string, id int64) (mediaMatch, error) {
	result := mediaMatch{Candidates: []candidate{}, Episodes: []providerEpisode{}}
	if !s.canUseProvider(kind) {
		return result, unavailable()
	}
	if kind == "show" {
		language, err := s.readLanguage(ctx, s.db, id)
		if err != nil {
			return result, err
		}
		item, episodes, err := s.opts.Providers.Show(ctx, id, language)
		if err != nil || item.ID != id || strings.TrimSpace(item.Title) == "" {
			return result, matchLookupError(err, kind)
		}
		metadata := candidateFromShow(item)
		result.Metadata, result.Episodes = &metadata, episodesFromProvider(episodes)
		if language != "" {
			result.TVDBLanguage = &language
		}
	} else {
		item, err := s.opts.Providers.Movie(ctx, id)
		if err != nil || item.ID != id || strings.TrimSpace(item.Title) == "" {
			return result, matchLookupError(err, kind)
		}
		metadata := candidateFromMovie(item)
		result.Metadata = &metadata
	}
	result.CheckedAt = time.Now().UnixMilli()
	return result, nil
}

func (s *Service) persistMatch(ctx context.Context, kind string, keys []string, result mediaMatch, header *providers.Header, prior *mediaMatch, restore bool) error {
	tx, rollback, err := s.beginWrite(ctx)
	if err != nil {
		return err
	}
	defer rollback()
	if prior != nil {
		var expected int64
		if prior.Metadata != nil {
			expected = prior.Metadata.ID
		}
		for _, key := range keys {
			var actual int64
			err := tx.QueryRowContext(ctx, "SELECT coalesce(json_extract(match_json,'$.metadata.id'),0) FROM media_matches WHERE entry_key=?", key).Scan(&actual)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if expected != actual {
				return apiError{http.StatusConflict, "This title's match changed during the metadata operation."}
			}
		}
	}
	stable := ""
	if meta := result.Metadata; meta != nil {
		stable = mediaKey(kind, meta.ID)
		if kind == "show" {
			language, err := s.readLanguage(ctx, tx, meta.ID)
			if err != nil {
				return err
			}
			expected := ""
			if result.TVDBLanguage != nil {
				expected = *result.TVDBLanguage
			}
			if expected != language {
				return apiError{http.StatusConflict, "The TVDB language changed during this request. Try again."}
			}
			if restore {
				if _, err := tx.ExecContext(ctx, "DELETE FROM media_removed_shows WHERE show_key=?", stable); err != nil {
					return err
				}
			}
		}
	}
	for _, key := range append(slices.Clone(keys), stable) {
		if key == "" {
			continue
		}
		var deleted bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM media_removed_shows WHERE entry_key=?)", key).Scan(&deleted); err != nil {
			return err
		}
		if deleted {
			return apiError{http.StatusConflict, "This title was removed during the metadata operation."}
		}
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return err
	}
	for _, key := range keys {
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_matches(entry_key,match_json) VALUES(?,?) ON CONFLICT(entry_key) DO UPDATE SET match_json=excluded.match_json", key, string(encoded)); err != nil {
			return err
		}
	}
	if stable != "" {
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_identities(identity_key,identity_json) VALUES(?,?) ON CONFLICT(identity_key) DO UPDATE SET identity_json=excluded.identity_json", stable, string(encoded)); err != nil {
			return err
		}
	}
	if stable != "" && header != nil {
		encoded, err := json.Marshal(header)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO media_tv_show_headers(tvdb_id,header_json,checked_at) VALUES(?,?,?) ON CONFLICT(tvdb_id) DO UPDATE SET header_json=excluded.header_json,checked_at=excluded.checked_at", result.Metadata.ID, string(encoded), time.Now().UnixMilli()); err != nil {
			return err
		}
	}
	return commitWrite(ctx, tx)
}

func metadataID(r *http.Request) (int64, error) {
	var body struct{ ID int64 }
	if err := decodeBody(r, &body); err != nil {
		return 0, err
	}
	if body.ID < 1 || body.ID > 9_007_199_254_740_991 {
		return 0, bad("Select a valid provider title.")
	}
	return body.ID, nil
}

func (s *Service) matchTitle(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	id, err := metadataID(r)
	if err != nil {
		return nil, err
	}
	target := mediaKey(group.kind, id)
	exit, err := s.metadataOps.acquire(key, target)
	if err != nil {
		return nil, err
	}
	defer exit()
	result, err := s.selectedMatch(r.Context(), group.kind, id)
	if err != nil {
		return nil, err
	}
	if err := s.persistMatch(r.Context(), group.kind, group.keys, result, nil, &group.match, false); err != nil {
		return nil, err
	}
	return s.lookupTitleDetail(r.Context(), group.kind, target)
}

func (s *Service) lookupTitleDetail(ctx context.Context, kind, key string) (mediaDetail, error) {
	data, err := s.catalog(ctx, kind)
	if err != nil {
		return mediaDetail{}, err
	}
	resolved, group := data.resolve(key)
	if group == nil {
		return mediaDetail{}, absent("This title is no longer in the library.")
	}
	return data.detail(resolved, group, today(), s.providers()), nil
}

func (s *Service) ensureShow(ctx context.Context, id int64) (mediaDetail, error) {
	key := mediaKey("show", id)
	detail, err := s.lookupTitleDetail(ctx, "show", key)
	if !errors.Is(err, apiError{http.StatusNotFound, "This title is no longer in the library."}) {
		return detail, err
	}
	if !s.opts.Writable || !s.canUseProvider("show") {
		return detail, unavailable()
	}
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return detail, err
	}
	defer exit()
	result, err := s.selectedMatch(ctx, "show", id)
	if err != nil {
		return detail, err
	}
	// The virtual observation makes a watchlisted show visible without media files.
	rawKey, _ := json.Marshal([]any{"show", "manual", key})
	entry := base64.RawURLEncoding.EncodeToString(rawKey)
	if err := s.persistMatch(ctx, "show", []string{entry}, result, nil, nil, true); err != nil {
		return detail, err
	}
	return s.lookupTitleDetail(ctx, "show", key)
}

func (s *Service) addShow(r *http.Request) (any, error) {
	id, err := metadataID(r)
	if err != nil {
		return nil, err
	}
	return s.ensureShow(r.Context(), id)
}

func seasonParameter(r *http.Request, kind string) (*int, error) {
	seasons, exists := r.URL.Query()["season"]
	if !exists {
		return nil, nil
	}
	if kind == "show" && len(seasons) == 1 {
		number, err := strconv.Atoi(seasons[0])
		if err == nil && number >= 0 && strconv.Itoa(number) == seasons[0] {
			return &number, nil
		}
	}
	return nil, bad("Choose a valid TV season to refresh.")
}

func (s *Service) refreshMetadata(r *http.Request) (any, error) {
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	season, err := seasonParameter(r, group.kind)
	if err != nil {
		return nil, err
	}
	return s.refreshGroupMetadata(r.Context(), key, group, season)
}

func (s *Service) refreshGroupMetadata(ctx context.Context, key string, group *mediaGroup, season *int) (mediaDetail, error) {
	if !s.opts.Writable || !s.canUseProvider(group.kind) {
		return mediaDetail{}, unavailable()
	}
	if group.match.Metadata == nil {
		return mediaDetail{}, apiError{http.StatusConflict, "Match this title before refreshing its metadata."}
	}
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return mediaDetail{}, err
	}
	defer exit()
	return s.refreshLockedMetadata(ctx, key, group, season)
}

func (s *Service) refreshLockedMetadata(ctx context.Context, key string, group *mediaGroup, season *int) (mediaDetail, error) {
	if err := s.updateLockedMetadata(ctx, group, season, true); err != nil {
		return mediaDetail{}, err
	}
	return s.lookupTitleDetail(ctx, group.kind, key)
}

func (s *Service) updateLockedMetadata(ctx context.Context, group *mediaGroup, season *int, loadHeader bool) error {
	id := group.match.Metadata.ID
	var result mediaMatch
	var header *providers.Header
	if season == nil {
		selected, err := s.selectedMatch(ctx, group.kind, id)
		if err != nil {
			return err
		}
		result = selected
		if group.kind == "show" {
			if result.Metadata.TMDBID == 0 {
				result.Metadata.TMDBID = group.match.Metadata.TMDBID
			}
			if loadHeader {
				if refreshed, err := s.opts.Providers.ShowHeader(ctx, id); err == nil {
					header = &refreshed
				}
			}
		}
	} else {
		language, err := s.readLanguage(ctx, s.db, id)
		if err != nil {
			return err
		}
		if group.match.TVDBLanguage != nil && *group.match.TVDBLanguage != language || group.match.TVDBLanguage == nil && language != "" {
			return apiError{http.StatusConflict, "Refresh the show's metadata before refreshing this season in the new language."}
		}
		episodes, err := s.opts.Providers.Episodes(ctx, id, language, season)
		if err != nil {
			return providerFailure("show")
		}
		result = group.match
		result.Episodes = episodesFromProvider(episodes)
		seen := make(map[int64]bool)
		for _, ep := range result.Episodes {
			seen[ep.ID] = true
		}
		for _, ep := range group.match.Episodes {
			if ep.Season != *season && !seen[ep.ID] {
				result.Episodes = append(result.Episodes, ep)
			}
		}
		sortEpisodes(result.Episodes)
	}
	result.Candidates = group.match.Candidates
	if result.Candidates == nil {
		result.Candidates = []candidate{}
	}
	if err := s.persistMatch(ctx, group.kind, group.keys, result, header, &group.match, false); err != nil {
		return err
	}
	return nil
}

var akaMarker = regexp.MustCompile(`(?i)(?:^|[^[:alnum:]])aka(?:$|[^[:alnum:]])`)

func catalogSearchNames(group *mediaGroup) []string {
	if group.kind == "movie" && len(group.folders) > 0 {
		if names, _ := movieNames(group.folders[0]); len(names) != 0 {
			return names
		}
	}
	return []string{group.title}
}

func (s *Service) findCandidates(ctx context.Context, group *mediaGroup, query string, exactYear bool) ([]candidate, error) {
	result := make([]candidate, 0)
	known := make(map[int64]bool)
	names := []string{query}
	var year *int
	if query == "" {
		names = catalogSearchNames(group)
		if exactYear || group.kind == "show" {
			year = group.year
		}
	}
	for _, name := range names {
		matches, err := s.providerCandidates(ctx, group.kind, name, year)
		if err != nil {
			return nil, err
		}
		for _, item := range matches {
			if !known[item.ID] {
				known[item.ID] = true
				result = append(result, item)
			}
		}
	}
	return result, nil
}

func movieCandidateHasYear(item candidate, year *int) bool {
	return item.Year != nil && year != nil && *item.Year == *year
}

func (s *Service) automaticCandidates(ctx context.Context, group *mediaGroup) ([]candidate, error) {
	matches, err := s.findCandidates(ctx, group, "", true)
	if err != nil || group.kind != "movie" || group.year == nil ||
		slices.ContainsFunc(matches, func(item candidate) bool { return movieCandidateHasYear(item, group.year) }) {
		return matches, err
	}
	// Keep nearby releases available for manual review when the year search finds none.
	nearby, err := s.findCandidates(ctx, group, "", false)
	if err != nil || len(nearby) > 0 {
		return nearby, err
	}
	return matches, nil
}

func preferredCandidate(group *mediaGroup, candidates []candidate) (*candidate, json.RawMessage) {
	reason := "no-candidates"
	if len(candidates) > 0 && group.kind == "show" {
		names := catalogSearchNames(group)
		exact := make([]candidate, 0)
		for _, item := range candidates {
			if compatibleYears(group.year, item.Year) && exactNames(names, item) {
				exact = append(exact, item)
			}
		}
		if len(exact) == 1 {
			return &exact[0], nil
		}
		reason = "title-conflict"
	} else if group.kind == "movie" {
		if group.year == nil {
			reason = "missing-year"
		} else if len(candidates) > 0 {
			var exact *candidate
			sameYearCount, exactCount := 0, 0
			names := catalogSearchNames(group)
			for _, item := range candidates {
				if !movieCandidateHasYear(item, group.year) {
					continue
				}
				sameYearCount++
				if exactNames(names, item) {
					exact, exactCount = &item, exactCount+1
				}
			}
			switch {
			case exactCount == 1:
				return exact, nil
			case sameYearCount > 1:
				review, _ := json.Marshal(map[string]any{"reason": "multiple-same-year", "sameYearCount": sameYearCount})
				return nil, review
			case sameYearCount == 1:
				reason = "title-conflict"
			default:
				reason = "no-same-year"
			}
		}
	}
	review, _ := json.Marshal(map[string]string{"reason": reason})
	return nil, review
}

func exactNames(search []string, candidate candidate) bool {
	for _, name := range append([]string{candidate.Title}, candidate.Aliases...) {
		if slices.ContainsFunc(search, func(other string) bool { return normalized(other) == normalized(name) }) {
			return true
		}
	}
	return false
}

func (s *Service) autoMatch(r *http.Request) (any, error) {
	ctx := r.Context()
	if !s.opts.Writable {
		return nil, unavailable()
	}
	data, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	if group.match.Metadata != nil {
		return map[string]any{"title": data.detail(key, group, today(), s.providers()).Title}, nil
	}
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer exit()
	key, err = s.updateAutomaticMatch(ctx, key, group)
	if err != nil {
		return nil, err
	}
	detail, err := s.lookupTitleDetail(ctx, group.kind, key)
	return map[string]any{"title": detail.Title}, err
}

func (s *Service) updateAutomaticMatch(ctx context.Context, key string, group *mediaGroup) (string, error) {
	var trackerReview *torrentMediaMatch
	if group.match.Metadata == nil {
		match, _, err := s.readTrackerMediaMatch(ctx, group)
		if err != nil {
			return "", err
		}
		if match != nil && (match.match.Metadata != nil || group.kind == "show") {
			return s.saveTrackerMediaMatch(ctx, key, group, match)
		}
		trackerReview = match
		if group.kind == "show" && trackerConflict(group.match.Review) {
			return key, nil
		}
	}
	matches, err := s.automaticCandidates(ctx, group)
	if err != nil {
		if trackerReview != nil && ctx.Err() == nil {
			return s.saveTrackerMediaMatch(ctx, key, group, trackerReview)
		}
		return "", err
	}
	chosen, review := preferredCandidate(group, matches)
	if chosen == nil {
		if trackerReview != nil {
			return s.saveTrackerMediaMatch(ctx, key, group, trackerReview)
		}
		if trackerConflict(group.match.Review) {
			return key, nil
		}
	}
	result := mediaMatch{Episodes: []providerEpisode{}, CheckedAt: time.Now().UnixMilli(), Review: review}
	if chosen != nil {
		key = mediaKey(group.kind, chosen.ID)
		unlock, err := s.metadataOps.acquire(key)
		if err != nil {
			return "", err
		}
		defer unlock()
		result, err = s.selectedMatch(ctx, group.kind, chosen.ID)
		if err != nil {
			return "", err
		}
	}
	result.Candidates = matches[:min(20, len(matches))]
	if err := s.persistMatch(ctx, group.kind, group.keys, result, nil, &group.match, false); err != nil {
		return "", err
	}
	return key, nil
}

func (s *Service) supportsMetadata(r *http.Request) bool {
	path, ok := strings.CutPrefix(r.URL.Path, prefix)
	if !ok {
		return false
	}
	switch path {
	case "/media/shows/search":
		return r.Method == http.MethodGet && s.canUseProvider("show")
	case "/media/watchlist/movies":
		return r.Method == http.MethodGet && s.canUseProvider("movie")
	case "/media/shows":
		return r.Method == http.MethodPost && s.opts.Writable && s.canUseProvider("show")
	}
	if tail, ok := strings.CutPrefix(path, "/media/watchlist/"); ok {
		kind := "movie"
		if strings.HasPrefix(tail, "shows/") {
			kind, tail = "show", strings.TrimPrefix(tail, "shows/")
		}
		if id, err := strconv.ParseInt(tail, 10, 64); err == nil && id > 0 {
			return s.opts.Writable && (r.Method == http.MethodDelete || (r.Method == http.MethodPut && s.canUseProvider(kind)))
		}
	}
	tail, ok := strings.CutPrefix(path, "/media/titles/")
	if !ok {
		return false
	}
	key, action, _ := strings.Cut(tail, "/")
	kind := decodeObservation(key).Kind
	if strings.HasPrefix(key, "tmdb_") {
		kind = "movie"
	} else if strings.HasPrefix(key, "tvdb_") {
		kind = "show"
	}
	switch action {
	case "matches":
		return r.Method == http.MethodGet && s.canUseProvider(kind)
	case "tvdb-language":
		return kind == "show" && s.canUseProvider(kind) && (r.Method == http.MethodGet || (r.Method == http.MethodPut && s.opts.Writable))
	case "match":
		return r.Method == http.MethodPut && s.opts.Writable && s.canUseProvider(kind)
	case "refresh-metadata", "auto-match":
		return r.Method == http.MethodPost && s.opts.Writable && s.canUseProvider(kind)
	case "match-from-trackers":
		return r.Method == http.MethodPost && s.opts.Writable
	}
	return false
}
