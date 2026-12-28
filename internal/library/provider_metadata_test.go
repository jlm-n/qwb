package library

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/discovery"
	"github.com/jlm-n/qwb/internal/providers"
)

type fakeMetadataProviders struct {
	matchStarted chan struct{}
	releaseMatch chan struct{}
}

func (f fakeMetadataProviders) HasTMDB() bool { return true }
func (f fakeMetadataProviders) HasTVDB() bool { return true }

func (f fakeMetadataProviders) SearchMovie(_ context.Context, query string, _ *int) ([]discovery.MovieMetadata, error) {
	return []discovery.MovieMetadata{{ID: 55, Title: query, Year: intPointer(2023)}}, nil
}

func (f fakeMetadataProviders) Movie(ctx context.Context, id int64) (discovery.MovieMetadata, error) {
	if err := f.waitForRelease(ctx); err != nil {
		return discovery.MovieMetadata{}, err
	}
	return discovery.MovieMetadata{ID: id, Title: "Confirmed Movie", Year: intPointer(2023)}, nil
}

func (f fakeMetadataProviders) waitForRelease(ctx context.Context) error {
	if f.matchStarted == nil {
		return nil
	}
	close(f.matchStarted)
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-f.releaseMatch:
		return nil
	}
}

func (f fakeMetadataProviders) MovieRelease(ctx context.Context, id int64) (discovery.MovieRelease, error) {
	movie, err := f.Movie(ctx, id)
	return discovery.MovieRelease{Metadata: movie}, err
}

func (f fakeMetadataProviders) SearchShow(_ context.Context, query string, _ *int) ([]providers.ShowMetadata, error) {
	return []providers.ShowMetadata{{ID: 97, Title: query, Year: intPointer(2023)}}, nil
}

func (f fakeMetadataProviders) Show(ctx context.Context, id int64, language string) (providers.ShowMetadata, []providers.Episode, error) {
	episodes, err := f.Episodes(ctx, id, language, nil)
	return providers.ShowMetadata{ID: id, Title: "Confirmed Show " + language, Year: intPointer(2023), ShowStatus: "continuing"}, episodes, err
}

func (f fakeMetadataProviders) Episodes(ctx context.Context, _ int64, language string, season *int) ([]providers.Episode, error) {
	if err := f.waitForRelease(ctx); err != nil {
		return nil, err
	}
	if season != nil {
		return []providers.Episode{{ID: 99, Season: *season, Number: 1, Title: "New season", AbsoluteNumber: 7}}, nil
	}
	date := "2024-01-02"
	return []providers.Episode{{ID: 11, Season: 1, Number: 1, Title: "First " + language, AirDate: &date},
		{ID: 12, Season: 2, Number: 1, Title: "Second " + language}}, nil
}

func (f fakeMetadataProviders) ShowHeader(_ context.Context, _ int64) (providers.Header, error) {
	return providers.Header{StartYear: intPointer(2023), Status: "continuing"}, nil
}

func (f fakeMetadataProviders) Languages(_ context.Context) ([]providers.Language, error) {
	return []providers.Language{{ID: "fra", Name: "French"}, {ID: "eng", Name: "English"}}, nil
}

