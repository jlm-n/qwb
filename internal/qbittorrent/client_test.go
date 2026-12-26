package qbittorrent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSnapshotRequestsFullSnapshot(t *testing.T) {
	fixture, err := os.ReadFile("testdata/full_snapshot.json")
	if err != nil {
		t.Fatal(err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.RequestURI() != "/wrapped/qbit/api/v2/sync/maindata?rid=0" {
			t.Errorf("unexpected snapshot request: %s %s", r.Method, r.URL.RequestURI())
		}
		if r.Header.Get("Authorization") != "Bearer fixture-api-token" || r.Header.Get("Cookie") != "" {
			t.Error("expected the API token only in the Authorization header")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(fixture)
	}))
	defer upstream.Close()

	client, err := NewClient(upstream.URL+"/wrapped/qbit///", "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := client.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.RID != 42 || len(snapshot.Torrents) != 2 {
		t.Fatalf("expected RID 42 and two torrents, got RID %d and %d torrents", snapshot.RID, len(snapshot.Torrents))
	}
	torrent := snapshot.Torrents["1111111111111111111111111111111111111111"]
	var future map[string]json.Number
	if err := json.Unmarshal(torrent["future_qbittorrent_field"], &future); err != nil {
		t.Fatal(err)
	}
	if string(torrent["name"]) != `"Fixture Documentary"` || future["exact_count"] != "9007199254740993" {
		t.Fatal("snapshot did not preserve the original torrent fields")
	}
	if string(snapshot.ServerState["connection_status"]) != `"connected"` {
		t.Fatal("snapshot did not retain server state")
	}
}

func TestMainDataReadsUpdatesWithProvidedRID(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/wrapped/qbit/api/v2/sync/maindata" || r.Header.Get("Authorization") != "Bearer fixture-api-token" {
			t.Error("expected a GET to the configured path with an Authorization header")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.RawQuery {
		case "rid=42":
			_, _ = io.WriteString(w, `{
				"rid":43,
				"torrents":{"torrent-a":{"uploaded":9007199254740993}},
				"categories":{"movies":{"savePath":"/fixtures/movies"}},
				"trackers":{"https://tracker.invalid/announce":["torrent-a"]},
				"tags":["new-tag"],
				"server_state":{"up_info_speed":10},
				"torrents_removed":["torrent-b"],
				"categories_removed":["old-category"],
				"trackers_removed":["https://old-tracker.invalid/announce"],
				"tags_removed":["old-tag"]
			}`)
		case "rid=43":
			_, _ = io.WriteString(w, `{"rid":43}`)
		case "rid=44":
			_, _ = io.WriteString(w, `{"rid":1,"full_update":true,"torrents":{},"tags":[]}`)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	client, err := NewClient(upstream.URL+"/wrapped/qbit", "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}

	update, err := client.MainData(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	if update.FullUpdate || update.RID != 43 || string(update.Torrents["torrent-a"]["uploaded"]) != "9007199254740993" {
		t.Fatal("incremental torrent update did not preserve the RID or fields")
	}
	if string(update.Categories["movies"]["savePath"]) != `"/fixtures/movies"` ||
		string(update.ServerState["up_info_speed"]) != "10" ||
		!slices.Equal(update.Trackers["https://tracker.invalid/announce"], []string{"torrent-a"}) ||
		!slices.Equal(update.Tags, []string{"new-tag"}) {
		t.Fatal("incremental category, server state, tracker or tag updates were lost")
	}
	if !slices.Equal(update.TorrentsRemoved, []string{"torrent-b"}) ||
		!slices.Equal(update.CategoriesRemoved, []string{"old-category"}) ||
		!slices.Equal(update.TrackersRemoved, []string{"https://old-tracker.invalid/announce"}) ||
		!slices.Equal(update.TagsRemoved, []string{"old-tag"}) {
		t.Fatal("incremental removals were lost")
	}

	empty, err := client.MainData(context.Background(), 43)
	if err != nil || empty.RID != 43 || empty.FullUpdate || empty.Torrents != nil || empty.Tags != nil {
		t.Fatalf("expected a sparse unchanged response, got %+v and %v", empty, err)
	}
	replacement, err := client.MainData(context.Background(), 44)
	if err != nil || replacement.RID != 1 || !replacement.FullUpdate || replacement.Torrents == nil || replacement.Tags == nil {
		t.Fatalf("expected a replacement baseline on a nonzero request RID, got %+v and %v", replacement, err)
	}
}

func TestDecodeMainDataRejectsMalformedSections(t *testing.T) {
	tests := map[string]string{
		"null update flag":      `"full_update":null`,
		"null torrent map":      `"torrents":null`,
		"null torrent":          `"torrents":{"id":null}`,
		"null category":         `"categories":{"movies":null}`,
		"non-object category":   `"categories":{"movies":[]}`,
		"null tracker list":     `"trackers":{"tracker":null}`,
		"null tracker hash":     `"trackers":{"tracker":[null]}`,
		"non-object state":      `"server_state":[]`,
		"null state":            `"server_state":null`,
		"null tag list":         `"tags":null`,
		"invalid tag":           `"tags":[42]`,
		"invalid removed entry": `"torrents_removed":[null]`,
	}
	for name, section := range tests {
		t.Run(name, func(t *testing.T) {
			body := []byte(`{"rid":2,` + section + `}`)
			if _, err := decodeMainData(body, 1); !errors.Is(err, errInvalidMainData) {
				t.Fatalf("expected invalid sync data, got %v", err)
			}
		})
	}
}

func TestSnapshotRejectsInvalidFullUpdates(t *testing.T) {
	tests := map[string]string{
		"invalid JSON":       `{"rid":`,
		"missing RID":        `{"full_update":true}`,
		"nonpositive RID":    `{"rid":0,"full_update":true}`,
		"fractional RID":     `{"rid":1.5,"full_update":true}`,
		"nonbaseline update": `{"rid":1,"full_update":false}`,
		"invalid torrent":    `{"rid":1,"full_update":true,"torrents":{"id":"fixture"}}`,
	}
	for name, body := range tests {
		t.Run(name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, body)
			}))
			defer upstream.Close()
			client, err := NewClient(upstream.URL, "fixture-api-token")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := client.Snapshot(context.Background()); err == nil {
				t.Fatal("accepted an invalid full snapshot")
			}
		})
	}
}

