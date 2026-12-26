package discovery

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type testTMDB struct {
	mu    sync.Mutex
	calls []*http.Request
	reply func(*http.Request) (status int, body string, headers http.Header)
}

func (tmdb *testTMDB) client(t *testing.T) *http.Client {
	t.Helper()
	return &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		tmdb.mu.Lock()
		tmdb.calls = append(tmdb.calls, r)
		tmdb.mu.Unlock()
		if r.Method != http.MethodGet || r.URL.Host != "tmdb.test" || r.Header.Get("Authorization") != "Bearer fixture-token" || r.URL.Query().Has("api_key") {
			t.Errorf("unexpected provider request %s %s", r.Method, r.URL)
		}
		status, body, headers := tmdb.reply(r)
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: headers, Request: r}, nil
	})}
}

type testCatalog struct {
	movies    map[int64]Membership
	shows     []KnownShow
	added     []MovieRelease
	showAdds  [][2]int64
	allowShow bool
}

func (c *testCatalog) DiscoverMovieMembership(context.Context, []int64) (map[int64]Membership, error) {
	return c.movies, nil
}

func (c *testCatalog) DiscoverShows(context.Context) ([]KnownShow, error) { return c.shows, nil }
func (c *testCatalog) DiscoverShowWatchlistAvailable() bool               { return c.allowShow }

func (c *testCatalog) AddDiscoverMovie(_ context.Context, release MovieRelease) (Membership, error) {
	c.added = append(c.added, release)
	membership := c.movies[release.Metadata.ID]
	membership.Watchlisted = true
	c.movies[release.Metadata.ID] = membership
	return membership, nil
}

func (c *testCatalog) AddDiscoverShow(_ context.Context, tvdbID, tmdbID int64) (Membership, error) {
	c.showAdds = append(c.showAdds, [2]int64{tvdbID, tmdbID})
	c.shows = append(c.shows, KnownShow{TVDBID: tvdbID, TMDBID: tmdbID, Watchlisted: true})
	return Membership{Watchlisted: true}, nil
}

func send(t *testing.T, handler http.Handler, method, path string, status int, decode any) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(method, path, nil))
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s %s: got status %d/%s, want %d with no-store", method, path, w.Code, w.Body, status)
	}
	if decode != nil && json.Unmarshal(w.Body.Bytes(), decode) != nil {
		t.Fatalf("could not decode %s", w.Body)
	}
	return w
}

func start(t *testing.T, tmdb *testTMDB, catalog Catalog, region string, now func() time.Time) http.Handler {
	t.Helper()
	service, err := newService(Options{TMDBToken: "fixture-token", ReleaseRegion: region, BaseURL: "http://tmdb.test/3/", HTTPClient: tmdb.client(t), Catalog: catalog}, now)
	if err != nil {
		t.Fatal(err)
	}
	return service.Handler()
}

func TestDiscoverWithoutProviderAndQueryValidation(t *testing.T) {
	service, err := New(Options{ReleaseRegion: " fr "})
	if err != nil {
		t.Fatal(err)
	}
	handler := service.Handler()
	var result map[string]any
	send(t, handler, http.MethodGet, "/api/discover/v1?feed=rent&kind=show&period=day&page=2&region=gb", http.StatusOK, &result)
	want := map[string]any{"feed": "rent", "kind": "movie", "period": "day", "page": float64(2), "status": "unconfigured", "region": nil, "totalPages": float64(0), "watchlistAvailable": false, "items": []any{}}
	if !reflect.DeepEqual(result, want) {
		t.Fatalf("unexpected unconfigured response: %#v", result)
	}
	var regions regionsResponse
	send(t, handler, http.MethodGet, "/api/discover/v1/regions", http.StatusOK, &regions)
	if regions.DefaultRegion != "FR" || regions.Regions == nil || len(regions.Regions) != 0 {
		t.Fatalf("unexpected default regions: %#v", regions)
	}
	for _, query := range []string{"feed=trending&feed=rent", "kind=tv", "period=month", "page=501", "page=01", "region=", "region=FRA"} {
		send(t, handler, http.MethodGet, "/api/discover/v1?"+query, http.StatusBadRequest, nil)
	}
	for _, path := range []string{"bad/1", "movie/01", "movie/1e3", "movie/9007199254740992"} {
		send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/"+path, http.StatusBadRequest, nil)
	}
	send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/movie/1", http.StatusServiceUnavailable, nil)
}

