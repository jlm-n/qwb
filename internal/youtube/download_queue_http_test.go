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

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

func TestDownloadQueueRetainsManualJobsAndPauseAcrossRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	scratch := t.TempDir()
	root := filepath.Join(scratch, "media")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(scratch, "yt-dlp")
	if err := os.WriteFile(binary, []byte(`#!/bin/sh
printf '%s\n' 'fixture media' > video.mkv
printf '%s\n' 'QWB_FILE "video.mkv"' 'QWB_DATE "20240312"'
`), 0700); err != nil {
		t.Fatal(err)
	}
	open := func() *Service {
		t.Helper()
		service, err := Open(filepath.Join(scratch, "youtube.sqlite"), Options{Binary: binary, MediaRoot: root,
			Probe: func(context.Context, string, int) (ProbeResult, error) {
				return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Fixture episode"}}}, nil
			}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := service.Close(); err != nil {
				t.Error(err)
			}
		})
		return service
	}
	queueHandler := func(service *Service) http.Handler {
		handler := service.DownloadQueueHandler()
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.URL.Path = queueAPI + strings.TrimPrefix(r.URL.Path, basePath)
			handler.ServeHTTP(w, r)
		})
	}
	service := open()
	source := testSource(t, service.Handler(), "https://youtube.com/@Example", true)
	ep := sourcePath(source.ID)
	request[Source](t, service.Handler(), http.MethodPut, ep+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verification := request[Job](t, service.Handler(), http.MethodPost, ep+"/verify", nil, http.StatusAccepted)
	waitForJob(t, service.Handler(), verification.ID, "succeeded")
	request[any](t, queueHandler(service), http.MethodPatch, "/queue", map[string]bool{"paused": true}, http.StatusOK)
	queued := request[DownloadJob](t, service.Handler(), http.MethodPost, ep+"/videos/"+sampleID+"/download", nil, http.StatusAccepted)
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	service = open()
	handler := queueHandler(service)
	queue := request[struct {
		Paused bool
		Jobs   []downloadqueue.Job
	}](t, handler, http.MethodGet, "/queue", nil, http.StatusOK)
	if !queue.Paused || len(queue.Jobs) != 1 || queue.Jobs[0].ID != queued.ID || queue.Jobs[0].Status != downloadqueue.Queued ||
		queue.Jobs[0].Provider != youtubeDownloadProvider || queue.Jobs[0].Title != "Fixture episode" {
		t.Fatalf("queue lost its paused manual job: %+v", queue)
	}
	jobPath := fmt.Sprintf("/jobs/%d", queued.ID)
	cancelled := request[downloadqueue.Job](t, handler, http.MethodPost, jobPath+"/cancel", nil, http.StatusOK)
	if cancelled.Status != downloadqueue.Cancelled {
		t.Fatalf("job was not cancelled: %+v", cancelled)
	}
	retry := request[downloadqueue.Job](t, handler, http.MethodPost, jobPath+"/retry", nil, http.StatusAccepted)
	if retry.ID == queued.ID || retry.Status != downloadqueue.Queued || retry.Attempt != 0 {
		t.Fatalf("retry did not create a fresh queued job: %+v", retry)
	}
	request[any](t, handler, http.MethodPatch, "/queue", map[string]bool{"paused": false}, http.StatusOK)
	finished := waitForDownload(t, service.Handler(), retry.ID, func(job DownloadJob) bool { return job.Status == downloadqueue.Succeeded })
	if finished.Attempt != 1 || finished.Progress == nil || *finished.Progress != 100 {
		t.Fatalf("download did not resume and finish: %+v", finished)
	}
}
