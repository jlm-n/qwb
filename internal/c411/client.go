// Package c411 accesses C411's Torznab search, torrent download and MediaInfo endpoints.
package c411

import (
	"context"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	baseURL           = "https://c411.org/"
	pageSize          = 100
	requestDelay      = 4100 * time.Millisecond
	requestTimeout    = 12 * time.Second
	maxFeedBytes      = 4 << 20
	maxDownloadBytes  = 8 << 20
	maxMediaInfoBytes = 1 << 20
	maxSafeNumber     = 1<<53 - 1
)

var (
	blockedChars = regexp.MustCompile(`(?i)%(?:25|2e|2f|5c)`)
	detailsPath  = regexp.MustCompile(`(?i)^torrents/(?:[a-f0-9]{40}|[0-9]+)/?$`)
	decimal      = regexp.MustCompile(`^[0-9]+$`)
)

type Options struct {
	Token      string
	BaseURL    string
	HTTPClient *http.Client
}

type Client struct {
	base   *url.URL
	client *http.Client
	token  string
	now    func() time.Time
	wait   func(context.Context, time.Duration) error

	mu      sync.Mutex
	next    time.Time
	retryAt time.Time
}

type Query struct {
	Title   string
	Kind    string
	IMDbID  string
	TMDBID  int64
	Season  *int
	Episode *int
}

type Item struct {
	Title       string
	DownloadURL string `json:"-"`
	InfoHash    string `json:"-"`
	IMDbID      string
	DetailsURL  *string
	Size        *int64
	Seeders     *int64
	Completed   *int64
	TMDBID      int64
	Category    int64
}

type Feed struct {
	Items      []Item
	NextOffset *int
}

type statusError struct {
	status  int
	message string
}

func (e statusError) Error() string   { return e.message }
func (e statusError) HTTPStatus() int { return e.status }

