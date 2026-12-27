//go:build unix

package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"
)

func TestMediaInfoFromExistingFileCachesReportsAndSkipsKnownTags(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "inventory.sqlite")
	seedLibrary(t, path)
	movies := filepath.Join(dir, "movies")
	media := "Local.Film.2023/Special.Edition/film.mkv"
	file := filepath.Join(movies, filepath.FromSlash(media))
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("fixture-media"), 0600); err != nil {
		t.Fatal(err)
	}
	root, err := os.Stat(movies)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	id := root.Sys().(*syscall.Stat_t)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec("UPDATE roots SET identity=? WHERE id='movies'", fmt.Sprintf("%d:%d", uint64(id.Dev), id.Ino))
	if err == nil {
		_, err = db.Exec("UPDATE files SET size=?,identity='',modified_at=? WHERE root='movies'", info.Size(), info.ModTime().UTC().Format("2006-01-02T15:04:05.000Z"))
	}
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(dir, "mediainfo")
	t.Setenv("PATH", dir)
	const fake = `#!/bin/sh
if [ "$1" = "--Output=JSON" ]; then
 printf '%s' '{"media":{"track":[{"@type":"Video","Format":"HEVC","HDR_Format":"Dolby Vision dvhe.08; HDR10"},{"@type":"Audio","Language":"en / fr"}]}}'
else
 printf 'Complete name : %s\nVideo\n' "$1"
fi
`
	if err := os.WriteFile(binary, []byte(fake), 0700); err != nil {
		t.Fatal(err)
	}
	service, err := Open(path, Options{Writable: true, MediaAnalysis: MediaAnalysisOptions{Movies: MediaPath{LocalPath: movies}}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	var report struct {
		Name, Text string
		Saved      bool
	}
	body := fmt.Sprintf(`{"kind":"file","root":"movies","path":%q`, media)
	callLibrary(t, handler, http.MethodPost, "/mediainfo", body+"}", http.StatusOK, &report)
	if !report.Saved || report.Name != "film.mkv" || report.Text != "Complete name : film.mkv\nVideo" {
		t.Fatalf("unexpected MediaInfo report: %+v", report)
	}

	selected := fmt.Sprintf(`{"targets":[{"root":"movies","path":"Local.Film.2023"},{"root":"movies","path":%q,"kind":"file"}]}`, media)
	callLibrary(t, handler, http.MethodPost, "/refresh/mediainfo", selected, http.StatusAccepted, nil)
	scoped := waitForMediaInfoRefresh(t, handler)
	if scoped.Total != 1 || scoped.Processed != 1 || scoped.Skipped != 0 || scoped.Failed != 0 || scoped.RefreshedAt != nil {
		t.Fatalf("unexpected selected MediaInfo progress: %+v", scoped)
	}

	if err := os.Remove(binary); err != nil {
		t.Fatal(err)
	}
	report.Saved = false
	callLibrary(t, handler, http.MethodPost, "/mediainfo", body+`,"preferSaved":true}`, http.StatusOK, &report)
	if report.Saved || report.Name != "film.mkv" {
		t.Fatalf("unexpected cached result: %+v", report)
	}
	callLibrary(t, handler, http.MethodPost, "/refresh/mediainfo", `{"root":"movies"}`, http.StatusAccepted, nil)
	progress := waitForMediaInfoRefresh(t, handler)
	if progress.Total != 1 || progress.Processed != 1 || progress.Skipped != 1 || progress.Failed != 0 {
		t.Fatalf("unexpected MediaInfo progress: %+v", progress)
	}
}

func waitForMediaInfoRefresh(t *testing.T, handler http.Handler) mediaInfoRefresh {
	t.Helper()
	var progress mediaInfoRefresh
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		callLibrary(t, handler, http.MethodGet, "/mediainfo/refresh", "", http.StatusOK, &progress)
		if !progress.Running {
			return progress
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("MediaInfo refresh did not finish: %+v", progress)
	return progress
}

func TestBulkMediaInfoTargetsCurrentIndexedFiles(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "inventory.sqlite")
	seedLibrary(t, path)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		INSERT INTO files VALUES('movies','direct.mkv',40,'2025-01-02','stub','unassociated','[]');
		INSERT INTO files VALUES('movies','nested/direct.mkv',40,'2025-01-02','stub','unassociated','[]');
		INSERT INTO inventory_files VALUES
			('tvshows','rev2','Local.Show.2023/stale.mkv',10,'2025-01-02','stub','unassociated','[]',1,0),
			('tvshows','rev2','Local.Show.2023/incomplete.mkv',10,'2025-01-02','stub','unassociated','[]',0,1);
	`)
	_ = db.Close()
	if err != nil {
		t.Fatal(err)
	}
	service, err := Open(path, Options{Writable: true, MediaAnalysis: MediaAnalysisOptions{Movies: MediaPath{LocalPath: dir}}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	filter, ok := bulkAnalysisFilter(json.RawMessage(`[
		{"root":"movies","path":""},
		{"root":"tvshows","path":"Local.Show.2023"},
		{"root":"tvshows","path":"Local.Show.2023/Season 1/Local.Show.S01.E01.mkv","kind":"file"},
		{"root":"tvshows","path":"Old.Show"}
	]`))
	if !ok {
		t.Fatal("valid selection rejected")
	}
	files, err := service.listAnalysisFiles(context.Background(), nil, filter)
	if err != nil {
		t.Fatal(err)
	}
	var selected []string
	for _, file := range files {
		selected = append(selected, file.root+"/"+file.relative)
	}
	if !slices.Equal(selected, []string{"movies/direct.mkv", "tvshows/Local.Show.2023/Season 1/Local.Show.S01.E01.mkv"}) {
		t.Fatalf("unexpected selection: %q", selected)
	}

	handler := service.Handler()
	for _, invalid := range []string{
		`null`,
		`{"targets":[]}`,
		`{"targets":null}`,
		`{"targets":[{"root":"movies"}]}`,
		`{"targets":[{"root":"movies","path":"","kind":"file"}]}`,
		`{"targets":[{"root":"movies","path":"Local.Film.2023","kind":null}]}`,
		`{"targets":[{"root":"music","path":""}]}`,
		`{"targets":[{"root":"movies","path":"../other"}]}`,
		`{"targets":[{"root":"movies","path":""}],"showKey":"tvdb_15"}`,
		`{"targets":[{"root":"movies","path":""}],"root":null}`,
		`{"targets":[{"root":"movies","path":""}],"season":1}`,
		`{"targets":[{"root":"movies","path":""}]}{}`,
	} {
		callLibrary(t, handler, http.MethodPost, "/refresh/mediainfo", invalid, http.StatusBadRequest, nil)
	}
	callLibrary(t, handler, http.MethodPost, "/refresh/mediainfo",
		`{"targets":[{"root":"movies","path":"unknown.mkv","kind":"file"}]}`, http.StatusAccepted, nil)
	if progress := waitForMediaInfoRefresh(t, handler); progress.Total != 0 || progress.Processed != 0 || progress.Error != nil || progress.RefreshedAt != nil {
		t.Fatalf("unexpected progress for file absent from the inventory: %+v", progress)
	}
}
