package youtube

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

const sampleID = "AbCdEfGhIj0"
const secondID = "ZyXwVuTsRq1"

func request[T any](t *testing.T, handler http.Handler, method, path string, body any, status int) T {
	t.Helper()
	var payload []byte
	if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), method, basePath+path, bytes.NewReader(payload)))
	if response.Code != status {
		t.Fatalf("%s %s: got HTTP %d instead of %d: %s", method, path, response.Code, status, response.Body)
	}
	var result T
	if status != http.StatusNoContent {
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
	}
	return result
}

func testService(t *testing.T, opts Options) *Service {
	t.Helper()
	service, err := Open(filepath.Join(t.TempDir(), "youtube.sqlite"), opts)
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

func testSource(t *testing.T, handler http.Handler, url string, paused bool) Source {
	t.Helper()
	return request[Source](t, handler, http.MethodPost, "/sources", map[string]any{"url": url, "paused": paused}, http.StatusCreated)
}

func jobPath(id int64) string {
	return fmt.Sprintf("/jobs/%d", id)
}

func sourcePath(id int64) string {
	return fmt.Sprintf("/sources/%d", id)
}

func waitForJob(t *testing.T, handler http.Handler, id int64, status string) Job {
	t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		job := request[Job](t, handler, http.MethodGet, jobPath(id), nil, http.StatusOK)
		if job.Status == status {
			return job
		}
		if job.Status == "succeeded" || job.Status == "failed" {
			t.Fatalf("got terminal job %+v, wanted %s", job, status)
		}
		select {
		case <-timeout:
			t.Fatalf("job did not reach %s: %+v", status, job)
		case <-time.After(5 * time.Millisecond):
		}
	}
}

