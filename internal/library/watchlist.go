package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/jlm-n/qwb/internal/discovery"
)

type watchedMovie struct {
	discovery.MovieRelease
	evidence
	AddedAt         string  `json:"addedAt"`
	LibraryTitleKey *string `json:"libraryTitleKey,omitempty"`
}

type watchedShow struct {
	mediaTitle
	AddedAt     string           `json:"addedAt"`
	NextEpisode *providerEpisode `json:"nextEpisode,omitempty"`
}

type movieWatchlistRow struct {
	discovery.MovieRelease
	AddedAt     string
	RefreshedAt int64
}

type showWatchlistRow struct {
	ID      int64
	AddedAt string
}

func (s *Service) registerWatchlist(mux *http.ServeMux) {
	mux.HandleFunc("GET "+prefix+"/media/watchlist", endpoint(s.movieWatchlist))
	mux.HandleFunc("GET "+prefix+"/media/watchlist/shows", endpoint(s.showWatchlist))
	mux.HandleFunc("PUT "+prefix+"/media/watchlist/{id}", endpoint(s.addWatchedMovie))
	mux.HandleFunc("DELETE "+prefix+"/media/watchlist/{id}", endpoint(s.removeWatched("movie")))
	mux.HandleFunc("PUT "+prefix+"/media/watchlist/shows/{id}", endpoint(s.addWatchedShow))
	mux.HandleFunc("DELETE "+prefix+"/media/watchlist/shows/{id}", endpoint(s.removeWatched("show")))
}

func readWatchID(r *http.Request, kind string) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 || id > 9_007_199_254_740_991 {
		message := "Select a valid TMDB movie."
		if kind == "show" {
			message = "Select a valid TVDB series."
		}
		return 0, bad(message)
	}
	return id, nil
}

func (s *Service) watchedMovies(ctx context.Context) ([]movieWatchlistRow, error) {
	items := make([]movieWatchlistRow, 0)
	if !s.tables["movie_watchlist"] {
		return items, nil
	}
	rows, err := s.db.QueryContext(ctx, "SELECT release,added_at,refreshed_at FROM movie_watchlist ORDER BY added_at DESC,tmdb_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var row movieWatchlistRow
		var encoded string
		if err := rows.Scan(&encoded, &row.AddedAt, &row.RefreshedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(encoded), &row.MovieRelease); err != nil {
			return nil, err
		}
		items = append(items, row)
	}
	return items, rows.Err()
}

func (s *Service) watchedShows(ctx context.Context) ([]showWatchlistRow, error) {
	items := make([]showWatchlistRow, 0)
	if !s.tables["show_watchlist"] {
		return items, nil
	}
	rows, err := s.db.QueryContext(ctx, "SELECT tvdb_id,added_at FROM show_watchlist ORDER BY added_at DESC,tvdb_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var row showWatchlistRow
		if err := rows.Scan(&row.ID, &row.AddedAt); err != nil {
			return nil, err
		}
		items = append(items, row)
	}
	return items, rows.Err()
}

func watchMovie(data catalog, row movieWatchlistRow) watchedMovie {
	key := mediaKey("movie", row.Metadata.ID)
	root := data.state.Roots["movies"]
	result := watchedMovie{MovieRelease: row.MovieRelease, AddedAt: row.AddedAt}
	if group := data.groups[key]; group != nil {
		result.LibraryTitleKey = &key
		result.evidence = data.detail(key, group, today(), nil).Title.evidence
	} else {
		healthy := root.LastScanAt != nil && len(root.UnreadablePaths) == 0
		result.evidence = fileEvidence(nil, nil, healthy, data.state)
	}
	return result
}

func (s *Service) watchShow(data catalog, row showWatchlistRow, day string) *watchedShow {
	key := mediaKey("show", row.ID)
	group := data.groups[key]
	if group == nil {
		return nil
	}
	detail := data.detail(key, group, day, s.providers())
	result := &watchedShow{mediaTitle: detail.Title, AddedAt: row.AddedAt}
	for _, episode := range detail.Episodes {
		if episode.Season < 1 || episode.AirDate == nil || *episode.AirDate < day {
			continue
		}
		if result.NextEpisode == nil || *episode.AirDate < *result.NextEpisode.AirDate {
			next := episode.providerEpisode
			result.NextEpisode = &next
		}
	}
	return result
}

