package trackers

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	_ "modernc.org/sqlite"
)

func releaseRow(id int, title, download, hash string, attributes map[string]any) map[string]any {
	if attributes == nil {
		attributes = make(map[string]any)
	}
	attributes["name"] = title
	attributes["download_link"] = download
	attributes["info_hash"] = hash
	return map[string]any{"id": id, "attributes": attributes}
}

func writeTrackerPage(w http.ResponseWriter, next any, rows ...map[string]any) {
	if rows == nil {
		rows = []map[string]any{}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"data": rows, "links": map[string]any{"next": next}})
}

func TestUnit3DReleaseLabelsAreOptionalSafeDisplayStrings(t *testing.T) {
	for _, test := range []struct{ raw, want string }{
		{`"  Full Disc  "`, "Full Disc"},
		{`"1080p"`, "1080p"},
		{`null`, ""},
		{`5`, ""},
		{`"5"`, ""},
		{`{"name":"Remux"}`, ""},
		{`"Blu-ray\nEncode"`, ""},
		{`"WEB-DL\u202e"`, ""},
		{`"` + strings.Repeat("a", maxReleaseLabelBytes+1) + `"`, ""},
	} {
		if got := readReleaseLabel(json.RawMessage(test.raw)); got != test.want {
			t.Errorf("release label from %s = %q, want %q", test.raw, got, test.want)
		}
	}
}

func TestUnit3DReleaseTMDBID(t *testing.T) {
	for _, test := range []struct {
		attributes string
		want       int64
	}{
		{`{"tmdb_id":741}`, 741},
		{`{"tmdb_id":"741","tmdb_tv_id":741}`, 741},
		{`{"tmdb_movie_id":741}`, 741},
		{`{"tmdb_tv_id":741}`, 741},
		{`{"tmdb_id":741,"tmdb_movie_id":742}`, 0},
		{`{"tmdb_id":9007199254740992,"tmdb_movie_id":"https://example.test/741","tmdb_tv_id":-1}`, 0},
		{`{"tmdb_id":0}`, 0},
		{`{}`, 0},
	} {
		var attributes map[string]json.RawMessage
		if err := json.Unmarshal([]byte(test.attributes), &attributes); err != nil {
			t.Fatal(err)
		}
		if got := unit3DTMDBID(attributes); got != test.want {
			t.Errorf("release TMDB ID from %s = %d, want %d", test.attributes, got, test.want)
		}
	}
}

