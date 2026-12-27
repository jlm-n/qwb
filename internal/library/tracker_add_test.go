package library

import (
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

func TestNativeTrackerAddUploadsStoppedAndKeepsTheOriginalFileLayout(t *testing.T) {
	const hash = "1111111111111111111111111111111111111111"
	const torrent = "d4:infodee"
	const filename = "Local.Show.S01/Local.Show.S01E01.mkv"
	const savePath = "/shows/Local.Show.2023"
	fixtureTracker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/torrents/filter":
			_, _ = io.WriteString(w, `{"data":[{"id":11,"attributes":{"name":"Local Show S01 WEB-DL","tmdb_id":123,"tvdb_id":15,"season_number":1,"category":"TV Show","download_link":"download/11"}}]}`)
		case "/download/11":
			_, _ = io.WriteString(w, torrent)
		default:
			t.Errorf("unexpected tracker route: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer fixtureTracker.Close()
	var additions, moves atomic.Int32
	fixtureQB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer qb-fixture-token" {
			t.Error("qBittorrent request lost server authentication")
		}
		switch r.URL.Path {
		case "/api/v2/torrents/parseMetadata", "/api/v2/torrents/add":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			file, _, err := r.FormFile("torrents")
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			contents, err := io.ReadAll(file)
			_ = file.Close()
			if err != nil || string(contents) != torrent {
				t.Error("file content changed during qBittorrent upload")
			}
			if r.URL.Path == "/api/v2/torrents/parseMetadata" {
				_, _ = fmt.Fprintf(w, `[{"hash":%q,"info":{"name":"Local.Show.S01","files":[{"path":%q}]}}]`, hash, filename)
				return
			}
			additions.Add(1)
			for key, value := range map[string]string{
				"stopped": "true", "skip_checking": "false", "savepath": savePath,
				"contentLayout": "Original", "autoTMM": "false", "useDownloadPath": "false",
			} {
				if got := r.FormValue(key); got != value {
					t.Errorf("upload feature %s = %q; want %q", key, got, value)
				}
			}
			_, _ = fmt.Fprintf(w, `{"success_count":1,"added_torrent_ids":[%q]}`, hash)
		case "/api/v2/torrents/info":
			if r.URL.Query().Get("hashes") != hash {
				t.Error("qBittorrent confirmation queried the wrong hash")
			}
			if additions.Load() == 0 {
				_, _ = io.WriteString(w, "[]")
				return
			}
			_, _ = fmt.Fprintf(w, `[{"hash":%q,"save_path":%q,"state":"stoppedDL","files":[{"name":%q}]}]`, hash, savePath, filename)
		case "/api/v2/torrents/setLocation":
			moves.Add(1)
			if r.FormValue("location") != savePath || r.FormValue("hashes") != hash || additions.Load() != 1 {
				t.Error("setLocation did not target the uploaded torrent and selected folder")
			}
		default:
			t.Errorf("unexpected qBittorrent action: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer fixtureQB.Close()
	inventory := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, inventory)
	service, err := Open(inventory, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	search, err := service.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: fixtureTracker.URL, Token: "fixture-token"},
	}}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, nil)
	if err != nil {
		t.Fatal(err)
	}
	client, err := qbittorrent.NewClient(fixtureQB.URL, "qb-fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	searchHandler := search.Handler()
	addHandler := search.AddHandler(client, TrackerDownloadRoots{TVShows: "/shows"})
	call := func(handler http.Handler, route, owner, body string, status int, dest any) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, route, strings.NewReader(body))
		request.Header.Set("X-Fixture-User", owner)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != status {
			t.Fatalf("status = %d, want %d: %s", response.Code, status, response.Body)
		}
		if dest != nil {
			if err := json.Unmarshal(response.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	var result trackerSearchResponse
	call(searchHandler, trackerSearchPath, "user-a", `{"target":{"kind":"season","showKey":"tvdb_15","season":1}}`, http.StatusOK, &result)
	if len(result.Releases) != 1 {
		t.Fatalf("unexpected tracker search results: %+v", result)
	}
	body := fmt.Sprintf(`{"resultId":%q}`, result.Releases[0].ID)
	call(addHandler, trackerAddsPath, "user-b", body, http.StatusGone, nil)
	var added trackerAddResult
	call(addHandler, trackerAddsPath, "user-a", body, http.StatusOK, &added)
	if added.Status != "added" || added.ID != result.Releases[0].ID || added.SavePath != savePath || added.Hash != hash || additions.Load() != 1 || moves.Load() != 1 {
		t.Fatalf("invalid stopped add result: %+v, adds %d, locations %d", added, additions.Load(), moves.Load())
	}
	call(addHandler, trackerAddsPath, "user-a", body, http.StatusOK, &added)
	if added.Status != "added" || additions.Load() != 1 || moves.Load() != 1 {
		t.Fatalf("retry resubmitted or moved an existing torrent: %+v", added)
	}
	entry := search.results[result.Releases[0].ID]
	entry.session.target.Source.Kind = "cross-seed"
	crossSeed := opaqueTrackerID()
	search.results[crossSeed] = entry
	call(addHandler, trackerAddsPath, "user-a", fmt.Sprintf(`{"resultId":%q}`, crossSeed), http.StatusConflict, nil)
	if additions.Load() != 1 || moves.Load() != 1 {
		t.Fatal("unverified cross-seed performed a mutation")
	}
}

func TestNativeTrackerAddUsesSelectedFolderAndNewTorrentName(t *testing.T) {
	adder := trackerAdder{roots: TrackerDownloadRoots{Movies: "/films", TVShows: "/shows"}}
	movie := qbittorrent.TorrentManifest{
		Name: "A New Release 2024 2160p BluRay.mkv", Files: []string{"A New Release 2024 2160p BluRay.mkv"},
	}
	multi := qbittorrent.TorrentManifest{
		Name: "A New Release 2024 2160p BluRay", Files: []string{"A New Release 2024 2160p BluRay/film.mkv"},
	}
	const bracketedName = "[Baws] Violet Evergarden The Movie v2 (BD 4K HEVC TrueHD) [04D69662].mkv"
	bracketedMovie := qbittorrent.TorrentManifest{Name: bracketedName, Files: []string{bracketedName}}
	const bracketedPath = "/films/Baws.Violet.Evergarden.The.Movie.v2.BD.4K.HEVC.TrueHD.04D69662"
	episode := qbittorrent.TorrentManifest{Name: "New Show S02E03 1080p", Files: []string{"episode.mkv"}}
	for _, trial := range []struct {
		target   TrackerTarget
		manifest qbittorrent.TorrentManifest
		path     string
	}{
		{TrackerTarget{Kind: "movie", Folder: "Old release"}, movie, "/films/A.New.Release.2024.2160p.BluRay"},
		{TrackerTarget{Kind: "movie", Folder: "Old release"}, multi, "/films"},
		{TrackerTarget{Kind: "movie", Folder: "Old release"}, bracketedMovie, bracketedPath},
		{TrackerTarget{Kind: "torrent", Title: "Old name"}, bracketedMovie, bracketedPath},
		{TrackerTarget{Kind: "folder", Root: "tvshows", Folder: "Folder/Season 1"}, movie, "/shows/Folder/Season 1"},
		{TrackerTarget{Kind: "file", Root: "movies", Folder: "Selected parent"}, movie, "/films/Selected parent"},
		{TrackerTarget{Kind: "torrent", Title: "Old name"}, episode, "/shows/New.Show/Season.02"},
	} {
		got, err := adder.savePath(trial.target, trial.manifest)
		if err != nil || got != trial.path {
			t.Errorf("savePath %s = %q, %v; want %q", trial.target.Kind, got, err, trial.path)
		}
	}
	if _, err := adder.savePath(TrackerTarget{Kind: "folder", Root: "movies", Folder: "../outside"}, movie); err == nil {
		t.Fatal("selected folder escaped its configured root")
	}
}
