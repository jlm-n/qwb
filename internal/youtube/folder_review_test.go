package youtube

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

type testFolderReviewPreview struct {
	PreviewID string        `json:"previewId"`
	Matches   []folderMatch `json:"matches"`
}

func requestFolderReviewPreview(t *testing.T, handler http.Handler) testFolderReviewPreview {
	t.Helper()
	preview := request[testFolderReviewPreview](t, handler, http.MethodPost, "/folder-matches/preview", nil, http.StatusOK)
	if preview.PreviewID == "" {
		t.Fatal("preview has no token")
	}
	return preview
}

func requestFolderReviewApply(t *testing.T, handler http.Handler, id string, status int, matches ...folderReviewSelection) []Source {
	t.Helper()
	result := request[struct {
		Sources []Source `json:"sources"`
	}](t, handler, http.MethodPost, "/folder-matches/apply", map[string]any{"previewId": id, "matches": matches}, status)
	return result.Sources
}

func TestFolderReviewAppliesOnlySelectedAssignments(t *testing.T) {
	root := t.TempDir()
	fixtureLocalVideo(t, root, "Example/Season.2025/An existing episode-["+sampleID+"].mp4")
	fixtureLocalVideo(t, root, "Other/Season.2025/Another episode-["+secondID+"].mp4")
	var probeCalls atomic.Int32
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(root, "missing-yt-dlp"),
		Probe: func(context.Context, string, int) (ProbeResult, error) {
			probeCalls.Add(1)
			return ProbeResult{}, errors.New("folder reviews must not invoke metadata providers")
		}})
	handler := service.Handler()
	channel := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://youtube.com/@Example", "paused": true, "intervalSeconds": 600,
	}, http.StatusCreated)
	other := testSource(t, handler, "https://youtube.com/@Other", true)
	if _, err := service.db.Exec(`INSERT INTO source_videos (source_id,video_id,position,title,channel) VALUES (?,?,0,'Fixture','')`,
		channel.ID, sampleID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.Exec("INSERT INTO archive (video_id) VALUES (?)", secondID); err != nil {
		t.Fatal(err)
	}
	preview := requestFolderReviewPreview(t, handler)
	if len(preview.Matches) != 2 {
		t.Fatalf("expected both sources in preview: %+v", preview.Matches)
	}
	before := request[Source](t, handler, http.MethodGet, sourcePath(channel.ID), nil, http.StatusOK)
	if before.LocalFolder != "" || before.LastScanAt != nil {
		t.Fatalf("preview changed the source: %+v", before)
	}
	requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusBadRequest, folderReviewSelection{channel.ID, "Other"})
	updated := requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusOK, folderReviewSelection{channel.ID, "Example"})
	if len(updated) != 1 || updated[0].ID != channel.ID || updated[0].LocalFolder != "Example" ||
		!updated[0].Paused || updated[0].IntervalSeconds != 600 || updated[0].LastScanAt != nil || updated[0].VideoCount != 1 {
		t.Fatalf("unexpected applied selection: %+v", updated)
	}
	unchanged := request[Source](t, handler, http.MethodGet, sourcePath(other.ID), nil, http.StatusOK)
	if unchanged.LocalFolder != "" || unchanged.LastScanAt != nil {
		t.Fatalf("the unselected source changed: %+v", unchanged)
	}
	var archives, jobs, files int
	if err := service.db.QueryRow(`SELECT (SELECT count(*) FROM archive), (SELECT count(*) FROM jobs),
		(SELECT count(*) FROM source_files)`).Scan(&archives, &jobs, &files); err != nil {
		t.Fatal(err)
	}
	if archives != 1 || jobs != 0 || files != 0 || probeCalls.Load() != 0 {
		t.Fatalf("folder review performed unrelated work: archive=%d jobs=%d files=%d probes=%d", archives, jobs, files, probeCalls.Load())
	}
	requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusConflict, folderReviewSelection{other.ID, "Other"})
}

