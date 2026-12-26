package auth

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	registrationKind   = "registration"
	authenticationKind = "authentication"
	sessionBinding     = "session"
	grantBinding       = "grant"
)

var (
	errCredentialRegistered = errors.New("credential already registered")
	errActiveSession        = errors.New("a QWB session is active")
	errRecentVerification   = errors.New("recent passkey verification required")
)

type passkeyUser struct {
	User
	credentials []webauthn.Credential
}

func (u passkeyUser) WebAuthnID() []byte                         { return []byte(u.ID) }
func (u passkeyUser) WebAuthnName() string                       { return u.Username }
func (u passkeyUser) WebAuthnDisplayName() string                { return u.Name }
func (u passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.credentials }

type ceremony struct {
	State   webauthn.SessionData `json:"state"`
	Binding string               `json:"binding,omitempty"`
	Digest  []byte               `json:"digest,omitempty"`
}

type verificationRequest struct {
	Response      json.RawMessage `json:"response"`
	CreateSession bool            `json:"createSession"`
}

func (s *Service) beginRegistration(w http.ResponseWriter, r *http.Request) {
	binding := sessionBinding
	digest := s.cookieDigest(r, sessionCookie)
	identity, err := s.registrationIdentity(r, s.db, binding, digest)
	if errors.Is(err, sql.ErrNoRows) {
		binding = grantBinding
		digest = s.cookieDigest(r, grantCookie)
		identity, err = s.registrationIdentity(r, s.db, binding, digest)
	}
	if err != nil {
		registrationError(w, err)
		return
	}

	user := passkeyUser{User: identity.User}
	if binding == sessionBinding || identity.recovery {
		user.credentials, err = s.userCredentials(r.Context(), user.ID)
		if err != nil {
			storageError(w)
			return
		}
	}
	options, state, err := s.webauthn.BeginRegistration(user,
		webauthn.WithRegistrationOrigin(s.origin),
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
		webauthn.WithExclusions(webauthn.Credentials(user.credentials).CredentialDescriptors()),
	)
	if err != nil {
		storageError(w)
		return
	}
	if err := s.saveChallenge(w, r, registerCookie, registrationKind, ceremony{State: *state, Binding: binding, Digest: digest}); err != nil {
		storageError(w)
		return
	}
	writeJSON(w, http.StatusOK, options.Response)
}

func (s *Service) verifyRegistration(w http.ResponseWriter, r *http.Request) {
	var body verificationRequest
	if !readBody(w, r, &body) {
		return
	}
	proof, err := s.consumeChallenge(w, r, registerCookie, registrationKind)
	if err != nil {
		challengeError(w, err)
		return
	}
	identity, err := s.registrationIdentity(r, s.db, proof.Binding, proof.Digest)
	if err != nil {
		registrationError(w, err)
		return
	}
	if proof.Binding == grantBinding && !body.CreateSession {
		writeAuthError(w, http.StatusBadRequest, "BAD_REQUEST", "Accept the invitation through the QWB enrollment page.")
		return
	}
	response, err := protocol.ParseCredentialCreationResponseBytes(body.Response)
	if err != nil {
		passkeyError(w)
		return
	}
	credential, err := s.webauthn.CreateCredential(passkeyUser{User: identity.User}, proof.State, response)
	if err != nil {
		passkeyError(w)
		return
	}
	result, token, err := s.finishRegistration(r, proof, identity.User, credential)
	if err != nil {
		registrationError(w, err)
		return
	}
	if proof.Binding == grantBinding {
		s.writeCookie(w, grantCookie, "", authPath, -1)
		s.writeCookie(w, sessionCookie, token, "/", sessionLifetime)
		writeJSON(w, http.StatusOK, result)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": base64.RawURLEncoding.EncodeToString(credential.ID)})
}

func (s *Service) finishRegistration(r *http.Request, proof ceremony, user User, credential *webauthn.Credential) (sessionResponse, string, error) {
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return sessionResponse{}, "", err
	}
	defer tx.Rollback()
	identity, err := s.registrationIdentity(r, tx, proof.Binding, proof.Digest)
	if err != nil {
		return sessionResponse{}, "", err
	}
	if identity.ID != user.ID {
		return sessionResponse{}, "", sql.ErrNoRows
	}
	var result sessionResponse
	var token string
	if proof.Binding == grantBinding {
		now := s.now().UTC()
		if err := consumeEnrollmentGrant(ctx, tx, proof.Digest, identity, now.Unix()); err != nil {
			return sessionResponse{}, "", err
		}
		if result, token, err = newSession(ctx, tx, identity.User, now); err != nil {
			return sessionResponse{}, "", err
		}
	}
	if err := storeCredential(ctx, tx, identity.ID, credential); err != nil {
		return sessionResponse{}, "", err
	}
	if err := tx.Commit(); err != nil {
		return sessionResponse{}, "", err
	}
	return result, token, nil
}

