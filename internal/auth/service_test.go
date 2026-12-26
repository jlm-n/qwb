package auth

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
)

const testOrigin = "http://localhost:15173"

type testBrowser struct {
	handler http.Handler
	cookies map[string]*http.Cookie
}

func browserFor(service *Service) *testBrowser {
	return &testBrowser{handler: service.Handler(), cookies: make(map[string]*http.Cookie)}
}

func (browser *testBrowser) request(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var payload []byte
	if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	r := httptest.NewRequest(method, testOrigin+path, bytes.NewReader(payload))
	if method == http.MethodPost {
		r.Header.Set("Origin", testOrigin)
		r.Header.Set("Content-Type", "application/json")
	}
	for _, cookie := range browser.cookies {
		if strings.HasPrefix(path, cookie.Path) {
			r.AddCookie(cookie)
		}
	}
	w := httptest.NewRecorder()
	browser.handler.ServeHTTP(w, r)
	for _, cookie := range w.Result().Cookies() {
		if cookie.MaxAge < 0 {
			delete(browser.cookies, cookie.Name)
		} else {
			browser.cookies[cookie.Name] = cookie
		}
	}
	return w
}

func requireStatus(t *testing.T, response *httptest.ResponseRecorder, status int) {
	t.Helper()
	if response.Code != status {
		t.Fatalf("expected HTTP %d, got %d: %s", status, response.Code, response.Body.String())
	}
}

func browserSession(t *testing.T, browser *testBrowser) sessionResponse {
	t.Helper()
	response := browser.request(t, http.MethodGet, authPath+"/get-session", nil)
	requireStatus(t, response, http.StatusOK)
	var session sessionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	return session
}

