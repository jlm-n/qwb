package youtube

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func automaticFixtureSource(t *testing.T, s *Service, name string, paused bool) Source {
	t.Helper()
	if err := os.Mkdir(filepath.Join(s.mediaRoot, name), 0o700); err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	source := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://youtube.com/@" + name, "paused": paused, "intervalSeconds": 120, "limit": 10,
	}, http.StatusCreated)
	request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder",
		map[string]string{"folder": name}, http.StatusOK)
	source, err := readSource(t.Context(), s.db, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	return source
}

func automaticPendingCount(t *testing.T, s *Service, sourceID int64) int {
	t.Helper()
	var count int
	if err := s.db.QueryRow("SELECT count(*) FROM automatic_pending WHERE source_id=?", sourceID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

func waitAutomaticVerification(t *testing.T, s *Service, sourceID int64, after int64) Job {
	t.Helper()
	deadline := time.After(4 * time.Second)
	for {
		var id int64
		err := s.db.QueryRow("SELECT id FROM jobs WHERE automatic=1 AND source_id=? AND id>? ORDER BY id DESC LIMIT 1", sourceID, after).Scan(&id)
		if err == nil {
			return waitForJob(t, s.Handler(), id, "succeeded")
		}
		select {
		case <-deadline:
			t.Fatalf("no scheduled verification for %d after %d: %v", sourceID, after, err)
		case <-time.After(5 * time.Millisecond):
		}
	}
}

func TestAutomaticVerificationBaselinesAndQueuesNewYouTubeIDs(t *testing.T) {
	const archiveID = "Archive0001"
	const localID = "OnDisk00001"
	const olderID = "OlderVideo1"
	const sharedLocalID = "OtherDisk01"
	var probes atomic.Int32
	store := testService(t, Options{MediaRoot: t.TempDir(), Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"),
		Probe: func(_ context.Context, url string, _ int) (ProbeResult, error) {
			if url != "https://www.youtube.com/@Enabled/videos" {
				return ProbeResult{}, fmt.Errorf("unexpected source %q", url)
			}
			count := probes.Add(1)
			if count == 1 {
				return ProbeResult{Videos: []Video{{ID: sampleID}}}, nil
			}
			result := ProbeResult{Videos: []Video{{ID: secondID}, {ID: archiveID}, {ID: localID}, {ID: sharedLocalID}, {ID: sampleID}}}
			if count == 4 {
				result.Videos = append(result.Videos, Video{ID: olderID})
			}
			return result, nil
		},
	})
	enabled := automaticFixtureSource(t, store, "Enabled", false)
	paused := automaticFixtureSource(t, store, "Paused", true)
	if _, err := store.db.Exec("INSERT INTO archive(video_id) VALUES (?)", archiveID); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.mediaRoot, enabled.LocalFolder, "Existing-["+localID+"].mp4"), []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if err := os.WriteFile(filepath.Join(store.mediaRoot, paused.LocalFolder, "Elsewhere-["+sharedLocalID+"].mp4"), []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.scanLocal(ctx, paused.ID); err != nil {
		t.Fatal(err)
	}
	store.checkAutomaticSources(ctx, time.Now())
	baseline := waitAutomaticVerification(t, store, enabled.ID, 0)
	if n := automaticPendingCount(t, store, enabled.ID); n != 0 {
		t.Fatalf("first check queued a backlog, pending=%d", n)
	}
	handler := store.Handler()
	manual := request[Job](t, handler, http.MethodPost, sourcePath(enabled.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, manual.ID, "succeeded")
	if n := automaticPendingCount(t, store, enabled.ID); n != 0 {
		t.Fatalf("manual verification queued downloads, pending=%d", n)
	}
	store.checkAutomaticSources(ctx, time.Now().Add(30*time.Second))
	if probes.Load() != 2 {
		t.Fatalf("started before the configured interval: probes=%d", probes.Load())
	}
	store.checkAutomaticSources(ctx, time.Now().Add(3*time.Minute))
	second := waitAutomaticVerification(t, store, enabled.ID, baseline.ID)
	if n := automaticPendingCount(t, store, enabled.ID); n != 3 {
		t.Fatalf("expected three new candidates before disk checks, pending=%d", n)
	}
	scanned, err := store.scanLocal(ctx, enabled.ID)
	if err != nil {
		t.Fatal(err)
	}
	leased, err := store.leaseAutomaticVideos(ctx, scanned, time.Now())
	if err != nil || len(leased) != 1 || leased[0] != secondID {
		t.Fatalf("expected just the unarchived, missing file: %v, %v", leased, err)
	}
	info := request[Source](t, handler, http.MethodGet, sourcePath(enabled.ID), nil, http.StatusOK)
	if info.LastAutomaticCheckAt == nil || info.NextAutomaticCheckAt == nil || info.AutomaticError != nil {
		t.Fatalf("expected successful schedule status: %+v", info)
	}
	paused = request[Source](t, handler, http.MethodGet, sourcePath(paused.ID), nil, http.StatusOK)
	if paused.LastAutomaticCheckAt != nil || paused.LastCheckedAt != nil || probes.Load() != 3 {
		t.Fatalf("paused channel was checked: %+v, probes=%d", paused, probes.Load())
	}
	request[Source](t, handler, http.MethodPatch, sourcePath(enabled.ID), map[string]any{"intervalSeconds": 0}, http.StatusOK)
	if allowed, err := store.autoDownloadAllowed(ctx, enabled.ID, secondID); allowed || err != nil {
		t.Fatalf("disabled schedule may not publish pending downloads: %t, %v", allowed, err)
	}
	request[Source](t, handler, http.MethodPatch, sourcePath(enabled.ID), map[string]any{"intervalSeconds": 120}, http.StatusOK)
	if allowed, err := store.autoDownloadAllowed(ctx, enabled.ID, secondID); !allowed || err != nil {
		t.Fatalf("pending item should resume when automatic checks are enabled: %t, %v", allowed, err)
	}
	request[Source](t, handler, http.MethodPatch, sourcePath(enabled.ID), map[string]any{"limit": 11}, http.StatusOK)
	store.checkAutomaticSources(ctx, time.Now())
	waitAutomaticVerification(t, store, enabled.ID, second.ID)
	if n := automaticPendingCount(t, store, enabled.ID); n != 1 {
		t.Fatalf("expanding the limit queued an older video or removed the existing pending item: %d", n)
	}
}

func TestPausingDuringAutomaticCheckDiscardsAnObsoleteBaseline(t *testing.T) {
	entered, resumed := make(chan struct{}), make(chan struct{})
	store := testService(t, Options{MediaRoot: t.TempDir(), Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"),
		Probe: func(ctx context.Context, _ string, _ int) (ProbeResult, error) {
			close(entered)
			select {
			case <-resumed:
				return ProbeResult{Videos: []Video{{ID: sampleID}}}, nil
			case <-ctx.Done():
				return ProbeResult{}, ctx.Err()
			}
		},
	})
	source := automaticFixtureSource(t, store, "Fixture", false)
	job, err := store.queueVerificationJob(t.Context(), source.ID, true, &source)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(4 * time.Second):
		t.Fatal("automatic verification did not start")
	}
	handler := store.Handler()
	request[Source](t, handler, http.MethodPatch, sourcePath(source.ID), map[string]any{"paused": true}, http.StatusOK)
	request[Source](t, handler, http.MethodPatch, sourcePath(source.ID), map[string]any{"paused": false}, http.StatusOK)
	close(resumed)
	waitForJob(t, handler, job.ID, "failed")
	source, err = readSource(t.Context(), store.db, source.ID)
	if err != nil || source.automaticBaselined || source.LastAutomaticCheckAt != nil || source.VideoCount != 0 {
		t.Fatalf("the obsolete verification updated the resumed schedule: %+v, %v", source, err)
	}
}

func TestAutomaticPendingLeaseSurvivesProcessRestart(t *testing.T) {
	path, root := filepath.Join(t.TempDir(), "youtube.sqlite"), t.TempDir()
	opts := Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")}
	store, err := Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	source := automaticFixtureSource(t, store, "Resumable", false)
	ctx := t.Context()
	if _, err := store.db.ExecContext(ctx, `INSERT INTO source_videos(source_id,video_id,position,title,channel)
		VALUES (?,?,0,'Fixture','');`, source.ID, sampleID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(ctx, "INSERT INTO automatic_pending(source_id,video_id,leased_folder_revision) VALUES (?,?,?)",
		source.ID, sampleID, source.folderRevision); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	leased, err := store.leaseAutomaticVideos(ctx, source, time.Now())
	if err != nil || len(leased) != 1 || leased[0] != sampleID {
		t.Fatalf("pending item not resumed: %v, %v", leased, err)
	}
	start := time.Now().Truncate(time.Second)
	if err := store.releaseAutomaticDownload(ctx, source.ID, sampleID, source.folderRevision, errors.New("fixture failure"), start); err != nil {
		t.Fatal(err)
	}
	if videos, err := store.leaseAutomaticVideos(ctx, source, start.Add(59*time.Second)); len(videos) != 0 || err != nil {
		t.Fatalf("retried ignoring the failure delay: %v, %v", videos, err)
	}
	if videos, err := store.leaseAutomaticVideos(ctx, source, start.Add(time.Minute)); len(videos) != 1 || err != nil {
		t.Fatalf("did not retry a persisted failure after its delay: %v, %v", videos, err)
	}
	changed := request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID),
		map[string]string{"url": "https://youtube.com/@Replacement"}, http.StatusOK)
	if changed.LastAutomaticCheckAt != nil || changed.LocalFolder != "" || automaticPendingCount(t, store, source.ID) != 0 {
		t.Fatalf("replacing the source URL retained the original schedule state: %+v", changed)
	}
}
