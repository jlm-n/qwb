package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jlm-n/qwb/internal/auth"
	"github.com/jlm-n/qwb/internal/config"
	"github.com/jlm-n/qwb/internal/mcpqwb"
	"github.com/jlm-n/qwb/internal/web"
)

type fixtureSessions struct{}

func (fixtureSessions) Handler() http.Handler { return http.NotFoundHandler() }
func (fixtureSessions) Session(r *http.Request) (auth.User, bool) {
	cookie, err := r.Cookie("integration")
	return auth.User{Role: "admin"}, err == nil && cookie.Value == "fixture"
}

func copyFixture(t *testing.T, folder, name string) string {
	t.Helper()
	source, err := os.Open(filepath.Join(folder, name))
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	target := filepath.Join(t.TempDir(), name)
	file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.Copy(file, source)
	closeError := file.Close()
	if err != nil || closeError != nil {
		t.Fatalf("copy fixture: %v %v", err, closeError)
	}
	return target
}

func TestPatreonOnlyUsesTheSharedDownloadQueue(t *testing.T) {
	root := t.TempDir()
	services, err := openNative(t.Context(), config.Config{
		PatreonEnabled: true, PatreonDatabase: filepath.Join(root, "patreon.sqlite"),
		PatreonYTDLPPath: filepath.Join(root, "disabled-yt-dlp"), YouTubeDatabase: filepath.Join(root, "youtube.sqlite"),
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	defer services.close()
	if services.options.Patreon == nil || services.options.Downloads == nil || services.options.YouTube != nil {
		t.Fatal("Patreon-only startup did not expose the expected APIs")
	}
	status := httptest.NewRecorder()
	services.options.Patreon.ServeHTTP(status, httptest.NewRequest(http.MethodGet, "/api/patreon/v1/status", nil))
	var capability map[string]bool
	if err := json.Unmarshal(status.Body.Bytes(), &capability); err != nil || status.Code != http.StatusOK ||
		!capability["available"] || capability["downloadAvailable"] {
		t.Fatalf("unexpected Patreon status with no cookie or executable: %d %v %v", status.Code, capability, err)
	}
	queue := httptest.NewRecorder()
	services.options.Downloads.ServeHTTP(queue, httptest.NewRequest(http.MethodGet, "/api/downloads/v1/queue", nil))
	if queue.Code != http.StatusOK || !strings.Contains(queue.Body.String(), `"jobs":[]`) {
		t.Fatalf("Patreon-only startup could not read the shared queue: %d %s", queue.Code, queue.Body.String())
	}
}

// The opt-in fixture directory must contain closed SQLite backups, without
// pending WAL transactions. Its contents are only ever opened in read mode.
func TestNativeServicesOnInventoryCopy(t *testing.T) {
	folder := os.Getenv("QWB_TEST_BACKUP_DIR")
	if folder == "" {
		t.Skip("set QWB_TEST_BACKUP_DIR to run tests on existing SQLite backups")
	}
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer qwb-fixture" {
			t.Error("qBittorrent request without fixture token")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v2/sync/maindata":
			if r.URL.Query().Get("rid") == "0" {
				_, _ = io.WriteString(w, `{"rid":1,"full_update":true,"torrents":{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":{"name":"QWB integration fixture","state":"stalledUP","progress":1}},"server_state":{"alltime_dl":1000,"alltime_ul":2000,"dl_info_speed":2,"up_info_speed":5}}`)
				return
			}
			_, _ = io.WriteString(w, `{"rid":1}`)
		case "/api/v2/torrents/info":
			_, _ = io.WriteString(w, `[{"hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"QWB integration fixture","state":"stalledUP","progress":1}]`)
		default:
			t.Errorf("unexpected qBittorrent request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer source.Close()
	backup := copyFixture(t, folder, "inventory.sqlite")
	history := copyFixture(t, folder, "monitoring.sqlite")
	cfg := config.Config{
		LibraryEnabled: true, LibraryDatabase: backup, MonitoringDatabase: history, MoviesDir: "/qwb-fixture/movies",
		TVShowsDir: "/qwb-fixture/tvshows", MoviesTorrentPath: "/movies", TVShowsTorrentPath: "/tvshows",
		QBittorrentURL: source.URL, QBittorrentToken: "qwb-fixture", PollInterval: time.Second, IdlePollInterval: time.Minute,
	}
	var youtubeBaseline [4]int64
	if _, err := os.Stat(filepath.Join(folder, "youtube.sqlite")); err == nil {
		cfg.YouTubeEnabled = true
		cfg.YouTubeDatabase = copyFixture(t, folder, "youtube.sqlite")
		cfg.YouTubeYTDLPPath = filepath.Join(t.TempDir(), "disabled-yt-dlp")
		youtubeBaseline = databaseSignatures(t, cfg.YouTubeDatabase, [4]string{"sources", "source_videos", "source_files", "jobs"})
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	baseline := inventorySignatures(t, backup)
	services, err := openNative(context.Background(), cfg, true)
	if err != nil {
		t.Fatal(err)
	}
	defer services.close()
	options := services.options
	options.Origin, _ = url.Parse("http://localhost:15173")
	options.Auth = fixtureSessions{}
	options.MCPEnabled = true
	server, err := mcpqwb.Server(mcpqwb.API{Library: options.Library, Torrents: options.Torrents}, "test")
	if err != nil {
		t.Fatal(err)
	}
	options.MCP = mcpqwb.HTTP(server, "qwb-mcp-fixture", options.Origin.String())
	handler, err := web.Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, options)
	if err != nil {
		t.Fatal(err)
	}
	get := func(path string) map[string]json.RawMessage {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, options.Origin.String()+path, nil)
		r.AddCookie(&http.Cookie{Name: "integration", Value: "fixture"})
		handler.ServeHTTP(w, r)
		var data map[string]json.RawMessage
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatalf("%s: expected JSON success, got HTTP %d", path, w.Code)
		}
		return data
	}
	for route, field := range map[string]string{
		"/api/library/v1/status":                               "roots",
		"/api/library/v1/files?limit=1":                        "files",
		"/api/library/v1/folders?limit=1":                      "folders",
		"/api/library/v1/media/titles?kind=show":               "titles",
		"/api/library/v1/media/titles?kind=movie":              "titles",
		"/api/library/v1/media/calendar?from=2025-01-01":       "episodes",
		"/api/library/v1/media/watchlist":                      "movies",
		"/api/discover/v1?feed=trending&kind=movie&period=day": "status",
		"/api/search/v1?q=QWB%20integration%20fixture":         "groups",
		"/api/v2/sync/maindata?rid=0":                          "torrents",
	} {
		if get(route)[field] == nil {
			t.Errorf("%s missing %s", route, field)
		}
	}
	if filename := os.Getenv("QWB_TEST_LEGACY_OUTPUT"); filename != "" {
		compareLegacyReads(t, get, filename)
	}
	if cfg.YouTubeEnabled {
		var sources []json.RawMessage
		if err := json.Unmarshal(get("/api/youtube/v1/sources")["sources"], &sources); err != nil {
			t.Fatal(err)
		}
		if int64(len(sources)) != youtubeBaseline[0] {
			t.Fatalf("got %d YouTube sources, want %d", len(sources), youtubeBaseline[0])
		}
		status := get("/api/youtube/v1/status")
		for _, key := range []string{"verificationAvailable", "downloadAvailable", "automaticDownloadAvailable"} {
			if string(status[key]) != "false" {
				t.Errorf("unexpected YouTube capability %s: %s", key, status[key])
			}
		}
		if current := databaseSignatures(t, cfg.YouTubeDatabase, [4]string{"sources", "source_videos", "source_files", "jobs"}); current != youtubeBaseline {
			t.Fatalf("YouTube inventory changed: %v vs %v", current, youtubeBaseline)
		}
	}
	for _, granularity := range []string{"minute", "hour", "day"} {
		response := get("/api/monitoring/v1?period=" + granularity)
		if string(response["connection"]) == "null" || response["current"] == nil {
			t.Errorf("missing monitoring data for %s", granularity)
		}
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", options.Origin.String()+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"qwb_list_media_titles","arguments":{"kind":"show","limit":1}}}`))
	r.RemoteAddr = "127.0.0.1:45721"
	r.Header.Set("Authorization", "Bearer qwb-mcp-fixture")
	r.Header.Set("Accept", "application/json, text/event-stream")
	r.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "structuredContent") || strings.Contains(w.Body.String(), `"isError":true`) {
		t.Fatalf("native MCP call failed with HTTP %d", w.Code)
	}
	if current := inventorySignatures(t, backup); current != baseline {
		t.Fatalf("inventory changed: %v vs %v", current, baseline)
	}
}

func inventorySignatures(t *testing.T, filename string) [4]int64 {
	t.Helper()
	return databaseSignatures(t, filename, [4]string{"inventory_generations", "inventory_files", "media_matches", "media_identities"})
}

func databaseSignatures(t *testing.T, filename string, tables [4]string) [4]int64 {
	t.Helper()
	u := url.URL{Scheme: "file", Path: filename, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var result [4]int64
	for i, table := range tables {
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&result[i]); err != nil {
			t.Fatal(err)
		}
	}
	return result
}

func compareLegacyReads(t *testing.T, get func(string) map[string]json.RawMessage, filename string) {
	t.Helper()
	raw, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	var legacy map[string]map[string]json.RawMessage
	if err := json.Unmarshal(raw, &legacy); err != nil {
		t.Fatal(err)
	}
	for name, contract := range map[string]struct{ path, key, identity string }{
		"files":     {"/api/library/v1/files?limit=1", "files", "path"},
		"folders":   {"/api/library/v1/folders?limit=1", "folders", "path"},
		"movies":    {"/api/library/v1/media/titles?kind=movie&today=2026-12-26", "titles", "key"},
		"shows":     {"/api/library/v1/media/titles?kind=show&today=2026-12-26", "titles", "key"},
		"calendar":  {"/api/library/v1/media/calendar?from=2026-12-01&to=2026-12-31", "episodes", "id"},
		"watchlist": {"/api/library/v1/media/watchlist", "movies", "metadata.id"},
	} {
		got := get(contract.path)
		idSet := func(source json.RawMessage) map[string]bool {
			var records []map[string]json.RawMessage
			if err := json.Unmarshal(source, &records); err != nil {
				t.Fatalf("invalid %s data: %v", name, err)
			}
			result := make(map[string]bool, len(records))
			for _, record := range records {
				value := record[contract.identity]
				if contract.identity == "metadata.id" {
					var metadata map[string]json.RawMessage
					if json.Unmarshal(record["metadata"], &metadata) == nil {
						value = metadata["id"]
					}
				}
				key := string(value)
				if key == "" {
					t.Fatalf("%s record is missing %s", name, contract.identity)
				}
				result[key] = true
			}
			return result
		}
		nativeKeys := idSet(got[contract.key])
		legacyKeys := idSet(legacy[name][contract.key])
		missing, extra := 0, 0
		for key := range legacyKeys {
			if !nativeKeys[key] {
				missing++
			}
		}
		for key := range nativeKeys {
			if !legacyKeys[key] {
				extra++
			}
		}
		t.Logf("%s: Go %d, Node %d, missing %d, extra %d, table totals %s / %s", name,
			len(nativeKeys), len(legacyKeys), missing, extra, got["total"], legacy[name]["total"])
		if missing != 0 || extra != 0 || string(got["total"]) != string(legacy[name]["total"]) {
			t.Errorf("%s differs from the saved Node response", name)
		}
		if name == "movies" || name == "shows" {
			compareLegacyTitleFields(t, name, got[contract.key], legacy[name][contract.key])
		}
	}
}

func compareLegacyTitleFields(t *testing.T, name string, native, legacy json.RawMessage) {
	t.Helper()
	fields := []string{"fileCount", "totalFileSize", "matchStatus", "localStatus", "torrentStatus"}
	if name == "shows" {
		fields = append(fields, "episodeCount", "missingEpisodeCount", "nextAirDate", "showStatus")
	}
	read := func(body json.RawMessage) map[string]map[string]json.RawMessage {
		var rows []map[string]json.RawMessage
		if err := json.Unmarshal(body, &rows); err != nil {
			t.Fatal(err)
		}
		index := make(map[string]map[string]json.RawMessage, len(rows))
		for _, row := range rows {
			index[string(row["key"])] = row
		}
		return index
	}
	text := func(raw json.RawMessage) string {
		if len(raw) == 0 || string(raw) == "null" {
			return ""
		}
		return string(raw)
	}
	actual, expected := read(native), read(legacy)
	for _, field := range fields {
		var different int
		for key, row := range expected {
			if match, exists := actual[key]; exists && text(match[field]) != text(row[field]) {
				different++
			}
		}
		if different != 0 {
			t.Errorf("%s: %d rows differ from Node for %s", name, different, field)
		}
	}
}
