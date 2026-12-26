package monitoring

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

type column struct{ name, kind string }

var historySchema = [...]column{
	{"start", "INTEGER PRIMARY KEY"}, {"samples", "INTEGER NOT NULL"},
	{"download_bytes", "INTEGER"}, {"upload_bytes", "INTEGER"},
	{"total_torrents", "INTEGER NOT NULL"}, {"error_torrents", "INTEGER NOT NULL"},
	{"states", "TEXT NOT NULL"}, {"mounts", "TEXT"},
	{"download_speed_minimum", "INTEGER"}, {"download_speed_maximum", "INTEGER"},
	{"download_speed_sum", "REAL"}, {"download_speed_count", "INTEGER"},
	{"upload_speed_minimum", "INTEGER"}, {"upload_speed_maximum", "INTEGER"},
	{"upload_speed_sum", "REAL"}, {"upload_speed_count", "INTEGER"},
	{"gauge_at", "INTEGER"}, {"mount_at", "INTEGER"},
}

var sumColumns = []string{
	"samples", "download_bytes", "upload_bytes", "download_speed_sum", "download_speed_count",
	"upload_speed_sum", "upload_speed_count",
}
var minColumns = []string{"download_speed_minimum", "upload_speed_minimum"}
var maxColumns = []string{"download_speed_maximum", "upload_speed_maximum"}
var gaugeColumns = []string{"total_torrents", "error_torrents", "states", "gauge_at"}
var mountColumns = []string{"mounts", "mount_at"}

const historySelect = `
	SELECT start, samples, download_bytes, upload_bytes, total_torrents, error_torrents, states, mounts,
		download_speed_minimum, download_speed_maximum, download_speed_sum, download_speed_count,
		upload_speed_minimum, upload_speed_maximum, upload_speed_sum, upload_speed_count,
		COALESCE(gauge_at, start), COALESCE(mount_at, CASE WHEN mounts IS NOT NULL THEN start END)
`

func sqliteURL(path, mode string) (string, error) {
	if path == ":memory:" {
		return path, nil
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if mode == "rwc" {
		if err := os.MkdirAll(filepath.Dir(absolute), 0o700); err != nil {
			return "", err
		}
	}
	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(absolute)}
	query := url.Values{"mode": {mode}, "_pragma": {"busy_timeout(100)"}}
	if mode == "rwc" {
		query.Set("_txlock", "immediate")
	}
	uri.RawQuery = query.Encode()
	return uri.String(), nil
}

func openDatabase(path, mode string) (*sql.DB, error) {
	dsn, err := sqliteURL(path, mode)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	return db, nil
}

func openHistory(path string, at int64) (*sql.DB, trafficBaseline, error) {
	db, err := openDatabase(path, "rwc")
	if err != nil {
		return nil, trafficBaseline{}, err
	}
	if err := initializeHistory(db, at); err != nil {
		_ = db.Close()
		return nil, trafficBaseline{}, err
	}
	baseline, err := readBaseline(db)
	if err != nil {
		_ = db.Close()
		return nil, trafficBaseline{}, err
	}
	return db, baseline, nil
}

