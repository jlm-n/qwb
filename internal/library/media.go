package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/trackers"
)

const metadataTTL = 6 * time.Hour

type metadataRefresh struct {
	LastRefreshedAt     *int64            `json:"lastRefreshedAt"`
	Errors              map[string]string `json:"errors"`
	ProviderRefreshedAt map[string]*int64 `json:"providerRefreshedAt"`
}

func (s *Service) providers() map[string]bool {
	return map[string]bool{"tmdb": s.opts.TMDB || s.canUseProvider("movie"), "tvdb": s.opts.TVDB || s.canUseProvider("show")}
}

func (s *Service) cachedMetadataRefresh(ctx context.Context) (metadataRefresh, error) {
	var result metadataRefresh
	if !s.tables["media_metadata_refresh"] {
		return result, nil
	}
	var body string
	err := s.db.QueryRowContext(ctx, "SELECT status_json FROM media_metadata_refresh WHERE id=1").Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	err = json.Unmarshal([]byte(body), &result)
	return result, err
}

func (m metadataRefresh) providerErrors() map[string]string {
	result := make(map[string]string, 2)
	if message := strings.TrimSpace(m.Errors["tmdb"] + " " + m.Errors["watchlist"]); message != "" {
		result["tmdb"] = message
	}
	if message := m.Errors["tvdb"]; message != "" {
		result["tvdb"] = message
	}
	return result
}

func metadataFreshness(ms *int64, message string, maximumAge time.Duration) freshness {
	var last, failure *string
	if ms != nil && *ms > 0 {
		date := time.UnixMilli(*ms).UTC().Format(time.RFC3339Nano)
		last = &date
	}
	if message != "" {
		failure = &message
	}
	return refresh(last, failure, maximumAge)
}

func (s *Service) metadataStatus(ctx context.Context) map[string]freshness {
	snapshot, _ := s.cachedMetadataRefresh(ctx)
	failures := snapshot.providerErrors()
	result := map[string]freshness{
		"metadata": metadataFreshness(snapshot.LastRefreshedAt, strings.TrimSpace(failures["tmdb"]+" "+failures["tvdb"]), metadataTTL),
	}
	for _, key := range []string{"tmdb", "tvdb"} {
		value := snapshot.LastRefreshedAt
		if snapshot.ProviderRefreshedAt != nil {
			value = snapshot.ProviderRefreshedAt[key]
		}
		status := metadataFreshness(value, failures[key], s.providerRefreshAge(key))
		status.MetadataProgress = s.metadataProgress(key)
		status.Running = status.MetadataProgress != nil
		result[key] = status
	}
	combined := result["metadata"]
	combined.MetadataProgress = s.metadataProgress("")
	combined.Running = combined.MetadataProgress != nil
	result["metadata"] = combined
	return result
}

func (s *Service) mediaState(ctx context.Context) (map[string]any, error) {
	snapshot, err := s.cachedMetadataRefresh(ctx)
	if err != nil {
		return nil, err
	}
	return map[string]any{"refreshing": s.metadataProgress("") != nil, "providers": s.providers(), "errors": snapshot.providerErrors()}, nil
}

func (s *Service) registerMedia(mux *http.ServeMux) {
	mux.HandleFunc("GET "+prefix+"/media/overview", endpoint(s.collectionOverview))
	mux.HandleFunc("GET "+prefix+"/media/titles", endpoint(s.titles))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}", endpoint(s.titleDetail))
	mux.HandleFunc("DELETE "+prefix+"/media/titles/{key}", endpoint(s.hideTitle))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}/show-header", endpoint(s.showHeader))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}/tracker-links", endpoint(s.trackerLinks))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}/matches", endpoint(s.titleMatches))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}/tvdb-language", endpoint(s.language))
	mux.HandleFunc("PUT "+prefix+"/media/titles/{key}/tvdb-language", endpoint(s.setLanguage))
	mux.HandleFunc("GET "+prefix+"/media/titles/{key}/preferred-folder", endpoint(s.preferredFolder))
	mux.HandleFunc("PUT "+prefix+"/media/titles/{key}/preferred-folder", endpoint(s.setPreferredFolder))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/preferred-folder-preview", endpoint(s.previewShowRelocation))
	mux.HandleFunc("GET "+prefix+"/media/calendar", endpoint(s.calendar))
	s.registerWatchlist(mux)
	s.registerMetadata(mux)
	s.registerMetadataRefresh(mux)
}