func TestDiscoverFeedsAndFreshMembershipOnCachedPages(t *testing.T) {
	tmdb := &testTMDB{reply: func(r *http.Request) (int, string, http.Header) {
		params := r.URL.Query()
		switch r.URL.Path {
		case "/3/trending/movie/day":
			if params.Get("page") != "1" || params.Has("watch_region") {
				t.Errorf("unexpected Trending query: %v", params)
			}
			return http.StatusOK, `{"page":1,"total_pages":901,"results":[{"id":77,"original_title":"Fixture Film","release_date":"2025-11-06","poster_path":"/poster_77.jpg"},{"id":99,"adult":true,"title":"Hidden"},null,{"id":0,"title":"Invalid"}]}`, nil
		case "/3/tv/on_the_air":
			if params.Get("page") != "2" || params.Has("watch_region") {
				t.Errorf("unexpected On TV query: %v", params)
			}
			return http.StatusOK, `{"page":2,"total_pages":2,"results":[{"id":17,"name":"Fixture TV","first_air_date":"2025-02-30","poster_path":"https://other.invalid/file.png"}]}`, nil
		case "/3/discover/tv", "/3/discover/movie":
			market, monetization := "DE", "flatrate"
			if r.URL.Path == "/3/discover/movie" {
				market, monetization = "FR", "rent"
			}
			if params.Get("watch_region") != market || params.Get("with_watch_monetization_types") != monetization || params.Get("include_adult") != "false" || params.Get("sort_by") != "popularity.desc" {
				t.Errorf("unexpected market query: %v", params)
			}
			return http.StatusOK, `{"page":1,"total_pages":0,"results":[]}`, nil
		default:
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
			return http.StatusNotFound, `{}`, nil
		}
	}}
	key := "tmdb_77"
	catalog := &testCatalog{movies: map[int64]Membership{77: {LibraryKey: &key}}}
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	handler := start(t, tmdb, catalog, "fr", func() time.Time { return clock })
	var result page
	path := "/api/discover/v1?period=day"
	send(t, handler, http.MethodGet, path, http.StatusOK, &result)
	if result.Feed != "trending" || result.Kind != "movie" || result.Period != "day" || result.Page != 1 || result.Status != "ready" || result.Region != nil || result.TotalPages != 500 || !result.WatchlistAvailable || len(result.Items) != 1 {
		t.Fatalf("unexpected Trending response: %+v", result)
	}
	item := result.Items[0]
	if item.ID != 77 || item.Title != "Fixture Film" || item.Year == nil || *item.Year != 2025 || item.PosterURL == nil || *item.PosterURL != "https://image.tmdb.org/t/p/w154/poster_77.jpg" || item.TMDBURL != "https://www.themoviedb.org/movie/77" || item.Membership == nil || *item.Membership.LibraryKey != key || item.Membership.Watchlisted {
		t.Fatalf("unexpected Trending item: %+v", item)
	}
	catalog.movies[77] = Membership{LibraryKey: &key, Watchlisted: true}
	send(t, handler, http.MethodGet, path, http.StatusOK, &result)
	if len(tmdb.calls) != 1 || !result.Items[0].Membership.Watchlisted {
		t.Fatalf("cache held stale membership or fetched twice: %+v", result)
	}
	clock = clock.Add(pageTTL + time.Second)
	send(t, handler, http.MethodGet, path, http.StatusOK, &result)
	if len(tmdb.calls) != 2 {
		t.Fatal("expired page was not refreshed")
	}
	send(t, handler, http.MethodGet, "/api/discover/v1?feed=on-tv&kind=movie&region=gb&page=2", http.StatusOK, &result)
	if len(result.Items) != 1 || result.Kind != "show" || result.WatchlistAvailable || result.Items[0].Year != nil || result.Items[0].PosterURL != nil || result.Items[0].TMDBURL != "https://www.themoviedb.org/tv/17" {
		t.Fatalf("unexpected On TV response: %+v", result)
	}
	send(t, handler, http.MethodGet, "/api/discover/v1?feed=streaming&kind=show&region=de", http.StatusOK, &result)
	if result.Kind != "show" || result.Region == nil || *result.Region != "DE" {
		t.Fatalf("unexpected Streaming response: %+v", result)
	}
	send(t, handler, http.MethodGet, "/api/discover/v1?feed=rent&kind=show", http.StatusOK, &result)
	if result.Kind != "movie" || result.Region == nil || *result.Region != "FR" || result.Items == nil || len(result.Items) != 0 {
		t.Fatalf("unexpected For Rent response: %+v", result)
	}
}

