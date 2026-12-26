//go:build unix

package library

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestDeletionRequiresUnchangedPreviewAndRemovesOnlyIndexedFiles(t *testing.T) {
	dir := t.TempDir()
	movies, shows := filepath.Join(dir, "movies"), filepath.Join(dir, "shows")
	for _, root := range []string{movies, shows} {
		if err := os.Mkdir(root, 0700); err != nil {
			t.Fatal(err)
		}
	}
	file := filepath.Join(movies, "sample.mkv")
	collateral := filepath.Join(dir, "keep.mkv")
	for path, content := range map[string]string{file: "expected", collateral: "do not remove"} {
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "inventory.sqlite")
	opts := Options{Writable: true, MediaAnalysis: MediaAnalysisOptions{
		Movies:  MediaPath{LocalPath: movies, TorrentPath: "/movies"},
		TVShows: MediaPath{LocalPath: shows, TorrentPath: "/tvshows"},
	}, Deletion: DeletionOptions{Owner: func(*http.Request) string { return "fixture" }}}
	service, err := Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	stat, err := os.Stat(movies)
	if err != nil {
		t.Fatal(err)
	}
	fileStat, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	identity, _ := volumeID(stat)
	if _, err := service.db.Exec("INSERT INTO roots(id,configuration,identity,last_scan_at) VALUES('movies',?,?,?)",
		service.rootConfig("movies"), identity, nowISO()); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.Exec(`
		INSERT INTO files(root,path,size,modified_at,identity,association,torrents) VALUES('movies','sample.mkv',?,?,'','unassociated','[]')
	`, fileStat.Size(), isoStat(fileStat)); err != nil {
		t.Fatal(err)
	}
	handler := service.Handler()
	const input = `{"root":"movies","path":"sample.mkv","kind":"file"}`
	var plan struct{ ID string }
	callLibrary(t, handler, http.MethodPost, "/folders/delete-preview", input, http.StatusOK, &plan)
	if err := os.Rename(file, file+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(collateral, file); err != nil {
		t.Fatal(err)
	}
	callLibrary(t, handler, http.MethodPost, "/folders/delete", fmt.Sprintf(`{"id":%q}`, plan.ID), http.StatusConflict, nil)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(file+".saved", file); err != nil {
		t.Fatal(err)
	}
	callLibrary(t, handler, http.MethodPost, "/folders/delete-preview", input, http.StatusOK, &plan)
	var result struct{ Deleted int }
	callLibrary(t, handler, http.MethodPost, "/folders/delete", fmt.Sprintf(`{"id":%q}`, plan.ID), http.StatusOK, &result)
	if result.Deleted != 1 {
		t.Fatalf("unexpected deletion result: %+v", result)
	}
	if _, err := os.Lstat(file); !os.IsNotExist(err) {
		t.Fatalf("verified fixture file was not removed: %v", err)
	}
	if retained, err := os.ReadFile(collateral); err != nil || string(retained) != "do not remove" {
		t.Fatalf("unrelated fixture changed: %v", err)
	}
	var count int
	if err := service.db.QueryRow("SELECT count(*) FROM files WHERE root='movies'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("deletion did not update inventory: %d %v", count, err)
	}
}