func TestImportPreviewAndIdempotentApply(t *testing.T) {
	service := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	handler := service.Handler()
	existing := testSource(t, handler, "https://youtube.com/@Example", false)

	// These are synthetic inputs. Any command other than the literal
	// source-list form is ordinary data and has no import effect.
	input := importInput{
		Script: strings.Join([]string{
			"#!/bin/bash",
			"touch /nonexistent/should-not-be-created",
			"docker exec -u root archive-wrapper sh -c \"$COMMAND -I 1,2,3 'https://www.youtube.com/@Example/videos'\"",
			"# docker exec archive-wrapper sh -c \"$COMMAND -I 1,2 'https://www.youtube.com/c/Échantillon/videos'\"",
			"docker exec archive-wrapper sh -c \"$COMMAND -I 1,2 'https://m.youtube.com/c/%C3%89chantillon/'\"",
			"# Fixture playlist",
			"docker exec archive-wrapper sh -c \"$COMMAND -I 1,2,3 'https://www.youtube.com/playlist?list=PLExample'\"",
			"docker exec archive-wrapper sh -c \"$COMMAND -I 1,2,3 'https://example.test/series/'\"",
			"docker exec archive-wrapper sh -c \"$COMMAND -I 1,3 'https://www.youtube.com/@Invalid'\"",
			"docker exec archive-wrapper sh -c \"$COMMAND -I 1 'https://www.youtube.com/@Injected'\" && echo false",
		}, "\n"),
		Archive: "youtube " + sampleID + "\r\nyoutube " + secondID + "\nyoutube " + sampleID + "\nother abc\nyoutube invalid\n",
	}

	preview := request[importPreview](t, handler, http.MethodPost, "/import/preview", input, http.StatusOK)
	var statuses []string
	for _, source := range preview.Sources {
		statuses = append(statuses, source.Status)
	}
	want := []string{"existing", "ready", "duplicate", "ready", "unsupported", "invalid"}
	if !reflect.DeepEqual(statuses, want) ||
		preview.Archive != (importArchive{Valid: 2, Duplicates: 1, Ignored: 2}) ||
		preview.Sources[0].Paused || !preview.Sources[1].Paused || preview.Sources[1].Limit != 2 ||
		preview.Sources[3].Paused || preview.Sources[3].Label != "Fixture playlist" {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	list := request[struct{ Sources []Source }](t, handler, http.MethodGet, "/sources", nil, http.StatusOK)
	if len(list.Sources) != 1 || list.Sources[0].ID != existing.ID {
		t.Fatalf("preview changed existing sources: %+v", list)
	}
	again := request[importPreview](t, handler, http.MethodPost, "/import/preview", input, http.StatusOK)
	if !reflect.DeepEqual(preview, again) {
		t.Fatalf("preview changed archive accounting: %+v", again)
	}

	result := request[importResult](t, handler, http.MethodPost, "/import/apply", input, http.StatusOK)
	if result != (importResult{SourcesAdded: 2, ArchiveAdded: 2}) {
		t.Fatalf("unexpected import result: %+v", result)
	}
	repeated := request[importResult](t, handler, http.MethodPost, "/import/apply", input, http.StatusOK)
	if repeated != (importResult{}) {
		t.Fatalf("second import added records: %+v", repeated)
	}
	list = request[struct{ Sources []Source }](t, handler, http.MethodGet, "/sources", nil, http.StatusOK)
	if len(list.Sources) != 3 {
		t.Fatalf("import altered the existing pause or source count: %+v", list)
	}
	for _, source := range list.Sources {
		if source.Paused != (source.ID != existing.ID) {
			t.Fatalf("unexpected pause state after import: %+v", source)
		}
	}
	preview = request[importPreview](t, handler, http.MethodPost, "/import/preview", input, http.StatusOK)
	if preview.Archive.Existing != 2 {
		t.Fatalf("archive IDs were not imported: %+v", preview.Archive)
	}
}

func TestNewSourcesDefaultToPaused(t *testing.T) {
	handler := testService(t, Options{}).Handler()
	source := request[Source](t, handler, http.MethodPost, "/sources", map[string]string{
		"url": "https://www.youtube.com/@PauseDefault",
	}, http.StatusCreated)
	if !source.Paused {
		t.Fatal("new source must be paused when the request does not set a pause state")
	}
}

func TestManualVerificationRunsIndependentlyAndRetainsLastSuccessOnFailure(t *testing.T) {
	started := make(chan string, 1)
	release := make(chan struct{})
	const thumbnail = "https://yt3.googleusercontent.com/fixture=s100"
	const videoThumbnail = "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg"
	service := testService(t, Options{Probe: func(ctx context.Context, sourceURL string, limit int) (ProbeResult, error) {
		if limit != defaultLimit {
			return ProbeResult{}, errors.New("unexpected limit")
		}
		started <- sourceURL
		select {
		case <-ctx.Done():
			return ProbeResult{}, ctx.Err()
		case <-release:
			return ProbeResult{
				Title: "Fixture channel", ThumbnailURL: thumbnail,
				Videos: []Video{
					{ID: sampleID, Title: "Fixture", ThumbnailURL: videoThumbnail, AirDate: "2024-01-04", Duration: 432},
					{ID: sampleID},
					{ID: secondID, Title: "Second", ThumbnailURL: "http://127.0.0.1/"},
					{ID: "TooMany0001"},
				},
			}, nil
		}
	}})
	handler := service.Handler()
	source := testSource(t, handler, "https://www.youtube.com/@Fixture", true)
	path := sourcePath(source.ID)
	job := request[Job](t, handler, http.MethodPost, path+"/verify", nil, http.StatusAccepted)
	if job.Status != "queued" || job.SourceID != source.ID {
		t.Fatalf("unexpected accepted job: %+v", job)
	}
	select {
	case url := <-started:
		if url != "https://www.youtube.com/@Fixture/videos" {
			t.Fatalf("unexpected source %q", url)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("worker never started")
	}
	running := waitForJob(t, handler, job.ID, "running")
	if running.StartedAt == nil {
		t.Fatal("running job is missing its start time")
	}
	request[map[string]string](t, handler, http.MethodPost, path+"/verify", nil, http.StatusConflict)

	archive := importInput{Archive: "youtube " + sampleID}
	request[importResult](t, handler, http.MethodPost, "/import/apply", archive, http.StatusOK)
	list := request[struct{ Sources []Source }](t, handler, http.MethodGet, "/sources", nil, http.StatusOK)
	if len(list.Sources) != 1 || !list.Sources[0].Paused || list.Sources[0].LastCheckedAt == nil || list.Sources[0].LastSuccessfulAt != nil {
		t.Fatalf("unexpected status during verification: %+v", list)
	}
	close(release)
	finished := waitForJob(t, handler, job.ID, "succeeded")
	if finished.FinishedAt == nil {
		t.Fatal("the successful job is missing its completion time")
	}
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, path+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 2 || videos.Videos[0].URL != watchURL(sampleID) || !videos.Videos[0].Archived || videos.Videos[1].Archived {
		t.Fatalf("unexpected verified videos: %+v", videos)
	}
	if videos.Videos[0].ThumbnailURL != videoThumbnail || videos.Videos[1].ThumbnailURL != videoThumbnailURL(secondID) {
		t.Fatalf("unexpected verified thumbnails: %+v", videos)
	}
	if videos.Videos[0].AirDate != "2024-01-04" || videos.Videos[0].Duration != 432 || videos.Videos[1].AirDate != "" || videos.Videos[1].Duration != 0 {
		t.Fatalf("unexpected episode metadata: %+v", videos)
	}

	// Supply a failure without replacing the worker/probe configuration.
	updated := request[Source](t, handler, http.MethodPatch, path, map[string]int{"limit": 1}, http.StatusOK)
	if updated.Limit != 1 || !updated.Paused || updated.LastSuccessfulAt == nil || updated.ThumbnailURL != thumbnail || updated.Title != "Fixture channel" {
		t.Fatalf("unexpected edited source: %+v", updated)
	}
	job = request[Job](t, handler, http.MethodPost, path+"/verify", nil, http.StatusAccepted)
	failed := waitForJob(t, handler, job.ID, "failed")
	if failed.Error == nil || *failed.Error != "unexpected limit" {
		t.Fatalf("unexpected failed job: %+v", failed)
	}
	list = request[struct{ Sources []Source }](t, handler, http.MethodGet, "/sources", nil, http.StatusOK)
	after := list.Sources[0]
	if after.LastError == nil || after.LastSuccessfulAt == nil || *after.LastSuccessfulAt != *updated.LastSuccessfulAt || after.VideoCount != 2 ||
		after.ThumbnailURL != updated.ThumbnailURL || after.Title != updated.Title {
		t.Fatalf("failed verification lost the previous state: %+v", after)
	}
	preserved := request[struct{ Videos []Video }](t, handler, http.MethodGet, path+"/videos", nil, http.StatusOK)
	if !reflect.DeepEqual(videos, preserved) {
		t.Fatalf("failed verification changed videos: %+v", preserved)
	}
	replaced := request[Source](t, handler, http.MethodPatch, path, map[string]string{"url": "https://www.youtube.com/@Replacement"}, http.StatusOK)
	if replaced.Title != "" || replaced.ThumbnailURL != "" || replaced.VideoCount != 0 {
		t.Fatalf("replacing the source kept stale preview metadata: %+v", replaced)
	}
	request[any](t, handler, http.MethodDelete, path, nil, http.StatusNoContent)
	preview := request[importPreview](t, handler, http.MethodPost, "/import/preview", archive, http.StatusOK)
	if preview.Archive.Existing != 1 {
		t.Fatalf("removing a source changed the archive: %+v", preview)
	}
}

func TestRecoveryMarksInterruptedVerificationsWithoutProbing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "youtube.sqlite")
	db, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	const checked = "2026-01-02T03:04:05Z"
	_, err = db.Exec(`
		INSERT INTO sources (id,url,kind,label,paused,entry_limit,interval_seconds,last_successful_at)
		VALUES (1,'https://www.youtube.com/@Fixture/videos','channel','Fixture',0,3,0,?),
		       (2,'https://www.youtube.com/@Other/videos','channel','Other',0,3,0,NULL);
		INSERT INTO source_videos (source_id,video_id,position,title,channel) VALUES (1,'AbCdEfGhIj0',0,'Fixture','');
		INSERT INTO jobs (id,source_id,status) VALUES (1,1,'running'), (2,2,'queued');
	`, checked)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	service, err := Open(path, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := service.Close(); err != nil {
			t.Error(err)
		}
	})
	handler := service.Handler()
	status := request[map[string]bool](t, handler, http.MethodGet, "/status", nil, http.StatusOK)
	if !status["available"] || status["verificationAvailable"] {
		t.Fatalf("unexpected status without yt-dlp: %+v", status)
	}
	for i := int64(1); i <= 2; i++ {
		job := request[Job](t, handler, http.MethodGet, jobPath(i), nil, http.StatusOK)
		if job.Status != "failed" || job.Error == nil || *job.Error != interruptedError {
			t.Fatalf("unexpected recovered job: %+v", job)
		}
	}
	first, err := readSource(t.Context(), service.db, 1)
	if err != nil || first.LastSuccessfulAt == nil || *first.LastSuccessfulAt != checked || first.VideoCount != 1 {
		t.Fatalf("recovery lost previous metadata: %+v, %v", first, err)
	}
	request[map[string]string](t, handler, http.MethodPost, "/sources/1/verify", nil, http.StatusServiceUnavailable)
}

