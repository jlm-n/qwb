package youtube

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestManualDownloadPublishesOnceWithExactDate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	gate := filepath.Join(t.TempDir(), "continue")
	t.Setenv("QWB_TEST_DOWNLOAD_GATE", gate)
	builder := `#!/bin/sh
set -eu
seen_watch=false
seen_no_playlist=false
seen_no_config=false
for arg do
  case "$arg" in
    'https://www.youtube.com/watch?v=AbCdEfGhIj0') seen_watch=true ;;
    --no-playlist) seen_no_playlist=true ;;
    --ignore-config) seen_no_config=true ;;
    --yes-playlist|--write-thumbnail|--exec|--cookies|--download-archive) exit 7 ;;
  esac
done
[ "$seen_watch" = true ]
[ "$seen_no_playlist" = true ]
[ "$seen_no_config" = true ]
printf '%s\n' 'QWB_PROGRESS 240 800 NA'
while [ ! -f "$QWB_TEST_DOWNLOAD_GATE" ]; do sleep 0.02; done
printf '%s\n' 'QWB_POSTPROCESS'
printf 'synthetic video bytes\n' > video.mp4
printf 'QWB_FILE "%s/video.mp4"\n' "$(pwd -P)"
printf '%s\n' 'QWB_DATE "20231231"'
`
	root, handler, source := downloadFixture(t, builder)
	destination := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	request[map[string]string](t, handler, http.MethodPost, fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, secondID), nil, http.StatusNotFound)
	job := request[DownloadJob](t, handler, http.MethodPost, destination, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Progress != nil })
	if job.Status != "running" || *job.Progress != 28.5 {
		t.Fatalf("unexpected progress: %+v", job)
	}
	duplicate := request[DownloadJob](t, handler, http.MethodPost, destination, nil, http.StatusAccepted)
	if duplicate.ID != job.ID {
		t.Fatalf("duplicate download queued with ID %d instead of %d", duplicate.ID, job.ID)
	}
	active := request[struct {
		Jobs []DownloadJob `json:"jobs"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/downloads", nil, http.StatusOK)
	if len(active.Jobs) != 1 || active.Jobs[0].ID != job.ID || active.Jobs[0].Status != "running" {
		t.Fatalf("could not resume the running download on opening the source: %+v", active)
	}
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	if job.Progress == nil || *job.Progress != 100 {
		t.Fatalf("missing final progress: %+v", job)
	}
	season := filepath.Join(root, "Example", "Season.2023")
	files, err := os.ReadDir(season)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 || files[0].Name() != "2023-12-31 Manual Fixture-[AbCdEfGhIj0].mp4" {
		t.Fatalf("unexpected season files: %v", files)
	}
	body, err := os.ReadFile(filepath.Join(season, files[0].Name()))
	if err != nil || string(body) != "synthetic video bytes\n" {
		t.Fatalf("publication did not preserve the synthetic payload: %v", err)
	}
	videos := request[struct {
		Videos []Video `json:"videos"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 {
		t.Fatalf("unexpected video results: %+v", videos)
	}
	video := videos.Videos[0]
	if !video.Archived || video.AirDate != "2023-12-31" || video.DateApproximate || len(video.LocalFiles) != 1 {
		t.Fatalf("completed download not reflected in video inventory: %+v", video)
	}
	request[map[string]string](t, handler, http.MethodPost, destination, nil, http.StatusConflict)
}

func TestManualDownloadRejectsSymlinkDestinationAndKeepsArchiveUnchanged(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture and symlinks")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'synthetic fixture bytes\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "Example", "Season.2023")); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	job := request[DownloadJob](t, handler, http.MethodPost, path, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if !strings.Contains(job.Error, "destination") {
		t.Fatalf("expected destination failure, got %+v", job)
	}
	files, err := os.ReadDir(outside)
	if err != nil || len(files) != 0 {
		t.Fatalf("symlink target changed: %v, %v", files, err)
	}
	videos := request[struct {
		Videos []Video `json:"videos"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || videos.Videos[0].Archived {
		t.Fatalf("failed download changed archive: %+v", videos)
	}
}

func TestManualDownloadDoesNotReplaceAnUnindexedFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'new fixture bytes\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`)
	season := filepath.Join(root, "Example", "Season.2023")
	if err := os.Mkdir(season, 0700); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(season, "2023-12-31 Manual Fixture-[AbCdEfGhIj0].mp4")
	if err := os.WriteFile(existing, []byte("existing video"), 0600); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	job := request[DownloadJob](t, handler, http.MethodPost, path, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if job.Error != errVideoOnDisk.Error() {
		t.Fatalf("unexpected result for conflicting path: %+v", job)
	}
	retained, err := os.ReadFile(existing)
	if err != nil || string(retained) != "existing video" {
		t.Fatalf("existing video was overwritten: %v", err)
	}
	contents, err := os.ReadDir(season)
	if err != nil || len(contents) != 1 {
		t.Fatalf("failed download left extra files: %v, %v", contents, err)
	}
}

const automaticDownloadScript = `#!/bin/sh
set -eu
printf '%s\n' 'QWB_PROGRESS 240 800 NA'
while [ ! -f "$QWB_TEST_DOWNLOAD_GATE" ]; do sleep 0.02; done
printf 'automatic synthetic fixture\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`

func TestAutomaticDownloadIgnoresArchivedAndLocalVideos(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	for _, state := range []string{"archive", "another-source", "unindexed-file"} {
		t.Run(state, func(t *testing.T) {
			root, store, source := automaticQueueFixture(t)
			switch state {
			case "archive":
				if _, err := store.db.ExecContext(t.Context(), "INSERT INTO archive(video_id) VALUES (?)", sampleID); err != nil {
					t.Fatal(err)
				}
			case "another-source":
				other := testSource(t, store.Handler(), "https://youtube.com/@OtherFolder", true)
				folder := filepath.Join(root, "Other")
				if err := os.Mkdir(folder, 0o700); err != nil {
					t.Fatal(err)
				}
				writeAutomaticFixtureFile(t, folder)
				if _, err := store.setLocalFolder(t.Context(), other.ID, "Other"); err != nil {
					t.Fatal(err)
				}
				if _, err := store.scanLocal(t.Context(), other.ID); err != nil {
					t.Fatal(err)
				}
			case "unindexed-file":
				writeAutomaticFixtureFile(t, filepath.Join(root, "Example"))
			}
			job, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID)
			if state == "unindexed-file" {
				if err != nil {
					t.Fatal(err)
				}
				job = waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Skipped })
				if !job.Automatic || job.Progress != nil {
					t.Fatalf("an unindexed video was transferred: %+v", job)
				}
			} else if !errors.Is(err, errAutomaticSatisfied) {
				t.Fatalf("queued an automatic download instead of reusing existing media: %+v, %v", job, err)
			}
			if state == "archive" {
				if _, err := store.queueDownload(t.Context(), source.ID, sampleID); err != nil {
					t.Fatalf("an archive entry should not prevent an explicit manual download: %v", err)
				}
			}
		})
	}
}

