//go:build unix

package youtube

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestYouTubeDownloadWorkersRespectConcurrencyAndDeduplicate(t *testing.T) {
	media := t.TempDir()
	gates := t.TempDir()
	t.Setenv("QWB_TEST_DOWNLOAD_WORKER_GATES", gates)
	executable := filepath.Join(t.TempDir(), "yt-dlp")
	if err := os.WriteFile(executable, []byte(`#!/bin/sh
set -eu
for arg do
  case "$arg" in
    'https://www.youtube.com/watch?v='*) id=${arg##*=} ;;
  esac
done
: > "$QWB_TEST_DOWNLOAD_WORKER_GATES/$id.started"
while [ ! -f "$QWB_TEST_DOWNLOAD_WORKER_GATES/$id.release" ]; do sleep 0.02; done
exit 3
`), 0700); err != nil {
		t.Fatal(err)
	}
	const thirdID = "Later000001"
	const fourthID = "Later000002"
	store := testService(t, Options{Binary: executable, MediaRoot: media, DownloadConcurrency: 2,
		Probe: func(context.Context, string, int) (ProbeResult, error) {
			return ProbeResult{Videos: []Video{{ID: sampleID}, {ID: secondID}, {ID: thirdID}, {ID: fourthID}}}, nil
		},
	})
	handler := store.Handler()
	sourceWithFolder := func(channel string) Source {
		t.Helper()
		source := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
			"url": "https://youtube.com/@" + channel, "paused": true, "limit": 4,
		}, http.StatusCreated)
		source = request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": channel}, http.StatusOK)
		verify := request[Job](t, handler, http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
		waitForJob(t, handler, verify.ID, "succeeded")
		return source
	}
	source := sourceWithFolder("First")
	other := sourceWithFolder("Second")
	post := func(source Source, id string) DownloadJob {
		t.Helper()
		return request[DownloadJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/videos/"+id+"/download", nil, http.StatusAccepted)
	}
	waitStarted := func(id string) {
		t.Helper()
		deadline := time.Now().Add(4 * time.Second)
		for {
			_, err := os.Stat(filepath.Join(gates, id+".started"))
			if err == nil {
				return
			}
			if !errors.Is(err, os.ErrNotExist) || time.Now().After(deadline) {
				t.Fatalf("download %s did not start: %v", id, err)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	assertQueued := func(id int64) {
		t.Helper()
		job := request[DownloadJob](t, handler, http.MethodGet, fmt.Sprintf("/download-jobs/%d", id), nil, http.StatusOK)
		if job.Status != "queued" {
			t.Fatalf("expected a queued download, got %+v", job)
		}
	}
	release := func(id string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(gates, id+".release"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	first := post(source, sampleID)
	second := post(source, secondID)
	third := post(source, thirdID)
	fourth := post(other, fourthID)
	waitStarted(sampleID)
	waitStarted(secondID)
	assertQueued(third.ID)
	assertQueued(fourth.ID)
	if duplicate := post(source, sampleID); duplicate.ID != first.ID {
		t.Fatalf("request for the same source created another job: %+v", duplicate)
	}
	request[map[string]string](t, handler, http.MethodPost, sourcePath(other.ID)+"/videos/"+sampleID+"/download", nil, http.StatusConflict)
	release(sampleID)
	waitStarted(thirdID)
	assertQueued(fourth.ID)
	release(secondID)
	waitStarted(fourthID)
	release(thirdID)
	release(fourthID)
	for _, job := range []DownloadJob{first, second, third, fourth} {
		waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	}
}
