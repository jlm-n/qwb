package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"
	"testing/fstest"

	"github.com/jlm-n/qwb/internal/auth"
)

func TestHandler(t *testing.T) {
	frontend := fstest.MapFS{
		"index.html":    {Data: []byte("<title>QWB</title>")},
		"assets/app.js": {Data: []byte("console.log('QWB')")},
	}
	handler, err := Handler(frontend, Options{})
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		path   string
		status int
		body   string
	}{
		{"/", http.StatusOK, "<title>QWB</title>"},
		{"/assets/app.js", http.StatusOK, "console.log('QWB')"},
		{"/healthz", http.StatusOK, "OK\n"},
		{"/api/v2/sync/maindata?rid=0", http.StatusNotFound, "404 page not found\n"},
		{"/mcp", http.StatusNotFound, "404 page not found\n"},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, tt.path, nil))
			if response.Code != tt.status || response.Body.String() != tt.body {
				t.Fatalf("got HTTP %d with body %q, want HTTP %d with body %q", response.Code, response.Body, tt.status, tt.body)
			}
		})
	}
}

func TestHandlerServesWebAppManifest(t *testing.T) {
	manifest := `{"name":"QWB","display":"fullscreen"}`
	handler, err := Handler(fstest.MapFS{
		"index.html":           {Data: []byte("<title>QWB</title>")},
		"manifest.webmanifest": {Data: []byte(manifest)},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		t.Run(method, func(t *testing.T) {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest(method, "/manifest.webmanifest", nil))
			if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/manifest+json" {
				t.Fatalf("got HTTP %d with content type %q", response.Code, response.Header().Get("Content-Type"))
			}
			want := ""
			if method == http.MethodGet {
				want = manifest
			}
			if response.Body.String() != want {
				t.Errorf("got body %q, want %q", response.Body, want)
			}
		})
	}
}

func TestHandlerRequiresFrontendBuild(t *testing.T) {
	if _, err := Handler(fstest.MapFS{}, Options{}); err == nil {
		t.Fatal("expected a missing frontend index to prevent startup")
	}
}