func dateParameter(query url.Values, key string) (string, error) {
	value := query.Get(key)
	if value == "" {
		return value, nil
	}
	if _, err := time.Parse(time.DateOnly, value); err != nil {
		return "", bad("Enter a valid calendar date (YYYY-MM-DD).")
	}
	return value, nil
}

func today() string { return time.Now().UTC().Format(time.DateOnly) }

func (s *Service) titles(r *http.Request) (any, error) {
	ctx := r.Context()
	kind := r.URL.Query().Get("kind")
	if kind != "movie" && kind != "show" {
		return nil, bad("Select movies or TV shows.")
	}
	day, err := dateParameter(r.URL.Query(), "today")
	if err != nil {
		return nil, err
	}
	if day == "" {
		day = today()
	}
	catalog, err := s.readCatalog(ctx, kind)
	if err != nil {
		return nil, err
	}
	headers, err := s.cachedShowHeaders(ctx, kind)
	if err != nil {
		return nil, err
	}
	result := make([]mediaTitle, 0, len(catalog.groups))
	providers := s.providers()
	for key, group := range catalog.groups {
		title := catalog.detail(key, group, day, providers).Title
		if header, found := headers[key]; found && (title.ShowStatus == "" || title.ShowStatus == "unknown" || header.checked >= group.match.CheckedAt) {
			title.ShowStatus = header.Status
			title.ShowStatusStale = time.Since(time.UnixMilli(header.checked)) >= metadataTTL
		}
		if title.ShowStatus == "" && kind == "show" && title.Metadata != nil {
			title.ShowStatus = "unknown"
		}
		result = append(result, title)
	}
	slices.SortFunc(result, func(a, b mediaTitle) int {
		if order := strings.Compare(strings.ToLower(a.Title), strings.ToLower(b.Title)); order != 0 {
			return order
		}
		return strings.Compare(a.Key, b.Key)
	})
	state, err := s.mediaState(ctx)
	if err != nil {
		return nil, err
	}
	state["titles"] = result
	return state, nil
}

func (s *Service) loadTitle(r *http.Request) (catalog, string, *mediaGroup, error) {
	key := r.PathValue("key")
	if key == "" || len(key) > 2048 {
		return catalog{}, "", nil, absent("This title is no longer in the library.")
	}
	kind := decodeObservation(key).Kind
	if strings.HasPrefix(key, "tmdb_") {
		kind = "movie"
	} else if strings.HasPrefix(key, "tvdb_") {
		kind = "show"
	}
	var data catalog
	var err error
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		data, err = s.readCatalog(r.Context(), kind)
	} else {
		data, err = s.catalog(r.Context(), kind)
	}
	if err != nil {
		return data, "", nil, err
	}
	resolved, group := data.resolve(key)
	if group == nil {
		return data, "", nil, absent("This title is no longer in the library.")
	}
	return data, resolved, group, nil
}

func (s *Service) titleDetail(r *http.Request) (any, error) {
	data, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	return data.detail(key, group, today(), s.providers()), nil
}

type showHeader struct {
	PosterURL *string `json:"posterUrl"`
	StartYear *int    `json:"startYear"`
	EndYear   *int    `json:"endYear"`
	Status    string  `json:"status"`
	checked   int64
}

