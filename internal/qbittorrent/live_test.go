package qbittorrent

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type liveTransport func(*http.Request) (*http.Response, error)

func (transport liveTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func TestLiveSharesCursorAndKeepsSearchOnIdleCadence(t *testing.T) {
	polls := make(chan string, 8)
	client := Client{baseURL: "http://qwb-fixture", httpClient: &http.Client{Transport: liveTransport(func(r *http.Request) (*http.Response, error) {
		rid := r.URL.Query().Get("rid")
		select {
		case polls <- rid:
		default:
		}
		payload := `{"rid":1}`
		if rid == "0" {
			payload = `{"rid":1,"full_update":true,"torrents":{}}`
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	live := client.Live(ctx, LiveOptions{Interval: 25 * time.Millisecond, IdleInterval: 500 * time.Millisecond, ActiveWindow: 250 * time.Millisecond})
	defer live.Close()
	wait := func(want string) {
		t.Helper()
		select {
		case got := <-polls:
			if got != want {
				t.Errorf("upstream RID %s, expected %s", got, want)
			}
		case <-ctx.Done():
			t.Fatal("expected qBittorrent poll")
		}
	}
	wait("0")
	select {
	case rid := <-polls:
		t.Fatalf("idle sampler ran early with RID %s", rid)
	case <-time.After(60 * time.Millisecond):
	}
	if _, err := live.Snapshot(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case rid := <-polls:
		t.Fatalf("reading the snapshot caused an idle poll with RID %s", rid)
	default:
	}
	w := httptest.NewRecorder()
	live.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, mainDataPath+"?rid=0", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "full_update") {
		t.Fatalf("browser did not receive cached full state: %d", w.Code)
	}
	wait("1")
	wait("1")
}

func TestLiveTorrentReadsCurrentFieldsAndObservesRemoval(t *testing.T) {
	const hash = "1111111111111111111111111111111111111111"
	var rids []string
	client := Client{baseURL: "http://qwb-fixture", httpClient: &http.Client{Transport: liveTransport(func(r *http.Request) (*http.Response, error) {
		rid := r.URL.Query().Get("rid")
		rids = append(rids, rid)
		payload := `{"rid":2,"torrents_removed":["` + hash + `"]}`
		if rid == "0" {
			payload = `{"rid":1,"full_update":true,"torrents":{"` + hash + `":{"name":"Fixture"}}}`
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	ctx := context.Background()
	live := client.Live(ctx, LiveOptions{Interval: time.Hour})
	defer live.Close()

	fields, found, err := live.Torrent(ctx, hash)
	if err != nil || !found || string(fields["name"]) != `"Fixture"` {
		t.Fatalf("initial torrent lookup = %v, %v, %v", fields, found, err)
	}
	fields["name"][1] = 'X'
	fields, found, err = live.Torrent(ctx, hash)
	if err != nil || !found || string(fields["name"]) != `"Fixture"` || len(rids) != 1 {
		t.Fatalf("cached lookup changed its fields or polled early: %v, %v, %v (%v)", fields, found, err, rids)
	}
	live.browser.lastPollAt = time.Time{}
	fields, found, err = live.Torrent(ctx, hash)
	if err != nil || found || fields != nil || len(rids) != 2 || rids[1] != "1" {
		t.Fatalf("removed torrent lookup = %v, %v, %v (%v)", fields, found, err, rids)
	}
}

func TestLiveCachedTorrentHashesNeverPollsAndDropsUnavailableState(t *testing.T) {
	hash := strings.Repeat("a", 40)
	v2Hash := strings.Repeat("b", 64)
	zero := strings.Repeat("0", 40)
	var polls int
	client := Client{baseURL: "http://qwb-fixture", httpClient: &http.Client{Transport: liveTransport(func(r *http.Request) (*http.Response, error) {
		polls++
		if polls > 1 {
			return &http.Response{StatusCode: http.StatusBadGateway, Body: io.NopCloser(strings.NewReader("unavailable"))}, nil
		}
		payload := `{"rid":1,"full_update":true,"torrents":{"` + strings.ToUpper(hash) + `":{"infohash_v2":"` + v2Hash +
			`"},"invalid-key":{"infohash_v1":"` + zero + `"}}}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	ctx := context.Background()
	live := client.Live(ctx, LiveOptions{Interval: time.Hour})
	defer live.Close()
	if hashes := live.CachedTorrentHashes(); hashes != nil || polls != 0 {
		t.Fatalf("unseeded cache performed a poll or returned hashes: %v (%d polls)", hashes, polls)
	}
	if _, err := live.Snapshot(ctx); err != nil {
		t.Fatal(err)
	}
	hashes := live.CachedTorrentHashes()
	if _, present := hashes[hash]; !present || len(hashes) != 2 || polls != 1 {
		t.Fatalf("cache should read validated normalized identifiers without polling: %v (%d polls)", hashes, polls)
	}
	if _, present := hashes[v2Hash]; !present {
		t.Fatalf("cache lost the torrent v2 info hash: %v", hashes)
	}
	delete(hashes, hash)
	if _, present := live.CachedTorrentHashes()[hash]; !present {
		t.Fatal("editing a hash set changed the shared cache")
	}
	live.browser.lastPollAt = time.Time{}
	if _, err := live.Snapshot(ctx); err == nil {
		t.Fatal("expected the next upstream poll to fail")
	}
	if hashes := live.CachedTorrentHashes(); hashes != nil || polls != 2 {
		t.Fatalf("cache exposed stale identifiers after an upstream failure: %v (%d polls)", hashes, polls)
	}
}
