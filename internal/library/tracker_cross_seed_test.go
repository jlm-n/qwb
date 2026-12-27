package library

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

type fakeCrossSeedSource func(context.Context) (qbittorrent.Snapshot, error)

func (read fakeCrossSeedSource) Snapshot(ctx context.Context) (qbittorrent.Snapshot, error) {
	return read(ctx)
}

func (read fakeCrossSeedSource) Torrent(ctx context.Context, hash string) (qbittorrent.Fields, bool, error) {
	snapshot, err := read(ctx)
	fields, exists := snapshot.Torrents[hash]
	return fields, exists, err
}

func TestNativeCrossSeedRequiresCompleteIdenticalFilesAndObservedRecheck(t *testing.T) {
	const sourceHash = "1111111111111111111111111111111111111111"
	const candidateHash = "2222222222222222222222222222222222222222"
	const savePath = "/tvshows/Source"
	const releaseName = "Source S01 1080p"
	const file = "source.mkv"
	const torrent = "d4:infodee"
	var addCount, recheckCount, startCount, checkReads atomic.Int32
	var sourceMismatch atomic.Bool
	tracker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/torrents/filter":
			_, _ = fmt.Fprintf(w, `{"data":[{"id":11,"attributes":{"name":%q,"download_link":"download/11","info_hash":%q}}]}`, releaseName, candidateHash)
		case "/download/11":
			_, _ = io.WriteString(w, torrent)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer tracker.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer qb-fixture-token" {
			t.Error("qBittorrent request lost server authentication")
		}
		switch r.URL.Path {
		case "/api/v2/app/preferences":
			_, _ = io.WriteString(w, `{"preallocate_all":false,"use_unwanted_folder":false,"incomplete_files_ext":true}`)
		case "/api/v2/torrents/parseMetadata":
			_, _ = fmt.Fprintf(w, `[{"hash":%q,"info":{"name":%q,"files":[{"path":%q,"size":10}]}}]`, candidateHash, releaseName, file)
		case "/api/v2/torrents/info":
			hash := r.URL.Query().Get("hashes")
			switch hash {
			case sourceHash:
				size := 10
				if sourceMismatch.Load() {
					size = 11
				}
				_, _ = fmt.Fprintf(w, `[{"hash":%q,"save_path":%q,"state":"stalledUP",
					"content_path":%q,"root_path":"","progress":1,"amount_left":0,"completed":%d,
					"files":[{"name":%q,"size":%d,"priority":1,"progress":1}]}]`, hash, savePath, savePath+"/"+file, size, file, size)
			case candidateHash:
				if addCount.Load() == 0 {
					_, _ = io.WriteString(w, "[]")
					return
				}
				state, progress, amount, completed := "stoppedDL", 0, 10, 0
				if recheckCount.Load() > 0 {
					state = "checkingDL"
					if checkReads.Add(1) > 1 {
						state, progress, amount, completed = "stoppedUP", 1, 0, 10
					}
				}
				if startCount.Load() > 0 {
					state = "uploading"
				}
				_, _ = fmt.Fprintf(w, `[{"hash":%q,"save_path":%q,"state":%q,"content_path":%q,"root_path":"",
					"auto_tmm":false,"download_path":"","share_limit_action":"Stop","progress":%d,"amount_left":%d,"completed":%d,
					"files":[{"name":%q,"size":10,"priority":1,"progress":%d}]}]`, hash, savePath, state, savePath+"/"+file,
					progress, amount, completed, file, progress)
			default:
				t.Error("qBittorrent lookup requested an unrelated hash")
				w.WriteHeader(http.StatusBadRequest)
			}
		case "/api/v2/torrents/add":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if r.FormValue("savepath") != savePath || r.FormValue("stopped") != "true" || r.FormValue("contentLayout") != "Original" ||
				r.FormValue("shareLimitAction") != "Stop" || r.FormValue("skip_checking") != "false" || r.FormValue("useDownloadPath") != "false" {
				t.Error("cross-seed went to a different folder or had unsafe qBittorrent settings")
			}
			addCount.Add(1)
			_, _ = fmt.Fprintf(w, `{"success_count":1,"added_torrent_ids":[%q]}`, candidateHash)
		case "/api/v2/torrents/recheck":
			if r.FormValue("hashes") != candidateHash || addCount.Load() != 1 || startCount.Load() != 0 {
				t.Error("recheck was called for the wrong torrent or before the stopped upload")
			}
			recheckCount.Add(1)
		case "/api/v2/torrents/start":
			if r.FormValue("hashes") != candidateHash || recheckCount.Load() != 1 || checkReads.Load() < 2 {
				t.Error("cross-seed was started before observing both checking and verified file data")
			}
			startCount.Add(1)
		default:
			t.Errorf("unexpected qBittorrent action: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	filename := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, filename)
	library, err := Open(filename, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer library.Close()
	source := fakeCrossSeedSource(func(context.Context) (qbittorrent.Snapshot, error) {
		snapshot := qbittorrent.Snapshot{
			Torrents: map[string]qbittorrent.Fields{
				sourceHash: {"name": []byte(fmt.Sprintf("%q", releaseName)), "progress": []byte("1"), "tracker": []byte(`"https://original.example/announce"`)},
			},
			Trackers: map[string][]string{"https://original.example/announce": {sourceHash}},
		}
		if addCount.Load() > 0 {
			snapshot.Torrents[candidateHash] = qbittorrent.Fields{"name": []byte(fmt.Sprintf("%q", releaseName))}
			snapshot.Trackers[tracker.URL+"/announce"] = []string{candidateHash}
		}
		return snapshot, nil
	})
	search, err := library.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: tracker.URL, Token: "fixture-token"},
	}}, func(*http.Request) string { return "alice" }, source)
	if err != nil {
		t.Fatal(err)
	}
	client, err := qbittorrent.NewClient(upstream.URL, "qb-fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	adder := search.AddHandler(client, TrackerDownloadRoots{})
	call := func(handler http.Handler, endpoint, body string, status int, dest any) {
		t.Helper()
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, httptest.NewRequest(http.MethodPost, endpoint, strings.NewReader(body)))
		if result.Code != status {
			t.Fatalf("%s: HTTP %d, want %d: %s", endpoint, result.Code, status, result.Body)
		}
		if dest != nil {
			if err := json.Unmarshal(result.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	var result trackerSearchResponse
	call(search.Handler(), trackerSearchPath, fmt.Sprintf(`{"target":{"kind":"cross-seed","hash":%q}}`, sourceHash), http.StatusOK, &result)
	if len(result.Releases) != 1 {
		t.Fatalf("cross-seed candidate unavailable: %+v", result)
	}
	selection := fmt.Sprintf(`{"resultId":%q}`, result.Releases[0].ID)
	sourceMismatch.Store(true)
	call(adder, prefix+"/media/add-previews", selection, http.StatusConflict, nil)
	sourceMismatch.Store(false)
	var preview crossSeedPreviewView
	call(adder, prefix+"/media/add-previews", selection, http.StatusOK, &preview)
	if preview.SavePath != savePath || len(preview.Paths) != 1 || preview.Paths[0] != savePath+"/"+file ||
		addCount.Load() != 0 || recheckCount.Load() != 0 || startCount.Load() != 0 {
		t.Fatalf("preview changed qBittorrent or returned the wrong layout: %+v", preview)
	}
	var added trackerAddResult
	body := fmt.Sprintf(`{"previewId":%q}`, preview.ID)
	call(adder, trackerAddsPath, body, http.StatusOK, &added)
	if added.Status != "added" || added.ID != preview.ID || addCount.Load() != 1 || recheckCount.Load() != 1 || startCount.Load() != 1 {
		t.Fatalf("cross-seed did not complete verified add: %+v, adds %d, rechecks %d, starts %d", added, addCount.Load(), recheckCount.Load(), startCount.Load())
	}
	call(adder, trackerAddsPath, body, http.StatusOK, &added)
	if addCount.Load() != 1 || startCount.Load() != 1 {
		t.Fatal("duplicate cross-seed confirmation repeated a mutation")
	}
}

func TestCrossSeedLayoutPreservesExactVerifiedPayload(t *testing.T) {
	manifest := qbittorrent.TorrentManifest{
		Files: []string{"Release/feature.mkv", "Release/subtitles.srt"},
		Members: []qbittorrent.TorrentMember{
			{Path: "Release/feature.mkv", Size: 700},
			{Path: "Release/subtitles.srt", Size: 5},
		},
	}
	expected := []qbittorrent.TorrentMember{{Path: "feature.mkv", Size: 700}, {Path: "subtitles.srt", Size: 5}}
	_, original := crossSeedLayout(manifest, "Original")
	paths, flattened := crossSeedLayout(manifest, "NoSubfolder")
	if sameMembers(original, expected) || !sameMembers(flattened, expected) || len(paths) != 2 || paths[0] != "feature.mkv" {
		t.Fatal("only the verified root-folder layout should match")
	}
	expected[0].Size = 699
	if sameMembers(flattened, expected) {
		t.Fatal("a layout change must never permit a size mismatch")
	}
}
