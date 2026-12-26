package library

import (
	"context"
	"database/sql"
	"time"
)

// Metadata writes reserve the SQLite write lock before reading any state
// used to validate the update. A deferred transaction can race a concurrent
// inventory publication and fail when upgrading its stale read snapshot.
func (s *Service) beginWrite(ctx context.Context) (*sql.Conn, func(), error) {
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return nil, nil, err
	}
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	return conn, func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer cancel()
		_, _ = conn.ExecContext(cleanup, "ROLLBACK")
		_ = conn.Close()
	}, nil
}

func commitWrite(ctx context.Context, conn *sql.Conn) error {
	_, err := conn.ExecContext(ctx, "COMMIT")
	return err
}
