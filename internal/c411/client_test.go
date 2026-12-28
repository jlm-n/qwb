package c411

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func fixture(status int, content string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(content)), Header: make(http.Header)}
}

func newTestClient(t *testing.T, run roundTripFunc) *Client {
	t.Helper()
	service, err := New(Options{Token: "fixture-search-key", BaseURL: "http://c411.test/", HTTPClient: &http.Client{Transport: run}})
	if err != nil {
		t.Fatal(err)
	}
	return service
}

func rss(items, page string) string {
	return `<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>` + page + items + `</channel></rss>`
}

func TestTorznabCriteriaPagingAndCredentialSafeReleaseMetadata(t *testing.T) {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	var delayed time.Duration
	var calls int
	client := newTestClient(t, func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if r.URL.Host != "c411.test" || r.URL.Path != "/api/torznab" || r.Header.Get("Authorization") != "" ||
			q.Get("apikey") != "fixture-search-key" || q.Get("t") != "tvsearch" || q.Get("q") != "The Show" ||
			q.Get("cat") != "5000,5060,5070,5080" || q.Get("limit") != "100" || q.Get("tmdbid") != "44" ||
			q.Get("imdbid") != "tt0123456" || q.Get("season") != "0" || q.Get("ep") != "3" {
			t.Errorf("unexpected Torznab request criteria or credential location")
		}
		switch calls {
		case 1:
			if q.Has("offset") {
				t.Error("initial request included offset")
			}
			return fixture(http.StatusOK, rss(`
				<item><title><![CDATA[The Show]]> &amp; More S00E03</title>
				<link>http://c411.test/torrents/99?apikey=do-not-show#private</link>
				<enclosure url="/api?t=get&amp;id=99&amp;apikey=fixture-download-key" length="131076" />
				<torznab:attr name="seeders" value="10"/><torznab:attr name="grabs" value="20"/>
				<torznab:attr name="category" value="5000"/><torznab:attr name="tmdbid" value="44"/>
				<torznab:attr name="imdbid" value="0123456"/><torznab:attr name="infohash" value="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"/>
				</item>
				<item><title>Foreign enclosure</title><link>https://foreign.invalid/torrents/2</link><enclosure url="https://foreign.invalid/torrent" /></item>`,
				`<torznab:response offset="0" total="3"/>`)), nil
		case 2:
			if q.Get("offset") != "2" || delayed != requestDelay {
				t.Errorf("unexpected continuation: offset=%s delay=%s", q.Get("offset"), delayed)
			}
			return fixture(http.StatusOK, rss(`<item><title>Evidence without an enclosure</title><torznab:attr name="tmdbid" value="44"/></item>`, `<torznab:response offset="2" total="3"/>`)), nil
		default:
			return fixture(http.StatusNotFound, `{}`), nil
		}
	})
	client.now = func() time.Time { return clock }
	client.wait = func(_ context.Context, duration time.Duration) error {
		delayed += duration
		clock = clock.Add(duration)
		return nil
	}
	season, episode := 0, 3
	query := Query{Title: "The Show", Kind: "tv", IMDbID: "tt0123456", TMDBID: 44, Season: &season, Episode: &episode}
	feed, err := client.Search(context.Background(), query, 0)
	if err != nil || len(feed.Items) != 2 || feed.NextOffset == nil || *feed.NextOffset != 2 {
		t.Fatalf("unexpected feed items or pagination: %v", err)
	}
	first := feed.Items[0]
	if first.Title != "The Show & More S00E03" || first.DetailsURL == nil || *first.DetailsURL != "http://c411.test/torrents/99" || first.Size == nil || *first.Size != 131076 || first.Seeders == nil || *first.Seeders != 10 || first.Completed == nil || *first.Completed != 20 || first.InfoHash != strings.Repeat("a", 40) || first.TMDBID != 44 || first.Category != 5000 || first.DownloadURL != "http://c411.test/api?t=get&id=99&apikey=fixture-download-key" {
		t.Fatal("Torznab item was not correctly decoded and sanitized")
	}
	if feed.Items[1].DownloadURL != "" || feed.Items[1].DetailsURL != nil {
		t.Fatal("C411 accepted a foreign URL")
	}
	data, _ := json.Marshal(first)
	if strings.Contains(string(data), "fixture-download-key") || strings.Contains(string(data), "do-not-show") {
		t.Fatal("C411 serialized a private URL")
	}
	next, err := client.Search(context.Background(), query, *feed.NextOffset)
	if err != nil || next.NextOffset != nil || len(next.Items) != 1 || next.Items[0].TMDBID != 44 || next.Items[0].DownloadURL != "" {
		t.Fatalf("unexpected final response: %v", err)
	}
}