func TestUnit3DUsesPersistedTrackerIDsAndRebuildsPagination(t *testing.T) {
	const taggedHash = "1111111111111111111111111111111111111111"
	const unlinkedHash = "2222222222222222222222222222222222222222"
	var aRequests, bRequests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Has("api_token") || r.Header.Get("Authorization") != "Bearer fixture-token" || r.Header.Get("Cookie") != "" {
			t.Error("unsafe query or missing tracker authentication")
		}
		name := query.Get("name")
		switch r.URL.Path {
		case "/one/api/torrents/filter":
			aRequests.Add(1)
			if query.Get("tmdbId") != "" {
				if query.Get("tmdbId") != "17" || query.Get("categories[]") != "5" || query.Get("tvdbId") != "" || query.Get("perPage") != "100" {
					t.Errorf("incorrect tracker identity parameters: %v", query)
				}
				if query.Get("seasonNumber") != "" {
					if query.Get("seasonNumber") != "1" || query.Get("episodeNumber") != "2" {
						t.Errorf("wrong initial coordinate filters: %v", query)
					}
					w.WriteHeader(http.StatusUnprocessableEntity)
					return
				}
				if name != "example s01e02" || query.Has("episodeNumber") {
					t.Errorf("coordinate retry should keep the name and tracker ID: %v", query)
				}
				if query.Get("cursor") == "fixture_page-2" {
					writeTrackerPage(w, nil, releaseRow(8, "Example S01E02 WEB-DL-Final", "download/8", "", map[string]any{"tmdb_id": 17, "tvdb_id": 34}))
					return
				}
				writeTrackerPage(w, "/one/api/torrents/filter?cursor=fixture_page-2&api_token=private&tmdbId=999&perPage=25",
					releaseRow(1, "Example S01E02 WEB-DL", "download/1", taggedHash,
						map[string]any{"tmdb_id": "17", "tvdb_id": 34, "size": "123", "times_completed": 3,
							"details_link": "torrents/1?passkey=fixture-private"}),
					releaseRow(2, "Example S01E02 Wrong ID", "download/2", "",
						map[string]any{"tmdb_id": 17, "tvdb_id": 999}),
					releaseRow(3, "Example S01E03 Wrong Episode", "download/3", "",
						map[string]any{"tmdb_id": 17, "tvdb_id": 34}))
				return
			}
			if name != "example s01e02" || query.Get("perPage") != "10" {
				t.Errorf("incorrect supplemental title query: %v", query)
			}
			if query.Get("page") == "2" {
				writeTrackerPage(w, nil, releaseRow(9, "Example S01E02 WEB-DL-Text", "download/9", "", nil))
				return
			}
			writeTrackerPage(w, "/one/api/torrents/filter?page=2&name=ignored&perPage=100",
				releaseRow(4, "Example S01E02 WEB-DL", "download/4", taggedHash, nil),
				releaseRow(5, "Example S01.E02 BluRay", "download/5", unlinkedHash, map[string]any{"tvdb_id": 0}),
				releaseRow(6, "Example Other Show S01E02", "download/6", "", nil))
		case "/two/api/torrents/filter":
			bRequests.Add(1)
			if query.Get("tmdbId") == "77" && query.Get("categories[]") == "9" {
				writeTrackerPage(w, nil, releaseRow(15, "Example S01E02", "download/15", "", map[string]any{"tmdb_id": 77}))
			} else if query.Get("tmdbId") == "" && name != "" {
				writeTrackerPage(w, nil)
			} else {
				t.Errorf("second tracker did not use its own mapping: %v", query)
				writeTrackerPage(w, nil)
			}
		default:
			t.Errorf("unexpected tracker request: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	database, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "matches.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	service, err := New(Options{Database: database, Unit3D: []Unit3DConfig{
		{Name: "One", URL: upstream.URL + "/one", Token: "fixture-token"},
		{Name: "Two", URL: upstream.URL + "/two", Token: "fixture-token"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range []struct {
		prefix       string
		id, category int
	}{{"one", 17, 5}, {"two", 77, 9}} {
		if _, err := database.Exec(`INSERT INTO unit3d_media_matches VALUES ('show',34,?,?,?,unixepoch()*1000)`,
			upstream.URL+"/"+entry.prefix+"/", entry.id, entry.category); err != nil {
			t.Fatal(err)
		}
	}
	season, episode := 1, 2
	target := Target{Kind: "episode", Title: "Example", TVDBID: 34, Season: &season, Episode: &episode}
	result, err := service.Search(context.Background(), Request{Target: target})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 3 || len(result.Pages) != 1 ||
		result.TrackerCriteria[0].Criteria.TMDBID != 17 || result.TrackerCriteria[1].Criteria.TMDBID != 77 {
		t.Fatalf("unexpected tracker search: %+v, %v", result, err)
	}
	if release := result.Releases[0]; release.Size == nil || *release.Size != 123 || release.DetailsURL == nil ||
		*release.DetailsURL != upstream.URL+"/one/torrents/1" || release.InfoHash != taggedHash || release.TMDBID != 17 {
		t.Fatalf("unexpected public release projection: %+v", release)
	}
	next, err := result.Pages[0].Next(context.Background())
	if err != nil || len(next.Releases) != 2 || next.Next != nil || aRequests.Load() != 5 || bRequests.Load() != 2 {
		t.Fatalf("both continuations should be replayed and merged: %+v, %v (%d/%d calls)", next, err, aRequests.Load(), bRequests.Load())
	}
	links := service.MediaLinks(context.Background(), target)
	if len(links) != 2 || links[0].URL != upstream.URL+"/one/torrents/similar/5.17" || links[1].TMDBID != 77 {
		t.Fatalf("unexpected links from the same associations: %+v", links)
	}
}

func TestUnit3DValidatesMoviesAndAdvancedIDs(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		values := r.URL.Query()
		switch {
		case values.Get("imdbId") == "42":
			if values.Get("name") != "" || values.Get("tmdbId") != "23" || values.Get("perPage") != "100" {
				t.Errorf("unexpected advanced query: %v", values)
			}
			writeTrackerPage(w, nil,
				releaseRow(3, "Example 2025", "download/3", "", map[string]any{"tmdb_id": 23, "imdb_id": "tt0000042", "category": "Movie"}),
				releaseRow(4, "Different IMDb", "download/4", "", map[string]any{"tmdb_id": 23, "imdb_id": 999}),
				releaseRow(5, "TV with same TMDB ID", "download/5", "", map[string]any{"tmdb_id": 23, "category": "TV Show"}))
		case values.Get("tmdbId") == "23":
			writeTrackerPage(w, nil, releaseRow(1, "Example 2025", "download/1", "", map[string]any{"tmdb_id": 777}))
		default:
			t.Errorf("matched movie unexpectedly fell back to free text: %v", values)
			writeTrackerPage(w, nil)
		}
	}))
	defer upstream.Close()
	service, err := New(Options{Unit3D: []Unit3DConfig{{Name: "Movies", URL: upstream.URL, Token: "fixture-token"}}})
	if err != nil {
		t.Fatal(err)
	}
	target := Target{Kind: "movie", Title: "Example", Year: 2025, TMDBID: 23}
	result, err := service.Search(context.Background(), Request{Target: target})
	if err != nil || len(result.Releases) != 0 || calls.Load() != 1 {
		t.Fatalf("conflicting movie IDs should be excluded: %+v, %v", result, err)
	}
	result, err = service.Search(context.Background(), Request{Target: target, Advanced: &Criteria{IMDBID: "42", TMDBID: 23, MediaType: "movie"}})
	if err != nil || len(result.Releases) != 1 || result.Releases[0].Name != "Example 2025" || result.Criteria.IMDBID != "tt0000042" {
		t.Fatalf("unexpected advanced tracker result: %+v, %v", result, err)
	}
}

func TestUnit3DIDsRetryAnOversizedFirstPageWithSmallerContinuations(t *testing.T) {
	for _, sizes := range [][]string{{"100", "25"}, {"100", "25", "10"}} {
		last := sizes[len(sizes)-1]
		t.Run("retry with "+last, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				query := r.URL.Query()
				call := int(calls.Add(1))
				if call <= len(sizes) {
					if query.Get("perPage") != sizes[call-1] || query.Has("page") {
						t.Errorf("unexpected page size for first-page attempt %d: %v", call, query)
					}
					if call < len(sizes) {
						w.Header().Set("Content-Length", fmt.Sprint(maxSearchBytes+1))
						w.WriteHeader(http.StatusOK)
						return
					}
					writeTrackerPage(w, "/api/torrents/filter?page=2&perPage=100",
						releaseRow(1, "Example first release", "download/1", "", map[string]any{"tmdb_id": 23}))
					return
				}
				if call != len(sizes)+1 || query.Get("perPage") != last || query.Get("page") != "2" {
					t.Errorf("expected the continuation to retain the smaller page size: %v", query)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				writeTrackerPage(w, nil, releaseRow(2, "Example second release", "download/2", "", map[string]any{"tmdb_id": 23}))
			}))
			defer upstream.Close()
			service, err := New(Options{Unit3D: []Unit3DConfig{{Name: "Movies", URL: upstream.URL, Token: "fixture-token"}}})
			if err != nil {
				t.Fatal(err)
			}
			result, err := service.Search(context.Background(), Request{Target: Target{Kind: "movie", Title: "Example", TMDBID: 23}})
			if err != nil || len(result.Errors) != 0 || len(result.Releases) != 1 || len(result.Pages) != 1 || int(calls.Load()) != len(sizes) {
				t.Fatalf("expected the retried first page and its continuation: %+v, %v (%d calls)", result, err, calls.Load())
			}
			next, err := result.Pages[0].Next(context.Background())
			if err != nil || len(next.Releases) != 1 || next.Next != nil || int(calls.Load()) != len(sizes)+1 {
				t.Fatalf("expected the continuation with the same page size: %+v, %v (%d calls)", next, err, calls.Load())
			}
		})
	}
}

