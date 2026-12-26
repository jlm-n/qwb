package providers

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/discovery"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func fixture(status int, content string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(content)), Header: make(http.Header)}
}

func TestTMDBMatchingSharesClientAndParsesCandidates(t *testing.T) {
	var requests int
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests++
		if r.URL.Host != "tmdb.test" || r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer tmdb-fixture" {
			t.Errorf("unexpected TMDB request: %s %s", r.Method, r.URL)
		}
		switch r.URL.Path {
		case "/3/search/movie":
			if r.URL.Query().Get("query") != "Café Lights" || r.URL.Query().Get("year") != "2024" {
				t.Errorf("unexpected TMDB matching query: %s", r.URL.RawQuery)
			}
			return fixture(http.StatusOK, `{"results":[{"id":22,"title":"Café Lights","original_title":"Lumières du café","release_date":"2024-02-29","poster_path":"/poster.png","imdb_id":9876543},{"id":0,"title":"Invalid"},null,{"id":33,"original_title":"Fallback","release_date":"2026-02-29","poster_path":"https://invalid.test/poster.png"}]}`), nil
		case "/3/movie/22":
			if requests == 2 && r.URL.Query().Has("append_to_response") {
				t.Error("title-only request included release dates")
			}
			if requests == 3 && r.URL.Query().Get("append_to_response") != "release_dates" {
				t.Error("release request did not include regional dates")
			}
			return fixture(http.StatusOK, `{"id":22,"title":"Café Lights","release_date":"2024-02-29"}`), nil
		default:
			return fixture(http.StatusNotFound, `{"secret":"not part of public error"}`), nil
		}
	})
	discover, err := discovery.New(discovery.Options{TMDBToken: "tmdb-fixture", BaseURL: "http://tmdb.test/3/", HTTPClient: &http.Client{Transport: transport}, ReleaseRegion: "FR"})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{TMDB: discover.TMDBClient()})
	if err != nil || !service.HasTMDB() || service.HasTVDB() {
		t.Fatalf("unexpected provider capabilities: %v", err)
	}
	ctx := context.Background()
	year := 2024
	results, err := service.SearchMovie(ctx, "Cafe\u0301 Lights", &year)
	if err != nil || len(results) != 2 || results[0].ID != 22 || results[0].Year == nil || *results[0].Year != 2024 || !reflect.DeepEqual(results[0].Aliases, []string{"Lumières du café"}) || results[0].IMDbID != "tt9876543" || results[0].PosterURL == nil || results[1].Year != nil || results[1].PosterURL != nil {
		t.Fatalf("unexpected TMDB candidates: %+v, %v", results, err)
	}
	metadata, err := service.Movie(ctx, 22)
	if err != nil || metadata.Title != "Café Lights" || metadata.ID != 22 {
		t.Fatalf("unexpected TMDB movie: %+v, %v", metadata, err)
	}
	release, err := service.MovieRelease(ctx, 22)
	if err != nil || release.ReleaseDate == nil || *release.ReleaseDate != "2024-02-29" || release.ReleaseRegion != "" {
		t.Fatalf("unexpected movie release fallback: %+v, %v", release, err)
	}
	if _, err := service.Movie(ctx, 33); !hasStatus(err, http.StatusNotFound) || strings.Contains(err.Error(), "secret") {
		t.Fatalf("unexpected movie error: %v", err)
	}
}

func TestTVDBSearchRenewsExpiredBearerAndPreservesProviderIDs(t *testing.T) {
	var loginCalls atomic.Int32
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "tvdb.test" {
			t.Errorf("unexpected TVDB host: %s", r.URL.Host)
		}
		switch r.URL.Path {
		case "/v4/login":
			var body map[string]string
			if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Authorization") != "" || json.NewDecoder(r.Body).Decode(&body) != nil || !reflect.DeepEqual(body, map[string]string{"apikey": "tvdb-fixture", "pin": "fixture-pin"}) {
				t.Error("invalid TVDB authentication request")
			}
			if loginCalls.Add(1) == 1 {
				return fixture(http.StatusOK, `{"data":{"token":"old-token"}}`), nil
			}
			return fixture(http.StatusOK, `{"data":{"token":"new-token"}}`), nil
		case "/v4/search":
			params := r.URL.Query()
			if r.Method != http.MethodGet || params.Get("type") != "series" || params.Get("query") != "L'heure bleue" || params.Get("year") != "2024" {
				t.Errorf("invalid TVDB matching query: %s", r.URL.RawQuery)
			}
			if r.Header.Get("Authorization") == "Bearer old-token" {
				return fixture(http.StatusUnauthorized, `{}`), nil
			}
			if r.Header.Get("Authorization") != "Bearer new-token" {
				t.Error("search did not use the refreshed bearer")
			}
			return fixture(http.StatusOK, `{"data":[{"tvdb_id":"77","name":"L'heure bleue","title":"Blue Hour","aliases":[{"name":"The Blue Hour"}],"translations":{"de":"Blaue Stunde"},"year":"2024","slug":"blue-hour","thumbnail":"/banners/series/blue-hour.jpg","remote_ids":[{"id":"55","sourceName":"TheMovieDB.com"},{"id":"tt107","sourceName":"IMDB"}]},{"id":"invalid"}]}`), nil
		default:
			t.Errorf("unexpected path: %s", r.URL.Path)
			return fixture(http.StatusNotFound, `{}`), nil
		}
	})
	service := tvdbFixture(t, transport)
	year := 2024
	for range 2 {
		results, err := service.SearchShow(context.Background(), "L'heure bleue", &year)
		if err != nil || len(results) != 1 || results[0].ID != 77 || results[0].Year == nil || *results[0].Year != 2024 || results[0].TMDBID != 55 || results[0].IMDbID != "tt0000107" || results[0].PosterURL == nil || !reflect.DeepEqual(results[0].Aliases, []string{"The Blue Hour", "Blue Hour", "Blaue Stunde"}) {
			t.Fatalf("unexpected TVDB candidates: %+v, %v", results, err)
		}
	}
	if loginCalls.Load() != 2 {
		t.Fatalf("expected one token renewal, got %d logins", loginCalls.Load())
	}
}

