package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jlm-n/qwb/internal/discovery"
)

func seedLibrary(t *testing.T, path string) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`
		CREATE TABLE roots(id TEXT PRIMARY KEY,identity TEXT,last_scan_at TEXT,generation TEXT);
		CREATE TABLE inventory_files(root TEXT,generation TEXT,path TEXT,size INT,modified_at TEXT,identity TEXT,association TEXT,torrents TEXT,stale INT,incomplete INT);
		CREATE TABLE files(root TEXT,path TEXT,size INT,modified_at TEXT,identity TEXT,association TEXT,torrents TEXT);
		CREATE TABLE media_matches(entry_key TEXT PRIMARY KEY,match_json TEXT);
		CREATE TABLE media_identities(identity_key TEXT PRIMARY KEY,identity_json TEXT,preferred_folder TEXT);
		CREATE TABLE library_inventory_refresh(source TEXT,state TEXT);
		INSERT INTO roots VALUES('tvshows','stub','2025-01-02T00:00:00Z','rev2');
		INSERT INTO roots VALUES('movies','stub','2025-01-02T00:00:00Z',NULL);
		INSERT INTO inventory_files VALUES('tvshows','rev1','Old.Show/S01E01.mkv',20,'2025-01-01','stub','unassociated','[]',0,0);
		INSERT INTO inventory_files VALUES('tvshows','rev2','Local.Show.2023/Season 1/Local.Show.S01.E01.mkv',10,'2025-01-02','stub','linked','[{"hash":"stub","name":"Local.Show.S01","index":0,"progress":1,"priority":1,"tracker":"Tracker"}]',0,0);
		INSERT INTO inventory_files VALUES('tvshows','rev2','Local.Show.2023/Season 1/Local.Show.S01.E01.srt',5,'2025-01-02','stub','unassociated','[]',0,0);
		INSERT INTO files VALUES('tvshows','Obsolete.Show/S01E01.mkv',100,'2025-01-01','stub','unassociated','[]');
		INSERT INTO files VALUES('movies','Local.Film.2023/Special.Edition/film.mkv',40,'2025-01-02','stub','unassociated','[]');
		INSERT INTO library_inventory_refresh VALUES('torrents','{"lastRefreshedAt":"2025-01-02T00:00:00Z","inventory":{"complete":true}}');
	`)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct {
		key, stable, match string
	}{
		{observationKey("show", "", "Local Show", intPointer(2023)), "tvdb_15", `{"metadata":{"id":15,"title":"Local Show","year":2023,"aliases":["Example show"],"tmdbId":123,"posterUrl":"https://artwork.example/show.jpg"},"episodes":[{"id":11,"season":1,"number":1,"title":"The start","airDate":"2024-01-01"},{"id":12,"season":1,"number":2,"title":"The middle","airDate":"2024-02-01"},{"id":13,"season":1,"number":3,"title":"Coming later","airDate":"2025-02-01"},{"id":14,"season":0,"number":1,"title":"Special","airDate":"2025-03-01"}],"checkedAt":1735776000000}`},
		{observationKey("movie", "Local.Film.2023", "Local Film", intPointer(2023)), "tmdb_22", `{"metadata":{"id":22,"title":"Local Film","year":2023,"aliases":[]},"episodes":[],"checkedAt":1735776000000}`},
	} {
		if _, err := db.Exec("INSERT INTO media_matches VALUES(?,?)", entry.key, entry.match); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO media_identities VALUES(?,?,NULL)", entry.stable, entry.match); err != nil {
			t.Fatal(err)
		}
	}
}

func intPointer(value int) *int { return &value }

func callLibrary(t *testing.T, handler http.Handler, method, path, body string, status int, dest any) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(method, prefix+path, strings.NewReader(body)))
	if response.Code != status {
		t.Fatalf("%s %s: got %d instead of %d: %s", method, path, response.Code, status, response.Body)
	}
	if dest != nil {
		if err := json.Unmarshal(response.Body.Bytes(), dest); err != nil {
			t.Fatal(err)
		}
	}
}

