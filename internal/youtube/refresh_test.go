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

func waitRefresh(t *testing.T, handler http.Handler, id int64, done func(refreshJob) bool) refreshJob {
	t.Helper()
	deadline := time.After(4 * time.Second)
	for {
		job := request[refreshJob](t, handler, http.MethodGet, fmt.Sprintf("/refresh-jobs/%d", id), nil, http.StatusOK)
		if done(job) {
			return job
		}
		select {
		case <-deadline:
			t.Fatalf("refresh did not reach expected state: %+v", job)
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func TestGlobalRefreshChecksPausedSourcesAndRetainsOlderVideos(t *testing.T) {
	var activeCalls, pausedCalls atomic.Int32
	release := make(chan struct{})
	store := testService(t, Options{Probe: func(ctx context.Context, url string, _ int) (ProbeResult, error) {
		if url == "https://www.youtube.com/@FixturePaused/videos" {
			pausedCalls.Add(1)
			return ProbeResult{Videos: []Video{{ID: sampleID}}}, nil
		}
		if url != "https://www.youtube.com/@FixtureActive/videos" {
			return ProbeResult{}, fmt.Errorf("unexpected source %q", url)
		}
		if activeCalls.Add(1) == 1 {
			select {
			case <-release:
			case <-ctx.Done():
				return ProbeResult{}, ctx.Err()
			}
			return ProbeResult{Videos: []Video{{ID: sampleID, AirDate: "2024-01-03"}}}, nil
		}
		return ProbeResult{Videos: []Video{{ID: secondID, AirDate: "2025-01-01", DateApproximate: true},
			{ID: sampleID, AirDate: "2024-01-01", DateApproximate: true}}}, nil
	}})
	handler := store.Handler()
	active := testSource(t, handler, "https://youtube.com/@FixtureActive", false)
	paused := testSource(t, handler, "https://youtube.com/@FixturePaused", true)
	request[Source](t, handler, http.MethodPatch, sourcePath(paused.ID), map[string]int{"intervalSeconds": 600}, http.StatusOK)
	request[refreshJob](t, handler, http.MethodGet, "/refresh", nil, http.StatusNoContent)
	job := request[refreshJob](t, handler, http.MethodPost, "/refresh", nil, http.StatusAccepted)
	waitRefresh(t, handler, job.ID, func(job refreshJob) bool { return job.Status == "running" && job.Total == 2 && job.Current != "" })
	duplicate := request[refreshJob](t, handler, http.MethodPost, "/refresh", nil, http.StatusAccepted)
	if duplicate.ID != job.ID {
		t.Fatal("an in-progress refresh was queued twice")
	}
	close(release)
	finished := waitRefresh(t, handler, job.ID, func(job refreshJob) bool { return job.FinishedAt != "" })
	if finished.Completed != 2 || finished.Skipped != 0 || finished.Failed != 0 || finished.Status != "succeeded" {
		t.Fatalf("unexpected first refresh result: %+v", finished)
	}
	job = request[refreshJob](t, handler, http.MethodPost, "/refresh", nil, http.StatusAccepted)
	finished = waitRefresh(t, handler, job.ID, func(job refreshJob) bool { return job.FinishedAt != "" })
	list := request[struct{ Videos []Video }](t, handler, http.MethodGet, sourcePath(active.ID)+"/videos", nil, http.StatusOK).Videos
	if finished.Status != "succeeded" || activeCalls.Load() != 2 || len(list) != 2 || !list[0].DateApproximate || list[1].AirDate != "2024-01-03" || list[1].DateApproximate {
		t.Fatalf("refresh lost history or preferred an approximation: %+v; %+v", finished, list)
	}
	stillPaused := request[Source](t, handler, http.MethodGet, sourcePath(paused.ID), nil, http.StatusOK)
	if pausedCalls.Load() != 2 || stillPaused.LastCheckedAt == nil || !stillPaused.Paused || stillPaused.IntervalSeconds != 600 || stillPaused.LastAutomaticCheckAt != nil {
		t.Fatalf("manual refresh should check paused sources without changing automation: %+v", stillPaused)
	}
	var automaticChanges int
	if err := store.db.QueryRowContext(t.Context(), `SELECT (SELECT count(*) FROM jobs WHERE automatic) +
		(SELECT count(*) FROM automatic_seen) + (SELECT count(*) FROM automatic_pending)`).Scan(&automaticChanges); err != nil || automaticChanges != 0 {
		t.Fatalf("manual refresh affected automatic downloading: count=%d, err=%v", automaticChanges, err)
	}
}

func TestGlobalRefreshRetriesOnlyInvalidatedAutomaticVerification(t *testing.T) {
	for _, test := range []struct {
		name   string
		pause  bool
		probes int32
	}{
		{name: "schedule changed", pause: true, probes: 2},
		{name: "provider failed", probes: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			var calls atomic.Int32
			started, release := make(chan struct{}), make(chan struct{})
			store := testService(t, Options{MediaRoot: t.TempDir(), Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"),
				Probe: func(ctx context.Context, _ string, _ int) (ProbeResult, error) {
					if calls.Add(1) == 1 {
						close(started)
						select {
						case <-release:
						case <-ctx.Done():
							return ProbeResult{}, ctx.Err()
						}
						if !test.pause {
							return ProbeResult{}, errors.New("upstream verification failed")
						}
					}
					return ProbeResult{Videos: []Video{{ID: sampleID}}}, nil
				},
			})
			source := automaticFixtureSource(t, store, "RefreshFixture", false)
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			defer cancel()
			if err := store.startAutomaticVerification(ctx, source.ID, time.Now()); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal("automatic verification did not start")
			}
			job, err := store.startRefreshVerification(ctx, source.ID)
			if err != nil || !job.automatic {
				t.Fatalf("expected to join the existing automatic job, got %+v: %v", job, err)
			}
			if test.pause {
				request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID), map[string]bool{"paused": true}, http.StatusOK)
			}
			close(release)
			if err := store.awaitRefreshVerification(ctx, job); (err == nil) != test.pause || calls.Load() != test.probes {
				t.Fatalf("unexpected result %v after %d probes", err, calls.Load())
			}
			if test.pause {
				updated := request[Source](t, store.Handler(), http.MethodGet, sourcePath(source.ID), nil, http.StatusOK)
				if !updated.Paused || updated.LastSuccessfulAt == nil || updated.LastAutomaticCheckAt != nil {
					t.Fatalf("expected the manual follow-up to refresh metadata and keep automation paused: %+v", updated)
				}
			}
		})
	}
}

