package library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/c411"
	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

type selectedTorrentSource func(context.Context, string) (qbittorrent.Fields, bool, error)

func (read selectedTorrentSource) Torrent(ctx context.Context, hash string) (qbittorrent.Fields, bool, error) {
	return read(ctx, hash)
}

func (selectedTorrentSource) Snapshot(context.Context) (qbittorrent.Snapshot, error) {
	return qbittorrent.Snapshot{}, errors.New("unnecessary full snapshot lookup")
}

func TestFindAlternativesReadsOnlySelectedTorrent(t *testing.T) {
	const hash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const unavailable = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	client, err := c411.New(c411.Options{Token: "fixture-token", BaseURL: "http://c411.test/", HTTPClient: &http.Client{
		Transport: movieTrackerTransport(func(_ *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(
				`<rss><channel><item><title>Fixture.Release</title><enclosure url="/1" length="12"/></item></channel></rss>`,
			))}, nil
		}),
	}})
	if err != nil {
		t.Fatal(err)
	}
	source := selectedTorrentSource(func(_ context.Context, requested string) (qbittorrent.Fields, bool, error) {
		if requested == unavailable {
			return nil, false, nil
		}
		if requested != hash {
			t.Fatalf("looked up unexpected torrent: %s", requested)
		}
		return qbittorrent.Fields{"name": json.RawMessage(`"Fixture.Release"`), "total_size": json.RawMessage(`10`)}, true, nil
	})
	search, err := service.NewTrackerSearch(trackers.Options{C411: client}, func(*http.Request) string { return "owner" }, source)
	if err != nil {
		t.Fatal(err)
	}
	handler := search.Handler()
	call := func(route, hash string, status int) []byte {
		t.Helper()
		body := fmt.Sprintf(`{"target":{"kind":"torrent","hash":%q}}`, hash)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, route, strings.NewReader(body)))
		if response.Code != status {
			t.Fatalf("%s: HTTP %d, want %d: %s", route, response.Code, status, response.Body)
		}
		return response.Body.Bytes()
	}
	call(trackerOptionsPath, strings.ToUpper(hash), http.StatusOK)
	call(trackerOptionsPath, unavailable, http.StatusNotFound)
	var result trackerSearchResponse
	if err := json.Unmarshal(call(trackerSearchPath, hash, http.StatusOK), &result); err != nil {
		t.Fatal(err)
	}
	if result.TargetLabel != "Fixture.Release" || len(result.Releases) != 1 ||
		result.Releases[0].SizeDifference == nil || *result.Releases[0].SizeDifference != 2 {
		t.Fatalf("search did not use the selected torrent name and size: %+v", result)
	}
	call(trackerSearchPath, unavailable, http.StatusNotFound)
}

func TestNativeTrackerSearchKeepsPrivateReleaseAndOwnerBoundContinuation(t *testing.T) {
	var pages, downloads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Error("qwb did not authenticate the tracker request")
		}
		switch r.URL.Path {
		case "/tracker/api/torrents/filter":
			pages.Add(1)
			if r.URL.Query().Get("tmdbId") != "22" {
				t.Error("movie result did not use the saved provider ID")
			}
			if r.URL.Query().Get("page") == "2" {
				_, _ = io.WriteString(w, `{"data":[
					{"id":11,"attributes":{"name":"Fixture Film 2160p Copy","tmdb_id":22,"download_link":"download/11?secret=fixture-private"}},
					{"id":12,"attributes":{"name":"Fixture Film 1080p","tmdb_id":22,"download_link":"download/12?secret=fixture-private"}}
				]}`)
				return
			}
			_, _ = io.WriteString(w, `{"data":[
				{"id":11,"attributes":{"name":"Fixture Film 2160p","tmdb_id":22,"size":500,"download_link":"download/11?secret=fixture-private"}}
			],"links":{"next":"/tracker/api/torrents/filter?page=2"}}`)
		case "/tracker/download/11":
			downloads.Add(1)
			if r.URL.Query().Get("secret") != "fixture-private" {
				t.Error("download did not use the stored tracker URL")
			}
			_, _ = io.WriteString(w, "d4:infodee")
		default:
			t.Errorf("unexpected tracker route: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	search, err := service.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: upstream.URL + "/tracker", Token: "fixture-token"},
	}}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	search.now = func() time.Time { return now }
	handler := search.Handler()
	call := func(route, owner, body string, status int, dest any) string {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, route, strings.NewReader(body))
		request.Header.Set("X-Fixture-User", owner)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != status || response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("status = %d, want %d: %s", response.Code, status, response.Body)
		}
		if strings.Contains(response.Body.String(), "fixture-private") || strings.Contains(response.Body.String(), "download_link") {
			t.Fatal("response contains a private download URL")
		}
		if dest != nil {
			if err := json.Unmarshal(response.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
		return response.Body.String()
	}
	input := `{"target":{"kind":"movie","tmdbId":22,"movieKey":"tmdb_22"}}`
	var options trackers.SearchOptions
	call(trackerOptionsPath, "user-a", input, http.StatusOK, &options)
	if len(options.Trackers) != 1 || options.Criteria.TMDBID != 22 || pages.Load() != 0 {
		t.Fatalf("search options should use cached local metadata only: %+v", options)
	}
	call(trackerSearchPath, "", input, http.StatusUnauthorized, nil)
	var first trackerSearchResponse
	call(trackerSearchPath, "user-a", input, http.StatusOK, &first)
	if first.TargetLabel != "Local Film (2023)" || len(first.Releases) != 1 || len(first.More) != 1 ||
		!trackerResultID.MatchString(first.Releases[0].ID) || !trackerResultID.MatchString(first.More[0].ID) {
		t.Fatalf("unexpected first tracker page: %+v", first)
	}
	selection, data, err := search.Download(context.Background(), "user-a", first.Releases[0].ID)
	if err != nil || selection.Source.TMDBID != 22 || string(data) != "d4:infodee" || downloads.Load() != 1 {
		t.Fatalf("could not recover cached release and target: %+v, %v", selection, err)
	}
	if _, err := search.Selection("user-b", first.Releases[0].ID); err == nil {
		t.Fatal("another user opened cached release metadata")
	}
	body := fmt.Sprintf(`{"continuationId":%q}`, first.More[0].ID)
	call(trackerSearchPath, "user-b", body, http.StatusGone, nil)
	var second trackerSearchResponse
	before := call(trackerSearchPath, "user-a", body, http.StatusOK, &second)
	after := call(trackerSearchPath, "user-a", body, http.StatusOK, nil)
	if len(second.Releases) != 1 || second.Releases[0].Name != "Fixture Film 1080p" || len(second.More) != 0 ||
		second.TraceID != first.TraceID || before != after || pages.Load() != 2 {
		t.Fatalf("duplicate or eagerly loaded continuation: %+v (%d requests)", second, pages.Load())
	}
	now = now.Add(trackerResultTTL)
	call(trackerSearchPath, "user-a", body, http.StatusGone, nil)
	if _, err := search.Selection("user-a", first.Releases[0].ID); err == nil {
		t.Fatal("an expired result could still be used to add a torrent")
	}
}