func TestDiscoverRegionsAndProviderRateLimit(t *testing.T) {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tmdb := &testTMDB{reply: func(r *http.Request) (int, string, http.Header) {
		if r.URL.Path != "/3/watch/providers/regions" {
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
		}
		if clock.Hour() == 0 && clock.Minute() == 0 {
			return http.StatusTooManyRequests, `{"error":"private-fixture"}`, http.Header{"Retry-After": {"37"}}
		}
		return http.StatusOK, `{"results":[{"iso_3166_1":"de","english_name":"Germany"},{"iso_3166_1":"fr","native_name":"France"},{"iso_3166_1":"DE","english_name":"Duplicate"},{"iso_3166_1":"XXX","english_name":"Invalid"}]}`, nil
	}}
	handler := start(t, tmdb, nil, "", func() time.Time { return clock })
	path := "/api/discover/v1/regions"
	w := send(t, handler, http.MethodGet, path, http.StatusTooManyRequests, nil)
	if w.Header().Get("Retry-After") != "37" || strings.Contains(w.Body.String(), "private-fixture") {
		t.Fatalf("unexpected rate limit: %s %s", w.Header().Get("Retry-After"), w.Body)
	}
	clock = clock.Add(10 * time.Second)
	w = send(t, handler, http.MethodGet, "/api/discover/v1", http.StatusTooManyRequests, nil)
	if len(tmdb.calls) != 1 || w.Header().Get("Retry-After") != "27" {
		t.Fatal("shared rate limit did not suppress requests during cooldown")
	}
	clock = clock.Add(time.Minute)
	var result regionsResponse
	for range 2 {
		send(t, handler, http.MethodGet, path, http.StatusOK, &result)
	}
	if len(tmdb.calls) != 2 || result.DefaultRegion != "US" || !reflect.DeepEqual(result.Regions, []region{{"FR", "France"}, {"DE", "Germany"}}) {
		t.Fatalf("unexpected regions response: %+v", result)
	}
}