func TestNativeMetadataRefreshAndWatchlistAdd(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true, Providers: fakeMetadataProviders{}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	var refreshed mediaDetail
	callLibrary(t, handler, http.MethodPost, "/media/titles/tvdb_15/refresh-metadata", "", http.StatusOK, &refreshed)
	if len(refreshed.Episodes) != 2 || refreshed.Title.ShowStatus != "continuing" {
		t.Fatalf("Unexpected full refresh: %#v", refreshed)
	}
	callLibrary(t, handler, http.MethodPost, "/media/titles/tvdb_15/refresh-metadata?season=2", "", http.StatusOK, &refreshed)
	if len(refreshed.Episodes) != 2 || refreshed.Episodes[0].ID != 11 || refreshed.Episodes[1].ID != 99 {
		t.Fatalf("Refreshing one season lost previous episodes: %#v", refreshed.Episodes)
	}
	var language struct {
		Refreshed bool
	}
	callLibrary(t, handler, http.MethodPut, "/media/titles/tvdb_15/tvdb-language", `{"language":"fra","refresh":true}`, http.StatusOK, &language)
	if !language.Refreshed {
		t.Fatal("expected setting the language to refresh the show")
	}
	callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_15", "", http.StatusOK, &refreshed)
	if refreshed.Episodes[0].Title != "First fra" || refreshed.Title.Title != "Confirmed Show fra" {
		t.Fatalf("New language was not applied: %#v", refreshed)
	}
	callLibrary(t, handler, http.MethodPut, "/media/watchlist/shows/97", "", http.StatusOK, nil)
	callLibrary(t, handler, http.MethodGet, "/media/titles/tvdb_97", "", http.StatusOK, &refreshed)
	if refreshed.Title.Key != "tvdb_97" || len(refreshed.Files) != 0 || len(refreshed.Episodes) != 2 {
		t.Fatalf("Expected a watchlisted show without files: %#v", refreshed)
	}
	callLibrary(t, handler, http.MethodPut, "/media/watchlist/98", "", http.StatusOK, nil)
	membership, err := service.DiscoverMovieMembership(context.Background(), []int64{22, 98})
	if err != nil || membership[22].LibraryKey == nil || !membership[98].Watchlisted {
		t.Fatalf("Wrong library/watchlist membership: %#v, %v", membership, err)
	}
}

func TestMetadataMatchLeavesOtherRequestsResponsive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	provider := fakeMetadataProviders{matchStarted: make(chan struct{}), releaseMatch: make(chan struct{})}
	service, err := Open(path, Options{Writable: true, Providers: provider})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	finished := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		response := httptest.NewRecorder()
		body := strings.NewReader(`{"id":55}`)
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPut, prefix+"/media/titles/tmdb_22/match", body).WithContext(ctx))
		finished <- response
	}()
	select {
	case <-provider.matchStarted:
	case <-ctx.Done():
		t.Fatal("matching did not reach provider")
	}
	inventory := make(chan int, 1)
	go func() {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, prefix+"/folders?limit=all", nil).WithContext(ctx))
		inventory <- response.Code
	}()
	select {
	case result := <-inventory:
		if result != http.StatusOK {
			t.Fatalf("Inventory returned %d during matching", result)
		}
	case <-ctx.Done():
		t.Fatal("inventory blocked while matching")
	}
	close(provider.releaseMatch)
	select {
	case response := <-finished:
		if response.Code != http.StatusOK {
			t.Fatalf("Match returned %d: %s", response.Code, response.Body)
		}
	case <-ctx.Done():
		t.Fatal("match did not complete")
	}
	detail, err := service.lookupTitleDetail(ctx, "movie", "tmdb_55")
	if err != nil || detail.Title.Title != "Confirmed Movie" || detail.Title.FileCount != 1 {
		t.Fatalf("Match was not persisted: %#v, %v", detail, err)
	}
	if detail.Title.PreferredFolder != nil {
		t.Fatal(fmt.Sprintf("Unexpected preference: %v", *detail.Title.PreferredFolder))
	}
}

func sendMetadataTestRequest(ctx context.Context, handler http.Handler, method, path string) <-chan *httptest.ResponseRecorder {
	responses := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(method, prefix+path, nil).WithContext(ctx))
		responses <- response
	}()
	return responses
}

func expectMetadataTestResponse(t *testing.T, ctx context.Context, responses <-chan *httptest.ResponseRecorder, status int) *httptest.ResponseRecorder {
	t.Helper()
	select {
	case response := <-responses:
		if response.Code != status {
			t.Fatalf("Expected status %d, received %d: %s", status, response.Code, response.Body)
		}
		return response
	case <-ctx.Done():
		t.Fatalf("Timed out waiting for status %d", status)
		return nil
	}
}