func TestLocalDevelopmentAuth(t *testing.T) {
	origin, err := url.Parse("http://localhost:15173")
	if err != nil {
		t.Fatal(err)
	}
	private := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := SessionUser(r.Context())
		if !ok || user.Role != "admin" {
			t.Error("private handler did not receive a development administrator")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handler, err := Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, Options{
		Origin: origin, DevDisableAuth: true, Torrents: private, Library: private,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name, method, path, peer, header, value string
		want                                    int
	}{
		{"session", "GET", "/api/auth/get-session", "127.0.0.1:1234", "", "", 200},
		{"torrent read", "GET", "/api/v2/sync/maindata", "[::1]:1234", "", "", 204},
		{"local write", "POST", "/api/library/v1/refresh", "127.0.0.1:1234", "Origin", origin.String(), 204},
		{"origin required", "POST", "/api/library/v1/refresh", "127.0.0.1:1234", "", "", 403},
		{"other origin", "POST", "/api/library/v1/refresh", "127.0.0.1:1234", "Origin", "https://other.example.test", 403},
		{"remote client", "GET", "/api/auth/get-session", "192.0.2.1:1234", "", "", 403},
		{"forwarded session", "GET", "/api/auth/get-session", "127.0.0.1:1234", "Forwarded", "for=192.0.2.1", 403},
		{"forwarded API", "GET", "/api/v2/sync/maindata", "127.0.0.1:1234", "X-Forwarded-Host", "other.example.test", 403},
		{"credential route", "GET", "/api/auth/passkey/generate-register-options", "127.0.0.1:1234", "", "", 404},
		{"MCP still disabled", "POST", "/mcp", "127.0.0.1:1234", "", "", 404},
	} {
		t.Run(test.name, func(t *testing.T) {
			r := httptest.NewRequest(test.method, origin.String()+test.path, nil)
			r.RemoteAddr = test.peer
			if test.header != "" {
				r.Header.Set(test.header, test.value)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != test.want {
				t.Fatalf("got status %d, want %d", w.Code, test.want)
			}
			if test.name == "session" {
				var response struct {
					User struct {
						auth.User
						LocalDevelopment bool `json:"localDevelopment"`
					}
				}
				if err := json.NewDecoder(w.Body).Decode(&response); err != nil {
					t.Fatal(err)
				}
				if !response.User.LocalDevelopment || response.User.Role != "admin" || w.Header().Get("Set-Cookie") != "" {
					t.Fatal("expected a local development administrator without a cookie")
				}
			}
		})
	}
}

type testSessions struct{}

func (testSessions) Handler() http.Handler { return http.NotFoundHandler() }

func (testSessions) Session(r *http.Request) (auth.User, bool) {
	cookie, err := r.Cookie("test-role")
	if err != nil {
		return auth.User{}, false
	}
	return auth.User{Role: cookie.Value}, true
}

func TestAPIRequiresSessionOriginAndRole(t *testing.T) {
	origin, err := url.Parse("https://qwb.example.test")
	if err != nil {
		t.Fatal(err)
	}
	torrents := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	})
	library := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler, err := Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, Options{
		Origin: origin, Auth: testSessions{}, Torrents: torrents, Library: library, MCP: library, MCPEnabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, tt := range []struct {
		name, method, path, host, refererOrigin, role string
		status                                        int
	}{
		{"anonymous sync", "GET", "/api/v2/sync/maindata", "", "", "", 401},
		{"member sync", "GET", "/api/v2/sync/maindata", "", "", "member", 202},
		{"native torrent files", "POST", "/api/v2/torrents/files", "", origin.String(), "member", 202},
		{"member cannot delete", "POST", "/api/v2/torrents/delete", "", origin.String(), "member", 403},
		{"admin can delete", "POST", "/api/v2/torrents/delete", "", origin.String(), "admin", 202},
		{"member cannot read preferences", "GET", "/api/v2/app/preferences", "", "", "member", 403},
		{"library status", "GET", "/api/library/v1/status", "", "", "member", 204},
		{"library write without origin", "POST", "/api/library/v1/refresh", "", "", "admin", 403},
		{"library write from different origin", "POST", "/api/library/v1/refresh", "", "https://other.example.test", "admin", 403},
		{"disabled YouTube", "GET", "/api/youtube/v1/status", "", "", "member", 404},
		{"browser cannot reach MCP", "POST", "/mcp", "", origin.String(), "admin", 404},
		{"host mismatch", "GET", "/healthz", "other.example.test", "", "", 403},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, origin.String()+tt.path, nil)
			if tt.host != "" {
				r.Host = tt.host
			}
			if tt.refererOrigin != "" {
				r.Header.Set("Origin", tt.refererOrigin)
			}
			if tt.role != "" {
				r.AddCookie(&http.Cookie{Name: "test-role", Value: tt.role})
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tt.status {
				t.Fatalf("got status %d, want %d", w.Code, tt.status)
			}
		})
	}
}

func TestMediaDownloadsRequireSessionOriginAndAdminWrites(t *testing.T) {
	origin, err := url.Parse("https://qwb.example.test")
	if err != nil {
		t.Fatal(err)
	}
	handler, err := Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, Options{
		Origin: origin,
		Auth:   testSessions{},
		YouTube: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusAccepted)
		}),
		Patreon: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusAccepted)
		}),
		Downloads: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusAccepted)
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, method, path, requestOrigin, role string
		status                                  int
	}{
		{"anonymous status", "GET", "/api/youtube/v1/status", "", "", 401},
		{"member reads sources", "GET", "/api/youtube/v1/sources", "", "member", 202},
		{"member cannot verify", "POST", "/api/youtube/v1/sources/1/verify", origin.String(), "member", 403},
		{"admin requires same origin", "POST", "/api/youtube/v1/import/preview", "https://other.example.test", "admin", 403},
		{"admin verifies", "POST", "/api/youtube/v1/sources/1/verify", origin.String(), "admin", 202},
		{"anonymous queue", "GET", "/api/downloads/v1/queue", "", "", 401},
		{"member reads queue", "GET", "/api/downloads/v1/queue", "", "member", 202},
		{"member cannot pause queue", "PATCH", "/api/downloads/v1/queue", origin.String(), "member", 403},
		{"admin cancellation requires same origin", "POST", "/api/downloads/v1/jobs/1/cancel", "https://other.example.test", "admin", 403},
		{"admin pauses queue", "PATCH", "/api/downloads/v1/queue", origin.String(), "admin", 202},
		{"anonymous Patreon status", "GET", "/api/patreon/v1/status", "", "", 401},
		{"member reads Patreon posts", "GET", "/api/patreon/v1/sources/1/posts", "", "member", 202},
		{"member cannot refresh Patreon", "POST", "/api/patreon/v1/sources/1/refresh", origin.String(), "member", 403},
		{"admin Patreon download requires same origin", "POST", "/api/patreon/v1/sources/1/posts/42/download", "https://other.example.test", "admin", 403},
		{"admin can queue Patreon download", "POST", "/api/patreon/v1/sources/1/posts/42/download", origin.String(), "admin", 202},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, origin.String()+tt.path, nil)
			if tt.requestOrigin != "" {
				r.Header.Set("Origin", tt.requestOrigin)
			}
			if tt.role != "" {
				r.AddCookie(&http.Cookie{Name: "test-role", Value: tt.role})
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != tt.status {
				t.Fatalf("got status %d, want %d", w.Code, tt.status)
			}
		})
	}
}

