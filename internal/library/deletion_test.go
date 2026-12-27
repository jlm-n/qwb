//go:build unix

package library

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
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

func deletionFixture(t *testing.T, paths map[string][]string) (*Service, map[string]string) {
	t.Helper()
	dir := t.TempDir()
	rootPaths := map[string]string{"movies": filepath.Join(dir, "movies"), "tvshows": filepath.Join(dir, "shows")}
	service, err := Open(filepath.Join(dir, "inventory.sqlite"), Options{Writable: true, MediaAnalysis: MediaAnalysisOptions{
		Movies:  MediaPath{LocalPath: rootPaths["movies"], TorrentPath: "/movies"},
		TVShows: MediaPath{LocalPath: rootPaths["tvshows"], TorrentPath: "/tvshows"},
	}, Deletion: DeletionOptions{Owner: func(request *http.Request) string {
		if owner := request.Header.Get("Fixture-Owner"); owner != "" {
			return owner
		}
		return "fixture"
	}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	for root, indexedPaths := range paths {
		rootPath := rootPaths[root]
		if err := os.Mkdir(rootPath, 0700); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(rootPath)
		if err != nil {
			t.Fatal(err)
		}
		identity, _ := volumeID(info)
		if _, err := service.db.Exec("INSERT INTO roots(id,configuration,identity,last_scan_at) VALUES(?,?,?,?)",
			root, service.rootConfig(root), identity, nowISO()); err != nil {
			t.Fatal(err)
		}
		for _, relative := range indexedPaths {
			filename := filepath.Join(rootPath, relative)
			if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filename, []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			info, err := os.Stat(filename)
			if err != nil {
				t.Fatal(err)
			}
			identity, _ := volumeID(info)
			if _, err := service.db.Exec(`INSERT INTO files(root,path,size,modified_at,identity,association,torrents)
				VALUES(?,?,?,?,?,'unassociated','[]')`, root, relative, info.Size(), isoStat(info), identity); err != nil {
				t.Fatal(err)
			}
		}
	}
	return service, rootPaths
}

func TestRootFolderDeletionOnlyIncludesDirectFiles(t *testing.T) {
	service, paths := deletionFixture(t, map[string][]string{
		"movies": {"root.mkv", "Movie/keep.mkv"},
	})
	handler := service.Handler()
	var preview struct {
		ID    string
		Files []deletionFile
	}
	callLibrary(t, handler, http.MethodPost, "/folders/delete-preview", `{"root":"movies","path":""}`, http.StatusOK, &preview)
	if len(preview.Files) != 1 || preview.Files[0].Path != "root.mkv" {
		t.Fatalf("expected only the root-level file, got %+v", preview.Files)
	}
	callLibrary(t, handler, http.MethodPost, "/folders/delete", fmt.Sprintf(`{"id":%q}`, preview.ID), http.StatusOK, nil)
	if _, err := os.Stat(filepath.Join(paths["movies"], "Movie/keep.mkv")); err != nil {
		t.Fatalf("nested file should remain: %v", err)
	}
}

func TestBatchDeletionDeduplicatesOverlapsAndKeepsDirectories(t *testing.T) {
	service, paths := deletionFixture(t, map[string][]string{
		"movies":  {"root.mkv", "Collection/Feature.mkv", "Collection/Extra.mkv", "Collection2/keep.mkv"},
		"tvshows": {"Collection/Feature.mkv", "Collection/keep.mkv"},
	})
	handler := service.Handler()
	targets := `{"targets":[
		{"root":"movies","path":""},
		{"root":"movies","path":"Collection"},
		{"root":"movies","path":"Collection"},
		{"root":"movies","path":"Collection/Feature.mkv","kind":"file"},
		{"root":"tvshows","path":"Collection/Feature.mkv","kind":"file"}
	]}`
	var preview struct {
		ID    string
		Files []batchDeletionFile
	}
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete-preview", targets, http.StatusOK, &preview)
	want := map[string]bool{
		"movies/root.mkv": true, "movies/Collection/Extra.mkv": true,
		"movies/Collection/Feature.mkv": true, "tvshows/Collection/Feature.mkv": true,
	}
	got := make(map[string]bool)
	for _, file := range preview.Files {
		key := file.Root + "/" + file.Path
		if got[key] || file.Size != 7 || file.Association != "unassociated" {
			t.Fatalf("unexpected preview file: %+v", file)
		}
		got[key] = true
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("unexpected batch preview: got %v, want %v", got, want)
	}
	confirm := fmt.Sprintf(`{"id":%q}`, preview.ID)
	request := httptest.NewRequest(http.MethodPost, prefix+"/folders/batch-delete", strings.NewReader(confirm))
	request.Header.Set("Fixture-Owner", "other user")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusGone {
		t.Fatalf("another user should not be able to confirm the batch: %d %s", response.Code, response.Body)
	}
	var result struct {
		Deleted int
		Errors  []deletionFailure
	}
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete", confirm, http.StatusOK, &result)
	if result.Deleted != len(want) || len(result.Errors) != 0 {
		t.Fatalf("unexpected deletion result: %+v", result)
	}
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete", confirm, http.StatusGone, nil)
	for deleted := range want {
		root, relative, _ := strings.Cut(deleted, "/")
		if _, err := os.Stat(filepath.Join(paths[root], relative)); !os.IsNotExist(err) {
			t.Fatalf("%s should have been removed: %v", deleted, err)
		}
	}
	for _, retained := range []string{filepath.Join(paths["movies"], "Collection"), filepath.Join(paths["movies"], "Collection2/keep.mkv"), filepath.Join(paths["tvshows"], "Collection/keep.mkv")} {
		if _, err := os.Stat(retained); err != nil {
			t.Fatalf("%s should remain: %v", retained, err)
		}
	}
}

func TestBatchDeletionRevalidatesBothRootsBeforeUnlinking(t *testing.T) {
	service, paths := deletionFixture(t, map[string][]string{
		"movies": {"sample.mkv"}, "tvshows": {"sample.mkv"},
	})
	handler := service.Handler()
	const targets = `{"targets":[{"root":"tvshows","path":"sample.mkv","kind":"file"},{"root":"movies","path":"sample.mkv","kind":"file"}]}`
	var preview struct{ ID string }
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete-preview", targets, http.StatusOK, &preview)
	movie := filepath.Join(paths["movies"], "sample.mkv")
	if err := os.WriteFile(movie, []byte("changed after preview"), 0600); err != nil {
		t.Fatal(err)
	}
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete", fmt.Sprintf(`{"id":%q}`, preview.ID), http.StatusConflict, nil)
	for _, rootPath := range paths {
		if _, err := os.Stat(filepath.Join(rootPath, "sample.mkv")); err != nil {
			t.Fatalf("the whole batch should be blocked: %v", err)
		}
	}
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete-preview", `{"targets":[{"root":"tvshows","path":"sample.mkv","kind":"file"},{"root":"tvshows","path":"unknown","kind":"file"}]}`, http.StatusNotFound, nil)
	callLibrary(t, handler, http.MethodPost, "/folders/batch-delete-preview", `{"targets":[{"root":"tvshows"}]}`, http.StatusBadRequest, nil)
}