func TestAggregateMetadataRefreshUsesExistingInventory(t *testing.T) {
	for _, providers := range [][2]string{{"tmdb", "tvdb"}, {"tvdb", "tmdb"}} {
		t.Run(providers[0], func(t *testing.T) {
			selected, other := providers[0], providers[1]
			path := filepath.Join(t.TempDir(), "inventory.sqlite")
			seedLibrary(t, path)
			provider := fakeMetadataProviders{matchStarted: make(chan struct{}), releaseMatch: make(chan struct{})}
			service, err := Open(path, Options{Writable: true, Providers: provider})
			if err != nil {
				t.Fatal(err)
			}
			defer service.Close()
			handler := service.Handler()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			started := sendMetadataTestRequest(ctx, handler, http.MethodPost, "/refresh/metadata/"+selected)
			select {
			case <-provider.matchStarted:
			case <-ctx.Done():
				t.Fatal("metadata job did not reach provider")
			}
			expectMetadataTestResponse(t, ctx, started, http.StatusAccepted)
			expectMetadataTestResponse(t, ctx, sendMetadataTestRequest(ctx, handler, http.MethodGet, "/folders?limit=all"), http.StatusOK)
			response := expectMetadataTestResponse(t, ctx, sendMetadataTestRequest(ctx, handler, http.MethodGet, "/status"), http.StatusOK)
			var running struct {
				Scanning  bool
				Refreshes map[string]freshness
			}
			if err := json.Unmarshal(response.Body.Bytes(), &running); err != nil {
				t.Fatal(err)
			}
			active := running.Refreshes[selected]
			if running.Scanning || !active.Running || active.MetadataProgress == nil || active.MetadataProgress.Total != 1 ||
				active.MetadataProgress.Processed != 0 || running.Refreshes[other].Running {
				t.Fatalf("Unexpected provider-scoped progress: %#v", running)
			}
			close(provider.releaseMatch)
			service.metadataJobs.wg.Wait()
			var finished struct{ Refreshes map[string]freshness }
			callLibrary(t, handler, http.MethodGet, "/status", "", http.StatusOK, &finished)
			if status := finished.Refreshes[selected]; status.Running || status.Stale || status.RefreshedAt == nil || status.Error != nil {
				t.Fatalf("Successful metadata status was not saved: %#v", status)
			}
			if status := finished.Refreshes[other]; status.RefreshedAt != nil {
				t.Fatalf("%s status changed during %s refresh: %#v", other, selected, status)
			}
		})
	}
}

func TestScopedMetadataRefreshLeavesOtherRequestsResponsive(t *testing.T) {
	for _, scope := range []struct{ name, path string }{
		{"movie", "/media/titles/tmdb_22/refresh-metadata"},
		{"show", "/media/titles/tvdb_15/refresh-metadata"},
		{"season", "/media/titles/tvdb_15/refresh-metadata?season=1"},
	} {
		t.Run(scope.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "inventory.sqlite")
			seedLibrary(t, path)
			provider := fakeMetadataProviders{matchStarted: make(chan struct{}), releaseMatch: make(chan struct{})}
			service, err := Open(path, Options{Writable: true, Providers: provider})
			if err != nil {
				t.Fatal(err)
			}
			defer service.Close()
			handler := service.Handler()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			finished := sendMetadataTestRequest(ctx, handler, http.MethodPost, scope.path)
			select {
			case <-provider.matchStarted:
			case <-ctx.Done():
				t.Fatal("scoped refresh did not reach provider")
			}
			expectMetadataTestResponse(t, ctx, sendMetadataTestRequest(ctx, handler, http.MethodGet, "/folders?limit=all"), http.StatusOK)
			select {
			case <-finished:
				t.Fatal("scoped refresh completed before the provider returned")
			default:
			}
			close(provider.releaseMatch)
			expectMetadataTestResponse(t, ctx, finished, http.StatusOK)
		})
	}
}