func TestScopedRefreshScansOnlyTheSelectedFolder(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{"One", "Two"} {
		if err := os.Mkdir(filepath.Join(root, folder), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, folder, "Fixture-["+sampleID+"].mp4"), []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	store := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	handler := store.Handler()
	one := testSource(t, handler, "https://youtube.com/@FixtureOne", true)
	two := testSource(t, handler, "https://youtube.com/@FixtureTwo", true)
	request[Source](t, handler, http.MethodPut, sourcePath(one.ID)+"/folder", map[string]string{"folder": "One"}, http.StatusOK)
	request[Source](t, handler, http.MethodPut, sourcePath(two.ID)+"/folder", map[string]string{"folder": "Two"}, http.StatusOK)
	job := request[refreshJob](t, handler, http.MethodPost, sourcePath(one.ID)+"/scan", nil, http.StatusAccepted)
	finished := waitRefresh(t, handler, job.ID, func(job refreshJob) bool { return job.FinishedAt != "" })
	if finished.Status != "succeeded" || finished.Completed != 1 {
		t.Fatalf("unexpected scan result: %+v", finished)
	}
	updated := request[Source](t, handler, http.MethodGet, sourcePath(one.ID), nil, http.StatusOK)
	untouched := request[Source](t, handler, http.MethodGet, sourcePath(two.ID), nil, http.StatusOK)
	if updated.LocalFileCount != 1 || untouched.LocalFileCount != 0 || updated.LastScanAt == nil || untouched.LastScanAt != nil {
		t.Fatalf("unexpected scan scope: %+v, %+v", updated, untouched)
	}
	unmapped := testSource(t, handler, "https://youtube.com/@FixtureUnmapped", false)
	job = request[refreshJob](t, handler, http.MethodPost, "/refresh", nil, http.StatusAccepted)
	finished = waitRefresh(t, handler, job.ID, func(job refreshJob) bool { return job.FinishedAt != "" })
	if finished.Status != "succeeded" || finished.Total != 2 || finished.Completed != 2 || finished.Skipped != 1 {
		t.Fatalf("without yt-dlp the global refresh should scan only mapped folders: %+v", finished)
	}
	updated = request[Source](t, handler, http.MethodGet, sourcePath(two.ID), nil, http.StatusOK)
	untouched = request[Source](t, handler, http.MethodGet, sourcePath(unmapped.ID), nil, http.StatusOK)
	if updated.LocalFileCount != 1 || updated.LastScanAt == nil || untouched.LastScanAt != nil {
		t.Fatalf("unexpected local-only global refresh: %+v, %+v", updated, untouched)
	}
}
