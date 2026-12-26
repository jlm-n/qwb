// Package auth provides QWB's passkey accounts, invitations and browser sessions.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	sessionLifetime    = 7 * 24 * time.Hour
	invitationLifetime = 24 * time.Hour
	grantLifetime      = 5 * time.Minute
	challengeLifetime  = 5 * time.Minute
	recentVerification = 10 * time.Minute
	maxRequestBytes    = 128 << 10

	authPath       = "/api/auth"
	passkeyPath    = authPath + "/passkey"
	sessionCookie  = "qwb-go-session"
	grantCookie    = "qwb-go-enrollment"
	registerCookie = "qwb-go-registration"
	loginCookie    = "qwb-go-authentication"
)

// User is the identity and role recorded in QWB.
type User struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Name     string `json:"name"`
	Role     string `json:"role"`
}

// Service manages QWB browser authentication against a dedicated SQLite database.
type Service struct {
	db       *sql.DB
	webauthn *webauthn.WebAuthn
	origin   string
	host     string
	secure   bool
	now      func() time.Time
}

// Open initializes native QWB authentication for one canonical browser origin.
func Open(path, origin string) (*Service, error) {
	parsed, err := url.Parse(strings.TrimSpace(origin))
	if err != nil || parsed.User != nil || parsed.Hostname() == "" || parsed.Path != "" || parsed.ForceQuery ||
		parsed.RawQuery != "" || parsed.Fragment != "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, errors.New("QWB authentication requires an HTTP or HTTPS origin without a path")
	}
	rpID := strings.ToLower(parsed.Hostname())
	secure := parsed.Scheme == "https"
	if !secure && rpID != "localhost" {
		return nil, errors.New("QWB passkeys require HTTPS or an HTTP localhost origin")
	}
	host := strings.ToLower(parsed.Host)
	if secure && parsed.Port() == "443" {
		host = strings.TrimSuffix(host, ":443")
	} else if !secure && parsed.Port() == "80" {
		host = strings.TrimSuffix(host, ":80")
	}
	origin = parsed.Scheme + "://" + host
	timeout := webauthn.TimeoutConfig{Enforce: true, Timeout: challengeLifetime, TimeoutUVD: challengeLifetime}
	passkeys, err := webauthn.New(&webauthn.Config{
		RPID:          rpID,
		RPDisplayName: "QWB",
		RPOrigins:     []string{origin},
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementRequired,
			UserVerification: protocol.VerificationRequired,
		},
		Timeouts: webauthn.TimeoutsConfig{Registration: timeout, Login: timeout},
	})
	if err != nil {
		return nil, errors.New("could not configure QWB passkeys for this origin")
	}
	db, err := openStore(path)
	if err != nil {
		return nil, err
	}
	return &Service{db: db, webauthn: passkeys, origin: origin, host: host, secure: secure, now: time.Now}, nil
}

func (s *Service) Close() error {
	return s.db.Close()
}

// Handler serves the native QWB authentication API at its full /api/auth paths.
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+authPath+"/get-session", s.getSession)
	mux.HandleFunc("POST "+authPath+"/sign-out", s.signOut)
	mux.HandleFunc("POST "+authPath+"/qwb/invitations", s.createInvitation)
	mux.HandleFunc("POST "+authPath+"/qwb/enrollment", s.exchangeInvitation)
	mux.HandleFunc("GET "+passkeyPath+"/generate-register-options", s.beginRegistration)
	mux.HandleFunc("POST "+passkeyPath+"/verify-registration", s.verifyRegistration)
	mux.HandleFunc("GET "+passkeyPath+"/generate-authenticate-options", s.beginLogin)
	mux.HandleFunc("POST "+passkeyPath+"/verify-authentication", s.verifyLogin)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !s.allowedBrowserRequest(r) {
			writeAuthError(w, http.StatusForbidden, "WRONG_ORIGIN", "Open QWB at "+s.origin+" to continue.")
			return
		}
		// A HEAD request should never allocate a passkey challenge.
		if r.Method == http.MethodHead && (r.URL.Path == passkeyPath+"/generate-register-options" || r.URL.Path == passkeyPath+"/generate-authenticate-options") {
			w.Header().Set("Allow", http.MethodGet)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// Session checks the browser origin and loads the current authenticated user.
func (s *Service) Session(r *http.Request) (User, bool) {
	if !s.allowedBrowserRequest(r) {
		return User{}, false
	}
	session, err := s.currentSession(r)
	return session.User, err == nil
}

func (s *Service) allowedBrowserRequest(r *http.Request) bool {
	if !strings.EqualFold(r.Host, s.host) || len(r.Header.Values("Origin")) > 1 {
		return false
	}
	origin := r.Header.Get("Origin")
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		if origin != "" && origin != s.origin {
			return false
		}
	default:
		if origin != s.origin {
			return false
		}
	}
	if referer := r.Referer(); referer != "" && referer != s.origin && !strings.HasPrefix(referer, s.origin+"/") {
		return false
	}
	fetchSite := r.Header.Get("Sec-Fetch-Site")
	return fetchSite == "" || fetchSite == "same-origin" || fetchSite == "none"
}

