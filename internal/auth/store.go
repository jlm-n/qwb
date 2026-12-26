package auth

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
	_ "modernc.org/sqlite"
)

const schema = `
CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member'))
);
CREATE TABLE credentials (
    id BLOB PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data BLOB NOT NULL
);
CREATE INDEX credentials_user ON credentials(user_id);
CREATE TABLE sessions (
    token_digest BLOB PRIMARY KEY NOT NULL,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    verified_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE invitations (
    token_digest BLOB PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    expires_at INTEGER NOT NULL,
    grant_digest BLOB UNIQUE,
    grant_expires_at INTEGER
);
CREATE TABLE challenges (
    token_digest BLOB PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    data BLOB NOT NULL,
    expires_at INTEGER NOT NULL
);
PRAGMA application_id = 1364673095;
PRAGMA user_version = 1;
`

const storeApplicationID = 1364673095

const recoveryMigration = `
ALTER TABLE invitations ADD COLUMN recovery INTEGER NOT NULL DEFAULT 0 CHECK (recovery IN (0, 1));
PRAGMA user_version = 2;
`

func openStore(path string) (*sql.DB, error) {
	if path == "" {
		return nil, errors.New("QWB Go authentication needs a database path")
	}
	if path != ":memory:" {
		var err error
		path, err = filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return nil, err
		}
		file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return nil, err
		}
		if err = file.Close(); err != nil {
			return nil, err
		}
		fileURL := url.URL{Scheme: "file", Path: filepath.ToSlash(path)}
		path = fileURL.String()
	}

	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err = initializeStore(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func initializeStore(db *sql.DB) error {
	if _, err := db.Exec(`PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON`); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var applicationID, version int
	if err := tx.QueryRow(`PRAGMA application_id`).Scan(&applicationID); err != nil {
		return err
	}
	if err := tx.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	switch {
	case (version == 1 || version == 2) && applicationID == storeApplicationID:
	case version == 0 && applicationID == 0:
		var tables int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'`).Scan(&tables); err != nil {
			return err
		}
		if tables != 0 {
			return errors.New("QWB Go authentication requires a separate database")
		}
		if _, err := tx.Exec(schema); err != nil {
			return err
		}
		version = 1
	default:
		return errors.New("unsupported QWB Go authentication database")
	}
	if version == 1 {
		if _, err := tx.Exec(recoveryMigration); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = db.Exec(`PRAGMA journal_mode = WAL`)
	return err
}

type authSession struct {
	ID         string    `json:"id"`
	UserID     string    `json:"userId"`
	CreatedAt  time.Time `json:"createdAt"`
	ExpiresAt  time.Time `json:"expiresAt"`
	verifiedAt int64
}

type sessionResponse struct {
	Session authSession `json:"session"`
	User    User        `json:"user"`
}

func readSession(ctx context.Context, db databaseReader, digest []byte, now int64) (sessionResponse, error) {
	var result sessionResponse
	var expires int64
	err := db.QueryRowContext(ctx, `SELECT s.id, s.user_id, s.verified_at, s.expires_at, u.username, u.name, u.role
        FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token_digest = ? AND s.expires_at > ?`, digest, now).
		Scan(&result.Session.ID, &result.Session.UserID, &result.Session.verifiedAt, &expires, &result.User.Username, &result.User.Name, &result.User.Role)
	if err != nil {
		return sessionResponse{}, err
	}
	result.User.ID = result.Session.UserID
	result.Session.CreatedAt = time.Unix(result.Session.verifiedAt, 0).UTC()
	result.Session.ExpiresAt = time.Unix(expires, 0).UTC()
	return result, nil
}

func newSession(ctx context.Context, tx *sql.Tx, user User, now time.Time) (sessionResponse, string, error) {
	token, err := randomToken()
	if err != nil {
		return sessionResponse{}, "", err
	}
	id, err := randomToken()
	if err != nil {
		return sessionResponse{}, "", err
	}
	expires := now.Add(sessionLifetime)
	if _, err = tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ?`, now.Unix()); err != nil {
		return sessionResponse{}, "", err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO sessions (token_digest, id, user_id, verified_at, expires_at) VALUES (?, ?, ?, ?, ?)`,
		tokenDigest(token), id, user.ID, now.Unix(), expires.Unix()); err != nil {
		return sessionResponse{}, "", err
	}
	return sessionResponse{
		Session: authSession{ID: id, UserID: user.ID, CreatedAt: now, ExpiresAt: expires, verifiedAt: now.Unix()},
		User:    user,
	}, token, nil
}

type databaseReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type registrationSubject struct {
	User
	recovery bool
}

func readGrant(ctx context.Context, db databaseReader, digest []byte, now int64) (registrationSubject, error) {
	var subject registrationSubject
	err := db.QueryRowContext(ctx, `SELECT i.user_id, COALESCE(u.username, i.username), COALESCE(u.name, i.username),
        COALESCE(u.role, i.role), i.recovery FROM invitations i
        LEFT JOIN users u ON i.recovery = 1 AND u.id = i.user_id
        WHERE i.grant_digest = ? AND i.expires_at > ? AND i.grant_expires_at > ? AND (i.recovery = 0 OR u.id IS NOT NULL)`,
		digest, now, now).Scan(&subject.ID, &subject.Username, &subject.Name, &subject.Role, &subject.recovery)
	return subject, err
}

func storeCredential(ctx context.Context, tx *sql.Tx, userID string, credential *webauthn.Credential) error {
	data, err := json.Marshal(credential)
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO credentials (id, user_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING`, credential.ID, userID, data)
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err == nil && rows == 0 {
		return errCredentialRegistered
	}
	return err
}
