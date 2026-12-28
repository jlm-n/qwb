package trackers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestMovieLookupUsesOwnedTrackerAndVerifiesHashWithoutDownload(t *testing.T) {
	var logs strings.Builder
	service, err := New(Options{Unit3D: []Unit3DConfig{
		{Name: "Aither", URL: "https://aither.cc", Token: "fixture-search-key"},
		{Name: "Blutopia", URL: "https://blutopia.cc", Token: "fixture-other-key"},
	}, Logger: slog.New(slog.NewJSONHandler(&logs, nil))})
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	hash := strings.Repeat("a", 40)
	service.client.Transport = c411RoundTrip(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Host != "aither.cc" || r.URL.Path != "/api/torrents/filter" || r.Header.Get("Authorization") != "Bearer fixture-search-key" ||
			r.URL.Query().Get("name") != "the match 2020 1080p group" || r.URL.Query().Get("perPage") != "100" {
			t.Errorf("unexpected owned tracker request")
		}
		body := `{"data":[{"attributes":{"category":"Movies","tmdb_id":77,"info_hash":"` + strings.Repeat("b", 40) + `"}},
			{"attributes":{"category":"Movies","tmdb_id":45,"magnet_link":"magnet:?xt=urn:btih:` + strings.ToUpper(hash) + `&tr=fixture-private-token"}},
			{"info_hash":"` + hash + `","attributes":{"category":"Movies","tmdb_id":45}}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	ctx := context.Background()
	source := MovieSource{Hash: strings.ToUpper(hash), Name: "The.Match.2020.1080p-GROUP", Tracker: "announce.Aither.cc."}
	id, err := service.LookupMovieTMDBID(ctx, source)
	if err != nil || id != 45 || calls.Load() != 1 {
		t.Fatalf("unexpected exact-hash movie lookup: %d, %v", id, err)
	}
	if output := logs.String(); strings.Contains(output, "fixture-private-token") || strings.Contains(output, "fixture-search-key") || strings.Contains(output, hash) || !strings.Contains(output, `"outcome":"matched"`) {
		t.Fatal("tracker movie lookup logged private request or evidence fields")
	}
	source.Tracker = "announce.aither.cc.external.invalid"
	if id, err := service.LookupMovieTMDBID(ctx, source); err != nil || id != 0 || calls.Load() != 1 {
		t.Fatal("used a tracker URL with an unconfigured domain")
	}
}

func TestMovieLookupVerifiesManifestFallbackAndRejectsConflicts(t *testing.T) {
	hash := strings.Repeat("a", 40)
	other := strings.Repeat("b", 40)
	source := MovieSource{Hash: hash, Name: "Monster.2023.DUAL.1080p.Blu-ray.Remux.AVC.DTS-HD.MA.5.1-CiNEPHiLES.mkv", Size: 40053022966, FileCount: 1}
	variant := "[Monster AKA Kaibutsu 2023 1080p BluRay REMUX AVC Dual-Audio DTS-HD MA 5.1 - CiNEPHiLES]"
	row := func(id int64, attributes map[string]any) movieEvidence {
		values := map[string]json.RawMessage{}
		for key, value := range attributes {
			values[key], _ = json.Marshal(value)
		}
		encoded, _ := json.Marshal(id)
		return unit3DTrackEvidence(item{ID: encoded, Attributes: values})
	}
	variantRow := func(id int64, name string) movieEvidence {
		return row(id, map[string]any{"name": name, "tmdb_id": 1050035, "category": "Movies", "size": source.Size, "num_file": 1})
	}
	for _, testcase := range []struct {
		name     string
		entries  []movieEvidence
		complete bool
		want     int64
	}{
		{"variant", []movieEvidence{variantRow(5, variant)}, true, 1050035},
		{"incomplete", []movieEvidence{variantRow(5, variant)}, false, 0},
		{"wrong title", []movieEvidence{variantRow(5, strings.Replace(variant, "Monster AKA Kaibutsu", "Other Monster", 1))}, true, 0},
		{"wrong revision", []movieEvidence{variantRow(5, strings.Replace(variant, "1080p", "REPACK 1080p", 1))}, true, 0},
		{"ambiguous resolution", []movieEvidence{variantRow(5, strings.Replace(variant, "1080p", "1080p 2160p", 1))}, true, 0},
		{"distinct releases", []movieEvidence{variantRow(5, variant), variantRow(6, variant)}, true, 0},
		{"conflicting hash", []movieEvidence{row(5, map[string]any{"name": variant, "category": "Movies", "tmdb_id": 45, "size": source.Size, "num_file": 1, "info_hash": other})}, true, 0},
		{"exact with incomplete continuation", []movieEvidence{row(0, map[string]any{"category": "Movies", "info_hash": hash, "tmdb_id": 45})}, false, 45},
		{"exact with conflicting IDs", []movieEvidence{row(0, map[string]any{"category": "Movies", "info_hash": hash, "tmdb_id": 45, "tmdb_movie_id": 46})}, true, 0},
		{"exact with television category", []movieEvidence{row(0, map[string]any{"category": "TV Shows", "info_hash": hash, "tmdb_id": 45})}, true, 0},
	} {
		t.Run(testcase.name, func(t *testing.T) {
			got, outcome := resolveMovieEvidence(testcase.entries, source, movieReleaseIdentity(source.Name), testcase.complete)
			if got != testcase.want {
				t.Fatalf("got id %d (%s), want %d", got, outcome, testcase.want)
			}
		})
	}
}

func TestTrackerMediaLookupUsesVerifiedUNIT3DRelease(t *testing.T) {
	hash := strings.Repeat("a", 40)
	wrongHash := strings.Repeat("b", 40)
	for _, tc := range []struct {
		name, comment, path, body string
		show, conflict            bool
		id                        int64
	}{
		{"movie details", "https://tracker.example/site/torrents/12?api_token=untrusted#bookmark", "/site/api/torrents/12", `{"id":"12","attributes":{"category":"Movies","tmdb_id":45,"size":123,"num_file":1}}`, false, false, 45},
		{"show details", "https://tracker.example/site/torrents/12", "/site/api/torrents/12", `{"data":{"id":"12","attributes":{"category":"TV","tvdb_id":77,"tmdb_id":44,"size":123}}}`, true, false, 77},
		{"wrong resource", "https://tracker.example/site/torrents/12", "/site/api/torrents/12", `{"id":"83","attributes":{"category":"Movies","tmdb_id":45}}`, false, true, 0},
		{"wrong hash", "https://tracker.example/site/torrents/12", "/site/api/torrents/12", `{"id":"12","attributes":{"category":"Movies","tmdb_id":45,"info_hash":"` + wrongHash + `"}}`, false, true, 0},
		{"wrong size", "https://tracker.example/site/torrents/12", "/site/api/torrents/12", `{"id":"12","attributes":{"category":"Movies","tmdb_id":45,"size":456}}`, false, true, 0},
		{"wrong media kind", "https://tracker.example/site/torrents/12", "/site/api/torrents/12", `{"id":"12","attributes":{"category":"Movies","tmdb_id":45}}`, true, true, 0},
		{"other origin falls back to exact hash", "https://other.example/site/torrents/12", "/site/api/torrents/filter", `{"data":[{"attributes":{"category":"TV","tvdb_id":77,"info_hash":"` + hash + `"}}]}`, true, false, 77},
		{"outside configured base path", "https://tracker.example/another/torrents/12", "/site/api/torrents/filter", `{"data":[{"attributes":{"category":"TV","tvdb_id":77,"info_hash":"` + hash + `"}}]}`, true, false, 77},
		{"show name with another hash", "", "/site/api/torrents/filter", `{"data":[{"attributes":{"category":"TV","tvdb_id":77,"info_hash":"` + wrongHash + `"}}]}`, true, false, 0},
		{"same hash conflicting TVDB IDs", "", "/site/api/torrents/filter", `{"data":[{"attributes":{"category":"TV","tvdb_id":77,"info_hash":"` + hash + `"}},{"attributes":{"category":"TV","tvdb_id":78,"info_hash":"` + hash + `"}}]}`, true, true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service, err := New(Options{Unit3D: []Unit3DConfig{{Name: "Fixture", URL: "https://tracker.example/site", Token: "fixture-search-key"}}})
			if err != nil {
				t.Fatal(err)
			}
			var calls atomic.Int32
			service.client.Transport = c411RoundTrip(func(r *http.Request) (*http.Response, error) {
				calls.Add(1)
				if r.URL.Host != "tracker.example" || r.URL.Path != tc.path || r.URL.Query().Has("api_token") || r.Header.Get("Authorization") != "Bearer fixture-search-key" {
					t.Error("unexpected tracker endpoint or authentication")
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			lookup := service.LookupMovieTMDBID
			if tc.show {
				lookup = service.LookupShowTVDBID
			}
			id, err := lookup(t.Context(), MovieSource{Hash: hash, Name: "Local.Release.2020.1080p-GROUP", Tracker: "announce.tracker.example", DetailsURL: tc.comment, Size: 123, FileCount: 1})
			if id != tc.id || (err != nil) != tc.conflict || err != nil && !errors.Is(err, ErrTorrentMediaConflict) || calls.Load() != 1 {
				t.Fatalf("got ID %d, error %v and %d tracker calls", id, err, calls.Load())
			}
		})
	}
}
