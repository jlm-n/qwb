package qbittorrent

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type pollFixture struct {
	rid, body string
	status    int
}

func fixtureSyncer(t *testing.T, fixtures []pollFixture) *Syncer {
	t.Helper()
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		index := int(calls.Add(1)) - 1
		if index >= len(fixtures) {
			t.Errorf("unexpected poll request %d", index+1)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fixture := fixtures[index]
		if rid := r.URL.Query().Get("rid"); rid != fixture.rid {
			t.Errorf("poll %d requested RID %s; want %s", index+1, rid, fixture.rid)
		}
		if fixture.status != 0 {
			w.WriteHeader(fixture.status)
		}
		_, _ = io.WriteString(w, fixture.body)
	}))
	t.Cleanup(upstream.Close)
	t.Cleanup(func() {
		if got := int(calls.Load()); got != len(fixtures) {
			t.Errorf("made %d requests; want %d", got, len(fixtures))
		}
	})
	return newFixtureSyncer(t, upstream.URL)
}

func newFixtureSyncer(t *testing.T, url string) *Syncer {
	t.Helper()
	client, err := NewClient(url, "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	return NewSyncer(client)
}

func expectPoll(t *testing.T, syncer *Syncer, want PollResult) {
	t.Helper()
	got, err := syncer.Poll(context.Background())
	if err != nil || got != want {
		t.Fatalf("Poll() = %+v, %v; want %+v", got, err, want)
	}
}

func TestSyncerMergesPatchesAndAppliesRemovals(t *testing.T) {
	syncer := fixtureSyncer(t, []pollFixture{
		{rid: "0", body: `{
			"rid":42,"full_update":true,
			"torrents":{"keep":{"name":"Fixture","bytes":9007199254740993,"nested":{"old":true}},"gone":{"name":"Remove"}},
			"categories":{"keep":{"name":"keep","savePath":"/data"},"gone":{"name":"gone"}},
			"trackers":{"keep":["gone"],"gone":["keep"]},
			"tags":["keep","gone"],"server_state":{"dl_info_speed":200,"ul_info_speed":100}
		}`},
		{rid: "42", body: `{
			"rid":43,
			"torrents":{"keep":{"state":"uploading","nested":{"new":1}},"new":{"name":"Another"},"gone":{"priority":1}},
			"torrents_removed":["gone","unseen"],
			"categories":{"keep":{"savePath":"/new"},"new":{"name":"new"}},"categories_removed":["gone"],
			"trackers":{"keep":["keep","new"],"new":["new"]},"trackers_removed":["gone"],
			"tags":["keep","new","new","transient"],"tags_removed":["gone","transient"],
			"server_state":{"dl_info_speed":0,"future_field":{"number":18446744073709551615}}
		}`},
		{rid: "43", body: `{"rid":43}`},
		{rid: "43", body: `{"rid":44,"torrents":{"gone":{"name":"Reinserted"}}}`},
	})
	if _, exists := syncer.Current(); exists {
		t.Fatal("Current() returned a snapshot before its first poll")
	}
	expectPoll(t, syncer, PollResult{RID: 42, FullUpdate: true, TorrentCount: 2})
	expectPoll(t, syncer, PollResult{RID: 43, TorrentCount: 2})
	state, exists := syncer.Current()
	if !exists || state.RID != 43 {
		t.Fatalf("expected merged snapshot with RID 43, got RID %d, present %t", state.RID, exists)
	}
	if _, removed := state.Torrents["gone"]; removed || len(state.Torrents) != 2 || string(state.Torrents["new"]["name"]) != `"Another"` {
		t.Fatalf("unexpected merged torrents: %v", state.Torrents)
	}
	kept := state.Torrents["keep"]
	if string(kept["name"]) != `"Fixture"` || string(kept["bytes"]) != "9007199254740993" ||
		string(kept["state"]) != `"uploading"` || string(kept["nested"]) != `{"new":1}` {
		t.Fatalf("expected exact shallow torrent field patches, got %v", kept)
	}
	if _, removed := state.Categories["gone"]; removed || len(state.Categories) != 2 ||
		string(state.Categories["keep"]["name"]) != `"keep"` || string(state.Categories["keep"]["savePath"]) != `"/new"` ||
		string(state.Categories["new"]["name"]) != `"new"` {
		t.Fatalf("unexpected merged categories: %v", state.Categories)
	}
	if _, removed := state.Trackers["gone"]; removed || len(state.Trackers) != 2 ||
		!slices.Equal(state.Trackers["keep"], []string{"keep", "new"}) || !slices.Equal(state.Trackers["new"], []string{"new"}) {
		t.Fatalf("unexpected merged trackers: %v", state.Trackers)
	}
	if !slices.Equal(state.Tags, []string{"keep", "new"}) {
		t.Fatalf("unexpected merged tags: %v", state.Tags)
	}
	if string(state.ServerState["dl_info_speed"]) != "0" || string(state.ServerState["ul_info_speed"]) != "100" ||
		string(state.ServerState["future_field"]) != `{"number":18446744073709551615}` {
		t.Fatalf("unexpected merged server state: %v", state.ServerState)
	}

	expectPoll(t, syncer, PollResult{RID: 43, TorrentCount: 2})
	if unchanged, _ := syncer.Current(); !reflect.DeepEqual(unchanged, state) {
		t.Fatal("an empty delta changed the previous snapshot")
	}

	expectPoll(t, syncer, PollResult{RID: 44, TorrentCount: 3})
	reinserted, _ := syncer.Current()
	if fields := reinserted.Torrents["gone"]; len(fields) != 1 || string(fields["name"]) != `"Reinserted"` {
		t.Fatalf("reinsertion carried fields from the removed torrent: %v", fields)
	}
}

func TestSyncerRetainsLastGoodStateAndRequestsBaselineAfterFailure(t *testing.T) {
	syncer := fixtureSyncer(t, []pollFixture{
		{rid: "0", body: `{"rid":100,"full_update":true,"torrents":{"keep":{"name":"Old","bytes":10}},"categories":{"old":{}},"trackers":{"old":["keep"]},"tags":["old"],"server_state":{"old":1}}`},
		{rid: "100", status: http.StatusServiceUnavailable},
		{rid: "0", body: `{"rid":101,"torrents":{"keep":{"bytes":20}}}`},
		{rid: "0", body: `{"rid":2,"full_update":true,"torrents":{"keep":{"name":"New"}}}`},
		{rid: "2", body: `{"rid":1,"full_update":true}`},
	})
	expectPoll(t, syncer, PollResult{RID: 100, FullUpdate: true, TorrentCount: 1})
	original, _ := syncer.Current()
	for i := 0; i < 2; i++ {
		if _, err := syncer.Poll(context.Background()); err == nil {
			t.Fatal("expected upstream error or missing baseline error")
		}
		if preserved, exists := syncer.Current(); !exists || !reflect.DeepEqual(preserved, original) {
			t.Fatal("lost last good state during failed poll")
		}
	}

	expectPoll(t, syncer, PollResult{RID: 2, FullUpdate: true, TorrentCount: 1})
	state, _ := syncer.Current()
	keep := state.Torrents["keep"]
	if string(keep["name"]) != `"New"` || len(keep) != 1 ||
		len(state.Categories) != 0 || len(state.Trackers) != 0 || len(state.Tags) != 0 || len(state.ServerState) != 0 {
		t.Fatalf("full update retained old state: %+v", state)
	}

	expectPoll(t, syncer, PollResult{RID: 1, FullUpdate: true, TorrentCount: 0})
	state, exists := syncer.Current()
	if !exists || state.RID != 1 || state.Torrents == nil || len(state.Torrents) != 0 {
		t.Fatalf("unexpected empty upstream reset: %+v, present %t", state, exists)
	}
}

func TestSyncerCurrentIsIndependentOfInternalState(t *testing.T) {
	syncer := fixtureSyncer(t, []pollFixture{
		{rid: "0", body: `{"rid":1,"full_update":true,"torrents":{"keep":{"name":"Original"}},"categories":{"keep":{"name":"Original"}},"trackers":{"keep":["keep"]},"tags":["Original"],"server_state":{"state":1}}`},
		{rid: "1", body: `{"rid":2,"torrents":{"keep":{"downloaded":1}}}`},
	})
	expectPoll(t, syncer, PollResult{RID: 1, FullUpdate: true, TorrentCount: 1})
	original, _ := syncer.Current()
	caller, _ := syncer.Current()
	caller.Torrents["keep"]["name"][1] = 'X'
	caller.Torrents["keep"]["added"] = []byte(`true`)
	caller.Torrents["extra"] = Fields{}
	caller.Categories["keep"]["name"][1] = 'X'
	caller.Categories["extra"] = Fields{}
	caller.Trackers["keep"][0] = "Changed"
	caller.Trackers["extra"] = []string{"extra"}
	caller.Tags[0] = "Changed"
	caller.ServerState["state"][0] = '2'
	caller.ServerState["added"] = []byte(`false`)
	if unchanged, _ := syncer.Current(); !reflect.DeepEqual(unchanged, original) {
		t.Fatal("mutating the returned snapshot changed the internal state")
	}

	expectPoll(t, syncer, PollResult{RID: 2, TorrentCount: 1})
	if _, changed := original.Torrents["keep"]["downloaded"]; changed {
		t.Fatal("an upstream delta changed a previously returned snapshot")
	}
}

func TestSyncerSerializesPollsAndCanReadDuringRequest(t *testing.T) {
	var calls atomic.Int32
	entered := make(chan struct{})
	release := make(chan struct{})
	releasePoll := sync.OnceFunc(func() { close(release) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rid := r.URL.Query().Get("rid")
		switch calls.Add(1) {
		case 1:
			if rid != "0" {
				t.Errorf("initial poll requested RID %s; want 0", rid)
			}
			_, _ = io.WriteString(w, `{"rid":1,"full_update":true}`)
		case 2:
			if rid != "1" {
				t.Errorf("blocked poll requested RID %s; want 1", rid)
			}
			close(entered)
			select {
			case <-release:
				_, _ = io.WriteString(w, `{"rid":2}`)
			case <-r.Context().Done():
			}
		case 3:
			if rid != "2" {
				t.Errorf("queued poll requested RID %s; want 2", rid)
			}
			_, _ = io.WriteString(w, `{"rid":3}`)
		default:
			t.Error("unexpected poll request")
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	defer releasePoll()
	syncer := newFixtureSyncer(t, upstream.URL)
	expectPoll(t, syncer, PollResult{RID: 1, FullUpdate: true})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	type completedPoll struct {
		result PollResult
		err    error
	}
	startPoll := func() <-chan completedPoll {
		done := make(chan completedPoll, 1)
		go func() {
			result, err := syncer.Poll(ctx)
			done <- completedPoll{result, err}
		}()
		return done
	}
	active := startPoll()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("upstream never entered the blocked poll")
	}

	read := make(chan int64, 1)
	go func() {
		state, _ := syncer.Current()
		read <- state.RID
	}()
	select {
	case rid := <-read:
		if rid != 1 {
			t.Fatalf("Current() returned RID %d while a poll was pending; want 1", rid)
		}
	case <-ctx.Done():
		t.Fatal("Current() was blocked by the upstream request")
	}

	queued := startPoll()
	canceled, cancelQueued := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancelQueued()
	if _, err := syncer.Poll(canceled); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("canceled Poll() returned %v", err)
	}
	if calls.Load() != 2 {
		t.Fatal("a queued poll reached the upstream while a request was active")
	}
	releasePoll()
	for index, done := range []<-chan completedPoll{active, queued} {
		select {
		case completed := <-done:
			if want := int64(index + 2); completed.err != nil || completed.result.RID != want {
				t.Fatalf("poll returned %+v, %v; want RID %d", completed.result, completed.err, want)
			}
		case <-ctx.Done():
			t.Fatal("a pending poll did not finish")
		}
	}
	if state, _ := syncer.Current(); state.RID != 3 {
		t.Fatalf("final RID %d; want 3", state.RID)
	}
}
