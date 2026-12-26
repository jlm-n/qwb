package qbittorrent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func browserRead(t *testing.T, handler http.Handler, query string) MainData {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, mainDataPath+query, nil))
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected browser sync response: HTTP %d (%s)", response.Code, response.Body)
	}
	var data MainData
	if err := json.Unmarshal(response.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestBrowserSyncUsesLocalRIDAndReplaysRecentPatches(t *testing.T) {
	syncer := fixtureSyncer(t, []pollFixture{
		{rid: "0", body: `{"rid":42,"full_update":true,"torrents":{"id":{"name":"Fixture","old":10},"removed":{}}}`},
		{rid: "42", body: `{"rid":43,"torrents":{"id":{"downloaded":9007199254740993}},"torrents_removed":["removed"]}`},
		{rid: "43", body: `{"rid":44,"torrents":{"id":{"state":"uploading"}},"tags":["new"]}`},
		{rid: "44", body: `{"rid":44}`},
		{rid: "44", body: `{"rid":44}`},
		{rid: "44", status: http.StatusServiceUnavailable, body: "upstream-only diagnostic"},
		{rid: "0", body: `{"rid":3,"full_update":true,"torrents":{"id":{"name":"After restart"}}}`},
	})
	handler := syncer.client.Handler(context.Background(), time.Nanosecond)
	initial := browserRead(t, handler, "?rid=0")
	if !initial.FullUpdate || initial.RID < firstBrowserRID || len(initial.Torrents) != 2 {
		t.Fatalf("unexpected first browser snapshot: %+v", initial)
	}
	initialQuery := fmt.Sprintf("?rid=%d", initial.RID)
	first := browserRead(t, handler, initialQuery)
	if first.FullUpdate || first.RID != initial.RID+1 || string(first.Torrents["id"]["downloaded"]) != "9007199254740993" ||
		len(first.Torrents["id"]) != 1 || len(first.TorrentsRemoved) != 1 || first.TorrentsRemoved[0] != "removed" {
		t.Fatalf("unexpected browser patch: %+v", first)
	}
	combined := browserRead(t, handler, initialQuery)
	if combined.FullUpdate || combined.RID != first.RID+1 || len(combined.Torrents["id"]) != 2 ||
		string(combined.Torrents["id"]["downloaded"]) != "9007199254740993" ||
		string(combined.Torrents["id"]["state"]) != `"uploading"` ||
		len(combined.TorrentsRemoved) != 1 || len(combined.Tags) != 1 || combined.Tags[0] != "new" {
		t.Fatalf("unexpected replayed browser patch: %+v", combined)
	}
	invalid := browserRead(t, handler, initialQuery+"&rid=%ZZ")
	if !invalid.FullUpdate || invalid.RID != combined.RID || len(invalid.Torrents) != 1 || invalid.Categories == nil || invalid.Trackers == nil ||
		string(invalid.Torrents["id"]["name"]) != `"Fixture"` {
		t.Fatalf("malformed browser cursor did not fall back to complete data: %+v", invalid)
	}
	latestQuery := fmt.Sprintf("?rid=%d", combined.RID)
	unchanged := browserRead(t, handler, latestQuery)
	if unchanged.FullUpdate || unchanged.RID != combined.RID || unchanged.Torrents != nil || unchanged.Tags != nil {
		t.Fatalf("browser should receive only the current RID when unchanged: %+v", unchanged)
	}

	failure := httptest.NewRecorder()
	handler.ServeHTTP(failure, httptest.NewRequest(http.MethodGet, mainDataPath+latestQuery, nil))
	if failure.Code != http.StatusBadGateway || failure.Body.String() != "{\"error\":\"Could not load qBittorrent synchronization data.\"}\n" {
		t.Fatalf("unsanitized error or incorrect status: %d %s", failure.Code, failure.Body)
	}
	recovered := browserRead(t, handler, latestQuery)
	if !recovered.FullUpdate || recovered.RID != combined.RID+1 || len(recovered.Torrents["id"]) != 1 ||
		string(recovered.Torrents["id"]["name"]) != `"After restart"` || len(recovered.Tags) != 0 {
		t.Fatalf("browser did not receive a clean full snapshot on recovery: %+v", recovered)
	}
}

func TestBrowserSyncReportsUpstreamTimeout(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer upstream.Close()
	client, err := NewClientWithTimeout(upstream.URL, "fixture-token", 50*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	client.Handler(context.Background(), time.Second).ServeHTTP(response, httptest.NewRequest(http.MethodGet, mainDataPath+"?rid=0", nil))
	if response.Code != http.StatusGatewayTimeout || response.Body.String() != "{\"error\":\"qBittorrent took too long to respond.\"}\n" {
		t.Fatalf("expected a sanitized upstream timeout, got HTTP %d: %s", response.Code, response.Body)
	}
}

func TestBrowserSyncSendsFullWhenADeletedTorrentWasReinserted(t *testing.T) {
	syncer := fixtureSyncer(t, []pollFixture{
		{rid: "0", body: `{"rid":20,"full_update":true,"torrents":{"id":{"name":"Fixture","old":10}}}`},
		{rid: "20", body: `{"rid":21,"torrents_removed":["id"]}`},
		{rid: "21", body: `{"rid":22,"torrents":{"id":{"name":"Reinserted"}}}`},
		{rid: "22", body: `{"rid":22}`},
	})
	handler := syncer.client.Handler(context.Background(), time.Nanosecond)
	initial := browserRead(t, handler, "?rid=0")
	beforeRemoval := fmt.Sprintf("?rid=%d", initial.RID)
	removed := browserRead(t, handler, beforeRemoval)
	if removed.FullUpdate || len(removed.TorrentsRemoved) != 1 {
		t.Fatalf("unexpected patch after deletion: %+v", removed)
	}
	restored := browserRead(t, handler, beforeRemoval)
	if !restored.FullUpdate || len(restored.Torrents["id"]) != 1 || string(restored.Torrents["id"]["name"]) != `"Reinserted"` {
		t.Fatalf("expected a full reset when replacement crosses browser cursor: %+v", restored)
	}
	afterRemoval := browserRead(t, handler, fmt.Sprintf("?rid=%d", removed.RID))
	if afterRemoval.FullUpdate || len(afterRemoval.Torrents["id"]) != 1 {
		t.Fatalf("a browser past the deletion should get a sparse addition: %+v", afterRemoval)
	}
}

func TestBrowserSyncSharesPollAndHonorsServerShutdown(t *testing.T) {
	var calls atomic.Int32
	entered := make(chan struct{})
	release := make(chan struct{})
	releasePoll := sync.OnceFunc(func() { close(release) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) == 1 {
			close(entered)
		}
		<-release
		_, _ = io.WriteString(w, `{"rid":1,"full_update":true}`)
	}))
	defer upstream.Close()
	defer releasePoll()
	serverContext, stop := context.WithCancel(context.Background())
	defer stop()
	client := newFixtureSyncer(t, upstream.URL).client
	handler := client.Handler(serverContext, time.Hour)
	request := func(ctx context.Context) <-chan *httptest.ResponseRecorder {
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodGet, mainDataPath, nil))
			done <- response
		}()
		return done
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	leaderCtx, cancelLeader := context.WithCancel(ctx)
	defer cancelLeader()
	leader := request(leaderCtx)
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("upstream poll never started")
	}

	follower := request(ctx)
	cancelLeader()
	releasePoll()
	select {
	case <-leader:
	case <-ctx.Done():
		t.Fatal("initial browser request did not finish")
	}
	select {
	case result := <-follower:
		if result.Code != http.StatusOK || calls.Load() != 1 {
			t.Fatalf("browser requests did not share the poll: HTTP %d, %d upstream calls", result.Code, calls.Load())
		}
	case <-ctx.Done():
		t.Fatal("other browser request did not finish")
	}
	stop()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, mainDataPath, nil))
	if response.Code != http.StatusServiceUnavailable || calls.Load() != 1 {
		t.Fatalf("stopped handler did not return 503 without polling: %d", response.Code)
	}
}