func TestTVDBShowLoadsOfficialEpisodesAndOriginalLanguage(t *testing.T) {
	var languageCalls atomic.Int32
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "tvdb.test" {
			t.Errorf("unexpected TVDB host: %s", r.URL.Host)
		}
		if r.URL.Path != "/v4/login" && r.Header.Get("Authorization") != "Bearer fixture-session" {
			t.Errorf("missing bearer for %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/v4/login":
			return fixture(http.StatusOK, `{"data":{"token":"fixture-session"}}`), nil
		case "/v4/series/9":
			return fixture(http.StatusOK, `{"data":{"id":9,"name":"Original English Title","originalLanguage":"jpn","language":"eng","firstAired":"2024-02-09","lastAired":"2025-02-08","status":{"name":"Ended"},"image":"https://artworks.thetvdb.com/banners/series/picture.jpg"}}`), nil
		case "/v4/series/9/translations/jpn":
			return fixture(http.StatusOK, `{"data":{"name":"夜の街","aliases":["夜の都市"]}}`), nil
		case "/v4/series/9/episodes/official":
			if r.URL.Query().Get("page") == "0" {
				return fixture(http.StatusOK, `{"data":{"series":{"originalLanguage":"jpn"},"episodes":[{"id":22,"seasonNumber":1,"number":2,"absoluteNumber":2,"language":"eng","name":"Second","aired":"2024-02-16"}]},"links":{"next":"https://ignored.invalid/?page=1","total_items":3}}`), nil
			}
			if r.URL.Query().Get("page") != "1" {
				t.Errorf("unexpected episode page: %s", r.URL.RawQuery)
			}
			return fixture(http.StatusOK, `{"data":{"series":{"episodes":[{"id":21,"seasonNumber":1,"number":1,"language":"jpn","name":"最初","aired":"2024-02-09"},{"id":20,"seasonNumber":0,"number":1,"language":"eng"}]}},"links":{"next":null,"total_items":3}}`), nil
		case "/v4/series/9/episodes/official/jpn":
			return fixture(http.StatusOK, `{"data":{"episodes":[{"id":22,"name":"第二","seasonNumber":9,"number":9},{"id":21,"name":"Replace only when needed"}]},"links":{"next":null}}`), nil
		case "/v4/series/9/extended":
			if r.URL.Query().Get("short") != "true" {
				t.Errorf("unexpected extended series request: %s", r.URL.RawQuery)
			}
			return fixture(http.StatusOK, `{"data":{"id":9,"remoteIds":[{"id":"44","sourceName":"themoviedb.com"}]}}`), nil
		case "/v4/languages":
			languageCalls.Add(1)
			return fixture(http.StatusOK, `{"data":[{"id":"JPN","name":"Japanese"},{"id":"eng","nativeName":"English"},{"id":"jpn","name":"Duplicate"}]}`), nil
		default:
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
			return fixture(http.StatusNotFound, `{}`), nil
		}
	})
	service := tvdbFixture(t, transport)
	ctx := context.Background()
	show, episodes, err := service.Show(ctx, 9, "")
	if err != nil || show.Title != "夜の街" || show.ShowStatus != "ended" || show.Year == nil || *show.Year != 2024 || !reflect.DeepEqual(show.Aliases, []string{"Original English Title", "夜の都市"}) {
		t.Fatalf("unexpected localized show: %+v, %v", show, err)
	}
	if len(episodes) != 3 || episodes[0].Season != 0 || episodes[0].Title != "Episode 1" || episodes[1].Title != "最初" || episodes[2].Title != "第二" || episodes[2].Season != 1 || episodes[2].Number != 2 || episodes[2].AbsoluteNumber != 2 || episodes[2].AirDate == nil || *episodes[2].AirDate != "2024-02-16" || !reflect.DeepEqual(episodes[2].Aliases, []string{"Second"}) {
		t.Fatalf("unexpected localized episodes: %+v", episodes)
	}
	header, err := service.ShowHeader(ctx, 9)
	if err != nil || header.PosterURL == nil || header.StartYear == nil || *header.StartYear != 2024 || header.EndYear == nil || *header.EndYear != 2025 || header.Status != "ended" {
		t.Fatalf("unexpected TVDB header: %+v, %v", header, err)
	}
	if id, err := service.ShowTMDBID(ctx, 9); err != nil || id != 44 {
		t.Fatalf("unexpected external TMDB ID: %d, %v", id, err)
	}
	for range 2 {
		languages, err := service.Languages(ctx)
		if err != nil || !reflect.DeepEqual(languages, []Language{{"eng", "English"}, {"jpn", "Japanese"}}) {
			t.Fatalf("unexpected languages: %+v, %v", languages, err)
		}
	}
	if languageCalls.Load() != 1 {
		t.Fatal("language list was not cached")
	}
}

