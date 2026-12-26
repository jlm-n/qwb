package library

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

func TestNativeAddHistoryReadsLegacyWithoutStartingRecovery(t *testing.T) {
	const hash = "1111111111111111111111111111111111111111"
	const original = "2222222222222222222222222222222222222222"
	var reads, relocations atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v2/torrents/info":
			reads.Add(1)
			_, _ = fmt.Fprintf(w, `[{"hash":%q,"save_path":"/tvshows/Example","state":"stoppedDL","files":[{"name":"example.mkv"}]}]`, r.URL.Query().Get("hashes"))
		case "/api/v2/torrents/setLocation":
			relocations.Add(1)
			if r.FormValue("location") != "/tvshows/Example" || r.FormValue("hashes") != hash {
				t.Error("recovery attempted to move an unrelated torrent or path")
			}
		default:
			t.Errorf("unexpected qBittorrent request: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	database := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, database)
	client, err := qbittorrent.NewClient(upstream.URL, "qb-fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	openHistory := func() (*Service, *TrackerSearch) {
		t.Helper()
		library, err := Open(database, Options{Writable: true})
		if err != nil {
			t.Fatal(err)
		}
		search, err := library.NewTrackerSearch(trackers.Options{}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, nil)
		if err != nil {
			_ = library.Close()
			t.Fatal(err)
		}
		return library, search
	}
	library, search := openHistory()
	defer func() { _ = library.Close() }()
	legacy, native := opaqueTrackerID(), opaqueTrackerID()
	now := time.Now().UnixMilli()
	_, err = library.db.Exec("INSERT INTO torrent_add_requests VALUES (?,?,?,?)", legacy, original, "Legacy seed", fmt.Sprintf(`{
		"plan":{"hash":%q,"sourceHash":"source","savePath":"/tvshows/Example","files":["example.mkv"],"sourceOnlyDetails":{"keep":true}},
		"recheck":{"phase":"checking","startedAt":%d},"acknowledged":true,"createdAt":%d
	}`, original, now, now))
	if err != nil {
		t.Fatal(err)
	}
	adder := trackerAdder{search: search, client: client}
	job, err := adder.reserveJob(context.Background(), native, "alice", "Native release", "/tvshows/Example",
		qbittorrent.TorrentManifest{Hash: hash, Files: []string{"example.mkv"}})
	if err != nil {
		t.Fatal(err)
	}
	job.record.Acknowledged = true
	if err := adder.saveJob(context.Background(), &job); err != nil {
		t.Fatal(err)
	}
	if err := library.Close(); err != nil {
		t.Fatal(err)
	}
	library, search = openHistory()
	handler := search.AddHandler(client, TrackerDownloadRoots{})
	call := func(method, route, owner string, status int, dest any) {
		t.Helper()
		request := httptest.NewRequest(method, route, nil)
		request.Header.Set("X-Fixture-User", owner)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != status || response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s = %d, want %d: %s", method, route, response.Code, status, response.Body)
		}
		if dest != nil {
			if err := json.Unmarshal(response.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	var list trackerJobHistory
	call(http.MethodGet, trackerJobsPath, "alice", http.StatusOK, &list)
	if len(list.Jobs) != 2 || !list.Refreshing || list.Jobs[0].ID != native || list.Jobs[1].ID != legacy ||
		list.Jobs[1].Kind != "cross-seed" || list.Jobs[1].State != "pending" || list.Jobs[1].CreatedAt == nil || reads.Load() != 0 {
		t.Fatalf("opening history should be a local read of existing rows: %+v (%d qBittorrent requests)", list, reads.Load())
	}
	call(http.MethodGet, trackerJobsPath, "bob", http.StatusOK, &list)
	if len(list.Jobs) != 1 || list.Jobs[0].ID != legacy {
		t.Fatal("foreign user saw another user's native job")
	}
	call(http.MethodGet, trackerJobsPath+"/"+native, "bob", http.StatusNotFound, nil)
	call(http.MethodPost, trackerJobsPath+"/"+legacy+"/retry", "alice", http.StatusConflict, nil)
	if reads.Load() != 0 || relocations.Load() != 0 {
		t.Fatal("reading or rejecting a legacy action reached qBittorrent")
	}

	var details trackerAddJob
	call(http.MethodPost, trackerJobsPath+"/"+legacy+"/check", "alice", http.StatusOK, &details)
	if details.State != "needs-review" || relocations.Load() != 0 {
		t.Fatalf("checking a legacy cross-seed should only inspect qBittorrent: %+v", details)
	}
	saved, err := search.jobs.find(context.Background(), legacy)
	if err != nil || !strings.Contains(saved.json, "sourceOnlyDetails") || !strings.Contains(saved.json, "startedAt") {
		t.Fatal("legacy-specific plan fields were lost")
	}
	call(http.MethodGet, trackerJobsPath+"/"+native, "alice", http.StatusOK, &details)
	if details.State != "needs-review" || relocations.Load() != 0 {
		t.Fatalf("GET should not initiate a relocation: %+v", details)
	}
	call(http.MethodPost, trackerJobsPath+"/"+native+"/retry", "alice", http.StatusOK, &details)
	if details.State != "pending" || relocations.Load() != 1 {
		t.Fatalf("verified explicit retry should request a location confirmation: %+v", details)
	}
	call(http.MethodGet, trackerJobsPath+"/"+native, "alice", http.StatusOK, &details)
	if details.State != "added" || relocations.Load() != 1 || len(details.Actions) != 0 {
		t.Fatalf("verified location should finish the job without another mutation: %+v", details)
	}
}
