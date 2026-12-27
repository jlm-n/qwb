package search

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

func torrent(name string) qbittorrent.Fields {
	return qbittorrent.Fields{"name": json.RawMessage(strconv.Quote(name))}
}

func TestEntryBuilderPreservesSearchFieldsAndNormalizedText(t *testing.T) {
	var builder EntryBuilder
	fields := []string{"Le Voyage de Café", "Café.2x01", "  ", "[release] The Show"}
	for _, title := range []string{"Café S02E01E02", "The Crossing (2024)"} {
		result := map[string]any{"kind": "episode", "title": title}
		entry := builder.Entry(result, fields)
		if expected := NewEntry(result, fields); !reflect.DeepEqual(entry, expected) {
			t.Errorf("Cached entry construction changed search semantics: %+v, want %+v", entry, expected)
		}
	}
}

func TestGlobalSearchReturnsExactResultIdentifiers(t *testing.T) {
	entries := []Entry{
		NewEntry(map[string]any{"kind": "movie", "key": "tmdb_21", "title": "Café Lights", "year": 2024}, []string{"2024"}),
		NewEntry(map[string]any{"kind": "show", "key": "tvdb_67", "title": "Harbor Lights"}, []string{"Feux du port"}),
		NewEntry(map[string]any{"kind": "episode", "showKey": "tvdb_67", "title": "The Crossing", "episodeId": 102}, []string{"Harbor Lights", "Feux du port", "S02E03"}),
		NewEntry(map[string]any{"kind": "movie", "watchlistId": 99, "title": "Nightfall Returns"}, []string{"Nightfall II"}),
	}
	index := new(TorrentIndex)
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 1, Torrents: map[string]qbittorrent.Fields{"hash": {
		"name": json.RawMessage(`"Harbor_Lights_S02E03_1080p"`), "state": json.RawMessage(`"uploading"`),
		"size": json.RawMessage(`9007199254740993`), "tracker": json.RawMessage(`"https://tracker.test/secret?token=hidden"`),
	}}}}, nil)
	service := New(Sources{
		Library:  func(context.Context) ([]Entry, error) { return entries, nil },
		Torrents: index.Entries,
	})
	ctx := context.Background()
	result, err := service.Search(ctx, "lights")
	if err != nil || len(result.Unavailable) != 0 || !reflect.DeepEqual(kinds(result.Groups), []string{"movie", "show", "episode", "torrent"}) {
		t.Fatalf("unexpected grouped results: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, "Feux du port 2x03")
	if err != nil || len(result.Groups) != 1 || result.Groups[0].Results[0]["showKey"] != "tvdb_67" || result.Groups[0].Results[0]["episodeId"] != 102 {
		t.Fatalf("missing episode route: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, "cafe 2024")
	if err != nil || len(result.Groups) != 1 || result.Groups[0].Results[0]["key"] != "tmdb_21" {
		t.Fatalf("missing movie route: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, "Nightfall II")
	if err != nil || len(result.Groups) != 1 || result.Groups[0].Results[0]["watchlistId"] != 99 {
		t.Fatalf("missing watchlist route: %+v, %v", result, err)
	}
	response := searchRequest(service, "tracker.test")
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"size":9007199254740993`) || !strings.Contains(response.Body.String(), `"hash":"hash"`) || strings.Contains(response.Body.String(), "token=hidden") {
		t.Fatalf("unexpected torrent response: %s", response.Body)
	}
}

func TestGlobalSearchRanksCapsAndReadsLatestSnapshot(t *testing.T) {
	entries := []Entry{
		NewEntry(map[string]any{"kind": "movie", "key": "sing-sing", "title": "Sing Sing", "year": 2023}, []string{"2023"}),
		NewEntry(map[string]any{"kind": "movie", "key": "sing", "title": "Sing", "year": 2023}, []string{"Sing", "2023"}),
		NewEntry(map[string]any{"kind": "episode", "episodeId": 1, "title": "The Beginning"}, []string{"Harbor Lights S01E01"}),
	}
	torrents := map[string]qbittorrent.Fields{"compound": torrent("Harbor.Lights.S01E01E02.1080p"), "other": torrent("Harbor.Lights.S01E10.1080p"), "exact": torrent("Nightfall")}
	for i := range 10 {
		torrents["hash-"+strconv.Itoa(i)] = torrent("Nightfall Release " + strconv.Itoa(i))
	}
	index := new(TorrentIndex)
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 1, Torrents: torrents}}, nil)
	service := New(Sources{
		Library:  func(context.Context) ([]Entry, error) { return entries, nil },
		Torrents: index.Entries,
	})
	ctx := context.Background()
	checks := []struct {
		query        string
		kinds        []string
		firstMatches int
		field        string
		value        any
	}{
		{"Sing Sing 2023", []string{"movie"}, 1, "key", "sing-sing"},
		{"Nightfall", []string{"torrent"}, 11, "hash", "exact"},
		{"bor S01E01", []string{"episode", "torrent"}, 1, "episodeId", 1},
		{"Harbor 1x02", []string{"torrent"}, 1, "hash", "compound"},
	}
	for _, check := range checks {
		result, err := service.Search(ctx, check.query)
		if err != nil || !reflect.DeepEqual(kinds(result.Groups), check.kinds) || result.Groups[0].Total != check.firstMatches || len(result.Groups[0].Results) != min(resultsPerGroup, check.firstMatches) || result.Groups[0].Results[0][check.field] != check.value {
			t.Errorf("unexpected results for %q: %+v, %v", check.query, result, err)
		}
	}
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 2, Torrents: map[string]qbittorrent.Fields{"exact": torrent("Morning")}}}, nil)
	result, err := service.Search(ctx, "Nightfall")
	if err != nil || len(result.Groups) != 0 {
		t.Fatalf("renamed torrent remained searchable by old name: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, "Morning")
	if err != nil || len(result.Groups) != 1 || result.Groups[0].Results[0]["hash"] != "exact" {
		t.Fatalf("could not find renamed torrent: %+v, %v", result, err)
	}
}

func TestGlobalSearchRegexAndUnavailableSources(t *testing.T) {
	index := new(TorrentIndex)
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 1, Torrents: map[string]qbittorrent.Fields{
		"hash": torrent("Harbor.Lights.S02E03"), "long": torrent(strings.Repeat("a", 100) + "!"),
	}}}, nil)
	service := New(Sources{Torrents: index.Entries})
	for _, query := range []string{`/^Harbor\.Lights\.S02E0[23]$/i`, `/(?<=Harbor\.)Lights/i`, `/Harbor/y`, `/harbor`} {
		result, err := service.Search(context.Background(), query)
		if err != nil || !reflect.DeepEqual(result.Unavailable, []string{"library"}) || len(result.Groups) != 1 || result.Groups[0].Results[0]["hash"] != "hash" {
			t.Errorf("regex %q failed: %+v, %v", query, result, err)
		}
	}
	for query, status := range map[string]int{
		`/Lights/y`: http.StatusOK, `/^(a+)+$/`: http.StatusOK, `/(?=a)(a+)+$/`: http.StatusUnprocessableEntity,
		`/[`: http.StatusBadRequest, `/test/ii`: http.StatusBadRequest, strings.Repeat("😃", 101): http.StatusBadRequest,
	} {
		response := searchRequest(service, query)
		if response.Code != status || response.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("regex %q: got %d %s, want %d", query, response.Code, response.Body, status)
		}
		if status == http.StatusOK && !strings.Contains(response.Body.String(), `"groups":[]`) {
			t.Errorf("unexpected match for %q: %s", query, response.Body)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	pattern, err := CompilePattern("/^Harbor/")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pattern.Match(ctx, "Harbor"); err != context.Canceled {
		t.Fatalf("match ignored cancellation: %v", err)
	}
	response := searchRequest(service, "/")
	if response.Body.String() != "{\"groups\":[],\"unavailable\":[]}\n" {
		t.Fatalf("unexpected empty request response: %s", response.Body)
	}
}

func TestTorrentIndexUpdatesOnlySearchableFields(t *testing.T) {
	ctx := context.Background()
	index := new(TorrentIndex)
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 1, Torrents: map[string]qbittorrent.Fields{
		"first": {"name": json.RawMessage(`"Morning Light"`), "state": json.RawMessage(`"uploading"`)},
		"other": torrent("Morning Side"),
	}}}, nil)
	first, err := index.Entries(ctx)
	if err != nil || len(first) != 2 {
		t.Fatalf("unexpected first snapshot: %v, %v", first, err)
	}
	index.Observe(qbittorrent.MainData{Snapshot: qbittorrent.Snapshot{RID: 2, Torrents: map[string]qbittorrent.Fields{
		"first": {"progress": json.RawMessage(`1.0`)},
	}}}, nil)
	unchanged, err := index.Entries(ctx)
	if err != nil || &unchanged[0] != &first[0] {
		t.Fatal("an unrelated transfer update rebuilt the index")
	}
	index.Observe(qbittorrent.MainData{Snapshot: qbittorrent.Snapshot{RID: 3, Torrents: map[string]qbittorrent.Fields{
		"first": torrent("Evening Light"),
	}}, TorrentsRemoved: []string{"other"}}, nil)
	service := New(Sources{Torrents: index.Entries})
	matched, err := service.Search(ctx, "evening uploading")
	if err != nil || len(matched.Groups) != 1 || matched.Groups[0].Results[0]["hash"] != "first" {
		t.Fatalf("sparse rename lost cached fields: %+v, %v", matched, err)
	}
	matched, err = service.Search(ctx, "morning")
	if err != nil || len(matched.Groups) != 0 {
		t.Fatalf("stale torrent remained in the index: %+v, %v", matched, err)
	}
	index.Observe(qbittorrent.MainData{}, errors.New("offline"))
	if _, err := index.Entries(ctx); err == nil {
		t.Fatal("the index did not report a disconnected client")
	}
	index.Observe(qbittorrent.MainData{FullUpdate: true, Snapshot: qbittorrent.Snapshot{RID: 4}}, nil)
	entries, err := index.Entries(ctx)
	if err != nil || len(entries) != 0 {
		t.Fatalf("a new empty snapshot did not clear the index: %v, %v", entries, err)
	}
}

func kinds(groups []Group) []string {
	result := make([]string, 0, len(groups))
	for _, group := range groups {
		result = append(result, group.Kind)
	}
	return result
}

func searchRequest(service *Service, query string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	service.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/search/v1?q="+url.QueryEscape(query), nil))
	return response
}
