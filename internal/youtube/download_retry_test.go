package youtube

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func retryDownloadFixture(t *testing.T, script string) (string, *Service, Source) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	media := t.TempDir()
	binary := filepath.Join(t.TempDir(), "yt-dlp")
	if err := os.WriteFile(binary, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{MediaRoot: media, Binary: binary, DownloadConcurrency: 1,
		Probe: func(context.Context, string, int) (ProbeResult, error) {
			return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Retry fixture"}, {ID: secondID, Title: "Second fixture"}}}, nil
		},
	})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@RetryFixture", true)
	source = request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Fixture"}, http.StatusOK)
	verification := request[Job](t, handler, http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, verification.ID, "succeeded")
	return media, service, source
}

func waitForDownloadRetry(t *testing.T, handler http.Handler, id int64, attempt int, since time.Time, delay time.Duration) DownloadJob {
	t.Helper()
	job := waitForDownload(t, handler, id, func(job DownloadJob) bool { return job.Status == "retrying" && job.Attempt >= attempt })
	if job.Attempt != attempt || job.MaxAttempts != 3 || job.RetryAt == nil || job.Error == "" {
		t.Fatalf("unexpected retry status: %+v", job)
	}
	if job.RetryAt.Before(since.Add(delay-time.Second)) || job.RetryAt.After(time.Now().Add(delay+time.Second)) {
		t.Fatalf("retry at %s does not match the %s backoff", job.RetryAt, delay)
	}
	return job
}

func makeDownloadRetryDue(t *testing.T, service *Service, id int64) {
	t.Helper()
	result, err := service.db.ExecContext(t.Context(), `UPDATE download_queue_jobs SET retry_at=? WHERE id=? AND status='retrying'`,
		time.Now().UnixMilli()-1, id)
	if err != nil {
		t.Fatal(err)
	}
	if count, err := result.RowsAffected(); err != nil || count != 1 {
		t.Fatalf("expected one delayed retry to become due, got %d: %v", count, err)
	}
	service.downloads.wakeWorkers()
}

