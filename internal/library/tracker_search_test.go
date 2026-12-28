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
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/c411"
	"github.com/jlm-n/qwb/internal/discovery"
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

func (selectedTorrentSource) CachedTorrentHashes() map[string]struct{} { return nil }

func TestFindAlternativesReadsOnlySelectedTorrent(t *testing.T) {
	const hash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const unavailable = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const releaseHash = "cccccccccccccccccccccccccccccccccccccccc"
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	var reportCalls int
	client, err := c411.New(c411.Options{Token: "fixture-token", BaseURL: "http://c411.test/", HTTPClient: &http.Client{
		Transport: movieTrackerTransport(func(r *http.Request) (*http.Response, error) {
			var body string
			switch r.URL.Path {
			case "/api/torznab":
				body = `<rss><channel><item><title>Fixture.Release</title><link>http://c411.test/torrents/` + releaseHash +
					`</link><enclosure url="/1" length="12"/></item></channel></rss>`
			case "/api/torrents/" + releaseHash + "/mediainfo":
				reportCalls++
				if r.Header.Get("Authorization") != "Bearer fixture-token" || r.URL.RawQuery != "" {
					t.Error("MediaInfo did not use bearer authentication")
				}
				body = `{"content":"General\nComplete name : private-filename\nAudio #1\nFormat : AAC\nAudio #2\nFormat : AC-3\nText\nLanguage : French", "source":"nfo"}`
			default:
				t.Fatalf("unexpected C411 path: %s", r.URL.Path)
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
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
	search, err := service.NewTrackerSearch(trackers.Options{C411: client}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, source)
	if err != nil {
		t.Fatal(err)
	}
	handler := search.Handler()
	call := func(route, owner, body string, status int) []byte {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, route, strings.NewReader(body))
		request.Header.Set("X-Fixture-User", owner)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != status {
			t.Fatalf("%s: HTTP %d, want %d: %s", route, response.Code, status, response.Body)
		}
		return response.Body.Bytes()
	}
	target := func(hash string) string { return fmt.Sprintf(`{"target":{"kind":"torrent","hash":%q}}`, hash) }
	var options trackerSearchResponse
	if err := json.Unmarshal(call(trackerOptionsPath, "owner", target(strings.ToUpper(hash)), http.StatusOK), &options); err != nil {
		t.Fatal(err)
	}
	if options.SourceTorrent == nil || options.SourceTorrent.Name != "Fixture.Release" || options.SourceTorrent.Size == nil || *options.SourceTorrent.Size != 10 {
		t.Fatalf("search options did not report the source torrent: %+v", options.SourceTorrent)
	}
	call(trackerOptionsPath, "owner", target(unavailable), http.StatusNotFound)
	var result trackerSearchResponse
	raw := call(trackerSearchPath, "owner", target(hash), http.StatusOK)
	if err := json.Unmarshal(raw, &result); err != nil {
		t.Fatal(err)
	}
	if result.TargetLabel != "Fixture.Release" || len(result.Releases) != 1 ||
		result.Releases[0].SizeDifference == nil || *result.Releases[0].SizeDifference != 2 {
		t.Fatalf("search did not use the selected torrent name and size: %+v", result)
	}
	if result.SourceTorrent == nil || result.SourceTorrent.Name != "Fixture.Release" || result.SourceTorrent.Size == nil || *result.SourceTorrent.Size != 10 {
		t.Fatalf("search did not report the source torrent: %+v", result.SourceTorrent)
	}
	if reportCalls != 0 || !result.Releases[0].MediaInfoAvailable || strings.Contains(string(raw), "audioTrackCount") ||
		strings.Contains(string(raw), "subtitleLanguages") || strings.Contains(string(raw), `"infoHash"`) {
		t.Fatal("search loaded stream metadata eagerly or exposed internal lookup fields")
	}
	lookup := fmt.Sprintf(`{"resultId":%q}`, result.Releases[0].ID)
	call(trackerMediaInfoPath, "", lookup, http.StatusUnauthorized)
	call(trackerMediaInfoPath, "other-user", lookup, http.StatusGone)
	call(trackerMediaInfoPath, "owner", `{"resultId":"invalid"}`, http.StatusBadRequest)
	if reportCalls != 0 {
		t.Fatal("an invalid or unauthorized request loaded MediaInfo")
	}
	raw = call(trackerMediaInfoPath, "owner", lookup, http.StatusOK)
	var report trackers.ReleaseMediaInfo
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	if reportCalls != 1 || !report.Available || report.AudioTrackCount == nil || *report.AudioTrackCount != 2 ||
		report.SubtitleLanguages == nil || !slices.Equal(*report.SubtitleLanguages, []string{"fr"}) ||
		strings.Contains(string(raw), "private-filename") || strings.Contains(string(raw), "fixture-token") {
		t.Fatalf("expected one MediaInfo request with only normalized stream data in the response: %s", raw)
	}
	call(trackerSearchPath, "owner", target(unavailable), http.StatusNotFound)
}

func TestNativeTrackerSearchKeepsPrivateReleaseAndOwnerBoundContinuation(t *testing.T) {
	hash := strings.Repeat("a", 40)
	otherHash := strings.Repeat("c", 40)
	v2Hash := strings.Repeat("b", 64)
	var pages, reports, downloads, snapshots atomic.Int32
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
				_, _ = fmt.Fprintf(w, `{"data":[
					{"id":11,"attributes":{"name":"Fixture Film 2160p Copy","tmdb_id":22,"info_hash":%q,"download_link":"download/11?secret=fixture-private"}},
					{"id":12,"attributes":{"name":"Fixture Film 1080p","type":"Encode","resolution":"1080p","tmdb_id":22,"media_info":{"media":{"track":[{"@type":"Video"}]}},"magnet_link":%q,"download_link":"download/12?secret=fixture-private"}}
				]}`, hash, "magnet:?xt=urn:btmh:1220"+v2Hash)
				return
			}
			_, _ = fmt.Fprintf(w, `{"data":[
				{"id":11,"info_hash":%q,"attributes":{"name":"Fixture Film 2160p","type":"Remux","resolution":"2160p","tmdb_id":22,"size":500,"times_completed":1,"media_info":"General\nComplete name : private-filename\n\nVideo\n\nAudio #1\nLanguage : English\n\nAudio #2\nLanguage : English\n\nText #1\nLanguage : English\n\nText #2\nLanguage : French", "download_link":"download/11?secret=fixture-private"}},
				{"id":13,"attributes":{"name":"Fixture Film 2160p","tmdb_id":22,"size":500,"info_hash":%q,"download_link":"download/13?secret=fixture-private"}}
			],"links":{"next":"/tracker/api/torrents/filter?page=2"}}`, strings.ToUpper(hash), otherHash)
		case "/tracker/api/torrents/13":
			reports.Add(1)
			if r.URL.RawQuery != "" || r.Header.Get("Accept") != "application/json" {
				t.Error("unit3d detail lookup should use a bare JSON endpoint")
			}
			_, _ = io.WriteString(w, `{"id":"13","attributes":{"media_info":null,"bd_info":"Audio: French / DTS-HD Master Audio\nSubtitle: French / 2 kbps","download_link":"download/13?secret=fixture-private"}}`)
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
	source := fakeCrossSeedSource(func(context.Context) (qbittorrent.Snapshot, error) {
		snapshots.Add(1)
		return qbittorrent.Snapshot{Torrents: map[string]qbittorrent.Fields{
			hash: {"name": json.RawMessage(`"Fixture Film 2160p"`), "size": json.RawMessage(`500`),
				"infohash_v2": json.RawMessage(fmt.Sprintf("%q", v2Hash))},
		}}, nil
	})
	search, err := service.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: upstream.URL + "/tracker", Token: "fixture-token"},
	}}, func(r *http.Request) string { return r.Header.Get("X-Fixture-User") }, source)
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
	firstBody := call(trackerSearchPath, "user-a", input, http.StatusOK, &first)
	if first.TargetLabel != "Local Film (2023)" || len(first.Releases) != 2 || len(first.More) != 1 ||
		first.Releases[0].ReleaseType != "Remux" || first.Releases[0].Resolution != "2160p" || first.Releases[0].TMDBID != 22 ||
		!trackerResultID.MatchString(first.Releases[0].ID) || !trackerResultID.MatchString(first.More[0].ID) {
		t.Fatalf("unexpected first tracker page: %+v", first)
	}
	if release := first.Releases[0]; release.AudioTrackCount == nil || *release.AudioTrackCount != 2 ||
		release.SubtitleLanguages == nil || !slices.Equal(*release.SubtitleLanguages, []string{"en", "fr"}) ||
		strings.Contains(firstBody, "media_info") || strings.Contains(firstBody, "private-filename") {
		t.Fatalf("expected the public stream summary only: %s", firstBody)
	}
	if !first.Releases[0].AlreadyInQbittorrent || first.Releases[1].AlreadyInQbittorrent || strings.Contains(firstBody, hash) || strings.Contains(firstBody, otherHash) {
		t.Fatalf("presence should use exact private hashes even for identical display names and sizes: %s", firstBody)
	}
	if reports.Load() != 0 || first.Releases[0].MediaInfoAvailable || !first.Releases[1].MediaInfoAvailable {
		t.Fatalf("only releases missing inline stream data should offer a detail lookup: %s", firstBody)
	}
	lookup := fmt.Sprintf(`{"resultId":%q}`, first.Releases[1].ID)
	call(trackerMediaInfoPath, "user-b", lookup, http.StatusGone, nil)
	if reports.Load() != 0 {
		t.Fatal("an unauthorized request reached the tracker details endpoint")
	}
	var report trackers.ReleaseMediaInfo
	call(trackerMediaInfoPath, "user-a", lookup, http.StatusOK, &report)
	if reports.Load() != 1 || !report.Available || report.AudioTrackCount == nil || *report.AudioTrackCount != 1 ||
		report.SubtitleLanguages == nil || !slices.Equal(*report.SubtitleLanguages, []string{"fr"}) {
		t.Fatalf("expected one request with normalized UNIT3D track data: %+v", report)
	}
	selection, data, err := search.Download(context.Background(), "user-a", first.Releases[0].ID)
	if err != nil || selection.Source.TMDBID != 22 || selection.Release.ReleaseType != "Remux" ||
		selection.Release.Resolution != "2160p" || string(data) != "d4:infodee" || downloads.Load() != 1 {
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
		second.Releases[0].ReleaseType != "Encode" || second.Releases[0].Resolution != "1080p" || second.Releases[0].TMDBID != 22 ||
		second.TraceID != first.TraceID || before != after || pages.Load() != 2 {
		t.Fatalf("duplicate or eagerly loaded continuation: %+v (%d requests)", second, pages.Load())
	}
	if release := second.Releases[0]; release.AudioTrackCount == nil || *release.AudioTrackCount != 0 ||
		release.SubtitleLanguages == nil || len(*release.SubtitleLanguages) != 0 {
		t.Fatalf("expected the known-empty stream summary on the next page: %s", before)
	}
	if !second.Releases[0].AlreadyInQbittorrent || strings.Contains(before, v2Hash) || snapshots.Load() != 1 {
		t.Fatalf("the continuation should match a cached v2 hash with one qBittorrent read: %s (%d calls)", before, snapshots.Load())
	}
	now = now.Add(trackerResultTTL)
	call(trackerSearchPath, "user-a", body, http.StatusGone, nil)
	if _, err := search.Selection("user-a", first.Releases[0].ID); err == nil {
		t.Fatal("an expired result could still be used to add a torrent")
	}
}

func TestTrackerSearchOptionsPrefillAllSourcesWithoutSearching(t *testing.T) {
	const hash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer upstream.Close()
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	if _, err := service.saveWatchedMovie(context.Background(), discovery.MovieRelease{
		Metadata: discovery.MovieMetadata{ID: 942, Title: "Watched Film", IMDbID: "tt1234567"},
	}); err != nil {
		t.Fatal(err)
	}
	source := fakeCrossSeedSource(func(context.Context) (qbittorrent.Snapshot, error) {
		return qbittorrent.Snapshot{Torrents: map[string]qbittorrent.Fields{
			hash: {"name": json.RawMessage(`"Fixture.Movie.2025.1080p.WEB-DL-GROUP"`), "progress": json.RawMessage(`1`),
				"tracker": json.RawMessage(fmt.Sprintf("%q", upstream.URL+"/origin/announce")), "size": json.RawMessage(`123`)},
		}}, nil
	})
	search, err := service.NewTrackerSearch(trackers.Options{Unit3D: []trackers.Unit3DConfig{
		{Name: "Fixture", URL: upstream.URL + "/target", Token: "fixture-token"},
	}}, func(*http.Request) string { return "fixture-user" }, source)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, target, query, media string
		tmdb, tvdb                 int64
		imdb                       string
		season, episode            int
	}{
		{name: "movie", target: `{"kind":"movie","tmdbId":22,"movieKey":"tmdb_22"}`, query: "Local Film", media: "movie", tmdb: 22, season: -1, episode: -1},
		{name: "watchlist", target: `{"kind":"movie","tmdbId":942}`, query: "Watched Film", media: "movie", tmdb: 942, imdb: "tt1234567", season: -1, episode: -1},
		{name: "show", target: `{"kind":"show","showKey":"tvdb_15"}`, query: "Local Show", media: "tv", tmdb: 123, tvdb: 15, season: -1, episode: -1},
		{name: "specials", target: `{"kind":"season","showKey":"tvdb_15","season":0}`, query: "Local Show", media: "tv", tmdb: 123, tvdb: 15, season: 0, episode: -1},
		{name: "episode", target: `{"kind":"episode","showKey":"tvdb_15","episodeId":12}`, query: "Local Show", media: "tv", tmdb: 123, tvdb: 15, season: 1, episode: 2},
		{name: "folder", target: `{"kind":"folder","root":"movies","path":"Local.Film.2023"}`, query: "Local.Film.2023", media: "movie", season: -1, episode: -1},
		{name: "file", target: `{"kind":"file","root":"movies","path":"Local.Film.2023/Special.Edition/film.mkv"}`, query: "film", media: "movie", season: -1, episode: -1},
		{name: "alternatives", target: fmt.Sprintf(`{"kind":"torrent","hash":%q}`, hash), query: "Fixture Movie 2025", season: -1, episode: -1},
		{name: "cross-seed", target: fmt.Sprintf(`{"kind":"cross-seed","hash":%q}`, hash), query: "fixture movie 2025 1080p group", season: -1, episode: -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var prefill trackers.SearchOptions
			callLibrary(t, search.Handler(), http.MethodPost, "/media/tracker-search-options", `{"target":`+tc.target+`}`, http.StatusOK, &prefill)
			coords := func(value *int) int {
				if value == nil {
					return -1
				}
				return *value
			}
			if c := prefill.Criteria; prefill.Query != tc.query || c.MediaType != tc.media || c.TMDBID != tc.tmdb || c.TVDBID != tc.tvdb ||
				c.IMDBID != tc.imdb || coords(c.Season) != tc.season || coords(c.Episode) != tc.episode {
				t.Fatalf("unexpected search prefill: %+v", prefill)
			}
		})
	}
	if got := calls.Load(); got != 0 {
		t.Errorf("options issued %d tracker requests", got)
	}
}