func TestInventoryAndCatalogFromExistingGenerations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	var result struct {
		Folders []folder
		Total   int
	}
	callLibrary(t, handler, http.MethodGet, "/folders?limit=all", "", http.StatusOK, &result)
	if result.Total != 2 || result.Folders[0].Size != 40 || result.Folders[1].Size != 15 || result.Folders[1].Association != "mixed" {
		t.Fatalf("Unexpected folder aggregation: %#v", result)
	}
	var overview collectionOverview
	callLibrary(t, handler, http.MethodGet, "/media/overview", "", http.StatusOK, &overview)
	if overview.Shows != 1 || overview.Movies != 1 || overview.Folders != result.Total {
		t.Fatalf("Unexpected collection counts: %#v", overview)
	}
	var shows struct{ Titles []mediaTitle }
	callLibrary(t, handler, http.MethodGet, "/media/titles?kind=show&today=2025-01-02", "", http.StatusOK, &shows)
	if len(shows.Titles) != 1 {
		t.Fatalf("Expected one show, got %#v", shows)
	}
	show := shows.Titles[0]
	if show.Key != "tvdb_15" || show.FileCount != 1 || show.TorrentStatus != "complete" || show.MissingEpisodeCount == nil || *show.MissingEpisodeCount != 1 {
		t.Fatalf("Unexpected show synopsis: %#v", show)
	}
	var detail mediaDetail
	callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_15", "", http.StatusOK, &detail)
	if len(detail.Episodes) != 4 || detail.Episodes[0].LocalStatus != "present" || len(detail.Episodes[0].Torrents) != 1 {
		t.Fatalf("Unexpected episode assignment: %#v", detail.Episodes)
	}
	var calendar struct {
		Episodes []struct {
			mediaEpisode
			ShowPosterURL string `json:"showPosterUrl"`
		}
	}
	callLibrary(t, handler, http.MethodGet, "/media/calendar?from=2025-01-01&to=2025-12-31", "", http.StatusOK, &calendar)
	if len(calendar.Episodes) != 1 || calendar.Episodes[0].ID != 13 || calendar.Episodes[0].ShowPosterURL != "https://artwork.example/show.jpg" {
		t.Fatalf("Unexpected calendar: %#v", calendar)
	}
	entries, err := service.SearchEntries(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 6 {
		t.Fatalf("Expected 2 title entries and 4 episode entries, got %d", len(entries))
	}
	unassociated, err := service.UnassociatedTotals(context.Background())
	if err != nil || unassociated["bytes"] != int64(45) || unassociated["fileCount"] != int64(2) {
		t.Fatalf("Unexpected unassociated totals: %#v, %v", unassociated, err)
	}
}

func TestStoredPreferencesAndWatchlist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true, TVDB: true, TMDB: true, TVShowsRoot: "/shows"})
	if err != nil {
		t.Fatal(err)
	}
	handler := service.Handler()
	callLibrary(t, handler, http.MethodPut, "/media/titles/tvdb_15/preferred-folder", `{"folder":"New.Show"}`, http.StatusOK, nil)
	callLibrary(t, handler, http.MethodPut, "/media/titles/tvdb_15/tvdb-language", `{"language":"fra"}`, http.StatusOK, nil)
	callLibrary(t, handler, http.MethodPut, "/media/watchlist/shows/15", "", http.StatusOK, nil)
	title := discovery.MovieMetadata{ID: 125, Title: "A new movie"}
	membership, err := service.AddDiscoverMovie(context.Background(), discovery.MovieRelease{Metadata: title})
	if err != nil || !membership.Watchlisted || membership.LibraryKey != nil {
		t.Fatalf("Unexpected movie membership: %#v, %v", membership, err)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	service, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler = service.Handler()
	var pref struct{ Folder string }
	callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_15/preferred-folder", "", http.StatusOK, &pref)
	if pref.Folder != "New.Show" {
		t.Fatalf("Preferred folder was not stored: %#v", pref)
	}
	var shows struct{ Shows []watchedShow }
	callLibrary(t, handler, http.MethodGet, "/media/watchlist/shows", "", http.StatusOK, &shows)
	if len(shows.Shows) != 1 || shows.Shows[0].Key != "tvdb_15" {
		t.Fatalf("Expected stored show watchlist: %#v", shows)
	}
	var lang struct{ Language string }
	callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_15/tvdb-language", "", http.StatusOK, &lang)
	if lang.Language != "fra" {
		t.Fatalf("Expected stored language preference: %#v", lang)
	}
}

func TestReadOnlyInventoryCopy(t *testing.T) {
	path := os.Getenv("QWB_TEST_INVENTORY_COPY")
	if path == "" {
		t.Skip("set QWB_TEST_INVENTORY_COPY to a disposable database snapshot")
	}
	service, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	for _, path := range []string{"/status", "/files?limit=10", "/folders?limit=all", "/media/titles?kind=show", "/media/titles?kind=movie", "/media/calendar?from=2026-12-01&to=2027-01-01", "/media/watchlist", "/media/watchlist/shows"} {
		var result map[string]json.RawMessage
		callLibrary(t, handler, http.MethodGet, path, "", http.StatusOK, &result)
		for _, field := range []string{"files", "folders", "titles", "episodes", "movies", "shows"} {
			if data, ok := result[field]; ok {
				var items []json.RawMessage
				if err := json.Unmarshal(data, &items); err != nil {
					t.Fatal(err)
				}
				t.Logf("%s: %d %s", path, len(items), field)
			}
		}
	}
	entries, err := service.SearchEntries(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d search entries", len(entries))
}
