// Package library serves the persisted QWB catalogue and file inventory.
package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jlm-n/qwb/internal/trackers"
	_ "modernc.org/sqlite"
)

const prefix = "/api/library/v1"

type Options struct {
	Relocation          ShowRelocationOptions
	Writable            bool
	TMDB                bool
	TVDB                bool
	CrossSeed           bool
	TrackerSearch       bool
	TVShowsRoot         string
	TrackerNames        []string
	MediaAnalysis       MediaAnalysisOptions
	InventoryRefresh    InventoryRefreshOptions
	TorrentMatchComment func(context.Context, string) (string, error)
	Deletion            DeletionOptions
	Providers           MetadataProviders
	TMDBRefreshInterval time.Duration
	TVDBRefreshInterval time.Duration
}

type Service struct {
	trackerEngine atomic.Pointer[trackers.Service]
	relocation    *showRelocation
	metadataOps   metadataOperations
	metadataJobs  *metadataScheduler
	searchIndex   searchEntriesCache
	readVersion   catalogVersionReader
	readCatalogs  map[string]*catalogReadCache
	db            *sql.DB
	opts          Options
	tables        map[string]bool
	files         string
	inventoryJobs *inventoryJobs
	deletion      deletionState
	analysis      *mediaAnalysis
}

// Open defaults to read-only SQLite access. It never inspects the mounted
// media directories or creates a new inventory generation.
func Open(path string, options ...Options) (*Service, error) {
	var opts Options
	if len(options) > 0 {
		opts = options[0]
	}
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("an inventory database path is required")
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	mode := "ro"
	if opts.Writable {
		mode = "rwc"
	}
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(absolute), RawQuery: "mode=" + mode + "&_pragma=busy_timeout%3D2500&_pragma=foreign_keys%3DON"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	service := &Service{
		db:          db,
		opts:        opts,
		searchIndex: searchEntriesCache{gate: make(chan struct{}, 1)},
		readCatalogs: map[string]*catalogReadCache{
			"movie": {gate: make(chan struct{}, 1)},
			"show":  {gate: make(chan struct{}, 1)},
		},
	}
	if err := service.initialize(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open library inventory: %w", err)
	}
	service.initializeMetadataScheduler()
	service.initializeShowRelocation()
	return service, nil
}

func (s *Service) initialize() error {
	if s.opts.Writable {
		if s.opts.MediaAnalysis.Movies.LocalPath != "" && s.opts.MediaAnalysis.TVShows.LocalPath != "" {
			if _, err := s.db.Exec("PRAGMA journal_mode=WAL"); err != nil {
				return err
			}
			if err := s.initializeInventoryRefresh(); err != nil {
				return err
			}
		}
		if err := s.initializeAnalysis(); err != nil {
			return err
		}
		if _, err := s.db.Exec(`
			CREATE TABLE IF NOT EXISTS movie_watchlist (
				tmdb_id INTEGER PRIMARY KEY, release TEXT NOT NULL, added_at TEXT NOT NULL, refreshed_at INTEGER NOT NULL
			);
			CREATE TABLE IF NOT EXISTS show_watchlist (tvdb_id INTEGER PRIMARY KEY, added_at TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS media_tvdb_languages (tvdb_id INTEGER PRIMARY KEY, language TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS media_metadata_refresh (id INTEGER PRIMARY KEY CHECK(id=1), status_json TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS media_matches (entry_key TEXT PRIMARY KEY, match_json TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS media_identities (identity_key TEXT PRIMARY KEY, identity_json TEXT NOT NULL, preferred_folder TEXT);
			CREATE TABLE IF NOT EXISTS media_removed_shows (entry_key TEXT PRIMARY KEY, show_key TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS media_tv_show_headers (tvdb_id INTEGER PRIMARY KEY, header_json TEXT NOT NULL, checked_at INTEGER NOT NULL);
		`); err != nil {
			return err
		}
	}
	rows, err := s.db.Query("SELECT name FROM sqlite_schema WHERE type = 'table'")
	if err != nil {
		return err
	}
	defer rows.Close()
	s.tables = make(map[string]bool)
	for rows.Next() {
		var table string
		if err := rows.Scan(&table); err != nil {
			return err
		}
		s.tables[table] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return s.buildFileQuery()
}

func (s *Service) Close() error {
	s.closeShowRelocation()
	s.closeMetadataRefresh()
	if s.inventoryJobs != nil {
		s.inventoryJobs.cancel()
		s.inventoryJobs.wg.Wait()
	}
	if s.analysis != nil {
		s.analysis.cancel()
		s.analysis.wg.Wait()
	}
	s.closeSearchIndex()
	s.closeCatalogVersion()
	return s.db.Close()
}

type apiError struct {
	code    int
	message string
}

func (e apiError) Error() string   { return e.message }
func (e apiError) HTTPStatus() int { return e.code }

func bad(message string) error    { return apiError{http.StatusBadRequest, message} }
func absent(message string) error { return apiError{http.StatusNotFound, message} }
func unavailable() error {
	return apiError{http.StatusNotImplemented, "This operation is not yet available in the native library."}
}

type operation func(*http.Request) (any, error)

func endpoint(fn operation) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		result, err := fn(r)
		if err != nil {
			var public apiError
			if !errors.As(err, &public) {
				public = apiError{http.StatusInternalServerError, "Could not load the media library."}
			}
			w.WriteHeader(public.code)
			result = map[string]string{"error": public.message}
		}
		_ = json.NewEncoder(w).Encode(result)
	}
}

func decodeBody(r *http.Request, target any) error {
	return decodeBodyWithLimit(r, target, 64<<10)
}

const maxBulkLibraryBody = 4 << 20

func decodeBodyWithLimit(r *http.Request, target any, limit int64) error {
	body := &io.LimitedReader{R: r.Body, N: limit + 1}
	decoder := json.NewDecoder(body)
	if err := decoder.Decode(target); err != nil {
		return bad("Enter a valid JSON request.")
	}
	if decoder.Decode(new(any)) != io.EOF || body.N == 0 {
		return bad("Enter a valid JSON request.")
	}
	return nil
}

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+prefix+"/status", endpoint(func(r *http.Request) (any, error) {
		return s.status(r.Context())
	}))
	mux.HandleFunc("GET "+prefix+"/files", endpoint(s.filePage))
	mux.HandleFunc("GET "+prefix+"/folders", endpoint(s.folderPage))
	mux.HandleFunc("GET "+prefix+"/folders/children", endpoint(s.folderChildren))
	s.registerMedia(mux)
	s.registerAnalysis(mux)
	s.registerInventoryRefresh(mux)
	s.registerDeletion(mux)
	mux.HandleFunc(prefix+"/", endpoint(func(*http.Request) (any, error) {
		return nil, unavailable()
	}))
	return mux
}

type reader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}
