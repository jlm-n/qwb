//go:build unix

package youtube

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type testMediaInfoScanJob struct {
	ID        int64  `json:"id"`
	SourceID  int64  `json:"sourceId"`
	Season    *int   `json:"season"`
	Status    string `json:"status"`
	Total     int    `json:"total"`
	Completed int    `json:"completed"`
	Analyzed  int    `json:"analyzed"`
	Skipped   int    `json:"skipped"`
	Failed    int    `json:"failed"`
}

func TestYouTubeMediaInfoScanScopesSeasonsAndRechecksCachedFiles(t *testing.T) {
	bin := t.TempDir()
	media := t.TempDir()
	calls := filepath.Join(bin, "calls")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	if err := os.WriteFile(filepath.Join(bin, "mediainfo"), []byte(`#!/bin/sh
printf '%s\n' call >> "${0%/*}/calls"
if [ "$1" = '--Output=JSON' ]; then
  printf '%s\n' '{"media":{"track":[{"@type":"Video","Format":"HEVC"}]}}'
else
  printf 'General\nComplete name : %s\n' "$1"
fi
`), 0o700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{MediaRoot: media, Binary: filepath.Join(bin, "missing-yt-dlp")})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	base := sourcePath(source.ID)
	request[Source](t, handler, http.MethodPut, base+"/folder", map[string]string{"folder": "Channel"}, http.StatusOK)
	changed := "Channel/Season.2021/Original-[" + sampleID + "].mkv"
	otherCopy := "Channel/Season.2022/Alternate-[" + sampleID + "].mp4"
	missing := "Channel/Season.2023/PreviouslyPresent-[" + secondID + "].mp4"
	undated := "Channel/Undated-[Undated0001].mkv"
	for _, path := range []string{changed, otherCopy, missing, undated} {
		fixtureLocalVideo(t, media, path)
	}
	if _, err := service.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.ExecContext(t.Context(), `INSERT INTO source_videos(source_id, video_id, position, title, channel, air_date)
		VALUES (?, ?, 0, 'Published in 2024', '', '2024-06-07')`, source.ID, sampleID); err != nil {
		t.Fatal(err)
	}
	// This video is present on disk but outside the scanned inventory. MediaInfo should not discover it.
	fixtureLocalVideo(t, media, "Channel/Season.2024/Unindexed-[Unindexed01].mp4")
	endpoint := base + "/media-info/scan"
	request[any](t, handler, http.MethodGet, endpoint, nil, http.StatusNoContent)
	var lastID int64
	run := func(body map[string]int, wantState string, total, analyzed, skipped, failed int) {
		t.Helper()
		queued := request[testMediaInfoScanJob](t, handler, http.MethodPost, endpoint, body, http.StatusAccepted)
		if queued.ID <= lastID || queued.SourceID != source.ID {
			t.Fatalf("expected a new job for source %d, got %+v", source.ID, queued)
		}
		lastID = queued.ID
		job := waitForYouTubeMediaInfoScan(t, handler, endpoint, queued.ID)
		if job.Status != wantState || job.Total != total || job.Completed != total || job.Analyzed != analyzed || job.Skipped != skipped || job.Failed != failed {
			t.Fatalf("unexpected result for scope %v: %+v", body, job)
		}
		if season, scoped := body["season"]; scoped {
			if job.Season == nil || *job.Season != season {
				t.Fatalf("season %d was not retained: %+v", season, job)
			}
		} else if job.Season != nil {
			t.Fatalf("expected whole-source scope: %+v", job)
		}
	}
	callCount := func() int {
		t.Helper()
		log, err := os.ReadFile(calls)
		if err != nil {
			t.Fatal(err)
		}
		return len(strings.Fields(string(log)))
	}
	season := map[string]int{"season": 2024}
	run(season, "succeeded", 2, 2, 0, 0)
	initialCalls := callCount()
	run(season, "succeeded", 2, 0, 2, 0)
	if after := callCount(); after != initialCalls {
		t.Fatalf("an unchanged season invoked MediaInfo again: %d → %d", initialCalls, after)
	}
	changedContents := []byte("new synthetic fixture contents")
	if err := os.WriteFile(filepath.Join(media, changed), changedContents, 0o600); err != nil {
		t.Fatal(err)
	}
	run(season, "succeeded", 2, 1, 1, 0)
	if after := callCount(); after <= initialCalls {
		t.Fatalf("a changed indexed file did not invoke MediaInfo: %d → %d", initialCalls, after)
	}
	var size int64
	if err := service.db.QueryRowContext(t.Context(), `SELECT size FROM source_files WHERE source_id = ? AND path = ?`, source.ID, changed).Scan(&size); err != nil || size != int64(len(changedContents)) {
		t.Fatalf("inventory did not capture the changed file without re-indexing the source: %d, %v", size, err)
	}
	sameSizeChange := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(media, otherCopy), sameSizeChange, sameSizeChange); err != nil {
		t.Fatal(err)
	}
	run(season, "succeeded", 2, 1, 1, 0)
	run(map[string]int{"season": 0}, "succeeded", 1, 1, 0, 0)
	run(map[string]int{}, "succeeded", 4, 1, 3, 0)
	if err := os.Remove(filepath.Join(media, missing)); err != nil {
		t.Fatal(err)
	}
	run(map[string]int{}, "succeeded", 4, 0, 3, 1)
	run(map[string]int{"season": 2023}, "failed", 1, 0, 0, 1)
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, base+"/videos", nil, http.StatusOK)
	got := map[string]bool{}
	for _, video := range videos.Videos {
		for _, file := range video.LocalFiles {
			got[file.Path] = strings.Contains(string(file.MediaInfo), `"H265"`)
		}
	}
	for _, path := range []string{changed, otherCopy, undated} {
		if !got[path] {
			t.Errorf("MediaInfo codec was not saved for %q: %v", path, got)
		}
	}
}

func waitForYouTubeMediaInfoScan(t *testing.T, handler http.Handler, endpoint string, id int64) testMediaInfoScanJob {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		job := request[testMediaInfoScanJob](t, handler, http.MethodGet, endpoint, nil, http.StatusOK)
		if job.ID != id {
			t.Fatalf("expected to poll job %d, got %+v", id, job)
		}
		if job.Status == "succeeded" || job.Status == "failed" {
			return job
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for job: %+v", job)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
