package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
)

const (
	tmdbBase            = "https://api.themoviedb.org/3/"
	tmdbWeb             = "https://www.themoviedb.org/"
	tmdbPosters         = "https://image.tmdb.org/t/p/w154"
	defaultWatchRegion  = "US"
	maxPage             = 500
	maxProviderResponse = 4 << 20
	maxSafeID           = 1<<53 - 1
	providerTimeout     = 15 * time.Second
	rateLimitFallback   = time.Minute
)

var (
	validRegion = regexp.MustCompile(`^[A-Za-z]{2}$`)
	validPoster = regexp.MustCompile(`(?i)^/[A-Z0-9_-]+\.(?:jpe?g|png|webp)$`)
	validIMDb   = regexp.MustCompile(`(?i)^(?:tt)?([0-9]{1,15})$`)
)

type providerError struct {
	status     int
	retryAfter time.Duration
}

func (e providerError) Error() string   { return fmt.Sprintf("TMDB returned HTTP %d", e.status) }
func (e providerError) HTTPStatus() int { return e.status }

type TMDB struct {
	base         *url.URL
	client       *http.Client
	token        string
	region       string
	now          func() time.Time
	mu           sync.Mutex
	blockedUntil time.Time
}

func NewTMDB(token, baseURL, region string, client *http.Client) (*TMDB, error) {
	return newTMDB(strings.TrimSpace(token), baseURL, strings.ToUpper(strings.TrimSpace(region)), client, time.Now)
}

func newTMDB(token, baseURL, region string, injected *http.Client, now func() time.Time) (*TMDB, error) {
	if region != "" && !validRegion.MatchString(region) {
		return nil, errors.New("QWB_TMDB_RELEASE_REGION must be a two-letter country code")
	}
	if token == "" {
		return nil, errors.New("TMDB token is required")
	}
	if baseURL == "" {
		baseURL = tmdbBase
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Hostname() == "" || (base.Scheme != "http" && base.Scheme != "https") ||
		base.User != nil || base.RawQuery != "" || base.ForceQuery || base.Fragment != "" {
		return nil, errors.New("TMDB base URL must be an HTTP or HTTPS API URL")
	}
	client := http.Client{Transport: &http.Transport{
		ForceAttemptHTTP2: true, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: providerTimeout,
	}}
	if injected != nil {
		client = *injected
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &TMDB{base: base, client: &client, token: token, region: region, now: now}, nil
}

func (t *TMDB) get(ctx context.Context, path string, params url.Values, target any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	t.mu.Lock()
	remaining := t.blockedUntil.Sub(t.now())
	t.mu.Unlock()
	if remaining > 0 {
		return providerError{http.StatusTooManyRequests, remaining}
	}
	ctx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()
	endpoint := t.base.JoinPath(path)
	endpoint.RawQuery = params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return errors.New("could not create TMDB request")
	}
	req.Header.Set("Authorization", "Bearer "+t.token)
	req.Header.Set("Accept", "application/json")
	res, err := t.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("could not reach TMDB")
	}
	defer res.Body.Close()
	if res.StatusCode < http.StatusOK || res.StatusCode >= http.StatusMultipleChoices {
		failure := providerError{status: res.StatusCode}
		if res.StatusCode == http.StatusTooManyRequests {
			now := t.now()
			failure.retryAfter = retryDelay(res.Header.Get("Retry-After"), now)
			t.mu.Lock()
			if blocked := now.Add(failure.retryAfter); blocked.After(t.blockedUntil) {
				t.blockedUntil = blocked
			}
			t.mu.Unlock()
		}
		return failure
	}
	if res.ContentLength > maxProviderResponse {
		return errors.New("TMDB response exceeds its size limit")
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxProviderResponse+1))
	if err != nil || len(body) > maxProviderResponse || json.Unmarshal(body, target) != nil {
		return errors.New("TMDB returned an invalid response")
	}
	return nil
}

func retryDelay(value string, now time.Time) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return time.Duration(seconds) * time.Second
	}
	if when, err := http.ParseTime(value); err == nil {
		return max(when.Sub(now), 0)
	}
	return rateLimitFallback
}

func (t *TMDB) discover(ctx context.Context, q query) (providerPage, error) {
	path, params, market := discoverPath(q, t.region)
	var result struct {
		Page       int               `json:"page"`
		TotalPages *int              `json:"total_pages"`
		Results    []json.RawMessage `json:"results"`
	}
	if err := t.get(ctx, path, params, &result); err != nil {
		return providerPage{}, err
	}
	if result.Page != q.Page || result.TotalPages == nil || *result.TotalPages < 0 || result.Results == nil {
		return providerPage{}, errors.New("TMDB returned an invalid discovery page")
	}
	page := providerPage{Region: market, TotalPages: min(*result.TotalPages, maxPage), Items: make([]item, 0, len(result.Results))}
	for _, entry := range result.Results {
		if item, ok := discoverItem(entry, q.Kind); ok {
			page.Items = append(page.Items, item)
		}
	}
	return page, nil
}

