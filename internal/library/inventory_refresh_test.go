//go:build unix

package library

import (
	"context"
	"database/sql"
	"net/http"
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
			ReadTorrents: func(context.Context) (qbittorrent.Inventory, error) {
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