func consumeEnrollmentGrant(ctx context.Context, tx *sql.Tx, grant []byte, subject registrationSubject, now int64) error {
	var grantedID string
	err := tx.QueryRowContext(ctx, `DELETE FROM invitations WHERE grant_digest = ? AND user_id = ? AND expires_at > ? AND grant_expires_at > ?
        AND (recovery = 1 OR role != 'admin' OR NOT EXISTS (SELECT 1 FROM users)) RETURNING user_id`, grant, subject.ID, now, now).Scan(&grantedID)
	if err != nil {
		return err
	}
	if subject.recovery {
		_, err = tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, grantedID)
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO users (id, username, name, role) VALUES (?, ?, ?, ?)`, grantedID, subject.Username, subject.Name, subject.Role)
	return err
}

func (s *Service) registrationIdentity(r *http.Request, db databaseReader, binding string, digest []byte) (registrationSubject, error) {
	ctx := r.Context()
	now := s.now()
	if len(digest) == 0 {
		return registrationSubject{}, sql.ErrNoRows
	}
	switch binding {
	case sessionBinding:
		if !bytes.Equal(digest, s.cookieDigest(r, sessionCookie)) {
			return registrationSubject{}, sql.ErrNoRows
		}
		session, err := readSession(ctx, db, digest, now.Unix())
		if err == nil && session.Session.verifiedAt < now.Add(-recentVerification).Unix() {
			return registrationSubject{}, errRecentVerification
		}
		return registrationSubject{User: session.User}, err
	case grantBinding:
		if !bytes.Equal(digest, s.cookieDigest(r, grantCookie)) {
			return registrationSubject{}, sql.ErrNoRows
		}
		if _, err := readSession(ctx, db, s.cookieDigest(r, sessionCookie), now.Unix()); !errors.Is(err, sql.ErrNoRows) {
			if err == nil {
				return registrationSubject{}, errActiveSession
			}
			return registrationSubject{}, err
		}
		return readGrant(ctx, db, digest, now.Unix())
	default:
		return registrationSubject{}, sql.ErrNoRows
	}
}

func (s *Service) beginLogin(w http.ResponseWriter, r *http.Request) {
	options, state, err := s.webauthn.BeginDiscoverableLogin(webauthn.WithLoginOrigin(s.origin))
	if err != nil {
		storageError(w)
		return
	}
	if err := s.saveChallenge(w, r, loginCookie, authenticationKind, ceremony{State: *state}); err != nil {
		storageError(w)
		return
	}
	writeJSON(w, http.StatusOK, options.Response)
}

func (s *Service) verifyLogin(w http.ResponseWriter, r *http.Request) {
	var body verificationRequest
	if !readBody(w, r, &body) {
		return
	}
	proof, err := s.consumeChallenge(w, r, loginCookie, authenticationKind)
	if err != nil {
		challengeError(w, err)
		return
	}
	response, err := protocol.ParseCredentialRequestResponseBytes(body.Response)
	if err != nil {
		passkeyError(w)
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		storageError(w)
		return
	}
	defer tx.Rollback()

	var user passkeyUser
	var previousCredential []byte
	_, credential, err := s.webauthn.ValidatePasskeyLogin(func(id, handle []byte) (webauthn.User, error) {
		err := tx.QueryRowContext(ctx, `SELECT u.id, u.username, u.name, u.role, c.data FROM users u
            JOIN credentials c ON u.id = c.user_id WHERE c.id = ? AND u.id = ?`, id, string(handle)).
			Scan(&user.ID, &user.Username, &user.Name, &user.Role, &previousCredential)
		if err != nil {
			return nil, err
		}
		var previous webauthn.Credential
		if err := json.Unmarshal(previousCredential, &previous); err != nil {
			return nil, err
		}
		user.credentials = []webauthn.Credential{previous}
		return user, nil
	}, proof.State, response)
	if err != nil || credential == nil || credential.Authenticator.CloneWarning {
		passkeyError(w)
		return
	}
	updated, err := json.Marshal(credential)
	if err != nil {
		storageError(w)
		return
	}
	changed, err := tx.ExecContext(ctx, `UPDATE credentials SET data = ? WHERE id = ? AND user_id = ? AND data = ?`,
		updated, credential.ID, user.ID, previousCredential)
	if err != nil {
		storageError(w)
		return
	}
	if rows, err := changed.RowsAffected(); err != nil || rows != 1 {
		passkeyError(w)
		return
	}
	if digest := s.cookieDigest(r, sessionCookie); digest != nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE token_digest = ?`, digest); err != nil {
			storageError(w)
			return
		}
	}
	result, token, err := newSession(ctx, tx, user.User, s.now().UTC())
	if err != nil {
		storageError(w)
		return
	}
	if err := tx.Commit(); err != nil {
		storageError(w)
		return
	}
	s.writeCookie(w, sessionCookie, token, "/", sessionLifetime)
	writeJSON(w, http.StatusOK, result)
}

