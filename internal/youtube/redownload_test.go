package youtube

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestRedownloadFetchesAgainAndPreservesExistingVersions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	calls := filepath.Join(t.TempDir(), "calls")
	t.Setenv("QWB_TEST_REDOWNLOAD_CALLS", calls)
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
if [ -f "$QWB_TEST_REDOWNLOAD_CALLS" ]; then
  printf '%s\n' 'updated video bytes' > video.mkv
else
  printf '%s\n' 'original video bytes' > video.mkv
  printf '%s\n' 'invalid thumbnail bytes' > video.png
fi
printf '%s\n' download >> "$QWB_TEST_REDOWNLOAD_CALLS"
printf '%s\n' 'QWB_FILE "video.mkv"' 'QWB_DATE "20231231"'
`)
	base := sourcePath(source.ID)
	endpoint := base + "/videos/" + sampleID + "/download"
	season := filepath.Join(root, source.LocalFolder, "Season.2023")
	if err := os.MkdirAll(season, 0755); err != nil {
		t.Fatal(err)
	}
	const userHint = "Title: User supplied title\n"
	if err := os.WriteFile(filepath.Join(season, ".plexmatch"), []byte(userHint), 0644); err != nil {
		t.Fatal(err)
	}
	for i, target := range []string{endpoint, endpoint + "?redownload=1", endpoint + "?redownload=1"} {
		job := request[DownloadJob](t, handler, http.MethodPost, target, nil, http.StatusAccepted)
		finished := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status != "queued" && job.Status != "running" })
		if finished.Status != "succeeded" {
			t.Fatalf("download %d failed: %+v", i, finished)
		}
		request[map[string]string](t, handler, http.MethodPost, endpoint, nil, http.StatusConflict)
	}
	invocations, err := os.ReadFile(calls)
	if err != nil || len(strings.Fields(string(invocations))) != 3 {
		t.Fatalf("each requested redownload must run yt-dlp: %q, %v", invocations, err)
	}
	if hints, err := os.ReadFile(filepath.Join(season, ".plexmatch")); err != nil || string(hints) != userHint {
		t.Fatalf("existing Plex hints were changed: %q, %v", hints, err)
	}
	entries, err := filepath.Glob(filepath.Join(season, "*.mkv"))
	if err != nil || len(entries) != 2 {
		t.Fatalf("changed output should add one version, identical output should be reused: %v, %v", entries, err)
	}
	versions := make(map[string]bool)
	for _, entry := range entries {
		content, err := os.ReadFile(entry)
		if err != nil {
			t.Fatal(err)
		}
		versions[string(content)] = true
		data, err := os.ReadFile(strings.TrimSuffix(entry, ".mkv") + ".nfo")
		if err != nil || !strings.Contains(string(data), "<episode>1231000001</episode>") {
			t.Fatalf("a redownload changed the episode number: %q, %v", data, err)
		}
	}
	if !versions["original video bytes\n"] || !versions["updated video bytes\n"] {
		t.Fatalf("existing version was not preserved: %v", versions)
	}
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, base+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || videos.Videos[0].ID != sampleID || !videos.Videos[0].Archived || len(videos.Videos[0].LocalFiles) != 2 {
		t.Fatalf("versions should share the same archived episode: %+v", videos)
	}
	for _, file := range videos.Videos[0].LocalFiles {
		query := url.Values{"path": {file.Path}}
		request[any](t, handler, http.MethodDelete, base+"/files?"+query.Encode(), nil, http.StatusNoContent)
	}
	videos = request[struct{ Videos []Video }](t, handler, http.MethodGet, base+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || !videos.Videos[0].Archived || len(videos.Videos[0].LocalFiles) != 0 {
		t.Fatalf("deleting the files should preserve the archived episode: %+v", videos)
	}
	job := request[DownloadJob](t, handler, http.MethodPost, endpoint+"?redownload=1", nil, http.StatusAccepted)
	finished := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status != "queued" && job.Status != "running" })
	if finished.Status != "succeeded" {
		t.Fatalf("could not redownload after deleting the episode files: %+v", finished)
	}
	entries, err = filepath.Glob(filepath.Join(season, "*.mkv"))
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected the redownloaded file to be published again: %v, %v", entries, err)
	}
}
