package library

import (
	"context"
	"database/sql"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/jlm-n/qwb/internal/discovery"
)

func TestWatchlistReflectsCommittedCatalogChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	ctx := context.Background()
	if _, err := service.saveWatchedMovie(ctx, discovery.MovieRelease{
		Metadata: discovery.MovieMetadata{ID: 22, Title: "Local Film"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.saveWatchedShow(ctx, 15); err != nil {
		t.Fatal(err)
	}

	handler := service.Handler()
	var movies struct{ Movies []watchedMovie }
	var shows struct{ Shows []watchedShow }
	callLibrary(t, handler, http.MethodGet, "/media/watchlist", "", http.StatusOK, &movies)
	callLibrary(t, handler, http.MethodGet, "/media/watchlist/shows?today=2025-01-02", "", http.StatusOK, &shows)
	if len(movies.Movies) != 1 || movies.Movies[0].LocalStatus != "present" || len(shows.Shows) != 1 ||
		shows.Shows[0].NextEpisode == nil || shows.Shows[0].NextEpisode.ID != 13 {
		t.Fatalf("Unexpected initial watchlists: %#v / %#v", movies, shows)
	}
	shows.Shows = nil
	callLibrary(t, handler, http.MethodGet, "/media/watchlist/shows?today=2024-01-02", "", http.StatusOK, &shows)
	if len(shows.Shows) != 1 || shows.Shows[0].NextEpisode == nil || shows.Shows[0].NextEpisode.ID != 12 {
		t.Fatalf("Watchlist ignored the requested date: %#v", shows)
	}

	// A second SQLite connection simulates atomic publication of inventory
	// and updated provider metadata after both catalogue caches were warmed.
	writer, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	if _, err := writer.Exec(`
		BEGIN;
		UPDATE files SET size=0 WHERE root='movies';
		UPDATE media_identities SET preferred_folder='Moved Show',
			identity_json=json_set(identity_json, '$.episodes[2].airDate', '2025-01-01')
			WHERE identity_key='tvdb_15';
		COMMIT;
	`); err != nil {
		t.Fatal(err)
	}

	movies.Movies, shows.Shows = nil, nil
	callLibrary(t, handler, http.MethodGet, "/media/watchlist", "", http.StatusOK, &movies)
	callLibrary(t, handler, http.MethodGet, "/media/watchlist/shows?today=2025-01-02", "", http.StatusOK, &shows)
	if len(movies.Movies) != 1 || movies.Movies[0].LocalStatus != "partial" || len(shows.Shows) != 1 ||
		shows.Shows[0].PreferredFolder == nil || *shows.Shows[0].PreferredFolder != "Moved Show" ||
		shows.Shows[0].NextEpisode != nil {
		t.Fatalf("Watchlists used a stale catalogue after the commit: %#v / %#v", movies, shows)
	}
}

func TestEmptyWatchlistsDoNotReadUnrelatedCatalog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	if _, err := service.db.Exec(`UPDATE media_matches SET match_json='bad fixture'`); err != nil {
		t.Fatal(err)
	}
	handler := service.Handler()
	var movies struct{ Movies []watchedMovie }
	var shows struct{ Shows []watchedShow }
	callLibrary(t, handler, http.MethodGet, "/media/watchlist", "", http.StatusOK, &movies)
	callLibrary(t, handler, http.MethodGet, "/media/watchlist/shows", "", http.StatusOK, &shows)
	if movies.Movies == nil || len(movies.Movies) != 0 || shows.Shows == nil || len(shows.Shows) != 0 {
		t.Fatalf("Expected both watchlists to return empty arrays: %#v / %#v", movies, shows)
	}
}
