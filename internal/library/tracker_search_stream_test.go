package library

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/trackers"
)

func openTrackerSearchStream(t *testing.T, upstream string, names ...string) (*TrackerSearch, *json.Decoder, io.ReadCloser) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	library, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = library.Close() })
	sites := make([]trackers.Unit3DConfig, 0, len(names))
	for _, name := range names {
		sites = append(sites, trackers.Unit3DConfig{Name: name, URL: upstream + "/" + name, Token: "fixture-token"})
	}
	search, err := library.NewTrackerSearch(trackers.Options{Unit3D: sites}, func(r *http.Request) string {
		return r.Header.Get("X-Fixture-User")
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(search.Handler())
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	input := `{"target":{"kind":"movie","tmdbId":22,"movieKey":"tmdb_22"}}`
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+trackerSearchPath, strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-Fixture-User", "owner")
	request.Header.Set("Accept", trackerStreamContentType)
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = response.Body.Close() })
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != trackerStreamContentType {
		t.Fatalf("expected an NDJSON response, got %s with headers %v", response.Status, response.Header)
	}
	return search, json.NewDecoder(response.Body), response.Body
}

func TestTrackerSearchStreamsResultsBeforeOtherTrackersComplete(t *testing.T) {
	unblock := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow/api/torrents/filter":
			select {
			case <-unblock:
				w.WriteHeader(http.StatusServiceUnavailable)
			case <-r.Context().Done():
			}
		case "/fast/api/torrents/filter":
			if r.URL.Query().Get("page") == "2" {
				_, _ = io.WriteString(w, `{"data":[{"id":2,"attributes":{"name":"Second release","download_link":"download/2"}}]}`)
				return
			}
			_, _ = io.WriteString(w, `{"data":[{"id":1,"attributes":{"name":"First release","tmdb_id":22,"download_link":"download/1?secret=fixture-private"}}],"links":{"next":"/fast/api/torrents/filter?page=2"}}`)
		default:
			t.Errorf("unexpected tracker path %q", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(upstream.Close)
	search, stream, _ := openTrackerSearchStream(t, upstream.URL, "slow", "fast")
	var start trackerSearchStarted
	if err := stream.Decode(&start); err != nil || start.Type != "start" || start.TraceID == "" || start.Criteria.TMDBID != 22 ||
		!slices.Equal(start.SelectedTrackers, []string{"slow", "fast"}) {
		t.Fatalf("unexpected opening event: %+v, %v", start, err)
	}
	var raw json.RawMessage
	if err := stream.Decode(&raw); err != nil || strings.Contains(string(raw), "fixture-private") {
		t.Fatalf("unexpected first tracker event: %s, %v", raw, err)
	}
	var fast trackerSearchBatch
	if err := json.Unmarshal(raw, &fast); err != nil || fast.Type != "tracker" || fast.Tracker != "fast" ||
		len(fast.Releases) != 1 || fast.Releases[0].Name != "First release" || fast.Releases[0].TMDBID != 22 || len(fast.More) != 1 || len(fast.Errors) != 0 {
		t.Fatalf("unexpected first tracker event: %+v, %v", fast, err)
	}
	if _, err := search.Selection("other-user", fast.Releases[0].ID); err == nil {
		t.Fatal("another user can select the streamed release")
	}
	if selection, err := search.Selection("owner", fast.Releases[0].ID); err != nil || selection.Release.Name != "First release" {
		t.Fatalf("streamed release was not available immediately: %+v, %v", selection, err)
	}
	if _, err := search.more(context.Background(), "other-user", fast.More[0].ID); err == nil {
		t.Fatal("another user can continue the streamed search")
	}
	if next, err := search.more(context.Background(), "owner", fast.More[0].ID); err != nil || next.TraceID != start.TraceID ||
		len(next.Releases) != 1 || next.Releases[0].Name != "Second release" || next.Releases[0].TMDBID != 0 {
		t.Fatalf("could not load the streamed continuation before the search completes: %+v, %v", next, err)
	}
	close(unblock)
	var slow trackerSearchBatch
	if err := stream.Decode(&slow); err != nil || slow.Type != "tracker" || slow.Tracker != "slow" || len(slow.Errors) != 1 ||
		!strings.Contains(slow.Errors[0].Message, fmt.Sprint(http.StatusServiceUnavailable)) {
		t.Fatalf("unexpected slow tracker event: %+v, %v", slow, err)
	}
	var done map[string]string
	if err := stream.Decode(&done); err != nil || done["type"] != "done" {
		t.Fatalf("unexpected final event: %+v, %v", done, err)
	}
}

func TestTrackerSearchCancelsUpstreamWhenStreamCloses(t *testing.T) {
	started, canceled := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(canceled)
	}))
	t.Cleanup(upstream.Close)
	_, stream, body := openTrackerSearchStream(t, upstream.URL, "slow")
	var start trackerSearchStarted
	if err := stream.Decode(&start); err != nil || start.Type != "start" {
		t.Fatalf("unexpected opening event: %+v, %v", start, err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("tracker request did not start")
	}
	_ = body.Close()
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("tracker request continued after the streamed response closed")
	}
}
