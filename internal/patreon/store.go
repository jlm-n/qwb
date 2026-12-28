package patreon

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/downloadqueue"
	_ "modernc.org/sqlite"
)

const schema = `
PRAGMA application_id = 1364676692;
CREATE TABLE patreon_sources (
	id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
	label TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL,
	paused INTEGER NOT NULL, entry_limit INTEGER NOT NULL, interval_seconds INTEGER NOT NULL,
	last_checked_at TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
	refresh_status TEXT NOT NULL DEFAULT '', refresh_automatic INTEGER NOT NULL DEFAULT 0,
	folder_revision INTEGER NOT NULL DEFAULT 0, schedule_revision INTEGER NOT NULL DEFAULT 0,
	last_automatic_at INTEGER NOT NULL DEFAULT 0, baselined INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE patreon_posts (
	source_id INTEGER NOT NULL REFERENCES patreon_sources(id) ON DELETE CASCADE,
	id TEXT NOT NULL, title TEXT NOT NULL, air_date TEXT NOT NULL,
	files TEXT NOT NULL DEFAULT '[]', automatic_seen INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (source_id, id)
);
CREATE INDEX patreon_posts_by_id ON patreon_posts(id);
CREATE TABLE patreon_pending (
	source_id INTEGER NOT NULL, post_id TEXT NOT NULL,
	PRIMARY KEY (source_id, post_id),
	FOREIGN KEY (source_id, post_id) REFERENCES patreon_posts(source_id, id) ON DELETE CASCADE
);
PRAGMA user_version = 1;`

const sourceColumns = `id,url,label,title,folder,paused,entry_limit,interval_seconds,last_checked_at,last_error,
	refresh_status,refresh_automatic,folder_revision,schedule_revision,baselined`

type Source struct {
	ID              int64  `json:"id"`
	URL             string `json:"url"`
	Label           string `json:"label"`
	Title           string `json:"title,omitempty"`
	Folder          string `json:"folder"`
	Paused          bool   `json:"paused"`
	Limit           int    `json:"limit"`
	IntervalSeconds int    `json:"intervalSeconds"`
	LastCheckedAt   string `json:"lastCheckedAt,omitempty"`
	LastError       string `json:"lastError,omitempty"`
	RefreshStatus   string `json:"refreshStatus,omitempty"`
	Refreshing      bool   `json:"refreshing"`

	refreshAutomatic bool
	folderRevision   int64
	scheduleRevision int64
	baselined        bool
}

type sourceInput struct {
	URL             *string `json:"url"`
	Label           *string `json:"label"`
	Folder          *string `json:"folder"`
	Paused          *bool   `json:"paused"`
	Limit           *int    `json:"limit"`
	IntervalSeconds *int    `json:"intervalSeconds"`
}

type Post struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	URL        string   `json:"url"`
	AirDate    string   `json:"airDate,omitempty"`
	Downloaded bool     `json:"downloaded"`
	Files      []string `json:"files,omitempty"`
}

