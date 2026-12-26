// Package animez accesses AnimeZ's authenticated JSON search and download API.
package animez

import (
	"context"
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
	"unicode/utf16"
)

const (
	defaultAPI = "https://animez.to/api/v1/jackett/"
	timeout    = 12 * time.Second
	tokenTTL   = 24 * time.Hour
	maxJSON    = 4 << 20
	maxTorrent = 8 << 20
	maxID      = 1<<53 - 1
)

var digits = regexp.MustCompile(`^[0-9]+$`)
var bearer = regexp.MustCompile(`^[!-~]+$`)

type Options struct {
	Username   string
	Password   string
	PID        string
	BaseURL    string
	HTTPClient *http.Client
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
	PID      string `json:"pid"`
}

type session struct {
	done    chan struct{}
	token   string
	expires time.Time
	err     error
}

type quota struct {
	maximum int
	starts  []time.Time
	retryAt time.Time
}

type Client struct {
	api         *url.URL
	client      *http.Client
	credentials credentials
	now         func() time.Time
	mu          sync.Mutex
	session     *session
	auth        quota
	search      quota
	download    quota
}

type Item struct {
	ID                           int64
	Name, ReleaseTitle           string
	AnimeTitles                  []string
	Size, Seeders, Completed     *int64
	InfoHash, Format, Collection string
	EpisodeStart, EpisodeEnd     *int64
}

type Page struct {
	Items    []Item
	NextPage int
}

type statusError struct {
	status int
	text   string
}

func (e statusError) Error() string   { return e.text }
func (e statusError) HTTPStatus() int { return e.status }

func New(options Options) (*Client, error) {
	username, pid := strings.TrimSpace(options.Username), strings.TrimSpace(options.PID)
	if username == "" || options.Password == "" || len(utf16.Encode([]rune(pid))) != 32 {
		return nil, errors.New("AnimeZ requires QWB_ANIMEZ_USERNAME, QWB_ANIMEZ_PASSWORD, and a 32-character QWB_ANIMEZ_PID.")
	}
	base := options.BaseURL
	if base == "" {
		base = defaultAPI
	}
	api, err := url.Parse(base)
	if err != nil || api.Hostname() == "" || api.User != nil || api.RawQuery != "" || api.ForceQuery || api.Fragment != "" ||
		api.Opaque != "" || api.RawPath != "" || strings.ContainsRune(api.Path, '\\') ||
		(api.Scheme != "https" && !(api.Scheme == "http" && options.HTTPClient != nil)) {
		return nil, errors.New("invalid AnimeZ API URL")
	}
	client := http.Client{Transport: &http.Transport{
		ForceAttemptHTTP2: true, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: timeout,
	}}
	if options.HTTPClient != nil {
		client = *options.HTTPClient
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{
		api: api, client: &client, credentials: credentials{username, options.Password, pid}, now: time.Now,
		auth: quota{maximum: 3}, search: quota{maximum: 10}, download: quota{maximum: 10},
	}, nil
}

func (c *Client) Search(ctx context.Context, name, kind string, page int) (Page, error) {
	if strings.TrimSpace(name) == "" || page < 1 || int64(page) > maxID {
		return Page{}, errors.New("invalid AnimeZ search query or page")
	}
	values := url.Values{"q": {name}, "type": {"anime"}, "limit": {"50"}, "page": {strconv.Itoa(page)}, "sort": {"completed"}, "order": {"desc"}}
	switch kind {
	case "movie":
		values["format[]"] = []string{"MOVIE"}
	case "tv":
		values["format[]"] = []string{"TV", "TV_SHORT", "SPECIAL", "OVA", "ONA"}
	case "":
	default:
		return Page{}, errors.New("invalid AnimeZ media kind")
	}
	address := c.api.JoinPath("torrents")
	address.RawQuery = values.Encode()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	response, err := c.authorized(ctx, address, &c.search, "application/json")
	if err != nil {
		return Page{}, err
	}
	var result map[string]json.RawMessage
	if err := readJSON(response, &result); err != nil {
		return Page{}, err
	}
	var rows []json.RawMessage
	if json.Unmarshal(result["data"], &rows) != nil || rows == nil {
		return Page{}, errors.New("AnimeZ returned an invalid result list.")
	}
	pageResult := Page{Items: make([]Item, 0, len(rows))}
	for _, row := range rows {
		if candidate, ok := item(row, kind == "movie"); ok {
			pageResult.Items = append(pageResult.Items, candidate)
		}
	}
	current, last := number(result["current_page"]), number(result["last_page"])
	if current != nil && last != nil && *current == int64(page) && *current < *last && len(rows) > 0 {
		pageResult.NextPage = page + 1
	}
	return pageResult, nil
}

func (c *Client) DetailsURL(id int64) string {
	origin := &url.URL{Scheme: c.api.Scheme, Host: c.api.Host}
	return origin.JoinPath("torrents", strconv.FormatInt(id, 10)).String()
}

func (c *Client) DownloadURL(id int64) string {
	return c.api.JoinPath("download", strconv.FormatInt(id, 10)).String()
}

func (c *Client) Download(ctx context.Context, downloadURL string) ([]byte, error) {
	address, err := url.Parse(downloadURL)
	if err != nil || address.Opaque != "" || address.User != nil || address.RawQuery != "" || address.ForceQuery || address.Fragment != "" {
		return nil, errors.New("The AnimeZ torrent download path is invalid.")
	}
	base := c.api.JoinPath("download").String() + "/"
	id, err := strconv.ParseInt(strings.TrimPrefix(address.String(), base), 10, 64)
	if err != nil || id < 1 || id > maxID || address.String() != c.DownloadURL(id) {
		return nil, errors.New("The AnimeZ torrent download path is invalid.")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	response, err := c.authorized(ctx, address, &c.download, "application/x-bittorrent, application/json")
	if err != nil {
		return nil, err
	}
	data, err := responseBytes(response, maxTorrent)
	if err != nil {
		return nil, errors.New("The AnimeZ torrent exceeds its download size limit or could not be read.")
	}
	if len(data) < 2 || data[0] != 'd' || data[len(data)-1] != 'e' {
		return nil, errors.New("The tracker returned an invalid torrent file.")
	}
	return data, nil
}

func (c *Client) authorized(ctx context.Context, address *url.URL, quota *quota, accept string) (*http.Response, error) {
	previous, err := c.token(ctx, nil)
	if err != nil {
		return nil, err
	}
	response, err := c.request(ctx, http.MethodGet, address, nil, previous.token, quota, accept)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusUnauthorized {
		response.Body.Close()
		latest, err := c.token(ctx, previous)
		if err != nil {
			return nil, err
		}
		response, err = c.request(ctx, http.MethodGet, address, nil, latest.token, quota, accept)
		if err != nil {
			return nil, err
		}
	}
	return requireSuccess(response, false)
}

func (c *Client) token(ctx context.Context, rejected *session) (*session, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	c.mu.Lock()
	current := c.session
	if current == nil || current == rejected || (!current.expires.IsZero() && !c.now().Before(current.expires)) {
		current = &session{done: make(chan struct{})}
		c.session = current
		go c.login(context.WithoutCancel(ctx), current)
	}
	c.mu.Unlock()
	select {
	case <-current.done:
		return current, current.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *Client) login(ctx context.Context, current *session) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	data, _ := json.Marshal(c.credentials)
	response, err := c.request(ctx, http.MethodPost, c.api.JoinPath("auth"), strings.NewReader(string(data)), "", &c.auth, "application/json")
	if err == nil {
		response, err = requireSuccess(response, true)
	}
	var result map[string]json.RawMessage
	if err == nil {
		err = readJSON(response, &result)
	}
	token, expires := text(result["token"]), tokenTTL
	if duration := number(result["expiry"]); duration != nil {
		expires = time.Duration(min(*duration, int64(tokenTTL/time.Second))) * time.Second
	}
	if err == nil && (len(token) > 4096 || !bearer.MatchString(token) || expires == 0) {
		err = errors.New("AnimeZ returned an invalid authentication token.")
	}
	c.mu.Lock()
	current.err = err
	if err == nil {
		current.token, current.expires = token, c.now().Add(expires)
	} else if c.session == current {
		c.session = nil
	}
	close(current.done)
	c.mu.Unlock()
}

func (c *Client) request(ctx context.Context, method string, address *url.URL, body io.Reader, token string, quota *quota, accept string) (*http.Response, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := c.reserve(quota); err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, method, address.String(), body)
	if err != nil {
		return nil, errors.New("The AnimeZ request could not be created.")
	}
	request.Header.Set("Accept", accept)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := c.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("AnimeZ could not be reached.")
	}
	if response.StatusCode == http.StatusTooManyRequests {
		response.Body.Close()
		c.mu.Lock()
		now := c.now()
		if until := now.Add(retryAfter(response.Header.Get("Retry-After"), now)); until.After(quota.retryAt) {
			quota.retryAt = until
		}
		delay := quota.retryAt.Sub(now)
		c.mu.Unlock()
		return nil, rateLimit(delay)
	}
	return response, nil
}