func TestAuthRateLimitUsesOnlyTrustedForwarding(t *testing.T) {
	origin, err := url.Parse("https://qwb.example.test")
	if err != nil {
		t.Fatal(err)
	}
	handler, err := Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, Options{
		Origin: origin, Auth: testSessions{}, TrustedProxies: []netip.Prefix{netip.MustParsePrefix("192.0.2.1/32")},
	})
	if err != nil {
		t.Fatal(err)
	}
	attempt := func(peer, forwarded string) int {
		request := httptest.NewRequest(http.MethodGet, origin.String()+"/api/auth/passkey/generate-authenticate-options", nil)
		request.RemoteAddr = peer
		request.Header.Set("X-Forwarded-For", forwarded)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response.Code
	}
	for range authRequestsPerMinute {
		if got := attempt("192.0.2.1:1234", "198.51.100.1"); got != http.StatusNotFound {
			t.Fatalf("unexpected status before throttling: %d", got)
		}
	}
	if got := attempt("192.0.2.1:1234", "198.51.100.1"); got != http.StatusTooManyRequests {
		t.Fatalf("expected the first client behind the proxy to be throttled, got %d", got)
	}
	if got := attempt("192.0.2.1:1234", "198.51.100.2"); got != http.StatusNotFound {
		t.Fatalf("expected an independent quota for the second client behind the proxy, got %d", got)
	}
	for range authRequestsPerMinute {
		attempt("198.51.100.3:1234", "198.51.100.4")
	}
	if got := attempt("198.51.100.3:1234", "198.51.100.5"); got != http.StatusTooManyRequests {
		t.Fatalf("an untrusted peer changed its quota by spoofing a forwarded address, got status %d", got)
	}
}

func TestMCPRequiresLoopbackOrAllowedPrivateHTTPSClient(t *testing.T) {
	origin, err := url.Parse("https://qwb.example.test")
	if err != nil {
		t.Fatal(err)
	}
	mcp := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	})
	handler, err := Handler(fstest.MapFS{"index.html": {Data: []byte("QWB")}}, Options{
		Origin: origin, Auth: testSessions{}, MCP: mcp, MCPEnabled: true,
		TrustedProxies: []netip.Prefix{netip.MustParsePrefix("192.0.2.1/32")},
		MCPNetworks:    []netip.Prefix{netip.MustParsePrefix("192.168.10.0/24")},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, peer, forwarded, protocol string
		status                          int
	}{
		{"loopback", "127.0.0.1:4123", "", "", 202},
		{"allowed client", "192.0.2.1:4123", "192.168.10.5", "https", 202},
		{"public client", "192.0.2.1:4123", "198.51.100.5", "https", 404},
		{"unlisted network", "192.0.2.1:4123", "192.168.20.5", "https", 404},
		{"untrusted proxy", "192.0.2.2:4123", "192.168.10.5", "https", 404},
		{"insecure proxy", "192.0.2.1:4123", "192.168.10.5", "http", 404},
	} {
		t.Run(tt.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, origin.String()+"/mcp", nil)
			request.RemoteAddr = tt.peer
			request.Header.Set("X-Forwarded-For", tt.forwarded)
			request.Header.Set("X-Forwarded-Proto", tt.protocol)
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tt.status {
				t.Fatalf("got status %d, want %d", response.Code, tt.status)
			}
		})
	}
}