func discoverPath(q query, configuredRegion string) (string, url.Values, *string) {
	params := url.Values{"page": {strconv.Itoa(q.Page)}}
	media := "movie"
	if q.Kind == "show" {
		media = "tv"
	}
	switch q.Feed {
	case "trending":
		return "trending/" + media + "/" + q.Period, params, nil
	case "on-tv":
		return "tv/on_the_air", params, nil
	default:
		market := q.Region
		if market == "" {
			market = configuredRegion
		}
		if market == "" {
			market = defaultWatchRegion
		}
		monetization := "flatrate"
		if q.Feed == "rent" {
			monetization = "rent"
		}
		params.Set("include_adult", "false")
		params.Set("sort_by", "popularity.desc")
		params.Set("watch_region", market)
		params.Set("with_watch_monetization_types", monetization)
		return "discover/" + media, params, &market
	}
}

type providerItem map[string]json.RawMessage

func discoverItem(raw json.RawMessage, kind string) (item, bool) {
	var entry providerItem
	if json.Unmarshal(raw, &entry) != nil || string(entry["adult"]) == "true" {
		return item{}, false
	}
	id := entry.id("id")
	media, title, date := "movie", entry.firstText("title", "original_title"), entry.text("release_date")
	if kind == "show" {
		media, title, date = "tv", entry.firstText("name", "original_name"), entry.text("first_air_date")
	}
	if id == 0 || title == "" {
		return item{}, false
	}
	return item{id, kind, title, releaseYear(date), entry.poster(), tmdbWeb + media + "/" + strconv.FormatInt(id, 10)}, true
}

func (t *TMDB) regions(ctx context.Context) ([]region, error) {
	var result struct {
		Results []providerItem `json:"results"`
	}
	if err := t.get(ctx, "watch/providers/regions", nil, &result); err != nil {
		return nil, err
	}
	if result.Results == nil {
		return nil, errors.New("TMDB returned an invalid watch region list")
	}
	regions := make([]region, 0, len(result.Results))
	seen := make(map[string]bool)
	for _, entry := range result.Results {
		code, name := strings.ToUpper(entry.text("iso_3166_1")), entry.firstText("english_name", "native_name")
		if name != "" && validRegion.MatchString(code) && !seen[code] {
			regions = append(regions, region{code, name})
			seen[code] = true
		}
	}
	sorter := collate.New(language.Und)
	sort.Slice(regions, func(i, j int) bool {
		order := sorter.CompareString(regions[i].Name, regions[j].Name)
		return order < 0 || (order == 0 && regions[i].Code < regions[j].Code)
	})
	return regions, nil
}

