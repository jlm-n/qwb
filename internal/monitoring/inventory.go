package monitoring

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/library"
)

type inventoryReader struct {
	database      *sql.DB
	path          string
	moviesDir     string
	tvShowsDir    string
	torrentSource string
	refresh       library.InventoryRefreshIntervals

	mu       sync.Mutex
	cachedAt time.Time
	cached   *Unassociated
}

func openInventory(options Options) (*inventoryReader, error) {
	path := strings.TrimSpace(options.InventoryPath)
	if path == "" || path == ":memory:" {
		return nil, nil
	}
	database, err := openDatabase(path, "ro")
	if err != nil {
		return nil, err
	}
	return &inventoryReader{
		database: database, path: path,
		moviesDir: rootDirectory(options.MoviesDir, "/movies"), tvShowsDir: rootDirectory(options.TVShowsDir, "/tvshows"),
		torrentSource: torrentSource(options.QBittorrentURL),
		refresh:       options.InventoryRefresh,
	}, nil
}

func rootDirectory(configured, fallback string) string {
	if configured == "" {
		return fallback
	}
	return filepath.Clean(configured)
}

func torrentSource(configured string) string {
	target, err := url.Parse(strings.TrimSpace(configured))
	if err != nil || target.Hostname() == "" {
		return ""
	}
	host, port := strings.ToLower(target.Hostname()), target.Port()
	if (target.Scheme == "http" && port == "80") || (target.Scheme == "https" && port == "443") {
		port = ""
	}
	if port != "" {
		host = net.JoinHostPort(host, port)
	} else if strings.ContainsRune(host, ':') {
		host = "[" + host + "]"
	}
	return target.Scheme + "://" + host + strings.TrimRight(target.EscapedPath(), "/")
}

func (reader *inventoryReader) report(ctx context.Context, at time.Time) (*Unassociated, error) {
	if reader == nil {
		return nil, nil
	}
	reader.mu.Lock()
	defer reader.mu.Unlock()
	if elapsed := at.Sub(reader.cachedAt); elapsed >= 0 && elapsed < 15*time.Second {
		return reader.cached, nil
	}
	if _, err := os.Stat(reader.path); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	report, err := reader.read(ctx, at)
	if err == nil {
		reader.cached = report
		reader.cachedAt = at
	}
	return report, err
}

type inventoryRoot struct {
	ID              string   `json:"id"`
	LastScanAt      *string  `json:"lastScanAt"`
	Stale           bool     `json:"stale"`
	Error           *string  `json:"error"`
	UnreadablePaths []string `json:"unreadablePaths"`
}