func TestTorznabRejectsMalformedXMLAndRetriesRateLimitedRequests(t *testing.T) {
	for _, body := range []string{
		`<error code="100" description="private-key"/>`, rss(`<error code="100" description="private-key"/>`, ""),
		`<!DOCTYPE rss [<!ENTITY token "private-key">]><rss><channel>&token;</channel></rss>`,
		`<rss><channel></rss>`, rss("", "") + rss("", ""),
	} {
		if _, err := parseFeed([]byte(body)); err != invalidFeed {
			t.Fatalf("expected the same sanitized error for an invalid feed, got %v", err)
		}
	}
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	calls := 0
	client := newTestClient(t, func(r *http.Request) (*http.Response, error) {
		calls++
		q := r.URL.Query()
		if q.Get("t") != "movie" || q.Get("tmdbid") != "11" || q.Get("cat") != "2000,2010,2030,2050,2060,2070,2080,2090" || q.Has("season") {
			t.Error("unexpected movie search criteria")
		}
		if calls == 1 {
			res := fixture(http.StatusTooManyRequests, `ignored key`)
			res.Header.Set("Retry-After", "20")
			return res, nil
		}
		return fixture(http.StatusOK, rss("", `<torznab:response offset="0" total="0"/>`)), nil
	})
	client.now = func() time.Time { return clock }
	ctx := context.Background()
	query := Query{Kind: "movie", TMDBID: 11}
	for _, seconds := range []int{20, 15} {
		_, err := client.Search(ctx, query, 0)
		if err == nil || err.Error() != fmt.Sprintf("Tracker rate limit reached. Try again in %d seconds.", seconds) {
			t.Fatalf("unexpected C411 rate limit: %v", err)
		}
		clock = clock.Add(5 * time.Second)
	}
	if calls != 1 {
		t.Fatal("rate limit did not suppress a second request")
	}
	clock = clock.Add(10 * time.Second)
	if found, err := client.Search(ctx, query, 0); err != nil || found.NextOffset != nil || len(found.Items) != 0 || calls != 2 {
		t.Fatalf("C411 did not resume after rate limiting: %v", err)
	}
}

func TestTorrentDownloadUsesEnclosureAndBlocksForeignRedirect(t *testing.T) {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	calls := 0
	client := newTestClient(t, func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Host != "c411.test" || r.URL.Path != "/api" || r.URL.Query().Get("apikey") != "fixture-download-key" ||
			r.Header.Get("Authorization") != "" || r.Header.Get("Accept") != "application/x-bittorrent" {
			t.Error("unexpected torrent download request")
		}
		if calls == 1 {
			res := fixture(http.StatusFound, "")
			res.Header.Set("Location", "https://foreign.invalid/torrent")
			return res, nil
		}
		return fixture(http.StatusOK, "d4:infodee"), nil
	})
	client.now = func() time.Time { return clock }
	url := "http://c411.test/api?t=get&id=42&apikey=fixture-download-key"
	if _, err := client.Download(context.Background(), url); err == nil || !strings.Contains(err.Error(), "redirected outside") || strings.Contains(err.Error(), "fixture-download-key") || calls != 1 {
		t.Fatalf("download redirect was not blocked: %v", err)
	}
	clock = clock.Add(requestDelay)
	if bytes, err := client.Download(context.Background(), url); err != nil || string(bytes) != "d4:infodee" || calls != 2 {
		t.Fatalf("torrent download failed: %v", err)
	}
	if _, err := client.Download(context.Background(), "http://c411.test/%2e%2e/private"); err == nil || calls != 2 {
		t.Fatal("encoded traversal was accepted")
	}
}

func TestMediaInfoMakesOneAuthenticatedRequest(t *testing.T) {
	const infoHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	for _, test := range []struct {
		name, body, content string
		status              int
		wantError           bool
	}{
		{name: "report", status: http.StatusOK, body: `{"content":"Audio\nFormat : AAC", "source":"nfo"}`, content: "Audio\nFormat : AAC"},
		{name: "missing report", status: http.StatusNotFound, body: `{"statusCode":404,"message":"tracker-private-body"}`},
		{name: "forbidden", status: http.StatusForbidden, body: `tracker-private-body`, wantError: true},
		{name: "redirect", status: http.StatusFound, wantError: true},
		{name: "invalid JSON", status: http.StatusOK, body: `tracker-private-body`, wantError: true},
		{name: "oversized response", status: http.StatusOK, body: strings.Repeat("x", maxMediaInfoBytes+1), wantError: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			calls := 0
			client := newTestClient(t, func(request *http.Request) (*http.Response, error) {
				calls++
				if request.Method != http.MethodGet || request.URL.String() != "http://c411.test/api/torrents/"+infoHash+"/mediainfo" ||
					request.Header.Get("Authorization") != "Bearer fixture-search-key" || request.Header.Get("Accept") != "application/json" {
					t.Error("MediaInfo did not use the expected bearer-authenticated route")
				}
				response := fixture(test.status, test.body)
				if test.status == http.StatusFound {
					response.Header.Set("Location", "https://foreign.invalid/mediainfo")
				}
				return response, nil
			})
			content, err := client.MediaInfo(context.Background(), strings.ToUpper(infoHash))
			if calls != 1 || content != test.content || (err != nil) != test.wantError {
				t.Fatalf("unexpected MediaInfo result or request count: %q, %v, %d", content, err, calls)
			}
			if err != nil && (strings.Contains(err.Error(), "tracker-private-body") || strings.Contains(err.Error(), "fixture-search-key")) {
				t.Fatal("MediaInfo error contains private upstream data")
			}
			if _, err := client.MediaInfo(context.Background(), "../torrent"); err == nil || calls != 1 {
				t.Fatal("MediaInfo sent an invalid hash upstream")
			}
		})
	}
}
