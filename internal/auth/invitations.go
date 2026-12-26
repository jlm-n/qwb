package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
)

var (
	ErrAlreadyBootstrapped = errors.New("QWB already has an account")
	ErrAccountNotFound     = errors.New("QWB account not found")
	usernamePattern        = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{2,29}$`)
)

const recoveryLifetime = 15 * time.Minute

type invitationResponse struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// Bootstrap issues the initial administrator invitation only while no QWB accounts exist.
func (s *Service) Bootstrap(username string) (string, error) {
	username = strings.ToLower(strings.TrimSpace(username))
	if !usernamePattern.MatchString(username) {
		return "", errors.New("use a username with 3–30 letters, numbers, dots, hyphens, or underscores")
	}
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var existing bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM users)`).Scan(&existing); err != nil {
		return "", err
	}
	if existing {
		return "", ErrAlreadyBootstrapped
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM invitations WHERE role = 'admin'`); err != nil {
		return "", err
	}
	invitation, err := issueInvitation(ctx, tx, username, "admin", s.now().UTC())
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return invitation.Token, nil
}

// Recovery issues a short-lived passkey enrollment link for an existing account.
// Completing it revokes old sessions and preserves the account's existing passkeys.
func (s *Service) Recovery(username string) (string, error) {
	username = strings.ToLower(strings.TrimSpace(username))
	if !usernamePattern.MatchString(username) {
		return "", errors.New("use a username with 3–30 letters, numbers, dots, hyphens, or underscores")
	}
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var user User
	err = tx.QueryRowContext(ctx, `SELECT id, username, role FROM users WHERE username = ?`, username).Scan(&user.ID, &user.Username, &user.Role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrAccountNotFound
	}
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	if _, err := tx.ExecContext(ctx, `DELETE FROM invitations WHERE expires_at <= ? OR user_id = ? OR username = ?`,
		now.Unix(), user.ID, user.Username); err != nil {
		return "", err
	}
	invitation, err := insertInvitation(ctx, tx, user, now.Add(recoveryLifetime), true)
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return invitation.Token, nil
}

func issueInvitation(ctx context.Context, tx *sql.Tx, username, role string, now time.Time) (invitationResponse, error) {
	id, err := randomToken()
	if err != nil {
		return invitationResponse{}, err
	}
	return insertInvitation(ctx, tx, User{ID: id, Username: username, Role: role}, now.Add(invitationLifetime), false)
}

func insertInvitation(ctx context.Context, tx *sql.Tx, user User, expires time.Time, recovery bool) (invitationResponse, error) {
	token, err := randomToken()
	if err != nil {
		return invitationResponse{}, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO invitations (token_digest, user_id, username, role, expires_at, recovery) VALUES (?, ?, ?, ?, ?, ?)`,
		tokenDigest(token), user.ID, user.Username, user.Role, expires.Unix(), recovery)
	return invitationResponse{Token: token, ExpiresAt: expires}, err
}

func (s *Service) createInvitation(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
	}
	if !readBody(w, r, &body) {
		return
	}
	username := strings.ToLower(strings.TrimSpace(body.Username))
	if !usernamePattern.MatchString(username) {
		writeAuthError(w, http.StatusBadRequest, "INVALID_USERNAME", "Use 3–30 letters, numbers, dots, hyphens, or underscores, starting with a letter or number.")
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		storageError(w)
		return
	}
	defer tx.Rollback()
	now := s.now().UTC()
	session, err := readSession(ctx, tx, s.cookieDigest(r, sessionCookie), now.Unix())
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeAuthError(w, http.StatusUnauthorized, "SESSION_REQUIRED", "Sign in to QWB to continue.")
		return
	case err != nil:
		storageError(w)
		return
	case session.User.Role != "admin":
		writeAuthError(w, http.StatusForbidden, "FORBIDDEN", "Only a QWB administrator can create invitations.")
		return
	case session.Session.verifiedAt < now.Add(-recentVerification).Unix():
		writeAuthError(w, http.StatusForbidden, "RECENT_VERIFICATION_REQUIRED", "Sign in again with your passkey before creating invitations.")
		return
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE username = ?)`, username).Scan(&exists); err != nil {
		storageError(w)
		return
	}
	if exists {
		writeAuthError(w, http.StatusConflict, "USERNAME_TAKEN", "This username already has a QWB account.")
		return
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM invitations WHERE expires_at <= ? OR username = ?`, now.Unix(), username); err != nil {
		storageError(w)
		return
	}
	invitation, err := issueInvitation(ctx, tx, username, "member", now)
	if err != nil {
		storageError(w)
		return
	}
	if err := tx.Commit(); err != nil {
		storageError(w)
		return
	}
	writeJSON(w, http.StatusOK, invitation)
}

func (s *Service) exchangeInvitation(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if !readBody(w, r, &body) {
		return
	}
	if !validToken(body.Token) {
		invalidInvitation(w)
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		storageError(w)
		return
	}
	defer tx.Rollback()
	now := s.now().UTC()
	if _, err = readSession(ctx, tx, s.cookieDigest(r, sessionCookie), now.Unix()); !errors.Is(err, sql.ErrNoRows) {
		if err != nil {
			storageError(w)
		} else {
			writeAuthError(w, http.StatusConflict, "SESSION_ACTIVE", "Sign out before accepting an invitation.")
		}
		return
	}

	digest := tokenDigest(body.Token)
	if grant := s.cookieDigest(r, grantCookie); grant != nil {
		// A retry from the original browser can resume an unexpired exchange.
		var matches bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM invitations WHERE token_digest = ? AND grant_digest = ?
            AND expires_at > ? AND grant_expires_at > ?)`, digest, grant, now.Unix(), now.Unix()).Scan(&matches)
		if err != nil {
			storageError(w)
			return
		}
		if matches {
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
			return
		}
	}
	grant, err := randomToken()
	if err != nil {
		storageError(w)
		return
	}
	var expires int64
	err = tx.QueryRowContext(ctx, `UPDATE invitations SET grant_digest = ?, grant_expires_at = MIN(expires_at, ?)
        WHERE token_digest = ? AND expires_at > ? AND grant_digest IS NULL RETURNING grant_expires_at`,
		tokenDigest(grant), now.Add(grantLifetime).Unix(), digest, now.Unix()).Scan(&expires)
	if errors.Is(err, sql.ErrNoRows) {
		invalidInvitation(w)
		return
	}
	if err != nil {
		storageError(w)
		return
	}
	if err := tx.Commit(); err != nil {
		storageError(w)
		return
	}
	s.writeCookie(w, grantCookie, grant, authPath, time.Duration(expires-now.Unix())*time.Second)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func invalidInvitation(w http.ResponseWriter) {
	writeAuthError(w, http.StatusUnauthorized, "INVALID_INVITATION", "This invitation is invalid, expired, or already used.")
}
