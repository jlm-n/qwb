//go:build unix

package library

import (
	"context"
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

func waitInventoryJob(t *testing.T, service *Service) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for service.inventoryProgress() != nil && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if service.inventoryProgress() != nil {
		t.Fatal("inventory job did not finish")
	}
}

func TestTorrentInventoryRefreshReportsTorrentWork(t *testing.T) {
	list := make(chan struct{})
	failedTorrent := make(chan struct{})
	lastTorrent := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wait := func(gate <-chan struct{}) bool {
			select {
			case <-gate:
				return true
			case <-r.Context().Done():
				return false
			}
		}
		switch r.URL.Path {
		case "/api/v2/torrents/info":
			if wait(list) {
				_, _ = io.WriteString(w, `[
					{"hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"Unavailable","content_path":"/movies/unavailable.mkv"},
					{"hash":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","name":"Sample","content_path":"/movies/sample.mkv"}
				]`)
			}
		case "/api/v2/torrents/files":
			switch r.URL.Query().Get("hash") {
			case "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":
				if wait(failedTorrent) {
					w.WriteHeader(http.StatusBadGateway)
				}
			case "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb":
				if wait(lastTorrent) {
					_, _ = io.WriteString(w, `[{"index":0,"name":"sample.mkv","size":100,"progress":1,"priority":1}]`)
				}
			default:
				http.NotFound(w, r)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	client, err := qbittorrent.NewClient(upstream.URL, "fixture-token")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	service, err := Open(filepath.Join(dir, "inventory.sqlite"), Options{
		Writable: true,
		MediaAnalysis: MediaAnalysisOptions{
			Movies:  MediaPath{LocalPath: filepath.Join(dir, "movies"), TorrentPath: "/movies"},
			TVShows: MediaPath{LocalPath: filepath.Join(dir, "tvshows"), TorrentPath: "/tvshows"},
		},
		InventoryRefresh: InventoryRefreshOptions{QBittorrentURL: upstream.URL, ReadTorrents: client.Inventory},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	handler := service.Handler()
	callLibrary(t, handler, http.MethodPost, "/refresh/torrents", "", http.StatusAccepted, nil)
	expectProgress := func(read, total int) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for {
			var status struct {
				Progress  *inventoryProgress
				Refreshes map[string]freshness
			}
			callLibrary(t, handler, http.MethodGet, "/status", "", http.StatusOK, &status)
			progress, torrents := status.Progress, status.Refreshes["torrents"]
			if progress != nil && progress.Phase == "reading-torrents" && progress.TorrentsRead == read && progress.TorrentsTotal == total {
				if !torrents.Running || torrents.Progress == nil || *torrents.Progress != *progress {
					t.Fatalf("torrent refresh did not expose the active progress: %+v", torrents)
				}
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("want %d of %d torrents read, got %+v", read, total, progress)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	expectProgress(0, 0)
	close(list)
	expectProgress(0, 2)
	close(failedTorrent)
	expectProgress(1, 2)
	close(lastTorrent)
	waitInventoryJob(t, service)

	var finished struct {
		Progress         *inventoryProgress
		TorrentInventory string
	}
	callLibrary(t, handler, http.MethodGet, "/status", "", http.StatusOK, &finished)
	if finished.Progress != nil || finished.TorrentInventory != "incomplete" {
		t.Fatalf("expected the progress to clear and the inventory to remain incomplete: %+v", finished)
	}
}

func TestInventoryRefreshPublishesOnlyVerifiedGenerations(t *testing.T) {
	dir := t.TempDir()
	movies := filepath.Join(dir, "movies")
	shows := filepath.Join(dir, "shows")
	outside := filepath.Join(dir, "outside")
	for _, folder := range []string{movies, shows, outside} {
		if err := os.Mkdir(folder, 0700); err != nil {
			t.Fatal(err)
		}
	}
	movie := filepath.Join(movies, "sample.mkv")
	for path, content := range map[string]string{
		movie: "fake movie", filepath.Join(movies, "unassociated.mp4"): "fake file", filepath.Join(outside, "remote.mkv"): "not a library file",
	} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(movie, filepath.Join(outside, "same.mkv")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(movies, "unsafe-link")); err != nil {
		t.Fatal(err)
	}
	first := qbittorrent.InventoryMember{
		Hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", TorrentName: "Sample",
		Member: qbittorrent.Member{Path: "/downloads/same.mkv", Size: int64(len("fake movie")), Progress: 1, Priority: 1},
	}
	path := filepath.Join(dir, "inventory.sqlite")
	opts := Options{
		Writable: true, MediaAnalysis: MediaAnalysisOptions{
			Movies:   MediaPath{LocalPath: movies, TorrentPath: "/movies"},
			TVShows:  MediaPath{LocalPath: shows, TorrentPath: "/tvshows"},
			Mappings: []MediaPath{{LocalPath: outside, TorrentPath: "/downloads"}},
		}, InventoryRefresh: InventoryRefreshOptions{
			QBittorrentURL: "http://127.0.0.1:9",
			ReadTorrents: func(context.Context, func(int, int)) (qbittorrent.Inventory, error) {
				return qbittorrent.Inventory{Complete: true, Members: []qbittorrent.InventoryMember{first}}, nil
			},
		},
	}
	service, err := Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	control := service.Handler()
	callLibrary(t, control, http.MethodPost, "/scans", "", http.StatusAccepted, nil)
	waitInventoryJob(t, service)
	var inventory struct {
		Files []File
		Total int
	}
	callLibrary(t, control, http.MethodGet, "/files?root=movies&limit=50", "", http.StatusOK, &inventory)
	if inventory.Total != 2 || inventory.Files[0].Association != "linked" || len(inventory.Files[0].Torrents) != 1 ||
		inventory.Files[0].Torrents[0].Evidence != "hardlink" || inventory.Files[1].Association != "unassociated" {
		t.Fatalf("unexpected link reconciliation: %+v", inventory)
	}
	previous := ""
	if err := service.db.QueryRow("SELECT generation FROM roots WHERE id='movies'").Scan(&previous); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(movies, movies+".saved"); err != nil {
		t.Fatal(err)
	}
	callLibrary(t, control, http.MethodPost, "/refresh/filesystem/movies", "", http.StatusAccepted, nil)
	waitInventoryJob(t, service)
	var current string
	if err := service.db.QueryRow("SELECT generation FROM roots WHERE id='movies'").Scan(&current); err != nil && err != sql.ErrNoRows {
		t.Fatal(err)
	}
	if current != previous || current == "" {
		t.Fatal("refresh with unavailable mount replaced the active generation")
	}
	callLibrary(t, control, http.MethodGet, "/files?root=movies&limit=50", "", http.StatusOK, &inventory)
	if inventory.Total != 2 || !inventory.Files[0].Stale {
		t.Fatal("last filesystem snapshot was not kept and marked stale")
	}
}