func TestExplicitTrackerSearchNeverRecoversClearedSourceCriteria(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := calls.Add(1)
		query := r.URL.Query()
		if query.Has("tvdbId") || query.Has("seasonNumber") || query.Has("episodeNumber") || query.Has("categories[]") {
			t.Errorf("request inherited hidden source fields: %v", query)
		}
		if call < 3 {
			if query.Get("name") != "Different.Title Proper" || query.Has("tmdbId") || (call == 2 && query.Get("page") != "2") {
				t.Errorf("request or continuation changed the submitted title-only search: %v", query)
			}
			if call == 1 {
				_, _ = io.WriteString(w, `{"data":[],"links":{"next":"/api/torrents/filter?page=2&name=ignored&tvdbId=15"}}`)
				return
			}
		} else if query.Has("name") || query.Get("tmdbId") != "333" {
			t.Errorf("ID-only search restored the title or replaced the ID: %v", query)
		}
		_, _ = io.WriteString(w, `{"data":[{"id":1,"attributes":{"name":"Different Movie Proper","category":"Movie","tmdb_id":333,"download_link":"download/1"}}]}`)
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
		{Name: "Fixture", URL: upstream.URL, Token: "fixture-token"},
	}}, func(*http.Request) string { return "fixture-user" }, nil)
	if err != nil {
		t.Fatal(err)
	}
	handler := search.Handler()
	const source = `{"target":{"kind":"episode","showKey":"tvdb_15","episodeId":12},`
	for _, filters := range []string{`"criteria":{}}`, `"criteria":{"mediaType":"tv","season":1}}`, `"query":"Different Title","criteria":{"mediaType":"movie","episode":3}}`} {
		callLibrary(t, handler, http.MethodPost, "/media/tracker-search", source+filters, http.StatusBadRequest, nil)
	}
	if calls.Load() != 0 {
		t.Fatal("an empty or contradictory explicit search sent a tracker request")
	}
	var first trackerSearchResponse
	callLibrary(t, handler, http.MethodPost, "/media/tracker-search", source+`"query":"Different.Title Proper","criteria":{}}`, http.StatusOK, &first)
	if len(first.More) != 1 || calls.Load() != 1 {
		t.Fatalf("expected one search and one continuation: %+v (%d calls)", first, calls.Load())
	}
	var next trackerSearchResponse
	callLibrary(t, handler, http.MethodPost, "/media/tracker-search", fmt.Sprintf(`{"continuationId":%q}`, first.More[0].ID), http.StatusOK, &next)
	if len(next.Releases) != 1 || next.Releases[0].Name != "Different Movie Proper" || calls.Load() != 2 {
		t.Fatalf("continuation silently filtered out the proposed movie: %+v (%d calls)", next, calls.Load())
	}
	var byID trackerSearchResponse
	callLibrary(t, handler, http.MethodPost, "/media/tracker-search", source+`"query":"","criteria":{"tmdbId":333,"mediaType":"movie"}}`, http.StatusOK, &byID)
	if len(byID.Releases) != 1 || calls.Load() != 3 {
		t.Fatalf("explicit ID or media type was not preserved: %+v (%d calls)", byID, calls.Load())
	}
}
