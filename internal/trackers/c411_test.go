package trackers

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/jlm-n/qwb/internal/c411"
)

type c411RoundTrip func(*http.Request) (*http.Response, error)

func (f c411RoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestC411SearchReportsUnsupportedOverridesAndKeepsRelevantSeason(t *testing.T) {
	var calls int
	client, err := c411.New(c411.Options{Token: "fixture-token", BaseURL: "http://c411.test/", HTTPClient: &http.Client{Transport: c411RoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if q.Get("t") != "tvsearch" || q.Get("q") != "the show s02" || q.Has("tvdbid") || q.Has("tmdbid") || q.Has("season") || q.Has("ep") {
			t.Error("C411 season pack did not use only title and season marker")
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`
			<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
			<item><title>The.Show.S02.1080p</title><enclosure url="/1" length="100"/><torznab:attr name="category" value="5000"/><torznab:attr name="tmdbid" value="942"/></item>
			<item><title>The.Show.S01.1080p</title><enclosure url="/2" length="100"/><torznab:attr name="category" value="5000"/></item>
			<item><title>The.Show.S02.1080p</title><enclosure url="https://foreign.invalid/torrent" length="100"/><torznab:attr name="category" value="5000"/></item>
			<torznab:response offset="0" total="4"/></channel></rss>`))}, nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{C411: client})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	season := 2
	size := int64(88)
	target := Target{Kind: "season", Title: "The Show", TVDBID: 67, Season: &season}
	setup := service.SearchOptions(Request{Target: target})
	if !reflect.DeepEqual(setup.Trackers, []string{c411Name}) || len(setup.TrackerCriteria) != 1 || setup.TrackerCriteria[0].Criteria.TVDBID != 0 {
		t.Fatalf("unexpected C411 criteria: %+v", setup)
	}
	result, err := service.Search(ctx, Request{Target: target, Advanced: &Criteria{TVDBID: 67, Season: &season}})
	if err != nil || len(result.Errors) != 1 || !strings.Contains(result.Errors[0].Message, "TVDB ID") || !reflect.DeepEqual(result.TrackerCriteria[0].Unsupported, []string{"tvdbId"}) || calls != 0 {
		t.Fatalf("unsupported C411 criteria reached the provider: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, Request{Target: target, SourceSize: &size, Trackers: []string{c411Name}})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 1 || result.Releases[0].Name != "The.Show.S02.1080p" || result.Releases[0].TMDBID != 942 ||
		result.Releases[0].SizeDifference == nil || *result.Releases[0].SizeDifference != 12 || len(result.Pages) != 1 || calls != 1 {
		t.Fatalf("unexpected C411 season result: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, Request{Target: Target{Kind: "cross-seed", Title: "The.Show.S02.1080p"}, ExistingTrackerHosts: []string{"udp://announce.C411.tw.:1337/announce"}})
	if err != nil || len(result.AvailableTrackers) != 0 || len(result.Releases) != 0 || calls != 1 {
		t.Fatalf("cross-seed search included a tracker already in use: %+v, %v", result, err)
	}
}

func TestC411ExplicitMovieSourceUsesOnlyTheSubmittedSeriesCriteria(t *testing.T) {
	var calls int
	client, err := c411.New(c411.Options{Token: "fixture-token", BaseURL: "http://c411.test/", HTTPClient: &http.Client{Transport: c411RoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if q.Get("t") != "tvsearch" || q.Get("q") != "Other Show S02 Proper" || q.Has("tmdbid") || q.Has("imdbid") || q.Has("ep") {
			t.Errorf("unexpected explicit C411 query: %v", q)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`
			<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
			<item><title>Other.Show.S02.Proper</title><enclosure url="/1" length="100"/><torznab:attr name="category" value="5000"/></item>
			</channel></rss>`))}, nil
	})}})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{C411: client})
	if err != nil {
		t.Fatal(err)
	}
	season := 2
	result, err := service.Search(context.Background(), Request{
		Target: Target{Kind: "movie", Title: "Source Film", TMDBID: 67, IMDBID: "tt1234567"},
		Query:  "Other Show S02 Proper", Advanced: &Criteria{MediaType: "tv", Season: &season},
	})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 1 || calls != 1 {
		t.Fatalf("expected one explicit C411 request and its TV result: %+v, %v (%d calls)", result, err, calls)
	}
}
