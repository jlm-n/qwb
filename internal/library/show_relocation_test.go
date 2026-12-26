package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

func TestShowRelocationChecksPreviewAndPublishesProgress(t *testing.T) {
	one, two := strings.Repeat("a", 40), strings.Repeat("b", 40)
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	first := "Local.Show.2023/Season 1/Local.Show.S01.E01.mkv"
	links, err := json.Marshal([]TorrentLink{
		{Hash: one, Name: "complete pack", Index: 0, Progress: 1, Priority: 1},
		{Hash: two, Name: "unverified pack", Index: 0, Progress: 1, Priority: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE inventory_files SET torrents=? WHERE generation='rev2' AND path=?", string(links), first); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	locations := map[string]qbittorrent.TorrentPlacement{
		one: {Hash: one, State: "uploading", SavePath: "/tvshows/Local.Show.2023/Season 1", Files: []string{"episode.mkv"}},
		two: {Hash: two, State: "uploading", SavePath: "/tvshows/Local.Show.2023", Files: []string{"episode.mkv", "different-show.mkv"}},
	}
	moves := make([]string, 0)
	service, err := Open(path, Options{Writable: true, Relocation: ShowRelocationOptions{
		Owner: func(r *http.Request) string { return r.Header.Get("User") },
		Find: func(_ context.Context, hash string) (*qbittorrent.TorrentPlacement, error) {
			mu.Lock()
			defer mu.Unlock()
			torrent, exists := locations[hash]
			if !exists {
				return nil, nil
			}
			return &torrent, nil
		},
		SetLocation: func(_ context.Context, hash, next string) error {
			mu.Lock()
			defer mu.Unlock()
			torrent := locations[hash]
			torrent.SavePath = next
			locations[hash] = torrent
			moves = append(moves, hash)
			return nil
		},
		Timeout: time.Second, Poll: time.Millisecond,
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	call := func(method, suffix, body, owner string, expected int, output any) {
		t.Helper()
		request := httptest.NewRequest(method, prefix+"/media/titles/tvdb_15/"+suffix, strings.NewReader(body))
		request.Header.Set("User", owner)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != expected {
			t.Fatalf("Expected %d, got %d: %s", expected, response.Code, response.Body)
		}
		if output != nil {
			if err := json.Unmarshal(response.Body.Bytes(), output); err != nil {
				t.Fatal(err)
			}
		}
	}
	var plan struct {
		Token    string
		Torrents []showRelocationItem
	}
	review := func() {
		call(http.MethodPost, "preferred-folder-preview", `{"folder":"/tvshows/New.Show"}`, "admin", http.StatusOK, &plan)
	}
	body := func() string {
		return fmt.Sprintf(`{"folder":"New.Show","relocate":true,"previewToken":"%s"}`, plan.Token)
	}
	review()
	if len(plan.Torrents) != 2 || plan.Torrents[0].State != "move" || *plan.Torrents[0].NewPath != "/tvshows/New.Show/Season 1" || plan.Torrents[1].State != "blocked" {
		t.Fatalf("Unexpected qBittorrent relocation preview: %#v", plan)
	}
	call(http.MethodPut, "preferred-folder", body(), "another", http.StatusConflict, nil)
	changed := locations[one]
	changed.SavePath = "/tvshows/Local.Show.2023/Season 2"
	locations[one] = changed
	call(http.MethodPut, "preferred-folder", body(), "admin", http.StatusConflict, nil)
	if len(moves) != 0 {
		t.Fatal("Stale relocation preview must not move files")
	}
	review()
	call(http.MethodPut, "preferred-folder", body(), "admin", http.StatusOK, nil)
	service.relocation.wg.Wait()
	var status struct {
		Folder     string
		Relocation showRelocationProgress
	}
	call(http.MethodGet, "preferred-folder", "", "admin", http.StatusOK, &status)
	if status.Folder != "New.Show" || status.Relocation.State != "complete" || status.Relocation.Moved != 1 || status.Relocation.Completed != 2 ||
		len(status.Relocation.Failed) != 1 || !slices.Equal(moves, []string{one}) || locations[one].SavePath != "/tvshows/New.Show/Season 2" {
		t.Fatalf("Unexpected relocation result: %#v", status)
	}
}

func TestRenamedPreferredFolderRetainsShowIdentityFromInventory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		UPDATE inventory_files SET path=replace(path,'Local.Show.2023','Moved.Show') WHERE generation='rev2';
		UPDATE media_identities SET preferred_folder='Moved.Show' WHERE identity_key='tvdb_15';
	`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	service, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	data, err := service.catalog(context.Background(), "show")
	if err != nil {
		t.Fatal(err)
	}
	group := data.groups["tvdb_15"]
	if group == nil || len(data.groups) != 1 || len(group.files) != 1 || !slices.Equal(titleInventoryFolders(group), []string{"Moved.Show"}) {
		t.Fatalf("Expected moved show files to retain their matched identity: %#v", data.groups)
	}
}