func (s *Service) saveChallenge(w http.ResponseWriter, r *http.Request, cookie, kind string, proof ceremony) error {
	token, err := randomToken()
	if err != nil {
		return err
	}
	data, err := json.Marshal(proof)
	if err != nil {
		return err
	}
	ctx := r.Context()
	now := s.now().UTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM challenges WHERE expires_at <= ? OR token_digest = ?`, now.Unix(), s.cookieDigest(r, cookie)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO challenges (token_digest, kind, data, expires_at) VALUES (?, ?, ?, ?)`,
		tokenDigest(token), kind, data, now.Add(challengeLifetime).Unix()); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.writeCookie(w, cookie, token, passkeyPath, challengeLifetime)
	return nil
}

func (s *Service) consumeChallenge(w http.ResponseWriter, r *http.Request, cookie, kind string) (ceremony, error) {
	var proof ceremony
	digest := s.cookieDigest(r, cookie)
	s.writeCookie(w, cookie, "", passkeyPath, -1)
	if digest == nil {
		return proof, sql.ErrNoRows
	}
	var data []byte
	err := s.db.QueryRowContext(r.Context(), `DELETE FROM challenges WHERE token_digest = ? AND kind = ? AND expires_at > ? RETURNING data`,
		digest, kind, s.now().Unix()).Scan(&data)
	if err != nil {
		return proof, err
	}
	err = json.Unmarshal(data, &proof)
	return proof, err
}

func (s *Service) userCredentials(ctx context.Context, userID string) ([]webauthn.Credential, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT data FROM credentials WHERE user_id = ?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var credentials []webauthn.Credential
	for rows.Next() {
		var data []byte
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var credential webauthn.Credential
		if err := json.Unmarshal(data, &credential); err != nil {
			return nil, err
		}
		credentials = append(credentials, credential)
	}
	return credentials, rows.Err()
}

func registrationError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		invalidInvitation(w)
	case errors.Is(err, errRecentVerification):
		writeAuthError(w, http.StatusForbidden, "RECENT_VERIFICATION_REQUIRED", "Sign in again before adding a passkey.")
	case errors.Is(err, errActiveSession):
		writeAuthError(w, http.StatusConflict, "SESSION_ACTIVE", "Sign out before accepting an invitation.")
	case errors.Is(err, errCredentialRegistered):
		writeAuthError(w, http.StatusConflict, "PASSKEY_EXISTS", "This passkey is already registered.")
	default:
		storageError(w)
	}
}

func challengeError(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		writeAuthError(w, http.StatusUnauthorized, "CHALLENGE_NOT_FOUND", "Start a new passkey request.")
		return
	}
	storageError(w)
}

func passkeyError(w http.ResponseWriter) {
	writeAuthError(w, http.StatusUnauthorized, "PASSKEY_VERIFICATION_FAILED", "Could not verify the passkey.")
}