func TestSnapshotAllowsAnEmptyBaseline(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"rid":1,"full_update":true}`)
	}))
	defer upstream.Close()
	client, err := NewClient(upstream.URL, "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := client.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Torrents == nil || snapshot.Categories == nil || snapshot.Trackers == nil || snapshot.Tags == nil || snapshot.ServerState == nil {
		t.Fatal("expected initialized collections in the baseline")
	}
	if len(snapshot.Torrents) != 0 || len(snapshot.Tags) != 0 {
		t.Fatal("expected an empty baseline")
	}
}

func TestSnapshotRejectsOversizedResponse(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(maxSnapshotBytes+1))
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	client, err := NewClient(upstream.URL, "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Snapshot(context.Background()); err == nil || !strings.Contains(err.Error(), "response size limit") {
		t.Fatalf("expected the response size limit error, got %v", err)
	}
}

func TestSnapshotDoesNotFollowRedirectsOrReturnResponseDetails(t *testing.T) {
	var calls atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer destination.Close()

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL+"/fixture-sensitive-path", http.StatusFound)
	}))
	defer upstream.Close()

	client, err := NewClient(upstream.URL, "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Snapshot(context.Background())
	if err == nil || !strings.Contains(err.Error(), "HTTP 302") {
		t.Fatalf("expected a sanitized HTTP 302 error, got %v", err)
	}
	if calls.Load() != 0 {
		t.Fatal("followed a redirect to another origin")
	}
	if strings.Contains(err.Error(), "fixture") || strings.Contains(err.Error(), destination.URL) {
		t.Fatal("redirect error exposed request or response details")
	}
}

func TestSnapshotHonorsContextCancellation(t *testing.T) {
	client, err := NewClient("http://localhost:1", "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.Snapshot(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context cancellation, got %v", err)
	}
}

func TestClientIgnoresAmbientProxies(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://proxy.invalid:8080")
	t.Setenv("HTTPS_PROXY", "http://proxy.invalid:8080")
	client, err := NewClient("http://qbittorrent.invalid", "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	transport, ok := client.httpClient.Transport.(*http.Transport)
	if !ok || transport.Proxy != nil {
		t.Fatal("expected a direct HTTP transport")
	}
}