func openStore(database string) (*sql.DB, error) {
	if database == "" {
		return nil, errors.New("Patreon requires a database path")
	}
	absolute, err := filepath.Abs(database)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(absolute), 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(absolute, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	fileURL := url.URL{Scheme: "file", Path: filepath.ToSlash(absolute), RawQuery: "_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", fileURL.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := initStore(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	if _, err := db.Exec("PRAGMA journal_mode = WAL"); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func initStore(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var id, version int
	if err := tx.QueryRow("PRAGMA application_id").Scan(&id); err != nil {
		return err
	}
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch {
	case id == 0 && version == 0:
		var count int
		if err := tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").Scan(&count); err != nil {
			return err
		}
		if count != 0 {
			return errors.New("Patreon requires a dedicated database")
		}
		if _, err := tx.Exec(schema); err != nil {
			return err
		}
	case id == 1364676692 && version == 1:
	default:
		return errors.New("unsupported Patreon database")
	}
	if _, err := tx.Exec(`UPDATE patreon_sources SET refresh_status='failed',last_error='The refresh was interrupted.'
		WHERE refresh_status IN ('queued','running')`); err != nil {
		return err
	}
	return tx.Commit()
}

type rowScanner interface{ Scan(...any) error }

type queryRower interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func scanSource(row rowScanner) (Source, error) {
	var source Source
	err := row.Scan(&source.ID, &source.URL, &source.Label, &source.Title, &source.Folder, &source.Paused, &source.Limit,
		&source.IntervalSeconds, &source.LastCheckedAt, &source.LastError, &source.RefreshStatus, &source.refreshAutomatic,
		&source.folderRevision, &source.scheduleRevision, &source.baselined)
	if errors.Is(err, sql.ErrNoRows) {
		err = downloadqueue.ErrNotFound
	}
	source.Refreshing = source.RefreshStatus == "queued" || source.RefreshStatus == "running"
	return source, err
}

func readSource(ctx context.Context, db queryRower, id int64) (Source, error) {
	return scanSource(db.QueryRowContext(ctx, "SELECT "+sourceColumns+" FROM patreon_sources WHERE id=?", id))
}

func (s *Service) listSources(ctx context.Context) ([]Source, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+sourceColumns+` FROM patreon_sources
		ORDER BY coalesce(nullif(label,''),nullif(title,''),url) COLLATE NOCASE,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sources := []Source{}
	for rows.Next() {
		source, err := scanSource(rows)
		if err != nil {
			return nil, err
		}
		sources = append(sources, source)
	}
	return sources, rows.Err()
}

func (s *Service) saveSource(ctx context.Context, id int64, input sourceInput) (Source, error) {
	s.mutation.Lock()
	defer s.mutation.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	var old Source
	if id == 0 {
		old = Source{Limit: 10, Paused: true}
	} else if old, err = readSource(ctx, tx, id); err != nil {
		return Source{}, err
	}
	source := old
	if err := applySourceInput(&source, input); err != nil {
		return Source{}, err
	}
	if id != 0 && old.URL != source.URL {
		return Source{}, failure(409, "The URL of an existing Patreon source cannot be changed.")
	}
	if source.Folder != "" && source.Folder != old.Folder {
		if err := checkFolder(ctx, tx, id, source.Folder); err != nil {
			return Source{}, err
		}
	}
	if id != 0 && source.Folder != old.Folder {
		active, err := s.queue.HasActive(ctx, Provider, strconv.FormatInt(id, 10), "")
		if err != nil {
			return Source{}, err
		}
		if active {
			return Source{}, failure(409, "Wait for the source’s downloads to finish before changing its folder.")
		}
	}
	if id == 0 {
		var count int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM patreon_sources").Scan(&count); err != nil {
			return Source{}, err
		}
		if count >= 1000 {
			return Source{}, failure(409, "The maximum number of Patreon sources has been reached.")
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO patreon_sources (url,label,folder,paused,entry_limit,interval_seconds)
			VALUES(?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING RETURNING id`, source.URL, source.Label, source.Folder,
			source.Paused, source.Limit, source.IntervalSeconds).Scan(&source.ID)
		if errors.Is(err, sql.ErrNoRows) {
			err = failure(409, "This Patreon source already exists.")
		}
	} else {
		if old.Folder != source.Folder {
			source.folderRevision++
		}
		if old.Folder != source.Folder || old.Paused != source.Paused || old.Limit != source.Limit || old.IntervalSeconds != source.IntervalSeconds {
			source.scheduleRevision++
		}
		if old.Limit < source.Limit {
			// Increasing the window can expose old posts. Keep the pending work
			// already discovered and baseline the larger window before adding more.
			source.baselined = false
		}
		_, err = tx.ExecContext(ctx, `UPDATE patreon_sources SET label=?,folder=?,paused=?,entry_limit=?,interval_seconds=?,
			folder_revision=?,schedule_revision=?,baselined=? WHERE id=?`, source.Label, source.Folder, source.Paused,
			source.Limit, source.IntervalSeconds, source.folderRevision, source.scheduleRevision, source.baselined, id)
	}
	if err != nil {
		return Source{}, err
	}
	return source, tx.Commit()
}

func applySourceInput(source *Source, input sourceInput) error {
	if input.URL != nil {
		canonical, err := canonicalSourceURL(*input.URL)
		if err != nil {
			return failure(400, err.Error())
		}
		source.URL = canonical
	}
	if source.URL == "" {
		return failure(400, "Enter a Patreon creator URL.")
	}
	if input.Label != nil {
		source.Label = strings.TrimSpace(*input.Label)
		if len(source.Label) > 200 {
			return failure(400, "The source label must be at most 200 bytes.")
		}
	}
	if input.Folder != nil {
		source.Folder = strings.TrimSpace(*input.Folder)
		if source.Folder != "" {
			if err := validateFolder(source.Folder); err != nil {
				return failure(400, err.Error())
			}
		}
	}
	if input.Paused != nil {
		source.Paused = *input.Paused
	}
	if input.Limit != nil {
		source.Limit = *input.Limit
		if source.Limit < 1 || source.Limit > 100 {
			return failure(400, "The post limit must be between 1 and 100.")
		}
	}
	if input.IntervalSeconds != nil {
		source.IntervalSeconds = *input.IntervalSeconds
		if source.IntervalSeconds < 0 || source.IntervalSeconds > 31_536_000 {
			return failure(400, "The refresh interval must be between 0 and 31536000 seconds.")
		}
	}
	return nil
}

func checkFolder(ctx context.Context, tx *sql.Tx, id int64, folder string) error {
	rows, err := tx.QueryContext(ctx, "SELECT folder FROM patreon_sources WHERE id<>? AND folder<>''", id)
	if err != nil {
		return err
	}
	defer rows.Close()
	folder = strings.ToLower(folder) + "/"
	for rows.Next() {
		var used string
		if err := rows.Scan(&used); err != nil {
			return err
		}
		used = strings.ToLower(used) + "/"
		if strings.HasPrefix(folder, used) || strings.HasPrefix(used, folder) {
			return failure(409, "This folder overlaps another Patreon source.")
		}
	}
	return rows.Err()
}

func scanPost(row rowScanner) (Post, error) {
	var post Post
	var files string
	err := row.Scan(&post.ID, &post.Title, &post.AirDate, &files)
	if errors.Is(err, sql.ErrNoRows) {
		return Post{}, downloadqueue.ErrNotFound
	}
	if err != nil {
		return Post{}, err
	}
	if err := json.Unmarshal([]byte(files), &post.Files); err != nil {
		return Post{}, err
	}
	post.URL, post.Downloaded = patreonPostURL(post.ID), len(post.Files) > 0
	return post, nil
}

func readPost(ctx context.Context, db queryRower, sourceID int64, id string) (Post, error) {
	return scanPost(db.QueryRowContext(ctx, "SELECT id,title,air_date,files FROM patreon_posts WHERE source_id=? AND id=?", sourceID, id))
}

func (s *Service) listPosts(ctx context.Context, sourceID int64) ([]Post, error) {
	if _, err := readSource(ctx, s.db, sourceID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id,title,air_date,files FROM patreon_posts
		WHERE source_id=? ORDER BY air_date DESC,length(id) DESC,id DESC`, sourceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	posts := []Post{}
	for rows.Next() {
		post, err := scanPost(rows)
		if err != nil {
			return nil, err
		}
		posts = append(posts, post)
	}
	return posts, rows.Err()
}

func (s *Service) recordRefresh(ctx context.Context, source Source, title string, posts []postMetadata, refreshErr error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	current, err := readSource(ctx, tx, source.ID)
	if err != nil {
		return err
	}
	if current.RefreshStatus != "running" {
		return tx.Commit()
	}
	automatic := source.refreshAutomatic && source.scheduleRevision == current.scheduleRevision && !current.Paused
	var message string
	status := "succeeded"
	if refreshErr != nil {
		status, message = "failed", refreshErr.Error()
	}
	if refreshErr == nil {
		for _, post := range posts {
			if !validPostID(post.ID) {
				continue
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO patreon_posts(source_id,id,title,air_date) VALUES(?,?,?,?)
				ON CONFLICT(source_id,id) DO UPDATE SET title=excluded.title,
				air_date=coalesce(nullif(excluded.air_date,''),patreon_posts.air_date)`, source.ID, post.ID, post.Title, post.AirDate); err != nil {
				return err
			}
			if !automatic {
				continue
			}
			if current.baselined {
				if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO patreon_pending(source_id,post_id)
					SELECT source_id,id FROM patreon_posts WHERE source_id=? AND id=? AND automatic_seen=0 AND files='[]'`, source.ID, post.ID); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "UPDATE patreon_posts SET automatic_seen=1 WHERE source_id=? AND id=?", source.ID, post.ID); err != nil {
				return err
			}
		}
	}
	now := time.Now().UTC()
	if _, err := tx.ExecContext(ctx, `UPDATE patreon_sources SET title=coalesce(nullif(?,''),title),refresh_status=?,
		last_error=?,last_checked_at=?, last_automatic_at=CASE WHEN ? THEN ? ELSE last_automatic_at END,
		baselined=CASE WHEN ? THEN 1 ELSE baselined END WHERE id=?`, title, status, message,
		now.Format(time.RFC3339), source.refreshAutomatic, now.Unix(), automatic && refreshErr == nil, source.ID); err != nil {
		return err
	}
	return tx.Commit()
}
