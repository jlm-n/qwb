package library

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

func TestNativeAddRecoveryResumesOnlyOptedInNativeJobs(t *testing.T) {
	const sourceHash = "1111111111111111111111111111111111111111"
	const candidateHash = "2222222222222222222222222222222222222222"
	const legacyHash = "3333333333333333333333333333333333333333"
	const savePath = "/tvshows/Source"
	var probes, starts atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probes.Add(1)
		switch r.URL.Path {
		case "/api/v2/app/preferences":
			_, _ = io.WriteString(w, `{"preallocate_all":false,"use_unwanted_folder":false}`)
		case "/api/v2/torrents/info":
			hash := r.URL.Query().Get("hashes")
			state := "stoppedUP"
			if hash != sourceHash && hash != candidateHash {
				t.Error("startup recovery attempted to read a non-native job")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if hash == candidateHash && starts.Load() != 0 {
				state = "uploading"
			}
			_, _ = fmt.Fprintf(w, `[{"hash":%q,"save_path":%q,"state":%q,"content_path":%q,
				"root_path":"","auto_tmm":false,"download_path":"","share_limit_action":"Stop","progress":1,"amount_left":0,
				"completed":10,"files":[{"name":"clip.mkv","size":10,"progress":1,"priority":1}]}]`, hash, savePath, state, savePath+"/clip.mkv")
		case "/api/v2/torrents/start":
			if r.FormValue("hashes") != candidateHash {
				t.Error("recovery attempted to start a different torrent")
			}
			starts.Add(1)
		default:
			t.Errorf("unexpected qBittorrent recovery call: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	database := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, database)
	library, err := Open(database, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer library.Close()
	snapshot := fakeCrossSeedSource(func(context.Context) (qbittorrent.Snapshot, error) {
		return qbittorrent.Snapshot{
			Torrents: map[string]qbittorrent.Fields{
				sourceHash: {"name": []byte(`"Source"`), "tracker": []byte(`"https://other.example/announce"`)},
			},
		}, nil
	})
	search, err := library.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: "https://fixture.example", Token: "fixture-token"},
	}}, func(*http.Request) string { return "alice" }, snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer search.Close()
	client, err := qbittorrent.NewClient(upstream.URL, "qb-fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UnixMilli()
	recheck, err := json.Marshal(crossSeedRecheck{Phase: "checking", StartedAt: at, Observed: true})
	if err != nil {
		t.Fatal(err)
	}
	job := storedTrackerJob{id: opaqueTrackerID(), name: "Native pending seed", record: trackerAddRecord{
		Plan: trackerAddPlan{
			Hash: candidateHash, SourceHash: sourceHash, Tracker: "Fixture", SavePath: savePath,
			Files: []string{"clip.mkv"}, Members: []qbittorrent.TorrentMember{{Path: "clip.mkv", Size: 10}},
		},
		NativeOwner: "alice", NativeCrossSeed: true, Acknowledged: true, CreatedAt: &at, UpdatedAt: &at, Recheck: recheck,
	}}
	legacy := storedTrackerJob{id: opaqueTrackerID(), name: "Legacy pending seed", record: trackerAddRecord{
		Plan: trackerAddPlan{Hash: legacyHash, SourceHash: sourceHash, SavePath: savePath}, Acknowledged: true,
	}}
	if err := search.jobs.create(context.Background(), &job); err != nil {
		t.Fatal(err)
	}
	if err := search.jobs.create(context.Background(), &legacy); err != nil {
		t.Fatal(err)
	}
	search.AddHandler(client, TrackerDownloadRoots{RecoveryContext: context.Background()})
	search.recovery.poll()
	if probes.Load() != 0 || search.recovery.scheduled(job.id) || search.recovery.scheduled(legacy.id) {
		t.Fatal("default startup automatically read pending jobs in qBittorrent")
	}
	search.Close()

	search.AddHandler(client, TrackerDownloadRoots{RecoveryContext: context.Background(), ResumePending: true})
	recovery := search.recovery
	deadline := time.Now().Add(5 * time.Second)
	for !recovery.scheduled(job.id) {
		if time.Now().After(deadline) {
			t.Fatal("opt-in did not enqueue the persisted native confirmation")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if recovery.scheduled(legacy.id) || probes.Load() != 0 {
		t.Fatal("startup scheduling performed an immediate qBittorrent probe or queued a legacy job")
	}
	recovery.poll()
	if starts.Load() != 1 {
		t.Fatalf("native recovery did not safely start the verified torrent: %d starts", starts.Load())
	}
	for {
		current, err := search.jobs.find(context.Background(), job.id)
		if err != nil {
			t.Fatal(err)
		}
		if current.outcome().Status == "added" {
			break
		}
		if time.Now().After(deadline.Add(3 * time.Second)) {
			t.Fatalf("background reconciliation did not confirm seeding: %+v", current.outcome())
		}
		time.Sleep(30 * time.Millisecond)
	}
	if starts.Load() != 1 || recovery.scheduled(legacy.id) {
		t.Fatal("recovery repeated a start or modified legacy history")
	}
}
