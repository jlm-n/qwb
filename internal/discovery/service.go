package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	pageTTL           = 5 * time.Minute
	regionsTTL        = 24 * time.Hour
	tvdbMappingTTL    = 24 * time.Hour
	missingMappingTTL = 10 * time.Minute
	showLookupWorkers = 4
)

var positiveInteger = regexp.MustCompile(`^[1-9][0-9]*$`)

type Options struct {
	TMDBToken     string
	ReleaseRegion string
	BaseURL       string
	HTTPClient    *http.Client
	Catalog       Catalog
	TMDB          *TMDB
}

type Service struct {
	provider      *TMDB
	catalog       Catalog
	defaultRegion string
	pages         *ttlCache[query, providerPage]
	regionList    *ttlCache[struct{}, []region]
	showMappings  *ttlCache[int64, int64]
}

func New(options Options) (*Service, error) {
	return newService(options, time.Now)
}

func newService(options Options, now func() time.Time) (*Service, error) {
	market := strings.ToUpper(strings.TrimSpace(options.ReleaseRegion))
	if market == "" && options.TMDB != nil {
		market = options.TMDB.region
	}
	if market != "" && !validRegion.MatchString(market) {
		return nil, errors.New("QWB_TMDB_RELEASE_REGION must be a two-letter country code")
	}
	s := &Service{
		provider: options.TMDB, catalog: options.Catalog, defaultRegion: market,
		pages: newCache[query, providerPage](64, now), regionList: newCache[struct{}, []region](1, now),
		showMappings: newCache[int64, int64](1000, now),
	}
	if s.defaultRegion == "" {
		s.defaultRegion = defaultWatchRegion
	}
	if token := strings.TrimSpace(options.TMDBToken); s.provider == nil && token != "" {
		var err error
		s.provider, err = newTMDB(token, options.BaseURL, market, options.HTTPClient, now)
		if err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/discover/v1", s.servePage)
	mux.HandleFunc("GET /api/discover/v1/regions", s.serveRegions)
	mux.HandleFunc("PUT /api/discover/v1/watchlist/{kind}/{id}", s.serveWatchlist)
	return mux
}

// TMDBClient shares the configured HTTP client and provider rate limit with Library.
func (s *Service) TMDBClient() *TMDB { return s.provider }

func parseQuery(params url.Values) (query, error) {
	feed := singleParam(params, "feed", "trending")
	switch feed {
	case "trending", "streaming", "on-tv", "rent":
	default:
		return query{}, errors.New("Choose Trending, Streaming, On TV, or For Rent.")
	}
	kind := singleParam(params, "kind", "movie")
	if kind != "movie" && kind != "show" {
		return query{}, errors.New("Choose movies or TV shows.")
	}
	period := singleParam(params, "period", "week")
	if period != "day" && period != "week" {
		return query{}, errors.New("Choose 24 hours or 7 days.")
	}
	rawPage := singleParam(params, "page", "1")
	page, err := strconv.Atoi(rawPage)
	if err != nil || len(rawPage) > 3 || !positiveInteger.MatchString(rawPage) || page > maxPage {
		return query{}, errors.New("Choose a page from 1 to 500.")
	}
	market := singleParam(params, "region", "")
	if params.Has("region") && !validRegion.MatchString(market) {
		return query{}, errors.New("Choose a two-letter region code.")
	}
	if feed == "on-tv" {
		kind = "show"
	}
	if feed == "rent" {
		kind = "movie"
	}
	if feed != "streaming" && feed != "rent" {
		market = ""
	}
	return query{Feed: feed, Kind: kind, Period: period, Page: page, Region: strings.ToUpper(market)}, nil
}

func singleParam(params url.Values, key, fallback string) string {
	values, present := params[key]
	if !present {
		return fallback
	}
	if len(values) != 1 {
		return ""
	}
	return values[0]
}

func (s *Service) servePage(w http.ResponseWriter, r *http.Request) {
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid Discover query.")
		return
	}
	q, err := parseQuery(params)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	result, err := s.browse(r.Context(), q)
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		writeProviderError(w, err, "Could not load this list from TMDB.")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Service) browse(ctx context.Context, q query) (page, error) {
	response := page{query: q, Status: "unconfigured", Items: []catalogItem{}}
	if s.provider == nil {
		return response, nil
	}
	data, err := s.pages.get(ctx, q, func(ctx context.Context) (providerPage, time.Duration, error) {
		result, err := s.provider.discover(ctx, q)
		return result, pageTTL, err
	})
	if err != nil {
		return response, err
	}
	response.Status, response.Region, response.TotalPages = "ready", data.Region, data.TotalPages
	response.WatchlistAvailable = s.watchlistAvailable(q.Kind)
	memberships, err := s.memberships(ctx, q.Kind, data.Items)
	if err != nil {
		return response, err
	}
	for _, entry := range data.Items {
		response.Items = append(response.Items, catalogItem{entry, memberships[entry.ID]})
	}
	return response, nil
}