func testService(t *testing.T) *Service {
	t.Helper()
	service, err := Open(filepath.Join(t.TempDir(), "go-auth.sqlite"), testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	return service
}

type fixturePasskey struct {
	privateKey *ecdsa.PrivateKey
	id         []byte
	userHandle string
}

type testOptions struct {
	Challenge              string `json:"challenge"`
	RPID                   string `json:"rpId"`
	UserVerification       string `json:"userVerification"`
	AuthenticatorSelection struct {
		ResidentKey      string `json:"residentKey"`
		UserVerification string `json:"userVerification"`
	} `json:"authenticatorSelection"`
	User struct {
		ID string `json:"id"`
	} `json:"user"`
}

func getOptions(t *testing.T, browser *testBrowser, route string) testOptions {
	t.Helper()
	response := browser.request(t, http.MethodGet, passkeyPath+route, nil)
	requireStatus(t, response, http.StatusOK)
	var options testOptions
	if err := json.Unmarshal(response.Body.Bytes(), &options); err != nil {
		t.Fatal(err)
	}
	return options
}

func fixtureClientData(t *testing.T, ceremony, challenge string) []byte {
	t.Helper()
	data, err := json.Marshal(map[string]string{"type": ceremony, "challenge": challenge, "origin": testOrigin})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func fixtureAuthenticatorData(flags byte, counter uint32) []byte {
	rp := sha256.Sum256([]byte("localhost"))
	data := append(rp[:], flags)
	return binary.BigEndian.AppendUint32(data, counter)
}

func (passkey fixturePasskey) registration(t *testing.T, challenge string) map[string]any {
	t.Helper()
	publicKey, err := webauthncbor.Marshal(map[int]any{
		1: 2, 3: -7, -1: 1,
		-2: passkey.privateKey.X.FillBytes(make([]byte, 32)),
		-3: passkey.privateKey.Y.FillBytes(make([]byte, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	data := fixtureAuthenticatorData(0x45, 0)
	data = append(data, make([]byte, 16)...)
	data = binary.BigEndian.AppendUint16(data, uint16(len(passkey.id)))
	data = append(data, passkey.id...)
	data = append(data, publicKey...)
	attestation, err := webauthncbor.Marshal(map[string]any{"fmt": "none", "attStmt": map[string]any{}, "authData": data})
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawURLEncoding.EncodeToString
	id := encode(passkey.id)
	return map[string]any{
		"id": id, "rawId": id, "type": "public-key",
		"response": map[string]any{
			"clientDataJSON":    encode(fixtureClientData(t, "webauthn.create", challenge)),
			"attestationObject": encode(attestation),
			"transports":        []string{"internal"},
		},
	}
}

func (passkey fixturePasskey) assertion(t *testing.T, challenge string, counter uint32, flags byte) map[string]any {
	t.Helper()
	clientData := fixtureClientData(t, "webauthn.get", challenge)
	clientHash := sha256.Sum256(clientData)
	authenticatorData := fixtureAuthenticatorData(flags, counter)
	message := sha256.Sum256(append(bytes.Clone(authenticatorData), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, passkey.privateKey, message[:])
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawURLEncoding.EncodeToString
	id := encode(passkey.id)
	return map[string]any{
		"id": id, "rawId": id, "type": "public-key",
		"response": map[string]string{
			"clientDataJSON":    encode(clientData),
			"authenticatorData": encode(authenticatorData),
			"signature":         encode(signature),
			"userHandle":        passkey.userHandle,
		},
	}
}

func enrollFixture(t *testing.T, browser *testBrowser, onboard bool) fixturePasskey {
	t.Helper()
	options := getOptions(t, browser, "/generate-register-options")
	if options.User.ID == "" || options.AuthenticatorSelection.ResidentKey != "required" || options.AuthenticatorSelection.UserVerification != "required" {
		t.Fatal("expected required discoverable WebAuthn credential with user verification")
	}
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	passkey := fixturePasskey{privateKey: privateKey, id: make([]byte, 32), userHandle: options.User.ID}
	if _, err := rand.Read(passkey.id); err != nil {
		t.Fatal(err)
	}
	response := browser.request(t, http.MethodPost, passkeyPath+"/verify-registration", map[string]any{
		"response": passkey.registration(t, options.Challenge), "createSession": onboard,
	})
	requireStatus(t, response, http.StatusOK)
	return passkey
}

func TestInvitationEnrollmentAndPasskeyLogin(t *testing.T) {
	service := testService(t)
	admin := browserFor(service)
	guest := browserFor(service)
	initial := admin.request(t, http.MethodGet, authPath+"/get-session", nil)
	requireStatus(t, initial, http.StatusOK)
	if strings.TrimSpace(initial.Body.String()) != "null" || initial.Header().Get("X-QWB-Password-Signin") != "disabled" {
		t.Fatal("expected a signed-out passkey-only session response")
	}

	token, err := service.Bootstrap("Test_Admin")
	if err != nil {
		t.Fatal(err)
	}
	exchange := map[string]string{"token": token}
	requireStatus(t, admin.request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusOK)
	requireStatus(t, admin.request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusOK)
	requireStatus(t, guest.request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusUnauthorized)
	passkey := enrollFixture(t, admin, true)
	if _, err := service.Bootstrap("another-admin"); !errors.Is(err, ErrAlreadyBootstrapped) {
		t.Fatal("bootstrap remained available after the first enrollment")
	}
	initialCookie := admin.cookies[sessionCookie]
	if initialCookie == nil || !initialCookie.HttpOnly || initialCookie.SameSite != http.SameSiteLaxMode {
		t.Fatal("expected a protected session cookie")
	}

	additional := enrollFixture(t, admin, false)
	if additional.userHandle != passkey.userHandle {
		t.Fatal("an additional passkey must use the same user handle")
	}
	invitationRequest := map[string]string{"username": "guest-user"}
	guestInvitation := admin.request(t, http.MethodPost, authPath+"/qwb/invitations", invitationRequest)
	requireStatus(t, guestInvitation, http.StatusOK)
	var invitation invitationResponse
	if err := json.Unmarshal(guestInvitation.Body.Bytes(), &invitation); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, guest.request(t, http.MethodPost, authPath+"/qwb/enrollment", map[string]string{"token": invitation.Token}), http.StatusOK)
	enrollFixture(t, guest, true)
	requireStatus(t, guest.request(t, http.MethodPost, authPath+"/qwb/invitations", invitationRequest), http.StatusForbidden)

	requireStatus(t, admin.request(t, http.MethodPost, authPath+"/sign-out", nil), http.StatusOK)
	admin.cookies[sessionCookie] = initialCookie
	disconnected := admin.request(t, http.MethodGet, authPath+"/get-session", nil)
	if strings.TrimSpace(disconnected.Body.String()) != "null" {
		t.Fatal("sign-out left a usable session")
	}
	delete(admin.cookies, sessionCookie)
	authOptions := getOptions(t, admin, "/generate-authenticate-options")
	if authOptions.RPID != "localhost" || authOptions.UserVerification != "required" {
		t.Fatal("login options did not require user verification for the configured RP")
	}
	challengeCookie := admin.cookies[loginCookie]
	assertion := map[string]any{"response": passkey.assertion(t, authOptions.Challenge, 1, 0x05)}
	concurrent := browserFor(service)
	concurrent.cookies[loginCookie] = challengeCookie
	results := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		results <- concurrent.request(t, http.MethodPost, passkeyPath+"/verify-authentication", assertion)
	}()
	confirmed := admin.request(t, http.MethodPost, passkeyPath+"/verify-authentication", assertion)
	other := <-results
	if other.Code == http.StatusOK {
		admin, confirmed, other = concurrent, other, confirmed
	}
	requireStatus(t, confirmed, http.StatusOK)
	requireStatus(t, other, http.StatusUnauthorized)
	var session sessionResponse
	if err := json.Unmarshal(confirmed.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if session.User.Username != "test_admin" || session.User.Role != "admin" || session.Session.UserID != session.User.ID {
		t.Fatal("the passkey did not authenticate the owning account")
	}
	admin.cookies[loginCookie] = challengeCookie
	requireStatus(t, admin.request(t, http.MethodPost, passkeyPath+"/verify-authentication", assertion), http.StatusUnauthorized)

	newChallenge := getOptions(t, admin, "/generate-authenticate-options")
	badVerification := map[string]any{"response": passkey.assertion(t, newChallenge.Challenge, 2, 0x01)}
	requireStatus(t, admin.request(t, http.MethodPost, passkeyPath+"/verify-authentication", badVerification), http.StatusUnauthorized)
	newChallenge = getOptions(t, admin, "/generate-authenticate-options")
	staleCounter := map[string]any{"response": passkey.assertion(t, newChallenge.Challenge, 1, 0x05)}
	requireStatus(t, admin.request(t, http.MethodPost, passkeyPath+"/verify-authentication", staleCounter), http.StatusUnauthorized)
	future := time.Now().Add(recentVerification + time.Minute)
	service.now = func() time.Time { return future }
	staleInvitation := admin.request(t, http.MethodPost, authPath+"/qwb/invitations", map[string]string{"username": "another-user"})
	requireStatus(t, staleInvitation, http.StatusForbidden)
	if !strings.Contains(staleInvitation.Body.String(), "RECENT_VERIFICATION_REQUIRED") {
		t.Fatal("an invitation required a fresh WebAuthn login")
	}
}

func TestAuthRejectsWrongBrowserOriginAndExpiredChallenges(t *testing.T) {
	service := testService(t)
	for _, request := range []*http.Request{
		httptest.NewRequest(http.MethodGet, "http://example.invalid:15173"+authPath+"/get-session", nil),
		httptest.NewRequest(http.MethodPost, testOrigin+authPath+"/sign-out", nil),
	} {
		w := httptest.NewRecorder()
		service.Handler().ServeHTTP(w, request)
		requireStatus(t, w, http.StatusForbidden)
	}
	foreign := httptest.NewRequest(http.MethodGet, testOrigin+passkeyPath+"/generate-authenticate-options", nil)
	foreign.Header.Set("Origin", "https://different.invalid")
	w := httptest.NewRecorder()
	service.Handler().ServeHTTP(w, foreign)
	requireStatus(t, w, http.StatusForbidden)

	browser := browserFor(service)
	requireStatus(t, browser.request(t, http.MethodHead, passkeyPath+"/generate-authenticate-options", nil), http.StatusMethodNotAllowed)
	getOptions(t, browser, "/generate-authenticate-options")
	future := time.Now().Add(challengeLifetime + time.Minute)
	service.now = func() time.Time { return future }
	response := browser.request(t, http.MethodPost, passkeyPath+"/verify-authentication", map[string]any{"response": map[string]string{}})
	requireStatus(t, response, http.StatusUnauthorized)
	if !strings.Contains(response.Body.String(), "CHALLENGE_NOT_FOUND") {
		t.Fatal("expired challenge was not rejected before verification")
	}
}

func TestPasskeyRecoveryPreservesAccountAndRevokesOnlyItsOldSessions(t *testing.T) {
	service := testService(t)
	admin := browserFor(service)
	member := browserFor(service)
	otherSession := browserFor(service)
	recovery := browserFor(service)
	token, err := service.Bootstrap("test-admin")
	if err != nil {
		t.Fatal(err)
	}
	requireStatus(t, admin.request(t, http.MethodPost, authPath+"/qwb/enrollment", map[string]string{"token": token}), http.StatusOK)
	enrollFixture(t, admin, true)
	invitationRequest := admin.request(t, http.MethodPost, authPath+"/qwb/invitations", map[string]string{"username": "test-member"})
	requireStatus(t, invitationRequest, http.StatusOK)
	var invitation invitationResponse
	if err := json.Unmarshal(invitationRequest.Body.Bytes(), &invitation); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, member.request(t, http.MethodPost, authPath+"/qwb/enrollment", map[string]string{"token": invitation.Token}), http.StatusOK)
	oldPasskey := enrollFixture(t, member, true)
	before := browserSession(t, member)
	options := getOptions(t, otherSession, "/generate-authenticate-options")
	requireStatus(t, otherSession.request(t, http.MethodPost, passkeyPath+"/verify-authentication", map[string]any{
		"response": oldPasskey.assertion(t, options.Challenge, 1, 0x05),
	}), http.StatusOK)

	if _, err := service.Recovery("unknown-user"); !errors.Is(err, ErrAccountNotFound) {
		t.Fatalf("expected no recovery for an unknown account, got %v", err)
	}
	expired, err := service.Recovery("test-member")
	if err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(recoveryLifetime + time.Minute)
	service.now = func() time.Time { return future }
	requireStatus(t, recovery.request(t, http.MethodPost, authPath+"/qwb/enrollment", map[string]string{"token": expired}), http.StatusUnauthorized)
	service.now = time.Now
	previous, err := service.Recovery("test-member")
	if err != nil {
		t.Fatal(err)
	}
	current, err := service.Recovery(" Test-Member ")
	if err != nil {
		t.Fatal(err)
	}
	requireStatus(t, recovery.request(t, http.MethodPost, authPath+"/qwb/enrollment", map[string]string{"token": previous}), http.StatusUnauthorized)
	exchange := map[string]string{"token": current}
	requireStatus(t, recovery.request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusOK)
	requireStatus(t, browserFor(service).request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusUnauthorized)

	options = getOptions(t, recovery, "/generate-register-options")
	duplicate := map[string]any{"response": oldPasskey.registration(t, options.Challenge), "createSession": true}
	requireStatus(t, recovery.request(t, http.MethodPost, passkeyPath+"/verify-registration", duplicate), http.StatusConflict)
	if browserSession(t, member).Session.ID == "" || browserSession(t, otherSession).Session.ID == "" {
		t.Fatal("an unsuccessful recovery revoked existing sessions")
	}
	newPasskey := enrollFixture(t, recovery, true)
	after := browserSession(t, recovery)
	if before.User != after.User || after.User.Role != "member" || after.Session.ID == before.Session.ID || newPasskey.userHandle != oldPasskey.userHandle {
		t.Fatal("recovery should create a new session and keep the original account and handle")
	}
	if browserSession(t, member).Session.ID != "" || browserSession(t, otherSession).Session.ID != "" || browserSession(t, admin).Session.ID == "" {
		t.Fatal("recovery should revoke all prior sessions for the recovered account only")
	}
	requireStatus(t, browserFor(service).request(t, http.MethodPost, authPath+"/qwb/enrollment", exchange), http.StatusUnauthorized)

	options = getOptions(t, member, "/generate-authenticate-options")
	requireStatus(t, member.request(t, http.MethodPost, passkeyPath+"/verify-authentication", map[string]any{
		"response": oldPasskey.assertion(t, options.Challenge, 2, 0x05),
	}), http.StatusOK)
	if browserSession(t, member).User != before.User {
		t.Fatal("the prior passkey should continue to authenticate the same account")
	}
}

func TestRecoveryMigratesVersionOneAuthDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "v1.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO users (id, username, name, role) VALUES ('existing', 'existing-user', 'Existing User', 'member')`); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	sessionToken, err := randomToken()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO sessions (token_digest, id, user_id, verified_at, expires_at) VALUES (?, 'existing-session', 'existing', ?, ?)`,
		tokenDigest(sessionToken), now.Unix(), now.Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO invitations (token_digest, user_id, username, role, expires_at) VALUES (?, 'pending', 'pending-user', 'member', ?)`,
		tokenDigest("existing-invitation"), now.Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	service, err := Open(path, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	var version int
	if err := service.db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil || version != 2 {
		t.Fatalf("expected schema version 2, got %d and %v", version, err)
	}
	var recovery bool
	if err := service.db.QueryRow(`SELECT recovery FROM invitations WHERE username = 'pending-user'`).Scan(&recovery); err != nil || recovery {
		t.Fatal("existing invitations should remain ordinary enrollment invitations")
	}
	browser := browserFor(service)
	browser.cookies[sessionCookie] = &http.Cookie{Name: sessionCookie, Value: sessionToken, Path: "/"}
	if session := browserSession(t, browser); session.User.Name != "Existing User" || session.Session.ID != "existing-session" {
		t.Fatal("migration did not preserve the account and session")
	}
	if _, err := service.Recovery("existing-user"); err != nil {
		t.Fatal(err)
	}
}