func TestManualDownloadRetriesAfterTransientFailure(t *testing.T) {
	controlDir := t.TempDir()
	gate := filepath.Join(controlDir, "continue")
	firstRun := filepath.Join(controlDir, "first-run")
	t.Setenv("QWB_TEST_RETRY_GATE", gate)
	t.Setenv("QWB_TEST_FIRST_RUN", firstRun)
	media, service, source := retryDownloadFixture(t, `#!/bin/sh
set -eu
for arg do
  case "$arg" in
    'https://www.youtube.com/watch?v='*) id=${arg##*=} ;;
  esac
done
if [ "$id" = 'AbCdEfGhIj0' ]; then
  if [ ! -f "$QWB_TEST_FIRST_RUN" ]; then
    printf '%s\n' 'QWB_PROGRESS 80 100 NA'
    printf '%s\n' 'partial fixture' > video.mp4.part
    : > "$QWB_TEST_FIRST_RUN"
    printf '%s\n' 'ERROR: unable to download video data: HTTP Error 503: Service Unavailable' >&2
    exit 1
  fi
  [ ! -e video.mp4.part ]
  printf '%s\n' 'QWB_PROGRESS 10 100 NA'
  while [ ! -f "$QWB_TEST_RETRY_GATE" ]; do sleep 0.02; done
fi
printf '%s\n' 'fixture media' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20240312"'
`)
	handler := service.Handler()
	post := func(videoID string) DownloadJob {
		t.Helper()
		return request[DownloadJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/videos/"+videoID+"/download", nil, http.StatusAccepted)
	}
	started := time.Now()
	job := post(sampleID)
	waiting := waitForDownloadRetry(t, handler, job.ID, 1, started, time.Minute)
	if !strings.Contains(waiting.Error, "HTTP Error 503") {
		t.Fatalf("retry hid the error: %+v", waiting)
	}
	if duplicate := post(sampleID); duplicate.ID != job.ID || duplicate.Status != "retrying" {
		t.Fatalf("a second request created a new download while waiting: %+v", duplicate)
	}
	recent := request[struct{ Jobs []DownloadJob }](t, handler, http.MethodGet, sourcePath(source.ID)+"/downloads", nil, http.StatusOK)
	if len(recent.Jobs) != 1 || recent.Jobs[0].ID != job.ID || recent.Jobs[0].Status != "retrying" {
		t.Fatalf("the retry cannot be restored on reopening the source: %+v", recent)
	}
	service.downloads.wakeWorkers()
	beforeDue := request[DownloadJob](t, handler, http.MethodGet, fmt.Sprintf("/download-jobs/%d", job.ID), nil, http.StatusOK)
	if beforeDue.Status != "retrying" || beforeDue.Attempt != 1 {
		t.Fatalf("retry started before it was due: %+v", beforeDue)
	}
	files, err := filepath.Glob(filepath.Join(media, source.LocalFolder, "*", "*.mp4"))
	if err != nil || len(files) != 0 {
		t.Fatalf("failed attempt published files: %v, %v", files, err)
	}

	// Waiting for retry leaves the only worker available for a different video.
	other := post(secondID)
	waitForDownload(t, handler, other.ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	makeDownloadRetryDue(t, service, job.ID)
	second := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool {
		return job.Status == "running" && job.Attempt == 2 && job.Progress != nil
	})
	if *second.Progress != 9.5 {
		t.Fatalf("retry inherited progress from the failed attempt: %+v", second)
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	finished := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	if finished.Attempt != 2 || finished.RetryAt != nil || finished.Error != "" {
		t.Fatalf("success retained a pending retry or an old error: %+v", finished)
	}
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	for _, video := range videos.Videos {
		if video.ID == sampleID && video.Archived && len(video.LocalFiles) == 1 {
			return
		}
	}
	t.Fatalf("the successful retry did not publish and archive the video once: %+v", videos)
}

func TestManualDownloadStopsAfterThreeTransientAttempts(t *testing.T) {
	_, service, source := retryDownloadFixture(t, `#!/bin/sh
printf '%s\n' 'ERROR: unable to download video data: HTTP Error 429: Too Many Requests' >&2
exit 1
`)
	handler := service.Handler()
	endpoint := sourcePath(source.ID) + "/videos/" + sampleID + "/download"
	since := time.Now()
	job := request[DownloadJob](t, handler, http.MethodPost, endpoint, nil, http.StatusAccepted)
	for i, delay := range []time.Duration{time.Minute, 5 * time.Minute} {
		waitForDownloadRetry(t, handler, job.ID, i+1, since, delay)
		since = time.Now()
		makeDownloadRetryDue(t, service, job.ID)
	}
	failed := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if failed.Attempt != 3 || failed.MaxAttempts != 3 || failed.RetryAt != nil {
		t.Fatalf("the retry budget did not stop the job: %+v", failed)
	}
	service.downloads.wakeWorkers()
	final := request[DownloadJob](t, handler, http.MethodGet, fmt.Sprintf("/download-jobs/%d", job.ID), nil, http.StatusOK)
	if final.Status != "failed" || final.Attempt != 3 {
		t.Fatalf("a terminal job was requeued: %+v", final)
	}
	manualRetry := request[DownloadJob](t, handler, http.MethodPost, endpoint, nil, http.StatusAccepted)
	if manualRetry.ID == job.ID {
		t.Fatalf("a manual retry after terminal failure must begin a new job: %+v", manualRetry)
	}
	waitForDownloadRetry(t, handler, manualRetry.ID, 1, time.Now(), time.Minute)
}

func TestManualDownloadDoesNotRetryPermanentYtDLPErrors(t *testing.T) {
	for name, diagnostic := range map[string]string{
		"sign-in": "Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.",
		"private": "Private video. Sign in if you've been granted access to this video.",
		"deleted": "Video unavailable. This video has been removed by the uploader",
		"format":  "Requested format is not available. Use --list-formats for a list of available formats",
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("QWB_TEST_RETRY_DIAGNOSTIC", diagnostic)
			_, service, source := retryDownloadFixture(t, `#!/bin/sh
printf 'ERROR: [youtube] AbCdEfGhIj0: %s\n' "$QWB_TEST_RETRY_DIAGNOSTIC" >&2
exit 1
`)
			handler := service.Handler()
			job := request[DownloadJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/videos/"+sampleID+"/download", nil, http.StatusAccepted)
			failed := waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
			if failed.Attempt != 1 || failed.RetryAt != nil || !strings.Contains(failed.Error, diagnostic) {
				t.Fatalf("permanent error was scheduled for retry or hidden: %+v", failed)
			}
		})
	}
}