func (t *TMDB) tvdbID(ctx context.Context, tmdbID int64) (int64, error) {
	var entry providerItem
	err := t.get(ctx, "tv/"+strconv.FormatInt(tmdbID, 10)+"/external_ids", nil, &entry)
	var status providerError
	if errors.As(err, &status) && status.status == http.StatusNotFound {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if entry.id("id") != tmdbID {
		return 0, errors.New("TMDB returned invalid TV external IDs")
	}
	return entry.id("tvdb_id"), nil
}

func (t *TMDB) SearchMovie(ctx context.Context, query string, year *int) ([]MovieMetadata, error) {
	params := url.Values{"query": {norm.NFC.String(query)}}
	if year != nil {
		params.Set("year", strconv.Itoa(*year))
	}
	var result struct {
		Results []json.RawMessage `json:"results"`
	}
	if err := t.get(ctx, "search/movie", params, &result); err != nil {
		return nil, err
	}
	if result.Results == nil {
		return nil, errors.New("TMDB returned an invalid movie search result")
	}
	movies := make([]MovieMetadata, 0, len(result.Results))
	for _, raw := range result.Results {
		var entry providerItem
		if json.Unmarshal(raw, &entry) == nil {
			if candidate, ok := movieCandidate(entry); ok {
				movies = append(movies, candidate)
			}
		}
	}
	return movies, nil
}

func (t *TMDB) Movie(ctx context.Context, tmdbID int64) (MovieMetadata, error) {
	entry, err := t.movieRecord(ctx, tmdbID, nil)
	if err != nil {
		return MovieMetadata{}, err
	}
	metadata, _ := movieCandidate(entry)
	return metadata, nil
}

func (t *TMDB) MovieRelease(ctx context.Context, tmdbID int64) (MovieRelease, error) {
	var params url.Values
	if t.region != "" {
		params = url.Values{"append_to_response": {"release_dates"}}
	}
	entry, err := t.movieRecord(ctx, tmdbID, params)
	if err != nil {
		return MovieRelease{}, err
	}
	metadata, _ := movieCandidate(entry)
	if release, kind := regionalRelease(entry["release_dates"], t.region); release != nil {
		return MovieRelease{metadata, release, kind, t.region}, nil
	}
	return MovieRelease{Metadata: metadata, ReleaseDate: validDate(entry.text("release_date"))}, nil
}

func (t *TMDB) movieRecord(ctx context.Context, tmdbID int64, params url.Values) (providerItem, error) {
	if tmdbID < 1 || tmdbID > maxSafeID {
		return nil, errors.New("invalid TMDB movie ID")
	}
	var entry providerItem
	if err := t.get(ctx, "movie/"+strconv.FormatInt(tmdbID, 10), params, &entry); err != nil {
		return nil, err
	}
	if entry.id("id") != tmdbID || entry.firstText("title", "original_title") == "" {
		return nil, errors.New("TMDB returned an invalid movie record")
	}
	return entry, nil
}

func movieCandidate(entry providerItem) (MovieMetadata, bool) {
	id := entry.id("id")
	title := entry.firstText("title", "original_title")
	if id == 0 || title == "" {
		return MovieMetadata{}, false
	}
	metadata := MovieMetadata{ID: id, Title: title, Year: releaseYear(entry.text("release_date")), PosterURL: entry.poster(), Aliases: []string{}}
	if original := entry.text("original_title"); original != "" && original != title {
		metadata.Aliases = append(metadata.Aliases, original)
	}
	imdb := entry.text("imdb_id")
	if imdb == "" && entry.id("imdb_id") != 0 {
		imdb = strconv.FormatInt(entry.id("imdb_id"), 10)
	}
	if parts := validIMDb.FindStringSubmatch(imdb); parts != nil {
		if number, _ := strconv.ParseInt(parts[1], 10, 64); number > 0 {
			metadata.IMDbID = fmt.Sprintf("tt%07d", number)
		}
	}
	return metadata, true
}

var releaseTypes = []struct {
	id   int
	name string
}{
	{4, "Digital"}, {5, "Physical"}, {3, "Theatrical"}, {2, "Limited theatrical"}, {6, "TV"}, {1, "Premiere"},
}

func regionalRelease(raw json.RawMessage, market string) (*string, string) {
	if market == "" {
		return nil, ""
	}
	var details struct {
		Results []struct {
			Region string         `json:"iso_3166_1"`
			Dates  []providerItem `json:"release_dates"`
		} `json:"results"`
	}
	if json.Unmarshal(raw, &details) != nil {
		return nil, ""
	}
	for _, entry := range details.Results {
		if entry.Region != market {
			continue
		}
		for _, releaseType := range releaseTypes {
			var earliest *string
			for _, row := range entry.Dates {
				date := row.text("release_date")
				if row.id("type") != int64(releaseType.id) || len(date) < 10 {
					continue
				}
				if day := validDate(date[:10]); day != nil && (earliest == nil || *day < *earliest) {
					earliest = day
				}
			}
			if earliest != nil {
				return earliest, releaseType.name
			}
		}
		break
	}
	return nil, ""
}

func validDate(value string) *string {
	if len(value) != 10 {
		return nil
	}
	if date, err := time.Parse(time.DateOnly, value); err != nil || date.Format(time.DateOnly) != value {
		return nil
	}
	return &value
}

func releaseYear(value string) *int {
	if validDate(value) == nil {
		return nil
	}
	year, _ := strconv.Atoi(value[:4])
	if year < 1000 {
		return nil
	}
	return &year
}

func (p providerItem) text(key string) string {
	var value string
	if json.Unmarshal(p[key], &value) != nil {
		return ""
	}
	return strings.TrimSpace(value)
}

func (p providerItem) firstText(first, fallback string) string {
	if value := p.text(first); value != "" {
		return value
	}
	return p.text(fallback)
}

func (p providerItem) id(key string) int64 {
	var value int64
	if json.Unmarshal(p[key], &value) != nil || value < 1 || value > maxSafeID {
		return 0
	}
	return value
}

func (p providerItem) poster() *string {
	if path := p.text("poster_path"); validPoster.MatchString(path) {
		value := tmdbPosters + path
		return &value
	}
	return nil
}