func (s *Service) movieWatchlist(r *http.Request) (any, error) {
	ctx := r.Context()
	rows, err := s.watchedMovies(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]watchedMovie, 0, len(rows))
	if len(rows) != 0 {
		data, err := s.readCatalog(ctx, "movie")
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			result = append(result, watchMovie(data, row))
		}
	}
	return map[string]any{"movies": result, "tmdb": s.providers()["tmdb"], "trackers": s.trackerNames()}, nil
}

func (s *Service) showWatchlist(r *http.Request) (any, error) {
	ctx := r.Context()
	day, err := dateParameter(r.URL.Query(), "today")
	if err != nil {
		return nil, err
	}
	if day == "" {
		day = today()
	}
	rows, err := s.watchedShows(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]watchedShow, 0, len(rows))
	if len(rows) != 0 {
		data, err := s.readCatalog(ctx, "show")
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			if show := s.watchShow(data, row, day); show != nil {
				result = append(result, *show)
			}
		}
	}
	return map[string]any{"shows": result, "tvdb": s.providers()["tvdb"], "trackers": s.trackerNames()}, nil
}

func (s *Service) trackerNames() []string {
	names := slices.Clone(s.opts.TrackerNames)
	if names == nil {
		names = []string{}
	}
	return names
}

func (s *Service) addWatchedMovie(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	ctx := r.Context()
	id, err := readWatchID(r, "movie")
	if err != nil {
		return nil, err
	}
	data, err := s.catalog(ctx, "movie")
	if err != nil {
		return nil, err
	}
	var row movieWatchlistRow
	var encoded string
	err = s.db.QueryRowContext(ctx, "SELECT release,added_at FROM movie_watchlist WHERE tmdb_id=?", id).Scan(&encoded, &row.AddedAt)
	if err == nil {
		if err := json.Unmarshal([]byte(encoded), &row.MovieRelease); err != nil {
			return nil, err
		}
	} else if errors.Is(err, sql.ErrNoRows) {
		var release discovery.MovieRelease
		if s.canUseProvider("movie") {
			release, err = s.opts.Providers.MovieRelease(ctx, id)
			if err != nil || release.Metadata.ID != id {
				return nil, providerFailure("movie")
			}
		} else {
			group := data.groups[mediaKey("movie", id)]
			if group == nil || group.match.Metadata == nil {
				return nil, unavailable()
			}
			item := group.match.Metadata
			release.Metadata = discovery.MovieMetadata{
				ID: id, Title: item.Title, Year: item.Year, Slug: item.Slug, Aliases: item.Aliases, PosterURL: item.PosterURL, IMDbID: item.IMDBID,
			}
		}
		row, err = s.saveWatchedMovie(ctx, release)
		if err != nil {
			return nil, err
		}
	} else {
		return nil, err
	}
	return map[string]any{"movie": watchMovie(data, row)}, nil
}

func (s *Service) saveWatchedMovie(ctx context.Context, release discovery.MovieRelease) (movieWatchlistRow, error) {
	var result movieWatchlistRow
	if !s.opts.Writable {
		return result, unavailable()
	}
	if release.Metadata.ID < 1 || release.Metadata.Title == "" {
		return result, bad("Select a valid TMDB movie.")
	}
	if release.Metadata.Aliases == nil {
		release.Metadata.Aliases = []string{}
	}
	encoded, err := json.Marshal(release)
	if err != nil {
		return result, err
	}
	now := time.Now().UTC()
	err = s.db.QueryRowContext(ctx, `
		INSERT INTO movie_watchlist(tmdb_id,release,added_at,refreshed_at) VALUES(?,?,?,?)
		ON CONFLICT(tmdb_id) DO UPDATE SET release=excluded.release,refreshed_at=excluded.refreshed_at RETURNING added_at
	`, release.Metadata.ID, string(encoded), now.Format(time.RFC3339Nano), now.UnixMilli()).Scan(&result.AddedAt)
	result.MovieRelease = release
	return result, err
}

func (s *Service) saveWatchedShow(ctx context.Context, id int64) (showWatchlistRow, error) {
	row := showWatchlistRow{ID: id}
	if !s.opts.Writable {
		return row, unavailable()
	}
	err := s.db.QueryRowContext(ctx, `
		INSERT INTO show_watchlist(tvdb_id,added_at) VALUES(?,?)
		ON CONFLICT(tvdb_id) DO UPDATE SET added_at=show_watchlist.added_at RETURNING added_at
	`, id, time.Now().UTC().Format(time.RFC3339Nano)).Scan(&row.AddedAt)
	return row, err
}