func TestDiscoverShowWatchlistOnlyRetainsTMDBMembership(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	service, err := Open(path, Options{Writable: true, Providers: fakeMetadataProviders{}})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	item, err := service.AddDiscoverShow(context.Background(), 97, 197)
	if err != nil || item.LibraryKey != nil || !item.Watchlisted {
		t.Fatalf("Unexpected watchlist-only membership: %#v, %v", item, err)
	}
	shows, err := service.DiscoverShows(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, show := range shows {
		if show.TVDBID == 97 {
			if show.TMDBID != 197 || show.LibraryKey != nil || !show.Watchlisted {
				t.Fatalf("Unexpected persisted TMDB membership: %#v", show)
			}
			return
		}
	}
	t.Fatal("watchlist-only show not returned")
}

type headerProvider struct {
	fakeMetadataProviders
	calls *int
}

func (f headerProvider) ShowHeader(_ context.Context, _ int64) (providers.Header, error) {
	*f.calls++
	return providers.Header{StartYear: intPointer(2023), EndYear: intPointer(2025), Status: "ended"}, nil
}

func TestShowHeaderFetchesAndCachesUnindexedHeaderWhenProviderConfigured(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, path)
	calls := 0
	service, err := Open(path, Options{Writable: true, Providers: headerProvider{calls: &calls}})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		var header showHeader
		callLibrary(t, service.Handler(), http.MethodGet, "/media/titles/tvdb_15/show-header", "", http.StatusOK, &header)
		if header.EndYear == nil || *header.EndYear != 2025 || header.Status != "ended" {
			t.Fatalf("Expected TVDB's complete header: %#v", header)
		}
	}
	if calls != 1 {
		t.Fatalf("Expected one provider lookup, got %d", calls)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	ro, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	var header showHeader
	callLibrary(t, ro.Handler(), http.MethodGet, "/media/titles/tvdb_15/show-header", "", http.StatusOK, &header)
	if header.EndYear == nil || *header.EndYear != 2025 {
		t.Fatalf("Expected saved header with TVDB disabled: %#v", header)
	}
}

func TestPreferredMovieCandidateRequiresAnExactTitleAndYear(t *testing.T) {
	year := intPointer(2023)
	group := mediaGroup{kind: "movie", title: "L’été bleu", year: year, folders: []string{"L'Ete.Bleu.2023.AKA.Blue.Summer.1080p.BluRay"}}
	exact := candidate{ID: 1, Title: "Another localized title", Aliases: []string{"Blue Summer"}, Year: year}
	fuzzy := candidate{ID: 2, Title: "Blue Summer Returns", Year: year}
	remake := candidate{ID: 3, Title: "L’été bleu", Year: intPointer(2024)}
	otherExact := candidate{ID: 4, Title: "L’été bleu", Year: year}
	for _, tc := range []struct {
		name       string
		year       *int
		candidates []candidate
		matchID    int64
		reason     string
	}{
		{name: "exact alias among other suggestions", year: year, candidates: []candidate{fuzzy, remake, exact}, matchID: exact.ID},
		{name: "same year but different title", year: year, candidates: []candidate{fuzzy}, reason: "title-conflict"},
		{name: "multiple exact identities", year: year, candidates: []candidate{exact, otherExact}, reason: "multiple-same-year"},
		{name: "exact title from another year", year: year, candidates: []candidate{remake}, reason: "no-same-year"},
		{name: "no known local release year", candidates: []candidate{exact}, reason: "missing-year"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			group.year = tc.year
			match, review := preferredCandidate(&group, tc.candidates)
			if tc.matchID != 0 {
				if match == nil || match.ID != tc.matchID || review != nil {
					t.Fatalf("expected exact match %d, got %+v and %s", tc.matchID, match, review)
				}
				return
			}
			var note struct{ Reason string }
			if err := json.Unmarshal(review, &note); err != nil || match != nil || note.Reason != tc.reason {
				t.Fatalf("expected review for %q, got %+v and %s (%v)", tc.reason, match, review, err)
			}
		})
	}
}

type automaticMovieFixtureProvider struct {
	fakeMetadataProviders
	candidate   discovery.MovieMetadata
	query       string
	searchYears []*int
	fetchedID   int64
}

func (p *automaticMovieFixtureProvider) SearchMovie(_ context.Context, query string, year *int) ([]discovery.MovieMetadata, error) {
	p.query = query
	p.searchYears = append(p.searchYears, year)
	if year != nil && p.candidate.Year != nil && *year != *p.candidate.Year {
		return nil, nil
	}
	return []discovery.MovieMetadata{p.candidate}, nil
}

func (p *automaticMovieFixtureProvider) Movie(_ context.Context, id int64) (discovery.MovieMetadata, error) {
	p.fetchedID = id
	if id != p.candidate.ID {
		return discovery.MovieMetadata{}, fmt.Errorf("unexpected movie lookup: %d", id)
	}
	return p.candidate, nil
}