func TestAutomaticDownloadRechecksPublicationAfterPauseOrImport(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	for _, change := range []string{"pause", "archive"} {
		t.Run(change, func(t *testing.T) {
			root, store, source := automaticQueueFixture(t)
			gate := filepath.Join(t.TempDir(), "publish-gate")
			t.Setenv("QWB_TEST_DOWNLOAD_GATE", gate)
			if _, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID, source.folderRevision-1); !errors.Is(err, errLocalFolderChanged) {
				t.Fatalf("an old folder revision was accepted: %v", err)
			}
			job, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID, source.folderRevision)
			if err != nil {
				t.Fatal(err)
			}
			waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Progress != nil })
			duplicate, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID)
			if err != nil || duplicate.ID != job.ID {
				t.Fatalf("unexpected duplicate automatic job: %+v, %v", duplicate, err)
			}
			if change == "pause" {
				other := testSource(t, store.Handler(), "https://youtube.com/@DuplicateDownload", true)
				if err := os.Mkdir(filepath.Join(root, "Other"), 0o700); err != nil {
					t.Fatal(err)
				}
				if _, err := store.setLocalFolder(t.Context(), other.ID, "Other"); err != nil {
					t.Fatal(err)
				}
				verification := request[Job](t, store.Handler(), http.MethodPost, sourcePath(other.ID)+"/verify", nil, http.StatusAccepted)
				waitForJob(t, store.Handler(), verification.ID, "succeeded")
				if _, err := store.queueDownload(t.Context(), other.ID, sampleID); !errors.Is(err, errAutomaticBusy) {
					t.Fatalf("allowed a duplicate while an automatic download was active: %v", err)
				}
				request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID), map[string]bool{"paused": true}, http.StatusOK)
			} else {
				if _, err := store.db.ExecContext(t.Context(), "INSERT INTO archive(video_id) VALUES (?)", sampleID); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(gate, nil, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Skipped })
			if files, err := filepath.Glob(filepath.Join(root, "Example", "*", "*.mp4")); err != nil || len(files) != 0 {
				t.Fatalf("a disabled or previously archived job published a video: %v, %v", files, err)
			}
		})
	}
}