func (c *Client) reserve(quota *quota) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	for len(quota.starts) > 0 && !quota.starts[0].After(now.Add(-time.Minute)) {
		quota.starts = quota.starts[1:]
	}
	retry := quota.retryAt
	if len(quota.starts) >= quota.maximum {
		if until := quota.starts[0].Add(time.Minute); until.After(retry) {
			retry = until
		}
	}
	if now.Before(retry) {
		return rateLimit(retry.Sub(now))
	}
	quota.starts = append(quota.starts, now)
	return nil
}

func retryAfter(value string, now time.Time) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil {
		return time.Duration(min(seconds, 86400)) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		return max(0, min(24*time.Hour, date.Sub(now)))
	}
	return time.Minute
}

func rateLimit(delay time.Duration) error {
	seconds := max(1, (delay+time.Second-1)/time.Second)
	return statusError{http.StatusTooManyRequests, fmt.Sprintf("AnimeZ API rate limit reached. Try again in %d seconds.", seconds)}
}

func requireSuccess(response *http.Response, authentication bool) (*http.Response, error) {
	status := response.StatusCode
	if status >= http.StatusOK && status < http.StatusMultipleChoices {
		return response, nil
	}
	response.Body.Close()
	if authentication && (status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusUnprocessableEntity) {
		return nil, statusError{status, "AnimeZ rejected authentication. Check the username, password and PID."}
	}
	return nil, statusError{status, fmt.Sprintf("AnimeZ returned HTTP %d.", status)}
}

func responseBytes(response *http.Response, limit int64) ([]byte, error) {
	defer response.Body.Close()
	if response.ContentLength > limit {
		return nil, errors.New("response exceeds its size limit")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("response exceeds its size limit or could not be read")
	}
	return data, nil
}

func readJSON(response *http.Response, target *map[string]json.RawMessage) error {
	body, err := responseBytes(response, maxJSON)
	if err != nil || json.Unmarshal(body, target) != nil || *target == nil {
		return errors.New("AnimeZ returned an invalid response.")
	}
	return nil
}