func TestUnit3DRejectsOffSiteLinksAndRetainsOtherTrackerResults(t *testing.T) {
	var redirects, limited atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { redirects.Add(1) }))
	defer destination.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rate/api/torrents/filter":
			limited.Add(1)
			w.Header().Set("Retry-After", "90")
			w.WriteHeader(http.StatusTooManyRequests)
		case "/tracker/api/torrents/filter":
			writeTrackerPage(w, destination.URL+"/tracker/api/torrents/filter?page=2",
				releaseRow(1, "Valid", "download/1", "", nil),
				releaseRow(2, "Outside", destination.URL+"/tracker/download/2", "", nil),
				releaseRow(3, "Traversal", "../download/3", "", nil),
				releaseRow(4, "Double encoding", "download/%252foutside", "", nil),
				releaseRow(5, "Too large", "download/5", "", nil))
		case "/tracker/download/1":
			http.Redirect(w, r, destination.URL+"/private", http.StatusFound)
		case "/tracker/download/5":
			w.Header().Set("Content-Length", fmt.Sprint(maxTorrentBytes+1))
		default:
			t.Errorf("unexpected tracker request: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	service, err := New(Options{Unit3D: []Unit3DConfig{
		{Name: "Rate", URL: upstream.URL + "/rate", Token: "fixture-token"},
		{Name: "Other", URL: upstream.URL + "/tracker", Token: "fixture-token"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	request := Request{Target: Target{Kind: "folder", Title: "Example"}}
	for range 2 {
		result, err := service.Search(context.Background(), request)
		if err != nil || len(result.Releases) != 2 || len(result.Pages) != 0 || len(result.Errors) != 1 ||
			!strings.Contains(result.Errors[0].Message, "rate limit") {
			t.Fatalf("unexpected safe response: %+v, %v", result, err)
		}
		if _, err := service.Download(context.Background(), result.Releases[0]); err == nil || !strings.Contains(err.Error(), "size limit") {
			t.Fatalf("oversized download error: %v", err)
		}
		if _, err := service.Download(context.Background(), result.Releases[1]); err == nil || strings.Contains(err.Error(), destination.URL) {
			t.Fatalf("off-site download error: %v", err)
		}
	}
	if limited.Load() != 1 || redirects.Load() != 0 {
		t.Fatalf("unexpected traffic during rate limit or redirect: limited=%d external=%d", limited.Load(), redirects.Load())
	}
}

func TestUnit3DDownloadRetainsTokenOnlyWithinItsTracker(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Error("missing tracker bearer")
		}
		if r.URL.Path == "/tracker/download/1" {
			http.Redirect(w, r, "/tracker/download/real", http.StatusFound)
			return
		}
		_, _ = io.WriteString(w, "d4:infodee")
	}))
	defer upstream.Close()
	service, err := New(Options{Unit3D: []Unit3DConfig{{Name: "Test", URL: upstream.URL + "/tracker", Token: "fixture-token"}}})
	if err != nil {
		t.Fatal(err)
	}
	body, err := service.Download(context.Background(), Candidate{Tracker: "Test", DownloadURL: upstream.URL + "/tracker/download/1"})
	if err != nil || string(body) != "d4:infodee" {
		t.Fatalf("unexpected allowed redirect result: %s, %v", body, err)
	}
}
