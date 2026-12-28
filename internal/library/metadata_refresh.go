package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/discovery"
)

type metadataProgress struct {
	Processed int `json:"processed"`
	Total     int `json:"total"`
	Failed    int `json:"failed"`
}

type metadataScheduler struct {
	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	mu        sync.Mutex
	saveMu    sync.Mutex
	startOnce sync.Once
	closed    bool
	jobs      map[string]metadataProgress
}

func (s *Service) initializeMetadataScheduler() {
	if !s.opts.Writable || (!s.canUseProvider("movie") && !s.canUseProvider("show")) {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.metadataJobs = &metadataScheduler{ctx: ctx, cancel: cancel, jobs: make(map[string]metadataProgress)}
}

func (s *Service) StartMetadataRefresh() {
	jobs := s.metadataJobs
	if jobs == nil {
		return
	}
	jobs.startOnce.Do(func() {
		jobs.mu.Lock()
		defer jobs.mu.Unlock()
		if jobs.closed {
			return
		}
		for provider, interval := range map[string]time.Duration{
			"tmdb": s.providerRefreshInterval("tmdb"),
			"tvdb": s.providerRefreshInterval("tvdb"),
		} {
			if interval <= 0 || !s.canUseProvider(providerKind(provider)) {
				continue
			}
			jobs.wg.Add(1)
			go func() {
				defer jobs.wg.Done()
				ticker := time.NewTicker(interval)
				defer ticker.Stop()
				for {
					select {
					case <-jobs.ctx.Done():
						return
					case <-ticker.C:
						s.beginMetadataRefresh(provider, false)
					}
				}
			}()
		}
	})
}

func (s *Service) closeMetadataRefresh() {
	jobs := s.metadataJobs
	if jobs == nil {
		return
	}
	jobs.mu.Lock()
	jobs.closed = true
	jobs.cancel()
	jobs.mu.Unlock()
	jobs.wg.Wait()
}

func providerKind(provider string) string {
	if provider == "tmdb" {
		return "movie"
	}
	return "show"
}

func (s *Service) providerRefreshInterval(provider string) time.Duration {
	if provider == "tmdb" {
		return s.opts.TMDBRefreshInterval
	}
	return s.opts.TVDBRefreshInterval
}

func (s *Service) providerRefreshAge(provider string) time.Duration {
	if interval := s.providerRefreshInterval(provider); interval > 0 {
		return interval
	}
	return metadataTTL
}

func (s *Service) providerWarningAge(provider string) time.Duration {
	return refreshWarningAge(s.providerRefreshInterval(provider))
}

func (s *Service) beginMetadataRefresh(provider string, force bool) {
	jobs := s.metadataJobs
	if jobs == nil || !s.canUseProvider(providerKind(provider)) {
		return
	}
	jobs.mu.Lock()
	defer jobs.mu.Unlock()
	if _, active := jobs.jobs[provider]; active || jobs.closed {
		return
	}
	jobs.jobs[provider] = metadataProgress{}
	jobs.wg.Add(1)
	go func() {
		defer jobs.wg.Done()
		defer func() {
			jobs.mu.Lock()
			delete(jobs.jobs, provider)
			jobs.mu.Unlock()
		}()
		s.runMetadataRefresh(jobs.ctx, provider, force)
	}()
}

func (s *Service) metadataProgress(provider string) *metadataProgress {
	jobs := s.metadataJobs
	if jobs == nil {
		return nil
	}
	jobs.mu.Lock()
	defer jobs.mu.Unlock()
	if provider == "" {
		if len(jobs.jobs) == 0 {
			return nil
		}
		var combined metadataProgress
		for _, job := range jobs.jobs {
			combined.Processed += job.Processed
			combined.Total += job.Total
			combined.Failed += job.Failed
		}
		return &combined
	}
	result, exists := jobs.jobs[provider]
	if !exists {
		return nil
	}
	return &result
}

func (s *Service) recordMetadataProgress(provider string, status metadataProgress) {
	jobs := s.metadataJobs
	jobs.mu.Lock()
	jobs.jobs[provider] = status
	jobs.mu.Unlock()
}

func (s *Service) runMetadataRefresh(ctx context.Context, provider string, force bool) {
	kind := providerKind(provider)
	data, err := s.catalog(ctx, kind, false)
	if err != nil {
		s.finishMetadataRefresh(ctx, provider, false, "Could not read the indexed media titles.")
		return
	}
	var movies []movieWatchlistRow
	if provider == "tmdb" {
		movies, err = s.watchedMovies(ctx)
		if err != nil {
			s.finishMetadataRefresh(ctx, provider, false, "Could not read the movie watchlist.")
			return
		}
	}
	now := time.Now()
	age := s.providerRefreshAge(provider)
	keys := make([]string, 0, len(data.groups))
	for key, group := range data.groups {
		if force || group.match.CheckedAt == 0 || now.Sub(time.UnixMilli(group.match.CheckedAt)) >= age {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	progress := metadataProgress{Total: len(keys) + len(movies)}
	s.recordMetadataProgress(provider, progress)
	slog.Info("Refreshing library metadata", "provider", provider, "titles", len(keys), "watchlist", len(movies))
	streak := 0
	renderError := ""
	account := func(err error) {
		progress.Processed++
		if err == nil {
			streak = 0
		} else {
			progress.Failed++
			streak++
			renderError = fmt.Sprintf("Could not refresh %d item(s) from %s.", progress.Failed, strings.ToUpper(provider))
		}
		s.recordMetadataProgress(provider, progress)
	}
	for _, key := range keys {
		if ctx.Err() != nil || streak >= 3 {
			break
		}
		group := data.groups[key]
		exit, err := s.metadataOps.acquire(key)
		if err == nil {
			if group.match.Metadata == nil {
				_, err = s.updateAutomaticMatch(ctx, key, group)
			} else {
				err = s.updateLockedMetadata(ctx, group, nil, false)
			}
			exit()
		}
		account(err)
	}
	for _, row := range movies {
		if ctx.Err() != nil || streak >= 3 {
			break
		}
		next, err := s.opts.Providers.MovieRelease(ctx, row.Metadata.ID)
		if err == nil {
			if next.Metadata.ID != row.Metadata.ID {
				err = providerFailure("movie")
			} else {
				err = s.updateWatchedMovie(ctx, row, next)
			}
		}
		account(err)
	}
	s.finishMetadataRefresh(ctx, provider, progress.Processed == progress.Total && progress.Failed == 0, renderError)
}

func (s *Service) updateWatchedMovie(ctx context.Context, before movieWatchlistRow, release discovery.MovieRelease) error {
	encoded, err := json.Marshal(release)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, "UPDATE movie_watchlist SET release=?,refreshed_at=? WHERE tmdb_id=? AND added_at=? AND refreshed_at=?", string(encoded), time.Now().UnixMilli(), before.Metadata.ID, before.AddedAt, before.RefreshedAt)
	return err
}

func (s *Service) finishMetadataRefresh(ctx context.Context, provider string, checked bool, message string) {
	if ctx.Err() != nil {
		return
	}
	if err := s.persistMetadataRefresh(ctx, provider, checked, message); err != nil {
		slog.Error("Could not save library metadata refresh", "provider", provider, "error", err)
	}
	if message != "" {
		slog.Warn(message, "provider", provider)
	}
}

func (s *Service) persistMetadataRefresh(ctx context.Context, provider string, checked bool, message string) error {
	s.metadataJobs.saveMu.Lock()
	defer s.metadataJobs.saveMu.Unlock()
	tx, rollback, err := s.beginWrite(ctx)
	if err != nil {
		return err
	}
	defer rollback()
	var encoded string
	var snapshot metadataRefresh
	err = tx.QueryRowContext(ctx, "SELECT status_json FROM media_metadata_refresh WHERE id=1").Scan(&encoded)
	if err == nil {
		if err = json.Unmarshal([]byte(encoded), &snapshot); err != nil {
			return err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if snapshot.Errors == nil {
		snapshot.Errors = make(map[string]string)
	}
	if snapshot.ProviderRefreshedAt == nil {
		snapshot.ProviderRefreshedAt = map[string]*int64{"tmdb": snapshot.LastRefreshedAt, "tvdb": snapshot.LastRefreshedAt}
	}
	if message == "" {
		delete(snapshot.Errors, provider)
	} else {
		snapshot.Errors[provider] = message
	}
	if checked {
		now := time.Now().UnixMilli()
		snapshot.ProviderRefreshedAt[provider], snapshot.LastRefreshedAt = &now, &now
	}
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO media_metadata_refresh(id,status_json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET status_json=excluded.status_json", string(raw)); err != nil {
		return err
	}
	return commitWrite(ctx, tx)
}

func (s *Service) registerMetadataRefresh(mux *http.ServeMux) {
	mux.HandleFunc("POST "+prefix+"/media/refresh", s.startMetadataEndpoint("", true))
	mux.HandleFunc("POST "+prefix+"/refresh/metadata", s.startMetadataEndpoint("", false))
	mux.HandleFunc("POST "+prefix+"/refresh/metadata/tmdb", s.startMetadataEndpoint("tmdb", false))
	mux.HandleFunc("POST "+prefix+"/refresh/metadata/tvdb", s.startMetadataEndpoint("tvdb", false))
}

func (s *Service) startMetadataEndpoint(provider string, mediaState bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.metadataJobs == nil || (provider != "" && !s.canUseProvider(providerKind(provider))) {
			endpoint(func(*http.Request) (any, error) { return nil, unavailable() })(w, r)
			return
		}
		if provider == "" {
			s.beginMetadataRefresh("tmdb", true)
			s.beginMetadataRefresh("tvdb", true)
		} else {
			s.beginMetadataRefresh(provider, true)
		}
		var result any
		var err error
		if mediaState {
			result, err = s.mediaState(r.Context())
		} else {
			result, err = s.status(r.Context())
		}
		if err != nil {
			endpoint(func(*http.Request) (any, error) { return nil, err })(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(result)
	}
}
