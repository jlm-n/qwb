package trackers

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jlm-n/qwb/internal/animez"
)

func TestAnimeZTitleAndEpisodeFilterRejectsUnrelatedResults(t *testing.T) {
	season, episode := 2, 3
	start, end := int64(33), int64(53)
	filter := animeZFilter("fixture show", Target{Kind: "episode", Title: "Fixture Show", Season: &season, Episode: &episode, AbsoluteEpisodes: []int{35}}, "")
	for _, test := range []struct {
		item animez.Item
		want bool
	}{
		{animez.Item{Name: "Fixture.Show.S02E03.1080p", Format: "TV"}, true},
		{animez.Item{Name: "Fixture.Show.S02E04.1080p", Format: "TV"}, false},
		{animez.Item{Name: "Fixture.Show.S01E03.1080p", Format: "TV"}, false},
		{animez.Item{Name: "Fixture Show - 33-53", Format: "TV", EpisodeStart: &start, EpisodeEnd: &end}, true},
		{animez.Item{Name: "Fixture Show - 51-60", Format: "TV"}, false},
		{animez.Item{Name: "Fixture Show Season 2", ReleaseTitle: "Fixture Show S02E04", Format: "TV"}, false},
		{animez.Item{Name: "Fixture Show - 03 (1080p)", Format: "TV"}, false},
		{animez.Item{Name: "Other Show S02E03", AnimeTitles: []string{"Other Show"}, Format: "TV"}, false},
		{animez.Item{Name: "Fixture Show: The Next Generation S02E03", Format: "TV"}, false},
	} {
		if got := filter(test.item); got != test.want {
			t.Errorf("unexpected AnimeZ relevance for %q: %v", test.item.Name, got)
		}
	}
	season = 1
	filter = animeZFilter("the distant studio", Target{Kind: "episode", Title: "The Distant Studio", Aliases: []string{"Atelier Lointain"}, Season: &season, Episode: &episode}, "")
	for _, test := range []struct {
		item animez.Item
		want bool
	}{
		{animez.Item{Name: "Original label S01E03", AnimeTitles: []string{"Different display title", "Atelier Lointáin"}, Format: "TV"}, true},
		{animez.Item{Name: "[Group] Atelier Lointain - 03 (1080p) [ABCD1234]", Format: "TV"}, true},
		{animez.Item{Name: "Atelier Lointain E03", Format: "TV"}, true},
		{animez.Item{Name: "[Group] Atelier Lointain The Sequel - 03 (1080p)", Format: "TV"}, false},
	} {
		if got := filter(test.item); got != test.want {
			t.Errorf("unexpected AnimeZ alias relevance for %q: %v", test.item.Name, got)
		}
	}
}

func TestAnimeZSeriesPacksAndEditedQuery(t *testing.T) {
	show := Target{Kind: "show", Title: "Fixture Show", Seasons: []int{1, 2}, AbsoluteEpisodes: []int{1, 2, 13, 24}}
	filter := animeZFilter("fixture show", show, "")
	for name, want := range map[string]bool{
		"Fixture Show S01-S02": true, "Fixture Show - 01-24": true, "Fixture Show - 13-24": false,
		"Fixture Show S02 Complete": false, "Fixture Show S01E01": false, "Fixture Show Next Series Complete": false,
	} {
		if got := filter(animez.Item{Name: name, Format: "TV"}); got != want {
			t.Errorf("unexpected AnimeZ pack relevance for %q: %v", name, got)
		}
	}
	season, episode := 2, 3
	filter = animeZFilter("1080p group", Target{Kind: "episode", Title: show.Title, Season: &season, Episode: &episode}, "1080p group")
	if !filter(animez.Item{Name: "Fixture Show S02E03 1080p-GROUP", Format: "TV"}) ||
		filter(animez.Item{Name: "Fixture Show S02E03 720p-GROUP", Format: "TV"}) ||
		filter(animez.Item{Name: "Other Show S02E03 1080p-GROUP", Format: "TV"}) {
		t.Fatal("edited search terms overrode media identity or matched an unrelated release")
	}
}

