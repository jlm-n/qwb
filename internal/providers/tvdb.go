package providers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	tvdbBase         = "https://api4.thetvdb.com/v4/"
	requestTimeout   = 15 * time.Second
	operationTimeout = 30 * time.Second
	maxResponseBytes = 16 << 20
	maxProviderID    = 1<<53 - 1
)

type tvdb struct {
	base   *url.URL
	client *http.Client
	key    string
	pin    string
	now    func() time.Time

	mu               sync.Mutex
	active           *tvdbSession
	blockedUntil     time.Time
	languageList     []Language
	languageListTill time.Time
}

type tvdbSession struct {
	done  chan struct{}
	token string
	err   error
}

type tvdbError struct{ status int }

func (e tvdbError) Error() string   { return fmt.Sprintf("TVDB request failed (HTTP %d)", e.status) }
func (e tvdbError) HTTPStatus() int { return e.status }

func newTVDB(key, pin, baseURL string, supplied *http.Client, now func() time.Time) (*tvdb, error) {
	if baseURL == "" {
		baseURL = tvdbBase
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Hostname() == "" || (base.Scheme != "http" && base.Scheme != "https") ||
		base.User != nil || base.RawQuery != "" || base.ForceQuery || base.Fragment != "" {
		return nil, errors.New("TVDB base URL must be an HTTP or HTTPS API URL")
	}
	client := http.Client{Transport: &http.Transport{
		ForceAttemptHTTP2: true, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: requestTimeout,
	}}
	if supplied != nil {
		client = *supplied
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &tvdb{base: base, client: &client, key: key, pin: pin, now: now}, nil
}

func (t *tvdb) request(ctx context.Context, method, path string, params url.Values, body io.Reader, token string) (record, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.mu.Lock()
	blocked := t.now().Before(t.blockedUntil)
	t.mu.Unlock()
	if blocked {
		return nil, tvdbError{http.StatusTooManyRequests}
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	endpoint := t.base.JoinPath(path)
	endpoint.RawQuery = params.Encode()
	r, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return nil, errors.New("could not create TVDB request")
	}
	r.Header.Set("Accept", "application/json")
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := t.client.Do(r)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("could not reach TVDB")
	}
	defer res.Body.Close()
	if res.StatusCode < http.StatusOK || res.StatusCode >= http.StatusMultipleChoices {
		if res.StatusCode == http.StatusTooManyRequests {
			now := t.now()
			until := now.Add(retryAfter(res.Header.Get("Retry-After"), now))
			t.mu.Lock()
			if until.After(t.blockedUntil) {
				t.blockedUntil = until
			}
			t.mu.Unlock()
		}
		return nil, tvdbError{res.StatusCode}
	}
	if res.ContentLength > maxResponseBytes {
		return nil, errors.New("TVDB response exceeds its size limit")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	var result record
	if err != nil || len(data) > maxResponseBytes || json.Unmarshal(data, &result) != nil || result == nil {
		return nil, errors.New("TVDB returned an invalid response")
	}
	return result, nil
}

func retryAfter(value string, now time.Time) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return time.Duration(seconds) * time.Second
	}
	if until, err := http.ParseTime(value); err == nil {
		return max(until.Sub(now), 0)
	}
	return time.Minute
}

func (t *tvdb) login(ctx context.Context, current *tvdbSession) {
	body, _ := json.Marshal(struct {
		Key string `json:"apikey"`
		PIN string `json:"pin,omitempty"`
	}{t.key, t.pin})
	result, err := t.request(ctx, http.MethodPost, "login", nil, strings.NewReader(string(body)), "")
	if err == nil {
		current.token = object(result["data"]).text("token")
		if current.token == "" || len(current.token) > 16384 || strings.ContainsFunc(current.token, unicode.IsSpace) {
			err = errors.New("TVDB did not return a valid API token")
		}
	}
	t.mu.Lock()
	current.err = err
	if err != nil && t.active == current {
		t.active = nil
	}
	close(current.done)
	t.mu.Unlock()
}

func (t *tvdb) session(ctx context.Context, rejected *tvdbSession) (*tvdbSession, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.mu.Lock()
	if t.active == nil || t.active == rejected {
		t.active = &tvdbSession{done: make(chan struct{})}
		go t.login(context.WithoutCancel(ctx), t.active)
	}
	current := t.active
	t.mu.Unlock()
	select {
	case <-current.done:
		return current, current.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (t *tvdb) get(ctx context.Context, path string, params url.Values) (record, error) {
	session, err := t.session(ctx, nil)
	if err != nil {
		return nil, err
	}
	result, err := t.request(ctx, http.MethodGet, path, params, nil, session.token)
	if !hasStatus(err, http.StatusUnauthorized) {
		return result, err
	}
	session, err = t.session(ctx, session)
	if err != nil {
		return nil, err
	}
	return t.request(ctx, http.MethodGet, path, params, nil, session.token)
}

func (t *tvdb) getOptional(ctx context.Context, path string) (record, error) {
	result, err := t.get(ctx, path, nil)
	if hasStatus(err, http.StatusNotFound) {
		return nil, nil
	}
	return result, err
}

func hasStatus(err error, status int) bool {
	var provider interface{ HTTPStatus() int }
	return errors.As(err, &provider) && provider.HTTPStatus() == status
}

func validProviderID(id int64) bool { return id > 0 && id <= maxProviderID }
