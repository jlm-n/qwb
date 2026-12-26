package library

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

func TestNativeManualPreviewRevalidatesMountedDestinationBeforeUpload(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("tests filesystem mount identities on Unix")
	}
	const hash = "1111111111111111111111111111111111111111"
	const otherHash = "2222222222222222222222222222222222222222"
	const candidate = "d4:infodee"
	const savePath = "/films/Destination"
	var collides atomic.Bool
	var additions, starts atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v2/torrents/parseMetadata":
			_, _ = fmt.Fprintf(w, `[{"hash":%q,"info":{"name":"clip","files":[{"path":"Pack/clip.mkv","size":10}]}}]`, hash)
		case "/api/v2/torrents/info":
			selected := r.URL.Query().Get("hashes")
			switch {
			case selected == "" && collides.Load():
				_, _ = fmt.Fprintf(w, `[{"hash":%q,"name":"Other","save_path":%q,"content_path":%q,"root_path":"","has_metadata":true}]`, otherHash, savePath, savePath+"/clip.mkv")
			case selected == hash && additions.Load() > 0:
				state := "stoppedDL"
				if starts.Load() > 0 {
					state = "downloading"
				}
				_, _ = fmt.Fprintf(w, `[{"hash":%q,"state":%q,"save_path":%q,"auto_tmm":false,"download_path":"","files":[{"name":"clip.mkv"}]}]`, hash, state, savePath)
			default:
				_, _ = io.WriteString(w, "[]")
			}
		case "/api/v2/torrents/files":
			if r.URL.Query().Get("hash") != otherHash || !collides.Load() {
				t.Error("qBittorrent unexpectedly checked a different file list")
			}
			_, _ = io.WriteString(w, `[{"name":"clip.mkv","index":0,"size":10}]`)
		case "/api/v2/torrents/add":
			additions.Add(1)
			if r.FormValue("savepath") != savePath || r.FormValue("contentLayout") != "NoSubfolder" ||
				r.FormValue("stopped") != "true" || r.FormValue("skip_checking") != "false" {
				t.Error("verified manual upload did not preserve the reviewed destination and stopped settings")
			}
			file, _, err := r.FormFile("torrents")
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			defer file.Close()
			contents, err := io.ReadAll(file)
			if err != nil || string(contents) != candidate {
				t.Error("manual upload bytes changed")
			}
			_, _ = fmt.Fprintf(w, `{"success_count":1,"added_torrent_ids":[%q]}`, hash)
		case "/api/v2/torrents/start":
			if r.FormValue("hashes") != hash || additions.Load() != 1 {
				t.Error("manual start did not reference the verified stopped torrent")
			}
			starts.Add(1)
		default:
			t.Errorf("unexpected qBittorrent action: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	local := t.TempDir()
	marker := filepath.Join(local, ".qwb-root")
	if err := os.WriteFile(marker, []byte("fixture mount"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(local, "Destination"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(local, "Alias")); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	library, err := Open(path, Options{Writable: true, MediaAnalysis: MediaAnalysisOptions{
		Movies: MediaPath{LocalPath: local, TorrentPath: "/films", Marker: ".qwb-root"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer library.Close()
	search, err := library.NewTrackerSearch(trackers.Options{}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, nil)
	if err != nil {
		t.Fatal(err)
	}
	client, err := qbittorrent.NewClient(upstream.URL, "qb-fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	handler := search.AddHandler(client, TrackerDownloadRoots{Movies: "/films"})
	call := func(method, endpoint, user, body string, status int, dest any) {
		t.Helper()
		result := httptest.NewRecorder()
		intent := httptest.NewRequest(method, endpoint, strings.NewReader(body))
		intent.Header.Set("X-Fixture-User", user)
		handler.ServeHTTP(result, intent)
		if result.Code != status {
			t.Fatalf("%s: HTTP %d, want %d: %s", endpoint, result.Code, status, result.Body)
		}
		if dest != nil {
			if err := json.Unmarshal(result.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	previewPath := func(folder string) string {
		return prefix + "/media/manual-add-preview?" + url.Values{
			"name": {"Fixture.torrent"}, "savePath": {folder}, "layout": {"NoSubfolder"}, "start": {"1"},
		}.Encode()
	}
	call(http.MethodPost, previewPath("/outside"), "alice", candidate, http.StatusConflict, nil)
	call(http.MethodPost, previewPath("/films/Alias"), "alice", candidate, http.StatusConflict, nil)
	var preview crossSeedPreviewView
	call(http.MethodPost, previewPath(savePath), "alice", candidate, http.StatusOK, &preview)
	if len(preview.Paths) != 1 || preview.Paths[0] != savePath+"/clip.mkv" {
		t.Fatalf("unexpected manual content layout: %+v", preview)
	}
	body := fmt.Sprintf(`{"previewId":%q}`, preview.ID)
	call(http.MethodPost, trackerAddsPath, "bob", body, http.StatusGone, nil)
	partial := filepath.Join(local, "Destination", "clip.mkv.!qB")
	if err := os.WriteFile(partial, []byte("fixture partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	call(http.MethodPost, trackerAddsPath, "alice", body, http.StatusConflict, nil)
	if err := os.Remove(partial); err != nil {
		t.Fatal(err)
	}
	collides.Store(true)
	call(http.MethodPost, trackerAddsPath, "alice", body, http.StatusConflict, nil)
	collides.Store(false)
	if err := os.Rename(marker, marker+".original"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(marker, []byte("fixture replacement mount"), 0o600); err != nil {
		t.Fatal(err)
	}
	call(http.MethodPost, trackerAddsPath, "alice", body, http.StatusConflict, nil)
	if additions.Load() != 0 || starts.Load() != 0 {
		t.Fatal("an unsafe manual destination performed a qBittorrent mutation")
	}

	call(http.MethodPost, previewPath(savePath), "alice", candidate, http.StatusOK, &preview)
	var outcome trackerAddResult
	call(http.MethodPost, trackerAddsPath, "alice", fmt.Sprintf(`{"previewId":%q}`, preview.ID), http.StatusOK, &outcome)
	if outcome.Status != "added" || outcome.ID != preview.ID || additions.Load() != 1 || starts.Load() != 1 {
		t.Fatalf("unexpected manual add outcome: %+v, adds %d, starts %d", outcome, additions.Load(), starts.Load())
	}
	var job trackerAddJob
	call(http.MethodGet, trackerJobsPath+"/"+preview.ID, "alice", "", http.StatusOK, &job)
	if job.Kind != "manual" || job.State != "added" {
		t.Fatalf("manual request was not persisted in Add history: %+v", job)
	}
}
