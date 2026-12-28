package youtube

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"time"
)

const (
	fixtureFirstPlaylist  = "https://www.youtube.com/playlist?list=PLFirstFixture"
	fixtureSecondPlaylist = "https://www.youtube.com/playlist?list=PLSecondFixture"
)

func TestSelectedPlaylistVerificationMergesResultsAndPreservesPreviousSnapshotOnFailure(t *testing.T) {
	const secondPlaylistOnly = "OnlySecond1"
	var firstCalls, secondCalls atomic.Int32
	var failSecond atomic.Bool
	store := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"),
		Probe: func(_ context.Context, url string, limit int) (ProbeResult, error) {
			if limit != 2 {
				return ProbeResult{}, fmt.Errorf("playlist probe limit = %d, want 2", limit)
			}
			switch url {
			case fixtureFirstPlaylist:
				firstCalls.Add(1)
				if failSecond.Load() {
					return ProbeResult{Videos: []Video{{ID: "NotSaved001", Title: "Uncommitted video"}}}, nil
				}
				return ProbeResult{Videos: []Video{
					{ID: sampleID, Title: "First playlist version"}, {ID: secondID}, {ID: "TooMany0001"},
				}}, nil
			case fixtureSecondPlaylist:
				secondCalls.Add(1)
				if failSecond.Load() {
					return ProbeResult{}, errors.New("fixture playlist is unavailable")
				}
				return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Second playlist version"}, {ID: secondPlaylistOnly}}}, nil
			default:
				return ProbeResult{}, fmt.Errorf("probed an unselected source %q", url)
			}
		},
	})
	handler := store.Handler()
	source := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://www.youtube.com/@Selected", "syncMode": "playlists", "limit": 2,
		"playlistUrls": []string{fixtureFirstPlaylist, fixtureSecondPlaylist},
	}, http.StatusCreated)
	path := sourcePath(source.ID)
	job := request[Job](t, handler, http.MethodPost, path+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, job.ID, "succeeded")
	before := request[struct{ Videos []Video }](t, handler, http.MethodGet, path+"/videos", nil, http.StatusOK).Videos
	if len(before) != 3 || before[0].ID != sampleID || before[0].Title != "First playlist version" ||
		before[1].ID != secondID || before[2].ID != secondPlaylistOnly {
		t.Fatalf("expected the unique in-window videos in configured playlist order: %+v", before)
	}
	if firstCalls.Load() != 1 || secondCalls.Load() != 1 {
		t.Fatalf("expected one probe per selected playlist, got %d and %d", firstCalls.Load(), secondCalls.Load())
	}
	snapshot := request[Source](t, handler, http.MethodGet, path, nil, http.StatusOK)
	if snapshot.LastSuccessfulAt == nil {
		t.Fatal("successful playlist check did not update the source")
	}

	failSecond.Store(true)
	job = request[Job](t, handler, http.MethodPost, path+"/verify", nil, http.StatusAccepted)
	failed := waitForJob(t, handler, job.ID, "failed")
	if failed.Error == nil {
		t.Fatalf("failure did not identify a verification error: %+v", failed)
	}
	after := request[struct{ Videos []Video }](t, handler, http.MethodGet, path+"/videos", nil, http.StatusOK).Videos
	reloaded := request[Source](t, handler, http.MethodGet, path, nil, http.StatusOK)
	if !reflect.DeepEqual(before, after) || reloaded.LastSuccessfulAt == nil || *reloaded.LastSuccessfulAt != *snapshot.LastSuccessfulAt {
		t.Fatalf("failed check changed the successful snapshot: videos=%+v source=%+v", after, reloaded)
	}
}

func TestSelectedPlaylistsAutomaticBaselineQueuesOnlyNewUniqueVideos(t *testing.T) {
	var newUpload atomic.Bool
	store := testService(t, Options{MediaRoot: t.TempDir(), Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"),
		Probe: func(_ context.Context, url string, _ int) (ProbeResult, error) {
			var videos []Video
			switch url {
			case fixtureFirstPlaylist:
				videos = []Video{{ID: sampleID}}
			case fixtureSecondPlaylist:
				videos = []Video{{ID: "Baseline002"}}
			default:
				return ProbeResult{}, fmt.Errorf("probed an unselected source %q", url)
			}
			if newUpload.Load() {
				videos = append([]Video{{ID: secondID}}, videos...)
			}
			return ProbeResult{Videos: videos}, nil
		},
	})
	handler := store.Handler()
	source := request[Source](t, handler, http.MethodPost, "/sources", map[string]any{
		"url": "https://www.youtube.com/@Selected", "syncMode": "playlists", "paused": false, "intervalSeconds": 120,
		"playlistUrls": []string{fixtureFirstPlaylist, fixtureSecondPlaylist},
	}, http.StatusCreated)
	request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Selected"}, http.StatusOK)
	store.checkAutomaticSources(t.Context(), time.Now())
	baseline := waitAutomaticVerification(t, store, source.ID, 0)
	if pending := automaticPendingCount(t, store, source.ID); pending != 0 {
		t.Fatalf("baseline queued a backlog of %d videos", pending)
	}

	newUpload.Store(true)
	store.checkAutomaticSources(t.Context(), time.Now().Add(3*time.Minute))
	waitAutomaticVerification(t, store, source.ID, baseline.ID)
	var pendingID string
	if err := store.db.QueryRowContext(t.Context(), "SELECT video_id FROM automatic_pending WHERE source_id=?", source.ID).Scan(&pendingID); err != nil {
		t.Fatal(err)
	}
	if pending := automaticPendingCount(t, store, source.ID); pending != 1 || pendingID != secondID {
		t.Fatalf("expected just the new video shared between playlists, got %d (%q)", pending, pendingID)
	}
}
