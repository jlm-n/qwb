package library

import (
	"context"
	"database/sql"
	"sync"
)

type catalogVersionReader struct {
	mu   sync.Mutex
	conn *sql.Conn
}

type catalogReadCache struct {
	gate    chan struct{}
	version int64
	value   catalog
}

func (s *Service) catalogVersion(ctx context.Context) (int64, error) {
	reader := &s.readVersion
	reader.mu.Lock()
	if reader.conn == nil {
		conn, err := s.db.Conn(ctx)
		if err != nil {
			reader.mu.Unlock()
			return 0, err
		}
		reader.conn = conn
	}
	// SQLite data_version is comparable only on the same connection. Keep a
	// dedicated reader shared by both catalogue and global search caches.
	conn := reader.conn
	reader.mu.Unlock()
	var version int64
	err := conn.QueryRowContext(ctx, "PRAGMA data_version").Scan(&version)
	return version, err
}

func (s *Service) closeCatalogVersion() {
	reader := &s.readVersion
	reader.mu.Lock()
	defer reader.mu.Unlock()
	if reader.conn != nil {
		_ = reader.conn.Close()
		reader.conn = nil
	}
}

// readCatalog returns an immutable snapshot for read handlers. Operations
// that edit a group's fields use the private snapshot returned by catalog.
func (s *Service) readCatalog(ctx context.Context, kind string) (catalog, error) {
	cache := s.readCatalogs[kind]
	if cache == nil {
		return s.catalog(ctx, kind)
	}
	select {
	case cache.gate <- struct{}{}:
		defer func() { <-cache.gate }()
	case <-ctx.Done():
		return catalog{}, ctx.Err()
	}
	version, err := s.catalogVersion(ctx)
	if err != nil {
		return catalog{}, err
	}
	if cache.value.groups != nil && cache.version == version {
		return cache.value, nil
	}
	value, err := s.catalog(ctx, kind)
	if err != nil {
		return catalog{}, err
	}
	// A commit during the load may have advanced the database past the
	// transaction's snapshot. Return that snapshot, but do not cache it.
	if current, err := s.catalogVersion(ctx); err == nil && current == version {
		cache.value, cache.version = value, version
	}
	return value, nil
}