func TestAnimeZSelectionPaginationAndSafeLinks(t *testing.T) {
	var calls atomic.Int32
	client, err := animez.New(animez.Options{
		Username: "fixture-user", Password: "fixture-password", PID: strings.Repeat("9", 32), BaseURL: "http://animez.test/api/v1/jackett/",
		HTTPClient: &http.Client{Transport: c411RoundTrip(func(r *http.Request) (*http.Response, error) {
			calls.Add(1)
			body := `{"token":"fixture-session"}`
			if r.URL.Path == "/api/v1/jackett/torrents" {
				if r.URL.Query().Get("q") != "fixture movie" || !reflect.DeepEqual(r.URL.Query()["format[]"], []string{"MOVIE"}) || r.URL.Query().Has("tmdbid") {
					t.Error("unexpected AnimeZ movie search criteria")
				}
				if r.URL.Query().Get("page") == "1" {
					body = `{"current_page":1,"last_page":2,"data":[{"id":42,"file_name":"Fixture.Movie.2020.1080p-GROUP","completed":21,"format":"MOVIE","download_url":"https://outside.invalid/torrent"},{"id":43,"file_name":"Fixture Movie (1998) [1080p]","anime":{"title":"Fixture Movie"},"format":"MOVIE"},{"id":44,"file_name":"Fixture Movie The Sequel (2020) [1080p]","format":"MOVIE"}]}`
				} else {
					body = `{"current_page":2,"last_page":2,"data":[{"id":45,"file_name":"Fixture Alternative","anime":{"title":"Fixture Movie"},"format":"MOVIE"}]}`
				}
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
		})},
	})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{AnimeZ: client})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	movie := Target{Kind: "movie", Title: "Fixture Movie", Year: 2020, TMDBID: 67}
	result, err := service.Search(ctx, Request{Target: movie, Advanced: &Criteria{TMDBID: 67, IMDBID: "tt1234567"}})
	if err != nil || len(result.Errors) != 1 || !reflect.DeepEqual(result.TrackerCriteria[0].Unsupported, []string{"tmdbId", "imdbId"}) || calls.Load() != 0 {
		t.Fatalf("unsupported AnimeZ IDs reached the provider: %+v, %v", result, err)
	}
	result, err = service.Search(ctx, Request{Target: movie, Trackers: []string{animeZName}})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 1 || len(result.Pages) != 1 || calls.Load() != 2 {
		t.Fatalf("unexpected AnimeZ results: %+v, %v", result, err)
	}
	first := result.Releases[0]
	if first.DetailsURL == nil || *first.DetailsURL != "http://animez.test/torrents/42" || first.DownloadURL != "http://animez.test/api/v1/jackett/download/42" {
		t.Fatal("AnimeZ result used a provider-supplied link")
	}
	next, err := result.Pages[0].Next(ctx)
	if err != nil || len(next.Releases) != 1 || next.Releases[0].Name != "Fixture Alternative" || next.Next != nil || calls.Load() != 3 {
		t.Fatalf("unexpected AnimeZ next page: %+v, %v", next, err)
	}
	result, err = service.Search(ctx, Request{Target: Target{Kind: "cross-seed", Title: movie.Title}, ExistingTrackerHosts: []string{"announce.AnimeTorrents.me."}})
	if err != nil || len(result.AvailableTrackers) != 0 || calls.Load() != 3 {
		t.Fatalf("cross-seed search included AnimeZ despite an existing copy: %+v, %v", result, err)
	}
}

func TestAnimeZExplicitSeriesSourceUsesTheSelectedMovieAndTitle(t *testing.T) {
	var calls atomic.Int32
	client, err := animez.New(animez.Options{
		Username: "fixture-user", Password: "fixture-password", PID: strings.Repeat("9", 32), BaseURL: "http://animez.test/api/v1/jackett/",
		HTTPClient: &http.Client{Transport: c411RoundTrip(func(r *http.Request) (*http.Response, error) {
			body := `{"token":"fixture-session"}`
			if r.URL.Path == "/api/v1/jackett/torrents" {
				calls.Add(1)
				q := r.URL.Query()
				if q.Get("q") != "Other Film Proper" || !reflect.DeepEqual(q["format[]"], []string{"MOVIE"}) || q.Has("tmdbid") {
					t.Errorf("unexpected explicit AnimeZ defaults: %v", q)
				}
				body = `{"current_page":1,"last_page":1,"data":[{"id":42,"file_name":"Other Film Proper 1080p","format":"MOVIE"}]}`
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
		})},
	})
	if err != nil {
		t.Fatal(err)
	}
	service, err := New(Options{AnimeZ: client})
	if err != nil {
		t.Fatal(err)
	}
	season := 1
	result, err := service.Search(context.Background(), Request{
		Target: Target{Kind: "season", Title: "Source Series", TVDBID: 67, Season: &season},
		Query:  "Other Film Proper", Advanced: &Criteria{MediaType: "movie"},
	})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 1 || calls.Load() != 1 {
		t.Fatalf("expected only the selected type and title to be queried: %+v, %v (%d calls)", result, err, calls.Load())
	}
}