func TestTVDBSeasonUsesOfficialFilterAndOnlyTranslatesSelectedIDs(t *testing.T) {
	var translations atomic.Int32
	service := tvdbFixture(t, roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/v4/login":
			return fixture(http.StatusOK, `{"data":{"token":"fixture-session"}}`), nil
		case "/v4/series/9/episodes/official":
			if r.URL.Query().Get("season") != "2" || r.URL.Query().Get("page") != "0" {
				t.Errorf("unexpected season request: %s", r.URL.RawQuery)
			}
			return fixture(http.StatusOK, `{"data":{"series":{"originalLanguage":"eng"},"episodes":[{"id":41,"seasonNumber":2,"number":1,"name":"First"},{"id":42,"seasonNumber":2,"number":2,"name":"Second"},{"id":43,"seasonNumber":2,"number":3,"language":"fra","name":"Troisième"}]},"links":{"next":null}}`), nil
		case "/v4/episodes/41/translations/fra":
			translations.Add(1)
			return fixture(http.StatusOK, `{"data":{"name":"Premier"}}`), nil
		case "/v4/episodes/42/translations/fra":
			translations.Add(1)
			return fixture(http.StatusNotFound, `{}`), nil
		default:
			t.Errorf("unexpected endpoint: %s", r.URL.Path)
			return fixture(http.StatusNotFound, `{}`), nil
		}
	}))
	season := 2
	episodes, err := service.Episodes(context.Background(), 9, "fra", &season)
	if err != nil || len(episodes) != 3 || episodes[0].Title != "Premier" || !reflect.DeepEqual(episodes[0].Aliases, []string{"First"}) || episodes[1].Title != "Second" || episodes[2].Title != "Troisième" || translations.Load() != 2 {
		t.Fatalf("unexpected season translations: %+v, %v", episodes, err)
	}
}

func TestTVDBRejectsIncompleteOverlappingOrOutOfScopeEpisodes(t *testing.T) {
	for _, test := range []struct{ name, links, pageOne string }{
		{"incomplete", `{"next":null,"total_items":2}`, ``},
		{"nonsequential", `{"next":"?page=2","total_items":2}`, ``},
		{"overlap", `{"next":1,"total_items":2}`, `{"data":{"episodes":[{"id":41,"seasonNumber":2,"number":1}]}}`},
		{"wrong season", `{"next":1,"total_items":2}`, `{"data":{"episodes":[{"id":42,"seasonNumber":1,"number":1}]}}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			service := tvdbFixture(t, roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.URL.Path == "/v4/login" {
					return fixture(http.StatusOK, `{"data":{"token":"fixture-session"}}`), nil
				}
				if r.URL.Query().Get("page") == "0" {
					return fixture(http.StatusOK, `{"data":{"episodes":[{"id":41,"seasonNumber":2,"number":1}]},"links":`+test.links+`}`), nil
				}
				return fixture(http.StatusOK, test.pageOne), nil
			}))
			season := 2
			if episodes, err := service.Episodes(context.Background(), 9, "", &season); err == nil || episodes != nil {
				t.Fatalf("accepted invalid episode response: %+v", episodes)
			}
		})
	}
}

func TestTVDBDoesNotFollowRedirectsOrReturnProviderDataInErrors(t *testing.T) {
	var calls atomic.Int32
	service := tvdbFixture(t, roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		response := fixture(http.StatusTemporaryRedirect, `{"data":"fixture-sensitive-provider-data"}`)
		response.Header.Set("Location", "https://redirect.invalid/login")
		return response, nil
	}))
	_, err := service.SearchShow(context.Background(), "Test", nil)
	if !hasStatus(err, http.StatusTemporaryRedirect) || calls.Load() != 1 || strings.Contains(err.Error(), "fixture-sensitive-provider-data") {
		t.Fatalf("unexpected redirect result: %v", err)
	}
}

func tvdbFixture(t *testing.T, transport roundTripFunc) *Service {
	t.Helper()
	service, err := New(Options{TVDBKey: "tvdb-fixture", TVDBPin: "fixture-pin", TVDBBaseURL: "http://tvdb.test/v4/", HTTPClient: &http.Client{Transport: transport, Timeout: time.Second}})
	if err != nil {
		t.Fatal(err)
	}
	return service
}