func initializeHistory(database *sql.DB, at int64) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var application, version int
	if err := tx.QueryRow("PRAGMA application_id").Scan(&application); err != nil {
		return err
	}
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	var otherTables int
	if err := tx.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'
		AND name NOT IN ('monitoring_baseline','monitoring_minutes','monitoring_hours','monitoring_days')`).Scan(&otherTables); err != nil {
		return err
	}
	if application != 0 || version > 1 || otherTables > 0 {
		return errors.New("unsupported QWB monitoring database")
	}

	_, err = tx.Exec(`CREATE TABLE IF NOT EXISTS monitoring_baseline (
		id INTEGER PRIMARY KEY CHECK(id = 1),
		state TEXT NOT NULL
	)`)
	if err != nil {
		return err
	}
	definitions := make([]string, 0, len(historySchema))
	for _, column := range historySchema {
		definitions = append(definitions, column.name+" "+column.kind)
	}
	for _, window := range windows {
		if _, err := tx.Exec("CREATE TABLE IF NOT EXISTS " + window.table + " (" + strings.Join(definitions, ", ") + ")"); err != nil {
			return err
		}
	}
	if version == 0 {
		if err := migrateHistory(tx, at); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = database.Exec("PRAGMA journal_mode = WAL")
	return err
}

func tableColumns(conn interface {
	Query(string, ...any) (*sql.Rows, error)
}, table string) (map[string]bool, error) {
	rows, err := conn.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns := make(map[string]bool)
	for rows.Next() {
		var id, required, primary int
		var name, kind string
		var defaultValue any
		if err := rows.Scan(&id, &name, &kind, &required, &defaultValue, &primary); err != nil {
			return nil, err
		}
		columns[name] = true
	}
	return columns, rows.Err()
}

func migrateHistory(tx *sql.Tx, at int64) error {
	existing, err := tableColumns(tx, "monitoring_minutes")
	if err != nil {
		return err
	}
	for _, column := range historySchema {
		if !existing[column.name] {
			if _, err := tx.Exec("ALTER TABLE monitoring_minutes ADD COLUMN " + column.name + " " + column.kind); err != nil {
				return err
			}
		}
	}
	for _, window := range windows[1:] {
		if err := backfill(tx, window, at); err != nil {
			return err
		}
	}
	_, err = tx.Exec("PRAGMA user_version = 1")
	return err
}

func historyNames() string {
	names := make([]string, 0, len(historySchema))
	for _, column := range historySchema {
		names = append(names, column.name)
	}
	return strings.Join(names, ", ")
}

func backfill(tx *sql.Tx, window window, at int64) error {
	var aggregates []string
	for _, item := range []struct {
		operation string
		names     []string
	}{{"SUM", sumColumns}, {"MIN", minColumns}, {"MAX", maxColumns}} {
		for _, name := range item.names {
			aggregates = append(aggregates, fmt.Sprintf("%s(%s) AS %s", item.operation, name, name))
		}
	}
	statement := fmt.Sprintf(`
		WITH buckets AS (
			SELECT start - (start %% ?) AS start, %s,
				MAX(start) AS latest, MAX(CASE WHEN mounts IS NOT NULL THEN start END) AS mount_sample
			FROM monitoring_minutes
			WHERE start BETWEEN ? AND ?
			GROUP BY start - (start %% ?)
		)
		INSERT INTO %s (%s)
		SELECT b.start, b.samples, b.download_bytes, b.upload_bytes, g.total_torrents, g.error_torrents, g.states, m.mounts,
			b.download_speed_minimum, b.download_speed_maximum, b.download_speed_sum, b.download_speed_count,
			b.upload_speed_minimum, b.upload_speed_maximum, b.upload_speed_sum, b.upload_speed_count,
			COALESCE(g.gauge_at, g.start), COALESCE(m.mount_at, m.start)
		FROM buckets b JOIN monitoring_minutes g ON g.start = b.latest
		LEFT JOIN monitoring_minutes m ON m.start = b.mount_sample
	`, strings.Join(aggregates, ", "), window.table, historyNames())
	_, err := tx.Exec(statement, window.width, window.first(at), bucketStart(at, minute), window.width)
	return err
}

func readBaseline(database *sql.DB) (trafficBaseline, error) {
	var baseline trafficBaseline
	var state string
	err := database.QueryRow("SELECT state FROM monitoring_baseline WHERE id = 1").Scan(&state)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return baseline, nil
	case err != nil:
		return baseline, err
	default:
		err = json.Unmarshal([]byte(state), &baseline)
		return baseline, err
	}
}

func persist(database *sql.DB, pending *sampledBucket, baseline trafficBaseline) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if pending != nil {
		for _, window := range windows {
			if err := writeBucket(tx, window, *pending); err != nil {
				return err
			}
		}
	}
	state, err := json.Marshal(baseline)
	if err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT OR REPLACE INTO monitoring_baseline (id, state) VALUES (1, ?)", string(state)); err != nil {
		return err
	}
	return tx.Commit()
}

func historyUpsert(table string) string {
	useGauge := "excluded.gauge_at >= COALESCE(gauge_at, start)"
	useMount := "excluded.mount_at IS NOT NULL AND excluded.mount_at >= COALESCE(mount_at, start)"
	var updates []string
	for _, name := range sumColumns {
		updates = append(updates, fmt.Sprintf("%[1]s = COALESCE(%[1]s + excluded.%[1]s, %[1]s, excluded.%[1]s)", name))
	}
	for _, item := range []struct {
		operation string
		names     []string
	}{{"MIN", minColumns}, {"MAX", maxColumns}} {
		for _, name := range item.names {
			updates = append(updates, fmt.Sprintf("%[1]s = COALESCE(%[2]s(%[1]s, excluded.%[1]s), %[1]s, excluded.%[1]s)", name, item.operation))
		}
	}
	for _, item := range []struct {
		condition string
		names     []string
	}{{useGauge, gaugeColumns}, {useMount, mountColumns}} {
		for _, name := range item.names {
			updates = append(updates, fmt.Sprintf("%[1]s = CASE WHEN %[2]s THEN excluded.%[1]s ELSE %[1]s END", name, item.condition))
		}
	}
	parameters := strings.TrimSuffix(strings.Repeat("?, ", len(historySchema)), ", ")
	return fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (start) DO UPDATE SET %s",
		table, historyNames(), parameters, strings.Join(updates, ", "))
}

var upserts = map[string]string{
	"minute": historyUpsert("monitoring_minutes"), "hour": historyUpsert("monitoring_hours"), "day": historyUpsert("monitoring_days"),
}

func speedValues(speed *speedSample) []any {
	if speed == nil {
		return []any{nil, nil, nil, nil}
	}
	return []any{speed.minimum, speed.maximum, speed.sum, speed.count}
}

func writeBucket(tx *sql.Tx, window window, bucket sampledBucket) error {
	states, err := json.Marshal(bucket.States)
	if err != nil {
		return err
	}
	var mountValue any
	if bucket.mounts != nil {
		mounts, err := json.Marshal(bucket.mounts)
		if err != nil {
			return err
		}
		mountValue = string(mounts)
	}
	arguments := []any{
		bucketStart(bucket.start, window.width), bucket.samples, bucket.downloadBytes, bucket.uploadBytes,
		bucket.TotalTorrents, bucket.ErrorTorrents, string(states), mountValue,
	}
	arguments = append(arguments, speedValues(bucket.downloadSpeed)...)
	arguments = append(arguments, speedValues(bucket.uploadSpeed)...)
	arguments = append(arguments, bucket.gaugeAt, bucket.mountAt)
	_, err = tx.Exec(upserts[window.period], arguments...)
	return err
}

type storedSpeed struct {
	minimum, maximum *int64
	sum              *float64
	count            *int64
}

func (stored storedSpeed) sample() *speedSample {
	if stored.minimum == nil || stored.maximum == nil || stored.sum == nil || stored.count == nil || *stored.count <= 0 {
		return nil
	}
	return &speedSample{minimum: *stored.minimum, maximum: *stored.maximum, sum: *stored.sum, count: *stored.count}
}

func readBuckets(ctx context.Context, database *sql.DB, window window, at int64) ([]sampledBucket, error) {
	rows, err := database.QueryContext(ctx, historySelect+" FROM "+window.table+" WHERE start BETWEEN ? AND ? ORDER BY start",
		window.first(at), bucketStart(at, window.width))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	buckets := make([]sampledBucket, 0)
	for rows.Next() {
		var bucket sampledBucket
		var download, upload storedSpeed
		var states string
		var mounts *string
		if err := rows.Scan(&bucket.start, &bucket.samples, &bucket.downloadBytes, &bucket.uploadBytes,
			&bucket.TotalTorrents, &bucket.ErrorTorrents, &states, &mounts,
			&download.minimum, &download.maximum, &download.sum, &download.count,
			&upload.minimum, &upload.maximum, &upload.sum, &upload.count, &bucket.gaugeAt, &bucket.mountAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(states), &bucket.States); err != nil {
			return nil, err
		}
		if mounts != nil {
			if err := json.Unmarshal([]byte(*mounts), &bucket.mounts); err != nil {
				return nil, err
			}
		}
		bucket.downloadSpeed = download.sample()
		bucket.uploadSpeed = upload.sample()
		buckets = append(buckets, bucket)
	}
	return buckets, rows.Err()
}