func (s *Service) serveRegions(w http.ResponseWriter, r *http.Request) {
	result := regionsResponse{DefaultRegion: s.defaultRegion, Regions: []region{}}
	if s.provider != nil {
		regions, err := s.regionList.get(r.Context(), struct{}{}, func(ctx context.Context) ([]region, time.Duration, error) {
			value, err := s.provider.regions(ctx)
			return value, regionsTTL, err
		})
		if r.Context().Err() != nil {
			return
		}
		if err != nil {
			writeProviderError(w, err, "Could not load regions from TMDB.")
			return
		}
		result.Regions = regions
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Service) watchlistAvailable(kind string) bool {
	return s.provider != nil && s.catalog != nil && (kind == "movie" || s.catalog.DiscoverShowWatchlistAvailable())
}

func (s *Service) serveWatchlist(w http.ResponseWriter, r *http.Request) {
	kind, rawID := r.PathValue("kind"), r.PathValue("id")
	id, err := strconv.ParseInt(rawID, 10, 64)
	if (kind != "movie" && kind != "show") || err != nil || id > maxSafeID || !positiveInteger.MatchString(rawID) {
		writeError(w, http.StatusBadRequest, "Select a valid TMDB movie or TV show.")
		return
	}
	if !s.watchlistAvailable(kind) {
		writeError(w, http.StatusServiceUnavailable, "The watchlist for this type of media is unavailable.")
		return
	}
	var membership Membership
	if kind == "movie" {
		membership, err = s.addMovie(r.Context(), id)
	} else {
		membership, err = s.addShow(r.Context(), id)
	}
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		var catalogError interface {
			HTTPStatus() int
			error
		}
		if errors.As(err, &catalogError) {
			writeError(w, catalogError.HTTPStatus(), catalogError.Error())
		} else {
			writeError(w, http.StatusBadGateway, "Could not add this title to the watchlist.")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]Membership{"membership": membership})
}

type watchlistError struct {
	status  int
	message string
}

func (err watchlistError) Error() string   { return err.message }
func (err watchlistError) HTTPStatus() int { return err.status }

func (s *Service) addMovie(ctx context.Context, id int64) (Membership, error) {
	memberships, err := s.catalog.DiscoverMovieMembership(ctx, []int64{id})
	if err != nil || memberships[id].Watchlisted {
		return memberships[id], err
	}
	release, err := s.provider.MovieRelease(ctx, id)
	if err != nil {
		var failure providerError
		if errors.As(err, &failure) && failure.status == http.StatusNotFound {
			return Membership{}, watchlistError{http.StatusNotFound, "TMDB could not find this movie."}
		}
		return Membership{}, watchlistError{http.StatusBadGateway, "Could not load this movie from TMDB."}
	}
	return s.catalog.AddDiscoverMovie(ctx, release)
}

func (s *Service) addShow(ctx context.Context, id int64) (Membership, error) {
	shows, err := s.knownShows(ctx)
	if err != nil {
		return Membership{}, err
	}
	showID := shows.tmdbToTVDB[id]
	if showID == 0 {
		showID, err = s.lookupShow(ctx, id)
		if err != nil {
			return Membership{}, watchlistError{http.StatusBadGateway, "Could not verify this series on TMDB."}
		}
		if showID == 0 {
			return Membership{}, watchlistError{http.StatusNotFound, "TMDB has no TVDB match for this series."}
		}
	}
	return s.catalog.AddDiscoverShow(ctx, showID, id)
}

