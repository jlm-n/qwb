package patreon

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

func testPatreonRequest[T any](t *testing.T, handler http.Handler, method, url string, input any, want int) T {
	t.Helper()
	var data []byte
	var err error
	if input != nil {
		data, err = json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), method, api+url, bytes.NewReader(data)))
	if w.Code != want {
		t.Fatalf("%s %s: got HTTP %d instead of %d: %s", method, url, w.Code, want, w.Body)
	}
	var result T
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func fixturePatreon(t *testing.T) (*Service, string, string, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root := t.TempDir()
	db, err := openStore(filepath.Join(root, "queue.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	queue, err := downloadqueue.Open(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := queue.SetPaused(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	feed := filepath.Join(root, "fixture-feed.json")
	t.Setenv("QWB_PATREON_TEST_FEED", feed)
	file := filepath.Join(root, "cookies.txt")
	const jar = "# Netscape HTTP Cookie File\n.patreon.com\tTRUE\t/\tTRUE\t0\tsession_id\tdummy-test-cookie\n"
	if err := os.WriteFile(file, []byte(jar), 0600); err != nil {
		t.Fatal(err)
	}
	media := filepath.Join(root, "media")
	if err := os.Mkdir(media, 0700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(root, "fixture-yt-dlp")
	if err := os.WriteFile(binary, []byte(`#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = '--dump-single-json' ]; then
    cat "$QWB_PATREON_TEST_FEED"
    exit 0
  fi
done
printf '%s\n' 'fixture content' > media-1.mkv
printf '%s\n' 'QWB_TITLE "Original episode"' 'QWB_DATE "20250203"'
`), 0700); err != nil {
		t.Fatal(err)
	}
	service, err := Open(filepath.Join(root, "patreon.sqlite"), queue, Options{Binary: binary, CookieFile: file, MediaRoot: media})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := service.Close(); err != nil {
			t.Error(err)
		}
	})
	return service, feed, media, root
}

func waitPatreonSource(t *testing.T, service *Service, id int64, satisfied func(Source) bool) Source {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		source, err := readSource(t.Context(), service.db, id)
		if err != nil {
			t.Fatal(err)
		}
		if satisfied(source) {
			return source
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("Patreon refresh did not complete")
	return Source{}
}

func TestPatreonRefreshAndManualDownloadUseSharedQueue(t *testing.T) {
	s, feed, media, _ := fixturePatreon(t)
	const listing = `{"title":"Fixture creator","entries":[{"id":"12345","url":"https://www.patreon.com/posts/test-12345","title":"Post title","upload_date":"20250203"}]}`
	if err := os.WriteFile(feed, []byte(listing), 0600); err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	testPatreonRequest[map[string]string](t, handler, http.MethodPost, "/sources", map[string]string{"url": "https://example.test/creator"}, http.StatusBadRequest)
	source := testPatreonRequest[Source](t, handler, http.MethodPost, "/sources",
		map[string]string{"url": "https://www.patreon.com/c/creator", "folder": "Fixture"}, http.StatusCreated)
	if !source.Paused || source.Limit != 10 || source.URL != "https://www.patreon.com/c/creator/posts" {
		t.Fatalf("unexpected source: %+v", source)
	}
	endpoint := fmt.Sprintf("/sources/%d", source.ID)
	refresh := testPatreonRequest[Source](t, handler, http.MethodPost, endpoint+"/refresh", nil, http.StatusAccepted)
	if !refresh.Refreshing {
		t.Fatalf("expected asynchronous refresh: %+v", refresh)
	}
	updated := waitPatreonSource(t, s, source.ID, func(source Source) bool { return !source.Refreshing })
	if updated.RefreshStatus != "succeeded" || updated.Title != "Fixture creator" {
		t.Fatalf("unexpected refresh result: %+v", updated)
	}
	posts := testPatreonRequest[struct{ Posts []Post }](t, handler, http.MethodGet, endpoint+"/posts", nil, http.StatusOK).Posts
	if len(posts) != 1 || posts[0].ID != "12345" || posts[0].AirDate != "2025-02-03" || posts[0].Downloaded {
		t.Fatalf("unexpected catalog: %+v", posts)
	}
	job := testPatreonRequest[downloadqueue.Job](t, handler, http.MethodPost, endpoint+"/posts/12345/download", nil, http.StatusAccepted)
	if job.Status != downloadqueue.Queued || job.Provider != Provider || job.Automatic {
		t.Fatalf("unexpected queued download: %+v", job)
	}
	testPatreonRequest[map[string]string](t, handler, http.MethodPatch, endpoint, map[string]string{"folder": "New folder"}, http.StatusConflict)
	duplicate := testPatreonRequest[downloadqueue.Job](t, handler, http.MethodPost, endpoint+"/posts/12345/download", nil, http.StatusAccepted)
	if duplicate.ID != job.ID {
		t.Fatal("the same post was enqueued twice")
	}
	if err := s.queue.SetPaused(t.Context(), false); err != nil {
		t.Fatal(err)
	}
	s.wakeDownloads()
	deadline := time.Now().Add(5 * time.Second)
	for job.Status != downloadqueue.Succeeded && time.Now().Before(deadline) {
		var err error
		job, err = s.queue.Get(t.Context(), job.ID)
		if err != nil {
			t.Fatal(err)
		}
		if job.Status == downloadqueue.Failed {
			t.Fatalf("the fixture download failed: %s", job.Error)
		}
		time.Sleep(20 * time.Millisecond)
	}
	post, err := readPost(t.Context(), s.db, source.ID, "12345")
	if job.Status != downloadqueue.Succeeded || err != nil || !post.Downloaded || len(post.Files) != 1 {
		t.Fatalf("download was not published: job=%+v post=%+v error=%v", job, post, err)
	}
	if got, err := os.ReadFile(filepath.Join(media, filepath.FromSlash(post.Files[0]))); err != nil || string(got) != "fixture content\n" {
		t.Fatalf("could not read published fixture: %q, %v", got, err)
	}
}

func TestPatreonAutomaticDiscoveryBaselinesThenQueuesNewPosts(t *testing.T) {
	s, feed, _, _ := fixturePatreon(t)
	prepare := func(listing string) {
		t.Helper()
		if err := os.WriteFile(feed, []byte(listing), 0600); err != nil {
			t.Fatal(err)
		}
	}
	prepare(`{"entries":[{"id":"12345","title":"Previous post"}]}`)
	url, folder, interval, paused := "https://www.patreon.com/c/scheduling", "Scheduling", 3600, false
	source, err := s.saveSource(t.Context(), 0, sourceInput{URL: &url, Folder: &folder, IntervalSeconds: &interval, Paused: &paused})
	if err != nil {
		t.Fatal(err)
	}
	s.scheduleDiscovery(time.Now())
	waitPatreonSource(t, s, source.ID, func(source Source) bool { return source.baselined && !source.Refreshing })
	if err := s.dispatchPending(t.Context()); err != nil {
		t.Fatal(err)
	}
	if count, err := s.queue.CountPending(t.Context()); err != nil || count != 0 {
		t.Fatalf("the first refresh download count is %d: %v", count, err)
	}
	prepare(`{"entries":[{"id":"54321","title":"New post"},{"id":"12345","title":"Previous post"}]}`)
	s.scheduleDiscovery(time.Now().Add(2 * time.Hour))
	second := waitPatreonSource(t, s, source.ID, func(source Source) bool { return !source.Refreshing })
	if second.RefreshStatus != "succeeded" {
		t.Fatalf("unexpected second refresh result: %+v", second)
	}
	for range 2 {
		if err := s.dispatchPending(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	jobs, err := s.queue.List(t.Context(), Provider, "", 10)
	if err != nil || len(jobs) != 1 || jobs[0].ItemID != "54321" || !jobs[0].Automatic {
		t.Fatalf("expected only the new Patreon post on the shared queue, got %+v: %v", jobs, err)
	}
	paused = true
	if _, err := s.saveSource(t.Context(), source.ID, sourceInput{Paused: &paused}); err != nil {
		t.Fatal(err)
	}
	job, err := s.queue.Get(t.Context(), jobs[0].ID)
	if err != nil || job.Status != downloadqueue.Queued {
		t.Fatalf("source pause changed an already queued download: %+v, %v", job, err)
	}
	cancelled, err := s.queue.Cancel(t.Context(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	paused = false
	if _, err := s.saveSource(t.Context(), source.ID, sourceInput{Paused: &paused}); err != nil {
		t.Fatal(err)
	}
	s.scheduleDiscovery(time.Now().Add(2 * time.Hour))
	waitPatreonSource(t, s, source.ID, func(source Source) bool { return !source.Refreshing })
	if err := s.dispatchPending(t.Context()); err != nil {
		t.Fatal(err)
	}
	if count, err := s.queue.CountPending(t.Context()); err != nil || count != 0 {
		t.Fatalf("a cancelled Patreon post was requeued automatically: %d, %v", count, err)
	}
	manual, err := s.Retry(t.Context(), cancelled)
	if err != nil || manual.Automatic || manual.ID == cancelled.ID || manual.Status != downloadqueue.Queued {
		t.Fatalf("could not explicitly retry the cancelled download: %+v, %v", manual, err)
	}
}