func TestAutoMatchMovieOnlyPersistsExactTMDBMatch(t *testing.T) {
	for _, tc := range []struct {
		name       string
		title      string
		year       int
		reason     string
		background bool
	}{
		{name: "exact", title: "Local Film", year: 2023},
		{name: "same year but different title", title: "Local Film Returns", year: 2023, reason: "title-conflict"},
		{name: "nearby release from unfiltered fallback", title: "Local Film", year: 2024, reason: "no-same-year"},
		{name: "exact on scheduled metadata refresh", title: "Local Film", year: 2023, background: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "inventory.sqlite")
			seedLibrary(t, path)
			key := observationKey("movie", "Local.Film.2023", "Local Film", intPointer(2023))
			provider := &automaticMovieFixtureProvider{candidate: discovery.MovieMetadata{ID: 67, Title: tc.title, Year: intPointer(tc.year)}}
			service, err := Open(path, Options{Writable: true, Providers: provider})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = service.Close() })
			if _, err := service.db.Exec("DELETE FROM media_matches WHERE entry_key=?", key); err != nil {
				t.Fatal(err)
			}
			if _, err := service.db.Exec("DELETE FROM media_identities WHERE identity_key='tmdb_22'"); err != nil {
				t.Fatal(err)
			}
			titlePath := "/media/titles/" + key
			handler := service.Handler()
			status := "matched"
			if tc.reason != "" {
				status = "needs-review"
			}
			if tc.background {
				service.beginMetadataRefresh("tmdb", false)
				service.metadataJobs.wg.Wait()
				var inventory struct{ Refreshes map[string]freshness }
				callLibrary(t, handler, http.MethodGet, "/status", "", http.StatusOK, &inventory)
				movieScan := inventory.Refreshes["movies"]
				if movieScan.RefreshedAt == nil || *movieScan.RefreshedAt != "2025-01-02T00:00:00Z" {
					t.Fatalf("metadata refresh changed the existing movie inventory: %+v", movieScan)
				}
			} else {
				var result struct{ Title mediaTitle }
				callLibrary(t, handler, http.MethodPost, titlePath+"/auto-match", "", http.StatusOK, &result)
				if result.Title.MatchStatus != status {
					t.Fatalf("expected %s from the automatic match, got %+v", status, result.Title)
				}
			}
			if provider.query != "Local Film" || len(provider.searchYears) == 0 || provider.searchYears[0] == nil || *provider.searchYears[0] != 2023 {
				t.Fatalf("expected first TMDB search for Local Film in 2023, got %q with years %v", provider.query, provider.searchYears)
			}
			if tc.year != 2023 && (len(provider.searchYears) != 2 || provider.searchYears[1] != nil) {
				t.Fatalf("expected a second TMDB search without a year filter, got %v", provider.searchYears)
			}
			var detail mediaDetail
			callLibrary(t, handler, http.MethodGet, titlePath, "", http.StatusOK, &detail)
			if detail.Title.MatchStatus != status || len(detail.Files) != 1 {
				t.Fatalf("expected %s to persist with the existing file, got %+v", status, detail)
			}
			if tc.reason == "" {
				if detail.Title.Key != "tmdb_67" || detail.Title.Metadata == nil || detail.Title.Metadata.ID != 67 || provider.fetchedID != 67 {
					t.Fatalf("expected verified TMDB ID 67, got %+v (fetched %d)", detail.Title, provider.fetchedID)
				}
				return
			}
			var review struct{ Reason string }
			if err := json.Unmarshal(detail.Title.MatchReview, &review); err != nil || review.Reason != tc.reason || detail.Title.Metadata != nil || provider.fetchedID != 0 {
				t.Fatalf("expected %q review with no provider detail lookup, got %+v (fetched %d, review %q, decode error %v)", tc.reason, detail.Title, provider.fetchedID, review.Reason, err)
			}
			var matches struct{ Candidates []candidate }
			callLibrary(t, handler, http.MethodGet, titlePath+"/matches", "", http.StatusOK, &matches)
			if len(matches.Candidates) != 1 || matches.Candidates[0].ID != 67 {
				t.Fatalf("expected the fuzzy result to remain available for manual review, got %+v", matches)
			}
		})
	}
}