func TestProbeUsesOnlyFixedMetadataArguments(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the local fixture executable uses /bin/sh")
	}
	temp := t.TempDir()
	path := filepath.Join(temp, "fixture-yt-dlp")
	argsPath := filepath.Join(temp, "arguments")
	t.Setenv("QWB_FIXTURE_YTDLP_ARGS", argsPath)
	script := strings.Join([]string{
		"#!/bin/sh",
		"printf '%s\\n' \"$@\" > \"$QWB_FIXTURE_YTDLP_ARGS\"",
		`printf '%s' '{"title":"Localized channel","channel_id":"UCabcdefghijklmnopqrstuv","thumbnail":"https://yt3.ggpht.com/fixture=s100","entries":[{"id":"AbCdEfGhIj0","title":"Localized title","playlist_index":1,"timestamp":1704326400},{"id":"ZyXwVuTsRq1","title":"Another localized title","playlist_index":2,"timestamp":1704326400},{"id":"NoEmbedID00","title":"Only watch page","release_timestamp":1704326465},{"id":"NoTitleID00","title":"Unavailable localized title"}]}'`,
	}, "\n")
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	source := "https://www.youtube.com/@Fixture/videos"
	client := &http.Client{Transport: fixtureMetadataTransport(func(r *http.Request) (int, string) {
		query := r.URL.Query()
		switch {
		case r.URL.Path == "/feeds/videos.xml" && query.Get("channel_id") == "UCabcdefghijklmnopqrstuv":
			return http.StatusOK, `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
				<title>Chaîne de test</title><entry><yt:videoId>AbCdEfGhIj0</yt:videoId>
				<title>Épisode original</title><published>2024-01-03T11:32:45+01:00</published>
				<author><name>Chaîne de test</name></author></entry></feed>`
		case r.URL.Path == "/oembed" && query.Get("url") == watchURL(secondID):
			return http.StatusOK, `{"title":"Autre épisode","author_name":"Chaîne de test"}`
		case r.URL.Path == "/oembed" && (query.Get("url") == watchURL("NoEmbedID00") || query.Get("url") == watchURL("NoTitleID00")):
			return http.StatusUnauthorized, ""
		case r.URL.Path == "/watch" && query.Get("v") == "NoEmbedID00":
			return http.StatusOK, `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"NoEmbedID00","title":"Vidéo sans intégration","author":"Chaîne de test"}};</script>`
		case r.URL.Path == "/watch" && query.Get("v") == "NoTitleID00":
			return http.StatusOK, `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"NoTitleID00"},"microformat":{"playerMicroformatRenderer":{"title":{"simpleText":"Only a translation"}}}};</script>`
		default:
			t.Errorf("unexpected metadata request: %s", r.URL)
			return http.StatusNotFound, ""
		}
	})}
	result, err := runProbe(t.Context(), path, source, 4, client)
	if err != nil || result.Title != "Chaîne de test" || result.ThumbnailURL != "https://yt3.ggpht.com/fixture=s100" || len(result.Videos) != 4 ||
		result.Videos[0].Title != "Épisode original" || result.Videos[0].Channel != "Chaîne de test" ||
		result.Videos[1].Title != "Autre épisode" || result.Videos[2].Title != "Vidéo sans intégration" || result.Videos[3].Title != "" {
		t.Fatalf("local probe returned %+v, %v", result, err)
	}
	if first := result.Videos[0]; first.YouTubeIndex != 1 || first.PublishedTimestamp != time.Date(2024, 1, 3, 10, 32, 45, 0, time.UTC).Unix() ||
		first.AirDate != "2024-01-03" || first.DateApproximate {
		t.Fatalf("feed did not replace the estimated publication date with exact naming data: %+v", first)
	}
	if second := result.Videos[1]; second.YouTubeIndex != 2 || second.PublishedTimestamp != 0 || !second.DateApproximate {
		t.Fatalf("flat timestamp was used as a precise time: %+v", second)
	}
	if third := result.Videos[2]; third.YouTubeIndex != 0 || third.PublishedTimestamp != 1704326465 || third.DateApproximate {
		t.Fatalf("flat release_timestamp was not preserved: %+v", third)
	}
	actual, err := os.ReadFile(argsPath)
	if err != nil {
		t.Fatal(err)
	}
	want := strings.Join([]string{
		"--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--skip-download", "--simulate", "--flat-playlist",
		"--extractor-args", "youtubetab:approximate_date",
		"--dump-single-json", "--playlist-end", "4", "--", source, "",
	}, "\n")
	if string(actual) != want {
		t.Fatalf("unexpected process arguments:\n%s", actual)
	}
}

