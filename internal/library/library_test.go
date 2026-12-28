package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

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
		{observationKey("show", "", "Local Show", intPointer(2023)), "tvdb_15", `{"metadata":{"id":15,"title":"Local Show","year":2023,"aliases":["Example show"],"tmdbId":123},"episodes":[{"id":11,"season":1,"number":1,"title":"The start","airDate":"2024-01-01"},{"id":12,"season":1,"number":2,"title":"The middle","airDate":"2024-02-01"},{"id":13,"season":1,"number":3,"title":"Coming later","airDate":"2025-02-01"},{"id":14,"season":0,"number":1,"title":"Special","airDate":"2025-03-01"}],"checkedAt":1735776000000}`},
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

func TestRefreshAgeWarningStartsAfterTwoIntervals(t *testing.T) {
	refreshedAt := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	interval := 15 * time.Minute
	deadline := refreshedAt.Add(30 * time.Minute)
	age := refreshWarningAge(interval)
	if refreshExpired(deadline.Add(-time.Nanosecond), refreshedAt, age) || refreshExpired(deadline, refreshedAt, age) {
		t.Fatal("data is still fresh at the two-interval deadline")
	}
	if !refreshExpired(deadline.Add(time.Nanosecond), refreshedAt, age) {
		t.Fatal("data is stale after the two-interval deadline")
	}
}

func TestRefreshWarningsFollowSourceIntervals(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	inventoryAt := now.Add(-2 * time.Hour).Format(time.RFC3339Nano)
	metadataAt := now.Add(-8 * time.Hour).UnixMilli()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := db.Exec(statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE roots SET last_scan_at=?", inventoryAt)
	exec("UPDATE library_inventory_refresh SET state=json_set(state,'$.lastRefreshedAt',?) WHERE source='torrents'", inventoryAt)
	exec("CREATE TABLE media_metadata_refresh(id INTEGER PRIMARY KEY, status_json TEXT)")
	exec(`INSERT INTO media_metadata_refresh VALUES(1, json_object('lastRefreshedAt', ?,
		'providerRefreshedAt', json_object('tmdb', ?, 'tvdb', ?)))`, metadataAt, metadataAt, metadataAt)
	exec(`UPDATE media_identities SET identity_json=json_set(identity_json, '$.checkedAt', ?, '$.metadata.showStatus', 'continuing')
		WHERE identity_key='tvdb_15'`, metadataAt)
	exec(`UPDATE media_matches SET match_json=json_set(match_json, '$.checkedAt', ?, '$.metadata.showStatus', 'continuing')
		WHERE json_extract(match_json, '$.metadata.id')=15`, metadataAt)
	exec("CREATE TABLE media_tv_show_headers(tvdb_id INTEGER PRIMARY KEY, header_json TEXT, checked_at INTEGER)")
	exec(`INSERT INTO media_tv_show_headers VALUES(15, '{"status":"continuing"}', ?)`, metadataAt)

	for _, test := range []struct {
		name        string
		options     Options
		wantStale   map[string]bool
		torrentWarn bool
		showWarn    bool
	}{
		{
			name: "independent intervals",
			options: Options{
				InventoryRefresh: InventoryRefreshOptions{Intervals: InventoryRefreshIntervals{
					Movies: 90 * time.Minute, TVShows: 45 * time.Minute, Torrents: 90 * time.Minute,
				}},
				TVDBRefreshInterval: 6 * time.Hour, TMDBRefreshInterval: 3 * time.Hour,
			},
			wantStale: map[string]bool{"movies": false, "tvshows": true, "filesystem": true, "torrents": false, "tvdb": false, "tmdb": true},
		},
		{
			name: "overdue torrents and TVDB",
			options: Options{
				InventoryRefresh:    InventoryRefreshOptions{Intervals: InventoryRefreshIntervals{Torrents: 45 * time.Minute}},
				TVDBRefreshInterval: 3 * time.Hour,
			},
			wantStale:   map[string]bool{"movies": false, "tvshows": false, "filesystem": false, "torrents": true, "tvdb": true, "tmdb": false},
			torrentWarn: true,
			showWarn:    true,
		},
		{
			name:      "manual-only refresh",
			wantStale: map[string]bool{"movies": false, "tvshows": false, "filesystem": false, "torrents": false, "tvdb": false, "tmdb": false},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			service, err := Open(path, test.options)
			if err != nil {
				t.Fatal(err)
			}
			defer service.Close()
			handler := service.Handler()
			var status struct{ Refreshes map[string]freshness }
			callLibrary(t, handler, http.MethodGet, "/status", "", http.StatusOK, &status)
			for source, stale := range test.wantStale {
				if got := status.Refreshes[source]; got.RefreshedAt == nil || got.Stale != stale {
					t.Errorf("%s: expected stale=%t with saved state, got %+v", source, stale, got)
				}
			}
			var detail mediaDetail
			callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_15", "", http.StatusOK, &detail)
			if detail.Title.TorrentStatus != "complete" || detail.Title.TorrentEvidenceStale != test.torrentWarn ||
				detail.Title.ShowStatus != "continuing" || detail.Title.ShowStatusStale != test.showWarn {
				t.Fatalf("Unexpected show warnings: %+v", detail.Title)
			}
			episode := slices.IndexFunc(detail.Episodes, func(episode mediaEpisode) bool { return episode.ID == 11 })
			if episode < 0 || detail.Episodes[episode].TorrentStatus != "complete" ||
				detail.Episodes[episode].TorrentEvidenceStale != test.torrentWarn {
				t.Fatalf("Unexpected episode warnings: %+v", detail.Episodes)
			}
			var list struct{ Titles []mediaTitle }
			callLibrary(t, handler, http.MethodGet, "/media/titles?kind=show", "", http.StatusOK, &list)
			if len(list.Titles) != 1 || list.Titles[0].ShowStatusStale != test.showWarn {
				t.Fatalf("Unexpected cached show status: %+v", list.Titles)
			}
		})
	}

	exec(`UPDATE library_inventory_refresh SET state=json_set(state,'$.error','qBittorrent timed out') WHERE source='torrents'`)
	service, err := Open(path, Options{InventoryRefresh: InventoryRefreshOptions{Intervals: InventoryRefreshIntervals{Torrents: 24 * time.Hour}}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	var status struct{ Refreshes map[string]freshness }
	callLibrary(t, service.Handler(), http.MethodGet, "/status", "", http.StatusOK, &status)
	if torrents := status.Refreshes["torrents"]; !torrents.Stale || torrents.Error == nil || torrents.RefreshedAt == nil {
		t.Fatalf("A refresh error must immediately warn while retaining the last success: %+v", torrents)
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
	var calendar struct{ Episodes []mediaEpisode }
	callLibrary(t, handler, http.MethodGet, "/media/calendar?from=2025-01-01&to=2025-12-31", "", http.StatusOK, &calendar)
	if len(calendar.Episodes) != 1 || calendar.Episodes[0].ID != 13 {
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