func (s *Service) cachedShowHeaders(ctx context.Context, kind string) (map[string]showHeader, error) {
	result := make(map[string]showHeader)
	if kind != "show" || !s.tables["media_tv_show_headers"] {
		return result, nil
	}
	rows, err := s.db.QueryContext(ctx, "SELECT tvdb_id,header_json,checked_at FROM media_tv_show_headers")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, checked int64
		var encoded string
		if err := rows.Scan(&id, &encoded, &checked); err != nil {
			return nil, err
		}
		var header showHeader
		if err := json.Unmarshal([]byte(encoded), &header); err != nil {
			return nil, err
		}
		if header.Status == "continuing" || header.Status == "ended" || header.Status == "upcoming" {
			header.checked = checked
			result[mediaKey(kind, id)] = header
		}
	}
	return result, rows.Err()
}

func (s *Service) showHeader(r *http.Request) (any, error) {
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	if group.kind != "show" {
		return nil, absent("Show headers are available for TV shows.")
	}
	header := showHeader{StartYear: group.year, Status: "unknown"}
	metadata := group.match.Metadata
	if metadata == nil {
		return header, nil
	}
	header.PosterURL = metadata.PosterURL
	if metadata.Year != nil {
		header.StartYear = metadata.Year
	}
	if metadata.ShowStatus != "" {
		header.Status = metadata.ShowStatus
	}
	ctx := r.Context()
	if s.tables["media_tv_show_headers"] {
		var encoded string
		var checked int64
		err := s.db.QueryRowContext(ctx, "SELECT header_json,checked_at FROM media_tv_show_headers WHERE tvdb_id=?", metadata.ID).Scan(&encoded, &checked)
		if err == nil {
			if err := json.Unmarshal([]byte(encoded), &header); err != nil {
				return nil, err
			}
			if time.Since(time.UnixMilli(checked)) < metadataTTL {
				return header, nil
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	if !s.canUseProvider("show") {
		return header, nil
	}
	exit, err := s.metadataOps.acquire("header:" + key)
	if err != nil {
		return header, nil
	}
	defer exit()
	fresh, err := s.opts.Providers.ShowHeader(ctx, metadata.ID)
	if err != nil {
		return header, nil
	}
	header.EndYear = fresh.EndYear
	if fresh.PosterURL != nil {
		header.PosterURL = fresh.PosterURL
	}
	if fresh.StartYear != nil {
		header.StartYear = fresh.StartYear
	}
	if fresh.Status != "" {
		header.Status = fresh.Status
	}
	if s.opts.Writable {
		encoded, err := json.Marshal(header)
		if err == nil {
			_, _ = s.db.ExecContext(ctx, `
				INSERT INTO media_tv_show_headers(tvdb_id,header_json,checked_at) VALUES(?,?,?)
				ON CONFLICT(tvdb_id) DO UPDATE SET header_json=excluded.header_json,checked_at=excluded.checked_at
			`, metadata.ID, string(encoded), time.Now().UnixMilli())
		}
	}
	return header, nil
}

func (s *Service) calendar(r *http.Request) (any, error) {
	ctx := r.Context()
	query := r.URL.Query()
	from, err := dateParameter(query, "from")
	if err != nil {
		return nil, err
	}
	to, err := dateParameter(query, "to")
	if err != nil {
		return nil, err
	}
	if from != "" && to != "" && from > to {
		return nil, bad("The start date must be on or before the end date.")
	}
	catalog, err := s.readCatalog(ctx, "show")
	if err != nil {
		return nil, err
	}
	type calendarEpisode struct {
		mediaEpisode
		ShowKey       string  `json:"showKey"`
		ShowTitle     string  `json:"showTitle"`
		ShowPosterURL *string `json:"showPosterUrl,omitempty"`
	}
	result := make([]calendarEpisode, 0)
	providers, day := s.providers(), today()
	for key, group := range catalog.groups {
		detail := catalog.detail(key, group, day, providers)
		var poster *string
		if detail.Title.Metadata != nil {
			poster = detail.Title.Metadata.PosterURL
		}
		for _, episode := range detail.Episodes {
			if episode.Season < 1 || episode.AirDate == nil || *episode.AirDate < from || (to != "" && *episode.AirDate > to) {
				continue
			}
			result = append(result, calendarEpisode{
				mediaEpisode: episode, ShowKey: key, ShowTitle: detail.Title.Title, ShowPosterURL: poster,
			})
		}
	}
	slices.SortFunc(result, func(a, b calendarEpisode) int {
		if order := strings.Compare(*a.AirDate, *b.AirDate); order != 0 {
			return order
		}
		if order := strings.Compare(a.ShowTitle, b.ShowTitle); order != 0 {
			return order
		}
		return a.Number - b.Number
	})
	state, err := s.mediaState(ctx)
	if err != nil {
		return nil, err
	}
	state["episodes"] = result
	return state, nil
}

func (s *Service) titleMatches(r *http.Request) (any, error) {
	_, _, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	query, err := providerQuery(r)
	if err != nil {
		return nil, err
	}
	if query == "" && len(group.match.Candidates) > 0 {
		return map[string]any{"candidates": group.match.Candidates}, nil
	}
	matches, err := s.findCandidates(r.Context(), group, query, false)
	if err != nil {
		return nil, err
	}
	return map[string]any{"candidates": matches[:min(20, len(matches))]}, nil
}

func (s *Service) trackerLinks(r *http.Request) (any, error) {
	_, _, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	meta := group.match.Metadata
	if engine := s.trackerEngine.Load(); engine != nil && meta != nil {
		target := trackers.Target{Kind: group.kind, Title: meta.Title, Aliases: meta.Aliases, TMDBID: meta.TMDBID}
		if meta.Year != nil {
			target.Year = int64(*meta.Year)
		}
		if group.kind == "movie" {
			target.TMDBID = meta.ID
		} else {
			target.TVDBID = meta.ID
		}
		return engine.MediaLinks(r.Context(), target), nil
	}
	type trackerLink struct {
		Tracker  string `json:"tracker"`
		URL      string `json:"url"`
		TMDB     int64  `json:"tmdbId"`
		Category *int64 `json:"categoryId,omitempty"`
	}
	result := make([]trackerLink, 0)
	if group.match.Metadata == nil || !s.tables["unit3d_media_matches"] {
		return result, nil
	}
	rows, err := s.db.QueryContext(r.Context(), "SELECT tracker_base,tmdb_id,category_id FROM unit3d_media_matches WHERE kind=? AND provider_id=? AND tmdb_id>0 ORDER BY tracker_base", group.kind, group.match.Metadata.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var base string
		var link trackerLink
		if err := rows.Scan(&base, &link.TMDB, &link.Category); err != nil {
			return nil, err
		}
		at, err := url.Parse(base)
		if err != nil || at.Scheme != "https" || at.Hostname() == "" || at.User != nil {
			continue
		}
		link.Tracker = at.Hostname()
		switch strings.ToLower(link.Tracker) {
		case "aither.cc":
			link.Tracker = "Aither"
		case "blutopia.cc":
			link.Tracker = "Blutopia"
		case "hawke.uno":
			link.Tracker = "Hawke-uno"
		}
		at.RawQuery, at.Fragment = "", ""
		if link.Category != nil && *link.Category > 0 {
			at = at.JoinPath("torrents", "similar", fmt.Sprintf("%d.%d", *link.Category, link.TMDB))
		} else {
			at = at.JoinPath("torrents")
			at.RawQuery = url.Values{"tmdbId": {strconv.FormatInt(link.TMDB, 10)}}.Encode()
		}
		link.URL = at.String()
		result = append(result, link)
	}
	return result, rows.Err()
}

var languageCode = regexp.MustCompile(`^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$`)

type tvLanguage struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var commonTVLanguages = []tvLanguage{
	{"eng", "English"}, {"fra", "French"}, {"spa", "Spanish"}, {"deu", "German"}, {"ita", "Italian"},
	{"jpn", "Japanese"}, {"kor", "Korean"}, {"zho", "Chinese"}, {"por", "Portuguese"}, {"rus", "Russian"},
	{"ara", "Arabic"}, {"nld", "Dutch"}, {"swe", "Swedish"}, {"pol", "Polish"}, {"tur", "Turkish"},
}

func (s *Service) language(r *http.Request) (any, error) {
	_, _, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	metadata, err := tvdbMetadata(group)
	if err != nil {
		return nil, err
	}
	var selected *string
	if s.tables["media_tvdb_languages"] {
		if err := s.db.QueryRowContext(r.Context(), "SELECT language FROM media_tvdb_languages WHERE tvdb_id=?", metadata.ID).Scan(&selected); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	languages := commonTVLanguages
	if s.canUseProvider("show") {
		if known, failure := s.opts.Providers.Languages(r.Context()); failure == nil {
			languages = make([]tvLanguage, 0, len(known))
			for _, entry := range known {
				languages = append(languages, tvLanguage{entry.ID, entry.Name})
			}
		}
	}
	if selected != nil && !slices.ContainsFunc(languages, func(value tvLanguage) bool { return value.ID == *selected }) {
		languages = append(slices.Clone(languages), tvLanguage{*selected, *selected})
	}
	return map[string]any{"language": selected, "languages": languages}, nil
}

func tvdbMetadata(group *mediaGroup) (*candidate, error) {
	if group.kind != "show" {
		return nil, absent("TVDB languages are available for TV shows.")
	}
	if group.match.Metadata == nil {
		return nil, apiError{http.StatusConflict, "Match this TV show before choosing its metadata language."}
	}
	return group.match.Metadata, nil
}

func (s *Service) setLanguage(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	metadata, err := tvdbMetadata(group)
	if err != nil {
		return nil, err
	}
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer exit()
	var body struct {
		Language json.RawMessage `json:"language"`
		Refresh  bool            `json:"refresh"`
	}
	if err := decodeBody(r, &body); err != nil {
		return nil, err
	}
	var selected *string
	if len(body.Language) == 0 || json.Unmarshal(body.Language, &selected) != nil || (selected != nil && !languageCode.MatchString(*selected)) {
		return nil, bad("Choose a language supported by TVDB or use the original language.")
	}
	if selected != nil && s.canUseProvider("show") {
		known, failure := s.opts.Providers.Languages(r.Context())
		if failure != nil {
			return nil, providerFailure("show")
		}
		valid := false
		for _, entry := range known {
			if entry.ID == *selected {
				valid = true
				break
			}
		}
		if !valid {
			return nil, bad("Choose a language supported by TVDB.")
		}
	}
	if selected == nil {
		_, err = s.db.ExecContext(r.Context(), "DELETE FROM media_tvdb_languages WHERE tvdb_id=?", metadata.ID)
	} else {
		_, err = s.db.ExecContext(r.Context(), "INSERT INTO media_tvdb_languages(tvdb_id,language) VALUES(?,?) ON CONFLICT(tvdb_id) DO UPDATE SET language=excluded.language", metadata.ID, *selected)
	}
	if err != nil {
		return nil, err
	}
	result := map[string]any{"language": selected}
	if body.Refresh {
		if !s.canUseProvider("show") {
			result["refreshed"] = false
			result["refreshError"] = "The language was saved. TVDB refresh is unavailable in the native library."
		} else if _, err := s.refreshLockedMetadata(r.Context(), key, group, nil); err != nil {
			result["refreshed"] = false
			result["refreshError"] = "The language was saved. Could not refresh the TVDB metadata."
		} else {
			result["refreshed"] = true
		}
	}
	return result, nil
}

func (s *Service) preferredFolder(r *http.Request) (any, error) {
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	if group.kind != "show" {
		return nil, absent("Preferred save paths are available for TV shows.")
	}
	job := s.currentRelocation(key)
	return map[string]any{"root": s.showTorrentRoot(), "folder": group.preferred, "relocation": job,
		"refreshing": job != nil && job.State == "running"}, nil
}

func (s *Service) setPreferredFolder(r *http.Request) (any, error) {
	if !s.opts.Writable || !s.tables["media_identities"] {
		return nil, unavailable()
	}
	data, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Folder   json.RawMessage `json:"folder"`
		Relocate bool            `json:"relocate"`
		Token    string          `json:"previewToken"`
	}
	if err = decodeBody(r, &body); err != nil {
		return nil, err
	}
	var selected *string
	if len(body.Folder) == 0 || json.Unmarshal(body.Folder, &selected) != nil {
		return nil, bad("Choose a folder inside the library root or reset the preference.")
	}
	if selected != nil && group.kind == "show" {
		folder, err := s.relativeShowFolder(*selected)
		if err != nil {
			return nil, err
		}
		selected = &folder
	}
	if err := validateFolderPreference(data, key, group, selected); err != nil {
		return nil, err
	}
	if body.Relocate {
		if selected == nil || group.kind != "show" {
			return nil, bad("Choose an explicit save path to relocate linked torrents.")
		}
		return s.startShowRelocation(r, data, key, group, *selected, body.Token)
	}
	if body.Token != "" {
		return nil, bad("Use a preview token only when relocating linked torrents.")
	}
	if s.relocation != nil {
		s.relocation.mu.Lock()
		defer s.relocation.mu.Unlock()
		if s.relocation.active == key {
			return nil, apiError{http.StatusConflict, "Wait for the current torrent relocation to finish."}
		}
	}
	if err := s.persistFolderPreference(r.Context(), key, selected, group.preferred); err != nil {
		return nil, err
	}
	if s.relocation != nil {
		delete(s.relocation.progress, key)
	}
	group.preferred = selected
	return data.detail(key, group, today(), s.providers()), nil
}

func validateFolderPreference(data catalog, key string, group *mediaGroup, selected *string) error {
	if group.match.Metadata == nil {
		return apiError{http.StatusConflict, "Match this title before choosing a preferred folder."}
	}
	if selected == nil {
		return nil
	}
	if *selected == "" || !validFolder(*selected) {
		return bad("Choose a folder inside the library root or reset the preference.")
	}
	if group.kind == "movie" && !slices.Contains(group.folders, *selected) {
		return bad("Choose one of this movie's observed folders.")
	}
	if group.kind == "show" {
		for otherKey, other := range data.groups {
			if otherKey != key && other.kind == "show" && (slices.Contains(other.folders, *selected) || (other.preferred != nil && *other.preferred == *selected)) {
				return apiError{http.StatusConflict, "Another TV show already uses this folder."}
			}
		}
	}
	return nil
}

func (s *Service) persistFolderPreference(ctx context.Context, key string, selected, previous *string) error {
	tx, rollback, err := s.beginWrite(ctx)
	if err != nil {
		return err
	}
	defer rollback()
	if selected != nil && strings.HasPrefix(key, "tvdb_") {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM media_identities WHERE identity_key LIKE 'tvdb_%' AND identity_key<>? AND preferred_folder=?)", key, selected).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return apiError{http.StatusConflict, "Another TV show already uses this folder."}
		}
	}
	result, err := tx.ExecContext(ctx, "UPDATE media_identities SET preferred_folder=? WHERE identity_key=? AND preferred_folder IS ?", selected, key, previous)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return apiError{http.StatusConflict, "The preferred folder changed. Review the current save path and try again."}
	}
	return commitWrite(ctx, tx)
}
