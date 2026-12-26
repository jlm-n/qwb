package animez

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(status int, content string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(content)), Header: make(http.Header)}
}

func testClient(t *testing.T, run transportFunc) *Client {
	t.Helper()
	client, err := New(Options{Username: "fixture-user", Password: "fixture-password ", PID: strings.Repeat("9", 32), BaseURL: "http://animez.test/api/v1/jackett/", HTTPClient: &http.Client{Transport: run}})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestAnimeZAuthenticatesPaginatesAndDownloadsOnConfiguredOrigin(t *testing.T) {
	var logins atomic.Int32
	var searches atomic.Int32
	var downloads atomic.Int32
	client := testClient(t, func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "animez.test" {
			t.Errorf("unexpected AnimeZ origin %s", r.URL.Host)
		}
		switch r.URL.Path {
		case "/api/v1/jackett/auth":
			var input credentials
			if r.Method != http.MethodPost || r.Header.Get("Authorization") != "" || json.NewDecoder(r.Body).Decode(&input) != nil || input.Username != "fixture-user" || input.Password != "fixture-password " || input.PID != strings.Repeat("9", 32) {
				t.Error("invalid AnimeZ credentials request")
			}
			if logins.Add(1) == 1 {
				return response(http.StatusOK, `{"token":"expired-token","expiry":86400}`), nil
			}
			return response(http.StatusOK, `{"token":"fresh-token","expiry":86400}`), nil
		case "/api/v1/jackett/torrents":
			searches.Add(1)
			params := r.URL.Query()
			if params.Get("q") != "fixture movie" || params.Get("type") != "anime" || params.Get("limit") != "50" || params.Get("sort") != "completed" || params.Get("order") != "desc" || !reflect.DeepEqual(params["format[]"], []string{"MOVIE"}) || params.Has("tmdbid") {
				t.Error("unexpected AnimeZ query parameters")
			}
			if r.Header.Get("Authorization") == "Bearer expired-token" {
				return response(http.StatusUnauthorized, `{}`), nil
			}
			if r.Header.Get("Authorization") != "Bearer fresh-token" {
				t.Error("AnimeZ search did not use the refreshed bearer")
			}
			if params.Get("page") == "1" {
				return response(http.StatusOK, `{"data":[{"id":"42","file_name":"Fixture.Movie.2020.1080p-GROUP","anime":{"title":"Fixture Movie"},"file_size":"131072","seed":10,"completed":20,"format":"MOVIE","download_url":"https://outside.invalid/secret"},{"id":99,"file_name":"TV","format":"TV"},{"id":100,"file_name":"Manga","type":"manga"}],"current_page":1,"last_page":2,"next_page_url":"https://outside.invalid/fake"}`), nil
			}
			if params.Get("page") != "2" {
				t.Errorf("unexpected AnimeZ page: %s", params.Get("page"))
			}
			return response(http.StatusOK, `{"data":[{"id":43,"release_title":"Fixture Alternate","format":"MOVIE"}],"current_page":2,"last_page":2}`), nil
		case "/api/v1/jackett/download/42":
			downloads.Add(1)
			if r.Header.Get("Authorization") != "Bearer fresh-token" || !strings.Contains(r.Header.Get("Accept"), "application/x-bittorrent") || r.URL.RawQuery != "" {
				t.Error("invalid authenticated torrent request")
			}
			return response(http.StatusOK, "d4:infodee"), nil
		default:
			t.Errorf("unexpected AnimeZ endpoint %s", r.URL.Path)
			return response(http.StatusNotFound, `{}`), nil
		}
	})
	ctx := context.Background()
	page, err := client.Search(ctx, "fixture movie", "movie", 1)
	if err != nil || len(page.Items) != 1 || page.NextPage != 2 || page.Items[0].ID != 42 || page.Items[0].Size == nil || *page.Items[0].Size != 131072 {
		t.Fatalf("unexpected first AnimeZ page: %+v, %v", page, err)
	}
	if client.DetailsURL(page.Items[0].ID) != "http://animez.test/torrents/42" {
		t.Fatal("details were not generated from the configured origin")
	}
	page, err = client.Search(ctx, "fixture movie", "movie", page.NextPage)
	if err != nil || len(page.Items) != 1 || page.NextPage != 0 || page.Items[0].Name != "Fixture Alternate" {
		t.Fatalf("unexpected second AnimeZ page: %+v, %v", page, err)
	}
	if data, err := client.Download(ctx, client.DownloadURL(42)); err != nil || string(data) != "d4:infodee" {
		t.Fatalf("AnimeZ torrent download failed: %v", err)
	}
	for _, value := range []string{"https://outside.invalid/api/v1/jackett/download/42", client.DownloadURL(42) + "?private=1", client.DownloadURL(42) + "#private"} {
		if _, err := client.Download(ctx, value); err == nil {
			t.Error("accepted an untrusted AnimeZ download URL")
		}
	}
	if logins.Load() != 2 || searches.Load() != 3 || downloads.Load() != 1 {
		t.Fatal("unexpected AnimeZ request counts after token renewal, paging and download")
	}
}

func TestAnimeZRetriesAfterRateLimitAndSanitizesLoginErrors(t *testing.T) {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	client := testClient(t, func(r *http.Request) (*http.Response, error) {
		switch calls.Add(1) {
		case 1:
			return response(http.StatusOK, `{"token":"fixture-token"}`), nil
		case 2:
			res := response(http.StatusTooManyRequests, `ignored provider error`)
			res.Header.Set("Retry-After", "20")
			return res, nil
		case 3:
			if r.Header.Get("Authorization") != "Bearer fixture-token" {
				t.Error("rate limit cleared the current token")
			}
			return response(http.StatusOK, `{"data":[],"current_page":1,"last_page":1}`), nil
		default:
			return response(http.StatusUnprocessableEntity, `private fixture-password`), nil
		}
	})
	client.now = func() time.Time { return clock }
	ctx := context.Background()
	_, err := client.Search(ctx, "fixture", "", 1)
	if err == nil || !strings.Contains(err.Error(), "20 seconds") {
		t.Fatalf("unexpected rate limit: %v", err)
	}
	clock = clock.Add(10 * time.Second)
	_, err = client.Search(ctx, "fixture", "", 1)
	if err == nil || !strings.Contains(err.Error(), "10 seconds") || calls.Load() != 2 {
		t.Fatalf("rate limiting did not suppress the request: %v", err)
	}
	clock = clock.Add(10 * time.Second)
	if _, err := client.Search(ctx, "fixture", "", 1); err != nil || calls.Load() != 3 {
		t.Fatalf("request did not resume after rate limiting: %v", err)
	}
	clock = clock.Add(tokenTTL)
	_, err = client.Search(ctx, "fixture", "", 1)
	if err == nil || !strings.Contains(err.Error(), "rejected authentication") || strings.Contains(err.Error(), "fixture-password") {
		t.Fatalf("unexpected login error: %v", err)
	}
}
