//go:build unix

package youtube

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

func TestYouTubeMediaInfoReadsIndexedFileAndKeepsTagsUntilItChanges(t *testing.T) {
	fixtureBin := t.TempDir()
	fixtureMediaInfo := filepath.Join(fixtureBin, "mediainfo")
	if err := os.WriteFile(fixtureMediaInfo, []byte(`#!/bin/sh
if [ "$1" = '--Output=JSON' ]; then
  printf '%s\n' '{"media":{"track":[{"@type":"Video","Format":"HEVC"},{"@type":"Audio","Language":"fr"}]}}'
else
  printf 'General\nComplete name : %s\nDuration : 3 s\n' "$1"
fi
`), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fixtureBin+string(os.PathListSeparator)+os.Getenv("PATH"))
	media := t.TempDir()
	s := testService(t, Options{MediaRoot: media, Binary: filepath.Join(fixtureBin, "missing-yt-dlp")})
	handler := s.Handler()
	if status := request[map[string]bool](t, handler, http.MethodGet, "/status", nil, http.StatusOK); !status["mediaInfoAvailable"] {
		t.Fatal("MediaInfo should be available on this fixture")
	}
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	folder := "Channel"
	name := "Example-[" + sampleID + "].mkv"
	path := folder + "/Season.2025/" + name
	fixtureLocalVideo(t, media, path)
	request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": folder}, http.StatusOK)
	if _, err := s.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	// An inventory row created before the migration has neither field.
	if _, err := s.db.ExecContext(t.Context(), `UPDATE source_files SET identity = '', modified_at = ''`); err != nil {
		t.Fatal(err)
	}
	endpoint := sourcePath(source.ID) + "/media-info"
	request[map[string]string](t, handler, http.MethodPost, endpoint, mediaInfoTarget{Path: "../Outside.mkv"}, http.StatusBadRequest)
	request[map[string]string](t, handler, http.MethodPost, endpoint, mediaInfoTarget{Path: "Channel/Unindexed.mkv"}, http.StatusNotFound)
	report := request[mediaInfoResult](t, handler, http.MethodPost, endpoint, mediaInfoTarget{Path: path}, http.StatusOK)
	if !report.Saved || report.Name != name || !strings.Contains(report.Text, "Complete name : "+name) {
		t.Fatalf("expected a saved report for the indexed file: %+v", report)
	}
	if err := os.Remove(fixtureMediaInfo); err != nil {
		t.Fatal(err)
	}
	cached := request[mediaInfoResult](t, handler, http.MethodPost, endpoint, mediaInfoTarget{Path: path, PreferSaved: true}, http.StatusOK)
	if cached.Text != report.Text {
		t.Fatalf("saved report changed: %+v", cached)
	}
	if _, err := s.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	videos, err := s.listVideos(t.Context(), source.ID)
	if err != nil || len(videos) != 1 || len(videos[0].LocalFiles) != 1 {
		t.Fatalf("expected the indexed episode: %v, %v", videos, err)
	}
	var tags mediaanalysis.Tags
	if err := json.Unmarshal(videos[0].LocalFiles[0].MediaInfo, &tags); err != nil || len(tags.VideoCodecs) != 1 || tags.VideoCodecs[0] != "H265" ||
		len(tags.Audio) != 1 || tags.Audio[0] != "fr" {
		t.Fatalf("expected saved tags after a rescan of the unchanged file: %+v, %v", tags, err)
	}
	file := filepath.Join(media, filepath.FromSlash(path))
	changed := time.Now().Add(time.Hour)
	if err := os.Chtimes(file, changed, changed); err != nil {
		t.Fatal(err)
	}
	request[map[string]string](t, handler, http.MethodPost, endpoint, mediaInfoTarget{Path: path}, http.StatusConflict)
	if _, err := s.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	videos, err = s.listVideos(t.Context(), source.ID)
	if err != nil || len(videos) != 1 || len(videos[0].LocalFiles) != 1 || len(videos[0].LocalFiles[0].MediaInfo) != 0 {
		t.Fatalf("stale tags were retained after the file changed: %v, %v", videos, err)
	}
}