func TestDiscoverAddsMovieOnlyOnExplicitAction(t *testing.T) {
	tmdb := &testTMDB{reply: func(r *http.Request) (int, string, http.Header) {
		switch r.URL.Path {
		case "/3/trending/movie/week":
			return http.StatusOK, `{"page":1,"total_pages":1,"results":[{"id":77,"title":"Fixture Film"}]}`, nil
		case "/3/movie/77":
			if r.URL.Query().Get("append_to_response") != "release_dates" {
				t.Error("regional dates missing from movie metadata request")
			}
			return http.StatusOK, `{"id":77,"title":"Fixture Film","original_title":"Film Fixture","release_date":"2025-01-02","imdb_id":"tt1234","release_dates":{"results":[{"iso_3166_1":"FR","release_dates":[{"type":3,"release_date":"2025-01-03T00:00:00.000Z"},{"type":4,"release_date":"2025-07-14T00:00:00.000Z"},{"type":4,"release_date":"2025-06-14T00:00:00.000Z"}]}]}}`, nil
		default:
			return http.StatusNotFound, `{}`, nil
		}
	}}
	catalog := &testCatalog{movies: make(map[int64]Membership)}
	handler := start(t, tmdb, catalog, "FR", time.Now)
	send(t, handler, http.MethodGet, "/api/discover/v1", http.StatusOK, nil)
	if len(catalog.added) != 0 {
		t.Fatal("browsing modified the watchlist")
	}
	var result map[string]Membership
	for range 2 {
		send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/movie/77", http.StatusOK, &result)
		if !result["membership"].Watchlisted || result["membership"].LibraryKey != nil {
			t.Fatalf("unexpected watchlist membership: %+v", result)
		}
	}
	if len(catalog.added) != 1 || len(tmdb.calls) != 2 {
		t.Fatal("repeating the request added the movie again")
	}
	release := catalog.added[0]
	if release.Metadata.Title != "Fixture Film" || !reflect.DeepEqual(release.Metadata.Aliases, []string{"Film Fixture"}) || release.Metadata.IMDbID != "tt0001234" || release.ReleaseDate == nil || *release.ReleaseDate != "2025-06-14" || release.ReleaseType != "Digital" || release.ReleaseRegion != "FR" {
		t.Fatalf("unexpected movie release: %#v", release)
	}
	send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/movie/78", http.StatusNotFound, nil)
}

func TestDiscoverRemembersShowMappingAndDistinguishesUnavailableLookups(t *testing.T) {
	tmdb := &testTMDB{reply: func(r *http.Request) (int, string, http.Header) {
		switch r.URL.Path {
		case "/3/trending/tv/week":
			return http.StatusOK, `{"page":1,"total_pages":1,"results":[{"id":901,"name":"Local"},{"id":902,"name":"Watched"},{"id":903,"name":"Other"},{"id":904,"name":"Unknown"},{"id":905,"name":"Upcoming"}]}`, nil
		case "/3/tv/902/external_ids":
			return http.StatusOK, `{"id":902,"tvdb_id":52}`, nil
		case "/3/tv/903/external_ids":
			return http.StatusOK, `{"id":903,"tvdb_id":null}`, nil
		case "/3/tv/904/external_ids":
			return http.StatusBadGateway, `{}`, nil
		case "/3/tv/905/external_ids":
			return http.StatusOK, `{"id":905,"tvdb_id":55}`, nil
		default:
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
			return http.StatusNotFound, `{}`, nil
		}
	}}
	key := "tvdb_51"
	catalog := &testCatalog{allowShow: true, shows: []KnownShow{{TVDBID: 51, TMDBID: 901, LibraryKey: &key}, {TVDBID: 52, Watchlisted: true}}}
	handler := start(t, tmdb, catalog, "", time.Now)
	var page page
	path := "/api/discover/v1?kind=show"
	send(t, handler, http.MethodGet, path, http.StatusOK, &page)
	if !page.WatchlistAvailable || len(page.Items) != 5 || len(tmdb.calls) != 5 {
		t.Fatalf("unexpected TV Discover page: %+v", page)
	}
	want := []*Membership{{LibraryKey: &key}, {Watchlisted: true}, {}, nil, {}}
	for i, item := range page.Items {
		if !reflect.DeepEqual(item.Membership, want[i]) {
			t.Errorf("unexpected membership for show %d: %+v", item.ID, item.Membership)
		}
	}
	var result map[string]Membership
	send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/show/905", http.StatusOK, &result)
	if !result["membership"].Watchlisted || !reflect.DeepEqual(catalog.showAdds, [][2]int64{{55, 905}}) || len(tmdb.calls) != 5 {
		t.Fatalf("show was not added with its resolved TVDB ID: %+v", catalog.showAdds)
	}
	send(t, handler, http.MethodGet, path, http.StatusOK, &page)
	if !page.Items[4].Membership.Watchlisted || len(tmdb.calls) != 6 {
		t.Fatal("expected updated watchlist membership and retried temporary TMDB failure")
	}
	send(t, handler, http.MethodPut, "/api/discover/v1/watchlist/show/903", http.StatusNotFound, nil)
}