func writeAutomaticFixtureFile(t *testing.T, folder string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(folder, "Original-["+sampleID+"].mp4"), []byte("fixture media"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func automaticQueueFixture(t *testing.T) (string, *Service, Source) {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "Example"), 0o700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "fixture-yt-dlp")
	if err := os.WriteFile(binary, []byte(automaticDownloadScript), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("QWB_TEST_DOWNLOAD_GATE", filepath.Join(t.TempDir(), "unused-gate"))
	store := testService(t, Options{Binary: binary, MediaRoot: root, Probe: func(context.Context, string, int) (ProbeResult, error) {
		return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Automatic Fixture"}}}, nil
	}})
	source := testSource(t, store.Handler(), "https://youtube.com/@AutomaticDownload", true)
	source = request[Source](t, store.Handler(), http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verification := request[Job](t, store.Handler(), http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, store.Handler(), verification.ID, "succeeded")
	source, err := readSource(t.Context(), store.db, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), `INSERT INTO automatic_pending(source_id,video_id,not_before,leased_folder_revision)
		VALUES (?,?,?,?)`, source.ID, sampleID, time.Now().Add(time.Hour).Unix(), source.folderRevision); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), `UPDATE sources SET automatic_checked_at=?,automatic_baselined=1
		WHERE id=?`, time.Now().Unix(), source.ID); err != nil {
		t.Fatal(err)
	}
	request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID), map[string]any{"paused": false, "intervalSeconds": 3600}, http.StatusOK)
	source, err = readSource(t.Context(), store.db, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	return root, store, source
}

func downloadFixture(t *testing.T, script string) (string, http.Handler, Source) {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "Example"), 0700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "fixture-dlp")
	if err := os.WriteFile(binary, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{
		Binary: binary, MediaRoot: root, Probe: func(context.Context, string, int) (ProbeResult, error) {
			return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Manual / Fixture", AirDate: "2021-01-02", DateApproximate: true}}}, nil
		},
	})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	source = request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verification := request[Job](t, handler, http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, verification.ID, "succeeded")
	return root, handler, source
}

func waitForDownload(t *testing.T, handler http.Handler, id int64, done func(DownloadJob) bool) DownloadJob {
	t.Helper()
	timeout := time.After(5 * time.Second)
	for {
		job := request[DownloadJob](t, handler, http.MethodGet, fmt.Sprintf("/download-jobs/%d", id), nil, http.StatusOK)
		if done(job) {
			return job
		}
		if job.Status == "succeeded" || job.Status == "failed" {
			t.Fatalf("unexpected terminal download: %+v", job)
		}
		select {
		case <-timeout:
			t.Fatalf("download did not reach expected state: %+v", job)
		case <-time.After(5 * time.Millisecond):
		}
	}
}