func (s *Service) currentSession(r *http.Request) (sessionResponse, error) {
	digest := s.cookieDigest(r, sessionCookie)
	if digest == nil {
		return sessionResponse{}, sql.ErrNoRows
	}
	return readSession(r.Context(), s.db, digest, s.now().Unix())
}

func (s *Service) getSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-QWB-Password-Signin", "disabled")
	session, err := s.currentSession(r)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, session)
	case errors.Is(err, sql.ErrNoRows):
		writeJSON(w, http.StatusOK, nil)
	default:
		storageError(w)
	}
}

func (s *Service) signOut(w http.ResponseWriter, r *http.Request) {
	if digest := s.cookieDigest(r, sessionCookie); digest != nil {
		if _, err := s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE token_digest = ?`, digest); err != nil {
			storageError(w)
			return
		}
	}
	s.writeCookie(w, sessionCookie, "", "/", -1)
	s.writeCookie(w, grantCookie, "", authPath, -1)
	s.writeCookie(w, registerCookie, "", passkeyPath, -1)
	s.writeCookie(w, loginCookie, "", passkeyPath, -1)
	writeJSON(w, http.StatusOK, map[string]bool{"success": true})
}

func (s *Service) cookieName(name string) string {
	if !s.secure {
		return name
	}
	if name == sessionCookie {
		return "__Host-" + name
	}
	return "__Secure-" + name
}

func (s *Service) writeCookie(w http.ResponseWriter, name, value, path string, lifetime time.Duration) {
	cookie := &http.Cookie{
		Name:     s.cookieName(name),
		Value:    value,
		Path:     path,
		HttpOnly: true,
		Secure:   s.secure,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   int(lifetime / time.Second),
	}
	if name == sessionCookie {
		cookie.SameSite = http.SameSiteLaxMode
	}
	if lifetime < 0 {
		cookie.MaxAge = -1
		cookie.Expires = time.Unix(1, 0).UTC()
	}
	http.SetCookie(w, cookie)
}

func (s *Service) cookieDigest(r *http.Request, name string) []byte {
	cookie, err := r.Cookie(s.cookieName(name))
	if err != nil || !validToken(cookie.Value) {
		return nil
	}
	return tokenDigest(cookie.Value)
}

func randomToken() (string, error) {
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(token[:]), nil
}

func validToken(token string) bool {
	if len(token) != 43 || strings.ContainsAny(token, "\r\n") {
		return false
	}
	_, err := base64.RawURLEncoding.Strict().DecodeString(token)
	return err == nil
}

func tokenDigest(token string) []byte {
	digest := sha256.Sum256([]byte(token))
	return digest[:]
}

func readBody(w http.ResponseWriter, r *http.Request, value any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err := decoder.Decode(value); err == nil && errors.Is(decoder.Decode(new(json.RawMessage)), io.EOF) {
		return true
	}
	writeAuthError(w, http.StatusBadRequest, "BAD_REQUEST", "Invalid authentication request.")
	return false
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeAuthError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]string{"code": code, "message": message})
}

func storageError(w http.ResponseWriter) {
	writeAuthError(w, http.StatusInternalServerError, "AUTHENTICATION_UNAVAILABLE", "QWB authentication is unavailable.")
}