func (s *Service) addWatchedShow(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	ctx := r.Context()
	id, err := readWatchID(r, "show")
	if err != nil {
		return nil, err
	}
	if _, err := s.ensureShow(ctx, id); err != nil {
		return nil, err
	}
	data, err := s.catalog(ctx, "show")
	if err != nil {
		return nil, err
	}
	row, err := s.saveWatchedShow(ctx, id)
	if err != nil {
		return nil, err
	}
	return map[string]any{"show": s.watchShow(data, row, today())}, nil
}

func (s *Service) removeWatched(kind string) operation {
	return func(r *http.Request) (any, error) {
		if !s.opts.Writable {
			return nil, unavailable()
		}
		id, err := readWatchID(r, kind)
		if err != nil {
			return nil, err
		}
		query := "DELETE FROM movie_watchlist WHERE tmdb_id=?"
		if kind == "show" {
			query = "DELETE FROM show_watchlist WHERE tvdb_id=?"
		}
		result, err := s.db.ExecContext(r.Context(), query, id)
		if err != nil {
			return nil, err
		}
		count, err := result.RowsAffected()
		return map[string]any{"removed": count > 0}, err
	}
}

func (s *Service) DiscoverMovieMembership(ctx context.Context, ids []int64) (map[int64]discovery.Membership, error) {
	result := make(map[int64]discovery.Membership, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	data, err := s.readCatalog(ctx, "movie")
	if err != nil {
		return nil, err
	}
	watched, err := s.watchedMovies(ctx)
	if err != nil {
		return nil, err
	}
	watching := make(map[int64]bool, len(watched))
	for _, row := range watched {
		watching[row.Metadata.ID] = true
	}
	for _, id := range ids {
		key := mediaKey("movie", id)
		item := discovery.Membership{Watchlisted: watching[id]}
		if group := data.groups[key]; group != nil && len(group.files) > 0 {
			item.LibraryKey = &key
		}
		result[id] = item
	}
	return result, nil
}

func (s *Service) DiscoverShows(ctx context.Context) ([]discovery.KnownShow, error) {
	data, err := s.readCatalog(ctx, "show")
	if err != nil {
		return nil, err
	}
	watched, err := s.watchedShows(ctx)
	if err != nil {
		return nil, err
	}
	watching := make(map[int64]bool, len(watched))
	for _, row := range watched {
		watching[row.ID] = true
	}
	result := make([]discovery.KnownShow, 0, len(data.groups))
	for key, group := range data.groups {
		if meta := group.match.Metadata; meta != nil {
			item := discovery.KnownShow{TVDBID: meta.ID, TMDBID: meta.TMDBID, Watchlisted: watching[meta.ID]}
			if len(group.files) > 0 {
				item.LibraryKey = &key
			}
			result = append(result, item)
		}
	}
	return result, nil
}

func (s *Service) AddDiscoverMovie(ctx context.Context, release discovery.MovieRelease) (discovery.Membership, error) {
	data, err := s.catalog(ctx, "movie")
	if err != nil {
		return discovery.Membership{}, err
	}
	if _, err := s.saveWatchedMovie(ctx, release); err != nil {
		return discovery.Membership{}, err
	}
	result := discovery.Membership{Watchlisted: true}
	key := mediaKey("movie", release.Metadata.ID)
	if group := data.groups[key]; group != nil && len(group.files) > 0 {
		result.LibraryKey = &key
	}
	return result, nil
}

func (s *Service) DiscoverShowWatchlistAvailable() bool {
	return s.opts.Writable && s.canUseProvider("show")
}

func (s *Service) AddDiscoverShow(ctx context.Context, tvdbID, tmdbID int64) (discovery.Membership, error) {
	detail, err := s.ensureShow(ctx, tvdbID)
	if err != nil {
		return discovery.Membership{}, err
	}
	key := mediaKey("show", tvdbID)
	if tmdbID > 0 && detail.Title.Metadata != nil && detail.Title.Metadata.TMDBID == 0 {
		exit, err := s.metadataOps.acquire(key)
		if err != nil {
			return discovery.Membership{}, err
		}
		defer exit()
		if _, err := s.db.ExecContext(ctx, `
			UPDATE media_identities
			SET identity_json=json_set(identity_json, '$.metadata.tmdbId', ?)
			WHERE identity_key=? AND coalesce(json_extract(identity_json,'$.metadata.tmdbId'),0)=0
		`, tmdbID, key); err != nil {
			return discovery.Membership{}, err
		}
	}
	if _, err := s.saveWatchedShow(ctx, tvdbID); err != nil {
		return discovery.Membership{}, err
	}
	result := discovery.Membership{Watchlisted: true}
	if len(detail.Files) > 0 {
		result.LibraryKey = &key
	}
	return result, nil
}
