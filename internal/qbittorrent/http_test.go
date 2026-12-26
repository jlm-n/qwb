package qbittorrent

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestHandlerProxiesOnlyExpectedRequestAndResponseParts(t *testing.T) {
	const torrentBytes = "d4:infod4:name7:Fixtureee"
	const upload = "--qwb-test\r\nContent-Disposition: form-data; name=\"urls\"\r\n\r\nmagnet:fixture\r\n--qwb-test--\r\n"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-api-token" {
			t.Error("missing server-side qBittorrent token")
		}
		for _, key := range []string{"Cookie", "Origin", "Referer", "X-Forwarded-Host", "X-QWB-CSRF", "Accept"} {
			if r.Header.Get(key) != "" {
				t.Errorf("unexpected browser header forwarded: %s", key)
			}
		}
		w.Header().Set("Set-Cookie", "upstream=session; HttpOnly")
		w.Header().Set("X-Upstream-Details", "internal")
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Date", "Wed, 23 Dec 2026 10:11:12 GMT")
		switch r.URL.Path {
		case "/wrapped/qbit/api/v2/torrents/files":
			if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/x-www-form-urlencoded;charset=UTF-8" ||
				r.URL.Query().Get("index") != "3" {
				t.Errorf("unexpected torrent files request: %s %s", r.Method, r.URL)
			}
			body, err := io.ReadAll(r.Body)
			if err != nil || string(body) != "hash=fixture&index=3" {
				t.Errorf("unexpected torrent files request body: %s, %v", body, err)
			}
			_, _ = io.WriteString(w, `[{"index":3,"name":"fixture.mkv","size":9007199254740993}]`)
		case "/wrapped/qbit/api/v2/torrents/add":
			if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "multipart/form-data; boundary=qwb-test" {
				t.Error("multipart form media type or boundary was lost")
			}
			body, err := io.ReadAll(r.Body)
			if err != nil || string(body) != upload {
				t.Error("multipart form body was changed")
			}
			_, _ = io.WriteString(w, "Ok.")
		case "/wrapped/qbit/api/v2/torrents/export":
			if r.Method != http.MethodGet || r.URL.Query().Get("hash") != "fixture" {
				t.Error("torrent export did not forward GET and the hash")
			}
			w.Header().Set("Content-Disposition", `attachment; filename="Fixture.torrent"`)
			_, _ = io.WriteString(w, torrentBytes)
		default:
			t.Errorf("unexpected upstream route: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	handler := newFixtureSyncer(t, upstream.URL+"/wrapped/qbit/").client.Handler(context.Background(), time.Hour)
	cases := []struct {
		method, route, body, contentType string
		wantBody, wantType               string
	}{
		{
			method: http.MethodPost, route: "/api/v2/torrents/files?index=3", body: "hash=fixture&index=3",
			contentType: "application/x-www-form-urlencoded;charset=UTF-8",
			wantBody:    `[{"index":3,"name":"fixture.mkv","size":9007199254740993}]`, wantType: "application/json",
		},
		{
			method: http.MethodPost, route: addTorrentPath, body: upload,
			contentType: "multipart/form-data; boundary=qwb-test", wantBody: "Ok.", wantType: "text/plain; charset=utf-8",
		},
		{
			method: http.MethodGet, route: exportTorrentPath + "?hash=fixture", wantBody: torrentBytes, wantType: "application/x-bittorrent",
		},
	}
	for _, test := range cases {
		t.Run(test.route, func(t *testing.T) {
			request := httptest.NewRequest(test.method, test.route, strings.NewReader(test.body))
			request.Header.Set("Content-Type", test.contentType)
			for _, key := range []string{"Authorization", "Cookie", "Origin", "Referer", "X-Forwarded-Host", "X-QWB-CSRF", "Accept"} {
				request.Header.Set(key, "browser-only")
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK || response.Body.String() != test.wantBody || response.Header().Get("Content-Type") != test.wantType {
				t.Fatalf("unexpected proxy response: %d %v %s", response.Code, response.Header(), response.Body)
			}
			if headers := response.Header(); headers.Get("Set-Cookie") != "" || headers.Get("X-Upstream-Details") != "" ||
				headers.Get("Cache-Control") != "no-store" || headers.Get("X-Content-Type-Options") != "nosniff" ||
				headers.Get("Date") != "Wed, 23 Dec 2026 10:11:12 GMT" {
				t.Fatalf("unexpected proxy response headers: %v", headers)
			}
			if test.method == http.MethodGet && response.Header().Get("Content-Disposition") != `attachment; filename=Fixture.torrent` {
				t.Fatalf("export did not keep its attachment name: %v", response.Header())
			}
		})
	}
}

func TestHandlerRejectsUnsupportedRoutesAndBodiesBeforeProxying(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("unsupported request reached the upstream")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer upstream.Close()
	handler := newFixtureSyncer(t, upstream.URL).client.Handler(context.Background(), time.Second)
	cases := []struct {
		method, path, body string
		want               int
	}{
		{method: http.MethodPost, path: "/api/v2/auth/login", want: http.StatusNotFound},
		{method: http.MethodGet, path: "/api/v2/app/shutdown", want: http.StatusNotFound},
		{method: http.MethodGet, path: "/api/v2/torrents/delete", want: http.StatusMethodNotAllowed},
		{method: http.MethodPost, path: "/api/v2/%74orrents/delete", want: http.StatusNotFound},
		{method: http.MethodPost, path: "/api/v2//torrents/delete", want: http.StatusNotFound},
		{method: http.MethodPost, path: "/api/v2/torrents/delete?param=%ZZ", want: http.StatusBadRequest},
		{method: http.MethodPost, path: "/api/v2/torrents/delete", body: `{"hashes":"fixture"}`, want: http.StatusUnsupportedMediaType},
	}
	for _, test := range cases {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(test.method, test.path, strings.NewReader(test.body))
		request.Header.Set("Content-Type", "application/json")
		handler.ServeHTTP(response, request)
		if response.Code != test.want {
			t.Errorf("%s %s = HTTP %d; want %d", test.method, test.path, response.Code, test.want)
		}
	}
	for _, contentLength := range []int64{-1, maxFormBytes + 1} {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/v2/torrents/delete", strings.NewReader(strings.Repeat("x", maxFormBytes+1)))
		request.ContentLength = contentLength
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusRequestEntityTooLarge {
			t.Errorf("large request with content length %d = HTTP %d", contentLength, response.Code)
		}
	}
	if !IsWrite(http.MethodPost, "/api/v2/torrents/delete") || !IsWrite(http.MethodPost, "/api/v2/app/setPreferences") ||
		IsWrite(http.MethodGet, "/api/v2/torrents/delete") || IsWrite(http.MethodPost, "/api/v2/torrents/files") ||
		IsWrite(http.MethodPost, "/api/v2/sync/torrentPeers") || IsWrite(http.MethodGet, exportTorrentPath) {
		t.Error("write classification does not match the browser policy")
	}
}

func TestHandlerSanitizesUpstreamErrorsAndNeverFollowsRedirects(t *testing.T) {
	var redirects atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirects.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer destination.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Set-Cookie", "fixture=private-value")
		switch r.URL.Query().Get("test") {
		case "redirect":
			http.Redirect(w, r, destination.URL+"/fixture-sensitive-path", http.StatusTemporaryRedirect)
		case "invalid-login":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, "private upstream credential information")
		case "conflict":
			w.WriteHeader(http.StatusConflict)
			_, _ = io.WriteString(w, "private upstream path")
		case "large":
			w.Header().Set("Content-Length", strconv.Itoa(maxProxyResponseSize+1))
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer upstream.Close()
	handler := newFixtureSyncer(t, upstream.URL).client.Handler(context.Background(), time.Hour)
	for queryCase, status := range map[string]int{
		"redirect": http.StatusBadGateway, "invalid-login": http.StatusBadGateway,
		"conflict": http.StatusConflict, "large": http.StatusBadGateway,
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v2/torrents/renameFile?test="+queryCase, nil))
		if response.Code != status || strings.Contains(response.Body.String(), "private") || strings.Contains(response.Body.String(), destination.URL) ||
			response.Header().Get("Location") != "" || response.Header().Get("Set-Cookie") != "" {
			t.Errorf("unsanitized error or incorrect status for %s: %d %v %s", queryCase, response.Code, response.Header(), response.Body)
		}
	}
	if redirects.Load() != 0 {
		t.Fatal("the proxy followed an upstream redirect")
	}
}
