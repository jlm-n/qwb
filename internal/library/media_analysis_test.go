//go:build unix

package library

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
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
	if err := os.Remove(binary); err != nil {
		t.Fatal(err)
	}
	report.Saved = false
	callLibrary(t, handler, http.MethodPost, "/mediainfo", body+`,"preferSaved":true}`, http.StatusOK, &report)
	if report.Saved || report.Name != "film.mkv" {
		t.Fatalf("unexpected cached result: %+v", report)
	}
	callLibrary(t, handler, http.MethodPost, "/refresh/mediainfo", `{"root":"movies"}`, http.StatusAccepted, nil)
	var progress mediaInfoRefresh
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		callLibrary(t, handler, http.MethodGet, "/mediainfo/refresh", "", http.StatusOK, &progress)
		if !progress.Running {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if progress.Running || progress.Total != 1 || progress.Processed != 1 || progress.Skipped != 1 || progress.Failed != 0 {
		t.Fatalf("unexpected MediaInfo progress: %+v", progress)
	}
}