func TestFolderReviewRejectsStaleSourcesAndRollsBackAllAssignments(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{"Example", "Other", "New"} {
		if err := os.Mkdir(filepath.Join(root, folder), 0700); err != nil {
			t.Fatal(err)
		}
	}
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(root, "missing-yt-dlp")})
	handler := service.Handler()
	first := testSource(t, handler, "https://youtube.com/@Example", true)
	second := testSource(t, handler, "https://youtube.com/@Other", false)
	preview := requestFolderReviewPreview(t, handler)
	for _, folder := range []string{"New", ""} {
		if _, err := service.setLocalFolder(t.Context(), second.ID, folder); err != nil {
			t.Fatal(err)
		}
	}
	requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusConflict,
		folderReviewSelection{first.ID, "Example"}, folderReviewSelection{second.ID, "Other"})
	for _, id := range []int64{first.ID, second.ID} {
		current := request[Source](t, handler, http.MethodGet, sourcePath(id), nil, http.StatusOK)
		if current.LocalFolder != "" {
			t.Fatalf("stale selection was partly applied: %+v", current)
		}
	}
}

func TestFolderReviewRejectsReplacedFolder(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "Example")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(root, "missing-yt-dlp")})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	preview := requestFolderReviewPreview(t, handler)
	if err := os.Rename(path, filepath.Join(root, "Moved")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusConflict, folderReviewSelection{source.ID, "Example"})
	current := request[Source](t, handler, http.MethodGet, sourcePath(source.ID), nil, http.StatusOK)
	if current.LocalFolder != "" {
		t.Fatalf("a replacement directory was accepted: %+v", current)
	}
}

func TestFolderReviewRejectsOverlapsWithinTheSameApply(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "Shared"), 0700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(root, "missing-yt-dlp")})
	handler := service.Handler()
	channel := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://youtube.com/@Example", "label": "Shared",
	}, http.StatusCreated)
	playlist := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://youtube.com/playlist?list=PLExample0123", "label": "Shared",
	}, http.StatusCreated)
	preview := requestFolderReviewPreview(t, handler)
	for _, entry := range preview.Matches {
		if entry.Status != "ambiguous" {
			t.Fatalf("shared folder was not marked ambiguous: %+v", entry)
		}
	}
	requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusConflict,
		folderReviewSelection{channel.ID, "Shared"}, folderReviewSelection{playlist.ID, "Shared"})
	for _, id := range []int64{channel.ID, playlist.ID} {
		current := request[Source](t, handler, http.MethodGet, sourcePath(id), nil, http.StatusOK)
		if current.LocalFolder != "" {
			t.Fatalf("a conflicting selection was partly applied: %+v", current)
		}
	}
	updated := requestFolderReviewApply(t, handler, preview.PreviewID, http.StatusOK, folderReviewSelection{playlist.ID, "Shared"})
	if len(updated) != 1 || updated[0].ID != playlist.ID || updated[0].LocalFolder != "Shared" {
		t.Fatalf("single approved playlist folder did not apply: %+v", updated)
	}
}

func TestFolderReviewCacheExpiresAndPreventsConcurrentRequests(t *testing.T) {
	var cache folderReviewCache
	if !cache.startScan() || cache.startScan() {
		t.Fatal("a concurrent scan was accepted")
	}
	cache.finishScan()
	now := time.Now()
	id, err := cache.save(folderDiscovery{}, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cache.beginApply(id, now); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.beginApply(id, now); !errors.Is(err, errFolderReviewBusy) {
		t.Fatalf("a second apply did not return busy: %v", err)
	}
	cache.finishApply(id, false)
	if _, err := cache.beginApply(id, now.Add(folderReviewLifetime)); !errors.Is(err, errFolderReviewGone) {
		t.Fatalf("expired preview was accepted: %v", err)
	}
}
