package qbittorrent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestActivityReadsSharedSamplesWithoutDrivingTheUpstreamPoll(t *testing.T) {
	calls := 0
	added := time.Now().Add(-time.Hour).Unix()
	client := Client{baseURL: "http://qwb-fixture", httpClient: &http.Client{Transport: liveTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if calls > 1 {
			return &http.Response{StatusCode: http.StatusBadGateway, Body: io.NopCloser(strings.NewReader("private upstream error"))}, nil
		}
		payload := fmt.Sprintf(`{"rid":1,"full_update":true,"torrents":{
			"slow":{"name":"Slow","state":"downloading","progress":0.2,"dlspeed":15,"added_on":%d},
			"fast":{"name":"Fast","state":"forcedDL","progress":0.7,"dlspeed":25},
			"paused":{"name":"Paused","state":"stoppedDL","progress":0.1,"dlspeed":0},
			"complete":{"name":"Complete","state":"uploading","progress":1,"completion_on":%d}},
			"server_state":{"dl_info_speed":40,"up_info_speed":90}}`, added, added+10)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	ctx := context.Background()
	live := client.Live(ctx, LiveOptions{Interval: time.Hour})
	defer live.Close()
	read := func() activitySummary {
		t.Helper()
		w := httptest.NewRecorder()
		live.ActivityHandler(func(_ context.Context, hash string) string {
			if hash != "fast" {
				t.Fatalf("unexpected artwork lookup for %q", hash)
			}
			return "/poster.png"
		}).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/activity/v1", nil))
		var report activitySummary
		if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil || w.Code != http.StatusOK {
			t.Fatalf("activity returned %d and %s", w.Code, w.Body)
		}
		return report
	}
	if initial := read(); initial.Connected || calls != 0 {
		t.Fatalf("empty cache caused a poll or reported a connection: %+v", initial)
	}
	if _, err := live.Snapshot(ctx); err != nil {
		t.Fatal(err)
	}
	report := read()
	if !report.Connected || report.SampledAt == nil || report.DownloadSpeed != 40 || report.UploadSpeed != 90 {
		t.Fatalf("unexpected connection and speed summary: %+v", report)
	}
	if report.DownloadCount != 2 || len(report.Downloads) != 2 || report.Downloads[0].Hash != "fast" || report.Downloads[0].Progress != 0.7 {
		t.Fatalf("unexpected active downloads: %v", report.Downloads)
	}
	if report.Downloads[0].PosterURL != "/poster.png" || report.Downloads[1].PosterURL != "" {
		t.Fatalf("unexpected download posters: %v", report.Downloads)
	}
	if len(report.Recent) != 2 || report.Recent[0].Kind != "completed" || report.Recent[0].Hash != "complete" || report.Recent[1].Kind != "added" {
		t.Fatalf("unexpected recent events: %v", report.Recent)
	}
	_ = read()
	if calls != 1 || live.browser.activity.Load() != 0 {
		t.Fatalf("reading activity triggered or promoted the upstream poll")
	}
	live.browser.lastPollAt = time.Time{}
	if _, err := live.Snapshot(ctx); err == nil {
		t.Fatal("expected unavailable upstream")
	}
	report = read()
	if report.Connected || len(report.Downloads) != 0 || len(report.Recent) != 2 || calls != 2 {
		t.Fatalf("failed poll did not preserve history while clearing live transfers: %+v", report)
	}
}