func New(options Options) (*Client, error) {
	token := strings.TrimSpace(options.Token)
	if token == "" || strings.ContainsFunc(token, unicode.IsControl) {
		return nil, errors.New("invalid C411 token")
	}
	address := options.BaseURL
	if address == "" {
		address = baseURL
	}
	base, err := url.Parse(address)
	if err != nil || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.ForceQuery || base.Fragment != "" ||
		invalidPath(base) || (base.Scheme != "https" && !(base.Scheme == "http" && options.HTTPClient != nil)) {
		return nil, errors.New("invalid C411 API URL")
	}
	base.Path = strings.TrimRight(base.Path, "/") + "/"
	base.RawPath = ""
	client := http.Client{Transport: &http.Transport{
		ForceAttemptHTTP2: true, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: requestTimeout,
	}}
	if options.HTTPClient != nil {
		client = *options.HTTPClient
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{base: base, client: &client, token: token, now: time.Now, wait: waitForTime}, nil
}

func (c *Client) Search(ctx context.Context, query Query, offset int) (Feed, error) {
	address, err := c.searchURL(query, offset)
	if err != nil {
		return Feed{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	res, err := c.get(ctx, address, "application/rss+xml, application/xml, text/xml", "")
	if err != nil {
		return Feed{}, err
	}
	defer res.Body.Close()
	if res.StatusCode < http.StatusOK || res.StatusCode >= http.StatusMultipleChoices {
		return Feed{}, statusError{res.StatusCode, fmt.Sprintf("C411 returned HTTP %d.", res.StatusCode)}
	}
	body, err := responseBytes(res, maxFeedBytes)
	if err != nil {
		return Feed{}, err
	}
	data, err := parseFeed(body)
	if err != nil {
		return Feed{}, err
	}
	result := Feed{Items: make([]Item, 0, len(data.items))}
	for _, entry := range data.items {
		result.Items = append(result.Items, c.item(entry))
	}
	if data.offset != nil && *data.offset == int64(offset) && data.total != nil && len(data.items) > 0 {
		if next := offset + len(data.items); int64(next) < *data.total && next > offset {
			result.NextOffset = &next
		}
	}
	return result, nil
}

func (c *Client) searchURL(query Query, offset int) (*url.URL, error) {
	if offset < 0 || int64(offset) > maxSafeNumber || query.TMDBID < 0 || query.TMDBID > maxSafeNumber ||
		(query.Season != nil && *query.Season < 0) || (query.Episode != nil && *query.Episode < 0) {
		return nil, errors.New("invalid C411 search criteria")
	}
	values := url.Values{"apikey": {c.token}, "limit": {strconv.Itoa(pageSize)}}
	switch query.Kind {
	case "movie":
		values.Set("t", "movie")
		values.Set("cat", "2000,2010,2030,2050,2060,2070,2080,2090")
	case "tv":
		values.Set("t", "tvsearch")
		values.Set("cat", "5000,5060,5070,5080")
	case "":
		values.Set("t", "search")
	default:
		return nil, errors.New("invalid C411 media kind")
	}
	if query.Title != "" {
		values.Set("q", query.Title)
	}
	if query.TMDBID > 0 {
		values.Set("tmdbid", strconv.FormatInt(query.TMDBID, 10))
	}
	if query.IMDbID != "" {
		values.Set("imdbid", query.IMDbID)
	}
	if query.Episode != nil {
		values.Set("ep", strconv.Itoa(*query.Episode))
		if query.Season != nil {
			values.Set("season", strconv.Itoa(*query.Season))
		}
	}
	if offset > 0 {
		values.Set("offset", strconv.Itoa(offset))
	}
	address := c.base.JoinPath("api/torznab")
	address.RawQuery = values.Encode()
	return address, nil
}

func invalidPath(address *url.URL) bool {
	return address.Opaque != "" || strings.ContainsRune(address.Path, '\\') || blockedChars.MatchString(address.EscapedPath())
}

func (c *Client) resolve(from *url.URL, value string) *url.URL {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	address, err := from.Parse(strings.TrimSpace(value))
	if err != nil || address.User != nil || !strings.EqualFold(address.Scheme, c.base.Scheme) ||
		!strings.EqualFold(address.Host, c.base.Host) || !strings.HasPrefix(address.Path, c.base.Path) || invalidPath(address) {
		return nil
	}
	address.Fragment, address.RawFragment = "", ""
	return address
}

func (c *Client) item(row rawItem) Item {
	item := Item{Title: row.title, Size: number(row.size), Seeders: number(row.seeders), Completed: number(row.completed), InfoHash: hash(row.hash), IMDbID: row.imdb}
	if tmdb := number(row.tmdb); tmdb != nil {
		item.TMDBID = *tmdb
	}
	if category := number(row.category); category != nil {
		item.Category = *category
	}
	if details := c.resolve(c.base, row.details); details != nil && detailsPath.MatchString(strings.TrimPrefix(details.Path, c.base.Path)) {
		details.RawQuery, details.ForceQuery = "", false
		value := details.String()
		item.DetailsURL = &value
		if item.InfoHash == "" {
			_, detailID, _ := strings.Cut(strings.TrimPrefix(details.Path, c.base.Path), "/")
			candidate := strings.TrimSuffix(detailID, "/")
			if len(candidate) == 40 {
				item.InfoHash = hash(candidate)
			}
		}
	}
	if download := c.resolve(c.base, row.download); download != nil {
		item.DownloadURL = download.String()
	}
	return item
}

func number(raw string) *int64 {
	if value, err := strconv.ParseInt(raw, 10, 64); err == nil && value <= maxSafeNumber && decimal.MatchString(raw) {
		return &value
	}
	return nil
}

func hash(value string) string {
	switch len(value) {
	case 40, 64:
		if _, err := hex.DecodeString(value); err == nil {
			return strings.ToLower(value)
		}
	case 32:
		if decoded, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(value)); err == nil && len(decoded) == 20 {
			return hex.EncodeToString(decoded)
		}
	}
	return ""
}

// MediaInfo reads the single report exposed by the native C411 API for a torrent.
func (c *Client) MediaInfo(ctx context.Context, infoHash string) (string, error) {
	if infoHash = hash(infoHash); len(infoHash) != 40 {
		return "", errors.New("The C411 release has no usable torrent hash.")
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	address := c.base.JoinPath("api/torrents", infoHash, "mediainfo")
	res, err := c.get(ctx, address, "application/json", "Bearer "+c.token)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusNotFound, http.StatusNoContent:
		return "", nil
	case http.StatusOK:
		body, err := responseBytes(res, maxMediaInfoBytes)
		if err != nil {
			return "", err
		}
		var report struct {
			Content string `json:"content"`
		}
		if err := json.Unmarshal(body, &report); err != nil {
			return "", errors.New("C411 returned an invalid MediaInfo report.")
		}
		return strings.TrimSpace(report.Content), nil
	default:
		return "", statusError{res.StatusCode, fmt.Sprintf("C411 MediaInfo returned HTTP %d.", res.StatusCode)}
	}
}

func (c *Client) Download(ctx context.Context, downloadURL string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	address := c.resolve(c.base, downloadURL)
	if address == nil {
		return nil, errors.New("The torrent download is outside the configured tracker.")
	}
	for range 4 {
		res, err := c.get(ctx, address, "application/x-bittorrent", "")
		if err != nil {
			return nil, err
		}
		switch res.StatusCode {
		case 301, 302, 303, 307, 308:
			res.Body.Close()
			address = c.resolve(address, res.Header.Get("Location"))
			if address == nil {
				return nil, errors.New("The torrent download redirected outside the configured tracker.")
			}
		default:
			if res.StatusCode < http.StatusOK || res.StatusCode >= http.StatusMultipleChoices {
				res.Body.Close()
				return nil, statusError{res.StatusCode, fmt.Sprintf("The torrent download returned HTTP %d.", res.StatusCode)}
			}
			result, err := responseBytes(res, maxDownloadBytes)
			res.Body.Close()
			if err != nil {
				return nil, err
			}
			if len(result) < 2 || result[0] != 'd' || result[len(result)-1] != 'e' {
				return nil, errors.New("The tracker returned an invalid torrent file.")
			}
			return result, nil
		}
	}
	return nil, errors.New("The torrent download redirected too many times.")
}

func (c *Client) get(ctx context.Context, address *url.URL, accept, authorization string) (*http.Response, error) {
	if err := c.takeSlot(ctx); err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address.String(), nil)
	if err != nil {
		return nil, errors.New("The tracker request could not be created.")
	}
	request.Header.Set("Accept", accept)
	if authorization != "" {
		request.Header.Set("Authorization", authorization)
	}
	response, err := c.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("The tracker could not be reached.")
	}
	if response.StatusCode == http.StatusTooManyRequests {
		response.Body.Close()
		now := c.now()
		c.mu.Lock()
		if retryAt := now.Add(retryDelay(response.Header.Get("Retry-After"), now)); retryAt.After(c.retryAt) {
			c.retryAt = retryAt
		}
		delay := c.retryAt.Sub(now)
		c.mu.Unlock()
		return nil, rateLimit(delay)
	}
	return response, nil
}

func (c *Client) takeSlot(ctx context.Context) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		c.mu.Lock()
		now := c.now()
		if delay := c.retryAt.Sub(now); delay > 0 {
			c.mu.Unlock()
			return rateLimit(delay)
		}
		wait := c.next.Sub(now)
		if wait <= 0 {
			c.next = now.Add(requestDelay)
			c.mu.Unlock()
			return nil
		}
		c.mu.Unlock()
		if err := c.wait(ctx, wait); err != nil {
			return err
		}
	}
}

func waitForTime(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func rateLimit(delay time.Duration) error {
	seconds := max(1, (delay+time.Second-1)/time.Second)
	return statusError{http.StatusTooManyRequests, fmt.Sprintf("Tracker rate limit reached. Try again in %d seconds.", seconds)}
}

func retryDelay(value string, now time.Time) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil {
		return time.Duration(min(seconds, 86400)) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		return min(24*time.Hour, max(date.Sub(now), 0))
	}
	return time.Minute
}

func responseBytes(response *http.Response, limit int64) ([]byte, error) {
	if response.ContentLength > limit {
		return nil, errors.New("C411 response exceeds its size limit.")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("C411 response exceeds its size limit or could not be read.")
	}
	return data, nil
}