type fixtureMetadataTransport func(*http.Request) (int, string)

func (transport fixtureMetadataTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	status, body := transport(request)
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestVerificationKeepsKnownNamingMetadata(t *testing.T) {
	service := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	source := testSource(t, service.Handler(), "https://youtube.com/@Example", true)
	observed := Video{ID: sampleID, Title: "Episode", AirDate: "2024-01-04", YouTubeIndex: 12, PublishedTimestamp: 1704326465}
	for _, video := range []Video{observed, {ID: sampleID, Title: "Episode", AirDate: "2024-01-05", DateApproximate: true}} {
		tx, err := service.db.BeginTx(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		err = saveObservedVideos(t.Context(), tx, source.ID, []Video{video})
		if err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	videos, err := service.listVideos(t.Context(), source.ID)
	if err != nil || len(videos) != 1 || videos[0].YouTubeIndex != observed.YouTubeIndex ||
		videos[0].PublishedTimestamp != observed.PublishedTimestamp || videos[0].AirDate != observed.AirDate || videos[0].DateApproximate {
		t.Fatalf("verification discarded known naming metadata: %v, %v", videos, err)
	}
}

func TestProbeErrorRedactsURLsAndTerminalNoise(t *testing.T) {
	input := "\x1b[31mERROR:\x1b[0m HTTP 429 at https://user:secret@example.test/item?token=hidden\r\nRetry later\u202e"
	if got := compactError(input); got != "ERROR: HTTP 429 at [URL] Retry later" {
		t.Fatalf("unexpected probe diagnostic: %q", got)
	}
}

func TestRejectsForeignDatabaseAndNonSourceURLs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "application.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if service, err := Open(path, Options{}); err == nil {
		defer service.Close()
		t.Fatal("opened an unrelated database")
	}

	handler := testService(t, Options{}).Handler()
	for _, sourceURL := range []string{
		"http://youtube.com/@fixture",
		"https://youtube.com.example/@fixture",
		"https://user@youtube.com/@fixture",
		"https://youtube.com:8080/@fixture",
		"https://youtube.com/watch?v=AbCdEfGhIj0",
		"https://youtube.com/@a%2fb",
		"https://youtube.com/playlist?list=PLFirst&list=PLSecond",
		"https://youtube.com/c/../videos",
	} {
		request[map[string]string](t, handler, http.MethodPost, "/sources", map[string]string{"url": sourceURL}, http.StatusBadRequest)
	}
}
