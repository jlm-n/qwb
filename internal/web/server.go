package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/netip"
	"net/url"
	"strings"

	"github.com/jlm-n/qwb/internal/auth"
	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type sessionUserKey struct{}

func SessionUser(ctx context.Context) (auth.User, bool) {
	user, ok := ctx.Value(sessionUserKey{}).(auth.User)
	return user, ok
}

type SessionSource interface {
	Handler() http.Handler
	Session(*http.Request) (auth.User, bool)
}

type Options struct {
	Origin         *url.URL
	Auth           SessionSource
	DevDisableAuth bool
	Torrents       http.Handler
	Library        http.Handler
	Discover       http.Handler
	Search         http.Handler
	Monitoring     http.Handler
	MCP            http.Handler
	Worker         http.Handler
	MCPEnabled     bool
	MCPNetworks    []netip.Prefix
	TrustedProxies []netip.Prefix
}

// Handler serves QWB from one origin and authorizes private API operations.
func Handler(frontend fs.FS, options Options) (http.Handler, error) {
	index, err := fs.Stat(frontend, "index.html")
	if err != nil {
		return nil, fmt.Errorf("open frontend index (run pnpm build first): %w", err)
	}
	if !index.Mode().IsRegular() {
		return nil, errors.New("frontend index is not a regular file")
	}
	if options.DevDisableAuth {
		if options.Origin == nil || options.Origin.Scheme != "http" || options.Origin.Hostname() != "localhost" ||
			len(options.TrustedProxies) != 0 {
			return nil, errors.New("local development authentication bypass requires a direct HTTP localhost origin")
		}
		options.Auth = localDevelopmentAuth{}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, "OK\n")
	})
	if options.Auth != nil && options.Origin == nil {
		return nil, errors.New("QWB API requires a canonical origin")
	}
	mux.Handle("/api/", http.NotFoundHandler())
	if options.Auth != nil {
		authHandler := options.Auth.Handler()
		limiter := authLimiter{peers: make(map[netip.Addr]authWindow)}
		mux.Handle("/api/auth/", options.browserRequest(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet && r.URL.Path == "/api/auth/get-session" {
				w.Header().Set("X-QWB-Password-Signin", "disabled")
			} else if !limiter.allow(clientIP(r, options.TrustedProxies)) {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "Too many authentication requests.", http.StatusTooManyRequests)
				return
			}
			authHandler.ServeHTTP(w, r)
		})))
		mux.Handle("/api/v2/", options.authorized(http.HandlerFunc(options.torrentRequest), func(r *http.Request) bool {
			return qbittorrent.IsWrite(r.Method, r.URL.Path) ||
				strings.HasPrefix(r.URL.Path, "/api/v2/app/") || strings.HasPrefix(r.URL.Path, "/api/v2/log/")
		}))
		for pattern, service := range map[string]http.Handler{
			"/api/library/v1/":   options.Library,
			"/api/search/v1":     options.Search,
			"/api/discover/v1":   options.Discover,
			"/api/discover/v1/":  options.Discover,
			"/api/monitoring/v1": options.Monitoring,
		} {
			if service == nil {
				service = options.Worker
			}
			if service != nil {
				mux.Handle(pattern, options.authorized(service, func(r *http.Request) bool { return !isRead(r.Method) }))
			}
		}
	}
	mux.HandleFunc("/mcp", options.mcp)
	mux.Handle("/mcp/", http.NotFoundHandler())
	static := http.FileServerFS(frontend)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if !isRead(r.Method) {
			w.Header().Set("Allow", "GET, HEAD")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		static.ServeHTTP(w, r)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
		if options.Origin != nil && !strings.EqualFold(r.Host, options.Origin.Host) {
			http.Error(w, "Unexpected QWB host.", http.StatusForbidden)
			return
		}
		if options.DevDisableAuth && !isDirectLocalRequest(r) {
			http.Error(w, "Local development requires a direct localhost connection.", http.StatusForbidden)
			return
		}
		if options.Origin != nil && options.Origin.Scheme == "https" {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		}
		mux.ServeHTTP(w, r)
	}), nil
}

func isRead(method string) bool { return method == http.MethodGet || method == http.MethodHead }

func (options Options) browserRequest(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		expected := options.Origin.String()
		origins := r.Header.Values("Origin")
		invalidOrigin := len(origins) > 1 || (len(origins) == 1 && origins[0] != expected)
		referer := r.Referer()
		site := r.Header.Get("Sec-Fetch-Site")
		if invalidOrigin || (!isRead(r.Method) && len(origins) != 1) ||
			(referer != "" && !strings.HasPrefix(referer, expected+"/")) ||
			(site != "" && site != "same-origin" && site != "none") {
			http.Error(w, "Unexpected QWB origin.", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (options Options) authorized(next http.Handler, writes func(*http.Request) bool) http.Handler {
	return options.browserRequest(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := options.Auth.Session(r)
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if writes(r) && user.Role != "admin" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), sessionUserKey{}, user)))
	}))
}

func (options Options) torrentRequest(w http.ResponseWriter, r *http.Request) {
	// In compatibility mode the worker owns the shared poll supplying Monitoring
	// and search. Serve its browser cursor here to avoid a second upstream poller.
	if options.Worker != nil && options.Monitoring == nil && r.Method == http.MethodGet && r.URL.Path == "/api/v2/sync/maindata" {
		options.Worker.ServeHTTP(w, r)
		return
	}
	if options.Torrents == nil {
		http.Error(w, "qBittorrent is unavailable.", http.StatusServiceUnavailable)
		return
	}
	options.Torrents.ServeHTTP(w, r)
}

func (options Options) mcp(w http.ResponseWriter, r *http.Request) {
	handler := options.MCP
	if handler == nil {
		handler = options.Worker
	}
	if !options.MCPEnabled || handler == nil {
		http.NotFound(w, r)
		return
	}
	peer := remoteIP(r)
	direct := peer.IsLoopback() && r.Header.Get("Forwarded") == "" && r.Header.Get("X-Forwarded-For") == ""
	protocols := r.Header.Values("X-Forwarded-Proto")
	privateTLS := false
	if options.Origin != nil && options.Origin.Scheme == "https" && inNetworks(peer, options.TrustedProxies) &&
		len(protocols) == 1 && protocols[0] == "https" && r.Header.Get("X-Forwarded-For") != "" {
		client := clientIP(r, options.TrustedProxies)
		privateTLS = (client.IsPrivate() || client.IsLoopback()) && inNetworks(client, options.MCPNetworks)
	}
	if !direct && !privateTLS {
		http.NotFound(w, r)
		return
	}
	handler.ServeHTTP(w, r)
}