func (reader *inventoryReader) read(ctx context.Context, at time.Time) (*Unassociated, error) {
	tx, err := reader.database.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var hasRefresh bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='library_inventory_refresh')`).Scan(&hasRefresh); err != nil || !hasRefresh {
		return nil, err
	}

	var upstream string
	var completed *bool
	var refreshAt, refreshError *string
	err = tx.QueryRowContext(ctx, `
		SELECT configuration, json_extract(state, '$.inventory.complete'),
			json_extract(state, '$.lastRefreshedAt'), json_extract(state, '$.error')
		FROM library_inventory_refresh WHERE source='torrents'
	`).Scan(&upstream, &completed, &refreshAt, &refreshError)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if completed == nil || !*completed || refreshAt == nil || *refreshAt == "" ||
		(reader.torrentSource != "" && upstream != reader.torrentSource) {
		return nil, nil
	}

	roots, fsConfiguration, err := reader.readRoots(ctx, tx)
	if err != nil || len(roots) == 0 {
		return nil, err
	}
	valid, err := validInventoryLinks(ctx, tx, upstream, fsConfiguration)
	if err != nil || !valid {
		return nil, err
	}
	var result Unassociated
	first, second := roots[0].ID, ""
	if len(roots) > 1 {
		second = roots[1].ID
	}
	if err := countUnassociated(ctx, tx, first, second, &result); err != nil {
		return nil, err
	}
	torrentAt, validTime := time.Parse(time.RFC3339Nano, *refreshAt)
	result.Stale = len(roots) < 2 || refreshError != nil && *refreshError != "" ||
		validTime != nil || reader.overdue("torrents", torrentAt, at)
	oldest := torrentAt
	for _, root := range roots {
		rootAt, err := time.Parse(time.RFC3339Nano, *root.LastScanAt)
		if err != nil {
			validTime = err
		}
		if err != nil || root.Stale || (root.Error != nil && *root.Error != "") ||
			len(root.UnreadablePaths) > 0 || reader.overdue(root.ID, rootAt, at) {
			result.Stale = true
		}
		if rootAt.Before(oldest) {
			oldest = rootAt
		}
	}
	if validTime == nil {
		ms := oldest.UnixMilli()
		result.AsOf = &ms
	}
	return &result, tx.Commit()
}

func (reader *inventoryReader) overdue(source string, refreshedAt, now time.Time) bool {
	maximumAge := reader.refresh.MaximumAge(source)
	return maximumAge > 0 && now.After(refreshedAt.Add(maximumAge))
}

func (reader *inventoryReader) readRoots(ctx context.Context, tx *sql.Tx) ([]inventoryRoot, string, error) {
	var filesystemConfiguration string
	var savedRoots *string
	err := tx.QueryRowContext(ctx, `
		SELECT configuration, json_extract(state, '$.roots')
		FROM library_inventory_refresh WHERE source = 'filesystem'
	`).Scan(&filesystemConfiguration, &savedRoots)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, "", err
	}
	indexed := make(map[string]inventoryRoot)
	if savedRoots != nil {
		var roots []inventoryRoot
		if err := json.Unmarshal([]byte(*savedRoots), &roots); err != nil {
			return nil, "", err
		}
		for _, root := range roots {
			indexed[root.ID] = root
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, configuration, last_scan_at FROM roots WHERE id IN ('movies', 'tvshows') ORDER BY id`)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	roots := make([]inventoryRoot, 0, 2)
	for rows.Next() {
		var id, configuration, lastScan string
		if err := rows.Scan(&id, &configuration, &lastScan); err != nil {
			return nil, "", err
		}
		var paths []string
		if err := json.Unmarshal([]byte(configuration), &paths); err != nil || len(paths) < 2 {
			continue
		}
		expectedPath := reader.moviesDir
		if id == "tvshows" {
			expectedPath = reader.tvShowsDir
		}
		if paths[0] != expectedPath {
			continue
		}
		root, saved := indexed[id]
		if !saved {
			root = inventoryRoot{ID: id, LastScanAt: &lastScan}
		}
		if root.LastScanAt != nil && *root.LastScanAt != "" {
			roots = append(roots, root)
		}
	}
	return roots, filesystemConfiguration, rows.Err()
}

func validInventoryLinks(ctx context.Context, tx *sql.Tx, upstream, filesystem string) (bool, error) {
	var configuration string
	err := tx.QueryRowContext(ctx, "SELECT configuration FROM library_inventory_refresh WHERE source='links'").Scan(&configuration)
	if err == nil {
		var parts []string
		err := json.Unmarshal([]byte(configuration), &parts)
		return err == nil && len(parts) == 2 && parts[1] == upstream && (filesystem == "" || parts[0] == filesystem), nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	err = tx.QueryRowContext(ctx, "SELECT configuration FROM library_inventory_refresh WHERE source='pending-torrents'").Scan(&configuration)
	if errors.Is(err, sql.ErrNoRows) {
		return true, nil
	}
	return configuration == upstream, err
}

func countUnassociated(ctx context.Context, tx *sql.Tx, first, second string, report *Unassociated) error {
	columns, err := tableColumns(tx, "roots")
	if err != nil {
		return err
	}
	files, err := tableColumns(tx, "files")
	if err != nil {
		return err
	}
	statement := `SELECT COALESCE(SUM(size), 0), COUNT(*) FROM (
		SELECT f.size FROM roots r JOIN files f ON f.root=r.id
		WHERE r.id IN (?, ?) AND f.association='unassociated'`
	if files["stale"] {
		statement += " AND f.stale=0"
	}
	arguments := []any{first, second}
	if columns["generation"] {
		statement += ` AND r.generation IS NULL
			UNION ALL
			SELECT f.size FROM roots r JOIN inventory_files f ON f.root=r.id AND f.generation=r.generation
			WHERE r.id IN (?, ?) AND f.association='unassociated' AND f.stale=0`
		arguments = append(arguments, first, second)
	}
	return tx.QueryRowContext(ctx, statement+")", arguments...).Scan(&report.Bytes, &report.FileCount)
}
