package youtube

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

func TestDeleteYouTubeSourceRemovesConfirmedFolder(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	service := testService(t, Options{MediaRoot: root})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	other := testSource(t, handler, "https://youtube.com/@Other", true)
	target := sourcePath(source.ID)
	folder := "Parent/Chaîne & 100%"
	localVideo := folder + "/Season.2024/Video-[" + sampleID + "].mkv"
	fixtureLocalVideo(t, root, localVideo)
	fixtureLocalVideo(t, root, folder+"/Thumbnail.jpg")
	fixtureLocalVideo(t, root, "Parent/Sibling/Keep.mkv")
	fixtureLocalVideo(t, outside, "Keep.mkv")
	if err := os.Symlink(outside, filepath.Join(root, folder, "Outside")); err != nil {
		t.Fatal(err)
	}
	request[Source](t, handler, http.MethodPut, target+"/folder", map[string]string{"folder": folder}, http.StatusOK)
	request[Source](t, handler, http.MethodPut, sourcePath(other.ID)+"/folder", map[string]string{"folder": "Parent/Sibling"}, http.StatusOK)
	request[map[string]string](t, handler, http.MethodDelete, target, nil, http.StatusConflict)
	request[map[string]string](t, handler, http.MethodDelete, target+"?folder=Parent%2FSibling", nil, http.StatusConflict)
	if _, err := os.Stat(filepath.Join(root, localVideo)); err != nil {
		t.Fatalf("unconfirmed deletion changed files: %v", err)
	}
	query := url.Values{"folder": {folder}}
	request[any](t, handler, http.MethodDelete, target+"?"+query.Encode(), nil, http.StatusNoContent)
	if _, err := os.Stat(filepath.Join(root, folder)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("source folder remained after deletion: %v", err)
	}
	for _, file := range []string{filepath.Join(root, "Parent/Sibling/Keep.mkv"), filepath.Join(outside, "Keep.mkv")} {
		if _, err := os.Stat(file); err != nil {
			t.Fatalf("deletion touched a file outside the source: %s: %v", file, err)
		}
	}
	request[map[string]string](t, handler, http.MethodGet, target, nil, http.StatusNotFound)
	request[Source](t, handler, http.MethodGet, sourcePath(other.ID), nil, http.StatusOK)
}

func TestDeleteYouTubeSourceRejectsReplacementSymlinkAndActiveDownload(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	target := sourcePath(source.ID)
	request[Source](t, handler, http.MethodPut, target+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	job := queuedDeletionFixture(t, service, source.ID)
	request[map[string]string](t, handler, http.MethodDelete, target+"?folder=Example", nil, http.StatusConflict)
	if _, err := service.queue.Cancel(t.Context(), job.ID); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "Example")); err != nil {
		t.Fatal(err)
	}
	fixtureLocalVideo(t, outside, "Keep.mkv")
	if err := os.Symlink(outside, filepath.Join(root, "Example")); err != nil {
		t.Fatal(err)
	}
	request[map[string]string](t, handler, http.MethodDelete, target+"?folder=Example", nil, http.StatusServiceUnavailable)
	if _, err := os.Stat(filepath.Join(outside, "Keep.mkv")); err != nil {
		t.Fatalf("deletion followed replacement symlink: %v", err)
	}
	request[Source](t, handler, http.MethodGet, target, nil, http.StatusOK)
}

func queuedDeletionFixture(t *testing.T, service *Service, sourceID int64) downloadqueue.Job {
	t.Helper()
	if err := service.queue.SetPaused(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	job, err := service.queue.Enqueue(t.Context(), downloadqueue.Job{
		Provider: youtubeDownloadProvider, SourceKey: strconv.FormatInt(sourceID, 10), ItemID: sampleID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return job
}