type knownShows struct {
	byTVDB     map[int64]Membership
	tmdbToTVDB map[int64]int64
	unmapped   bool
}

func (s *Service) knownShows(ctx context.Context) (knownShows, error) {
	rows, err := s.catalog.DiscoverShows(ctx)
	shows := knownShows{byTVDB: make(map[int64]Membership, len(rows)), tmdbToTVDB: make(map[int64]int64, len(rows))}
	for _, row := range rows {
		if row.TVDBID <= 0 {
			continue
		}
		shows.byTVDB[row.TVDBID] = Membership{LibraryKey: row.LibraryKey, Watchlisted: row.Watchlisted}
		if row.TMDBID <= 0 {
			shows.unmapped = shows.unmapped || row.LibraryKey != nil || row.Watchlisted
			continue
		}
		if existing, seen := shows.tmdbToTVDB[row.TMDBID]; seen && existing != row.TVDBID {
			shows.tmdbToTVDB[row.TMDBID] = 0
		} else {
			shows.tmdbToTVDB[row.TMDBID] = row.TVDBID
		}
	}
	return shows, err
}

func (s *Service) memberships(ctx context.Context, kind string, entries []item) (map[int64]*Membership, error) {
	if s.catalog == nil || len(entries) == 0 {
		return nil, nil
	}
	if kind == "movie" {
		ids := make([]int64, 0, len(entries))
		for _, entry := range entries {
			ids = append(ids, entry.ID)
		}
		saved, err := s.catalog.DiscoverMovieMembership(ctx, ids)
		memberships := make(map[int64]*Membership, len(ids))
		for _, id := range ids {
			membership := saved[id]
			memberships[id] = &membership
		}
		return memberships, err
	}
	shows, err := s.knownShows(ctx)
	if err != nil {
		return nil, err
	}
	memberships := make(map[int64]*Membership, len(entries))
	queued := make(map[int64]bool)
	pending := make([]int64, 0, len(entries))
	for _, entry := range entries {
		showID, hasMapping := shows.tmdbToTVDB[entry.ID]
		if showID > 0 {
			membership := shows.byTVDB[showID]
			memberships[entry.ID] = &membership
		} else if hasMapping || shows.unmapped {
			if !queued[entry.ID] {
				queued[entry.ID] = true
				pending = append(pending, entry.ID)
			}
		} else {
			memberships[entry.ID] = &Membership{}
		}
	}
	s.resolveShows(ctx, shows.byTVDB, pending, memberships)
	return memberships, nil
}

func (s *Service) resolveShows(ctx context.Context, local map[int64]Membership, pending []int64, memberships map[int64]*Membership) {
	jobs := make(chan int64, len(pending))
	for _, id := range pending {
		jobs <- id
	}
	close(jobs)
	var workers sync.WaitGroup
	var mu sync.Mutex
	for range min(len(pending), showLookupWorkers) {
		workers.Go(func() {
			for id := range jobs {
				if ctx.Err() != nil {
					return
				}
				showID, err := s.lookupShow(ctx, id)
				if err == nil {
					membership := local[showID]
					mu.Lock()
					memberships[id] = &membership
					mu.Unlock()
				}
			}
		})
	}
	workers.Wait()
}

func (s *Service) lookupShow(ctx context.Context, id int64) (int64, error) {
	return s.showMappings.get(ctx, id, func(ctx context.Context) (int64, time.Duration, error) {
		showID, err := s.provider.tvdbID(ctx, id)
		ttl := tvdbMappingTTL
		if showID == 0 {
			ttl = missingMappingTTL
		}
		return showID, ttl, err
	})
}

func writeProviderError(w http.ResponseWriter, err error, fallback string) {
	var failure providerError
	if errors.As(err, &failure) && failure.status == http.StatusTooManyRequests {
		seconds := (failure.retryAfter + time.Second - 1) / time.Second
		w.Header().Set("Retry-After", strconv.FormatInt(int64(seconds), 10))
		writeError(w, http.StatusTooManyRequests, "TMDB is temporarily rate limiting requests. Try again shortly.")
		return
	}
	writeError(w, http.StatusBadGateway, fallback)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func writeJSON(w http.ResponseWriter, status int, result any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(result)
}
