// Package downloadqueue stores download jobs independently of the provider
// that resolves and downloads their media.
package downloadqueue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

const (
	Queued    = "queued"
	Running   = "running"
	Retrying  = "retrying"
	Succeeded = "succeeded"
	Failed    = "failed"
	Cancelled = "cancelled"

	MaxActiveJobs = 512
)

var (
	ErrNotFound = errors.New("Download job not found.")
	ErrConflict = errors.New("The download job is in a different state.")
	ErrFull     = errors.New("The download queue is full.")
)

type Job struct {
	ID          int64           `json:"id"`
	Provider    string          `json:"provider"`
	SourceKey   string          `json:"sourceKey"`
	ItemID      string          `json:"itemId"`
	Title       string          `json:"title,omitempty"`
	SourceTitle string          `json:"sourceTitle,omitempty"`
	Status      string          `json:"status"`
	Phase       string          `json:"phase,omitempty"`
	Error       string          `json:"error,omitempty"`
	Progress    *float64        `json:"progress,omitempty"`
	Attempt     int             `json:"attempt"`
	MaxAttempts int             `json:"maxAttempts"`
	Automatic   bool            `json:"automatic,omitempty"`
	Skipped     bool            `json:"skipped,omitempty"`
	RetryAt     *time.Time      `json:"retryAt,omitempty"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
	Payload     json.RawMessage `json:"-"`
}

type Outcome struct {
	Status  string
	Error   string
	Skipped bool
	RetryAt *time.Time
}

type jobProgress struct {
	phase string
	value *float64
}

type Queue struct {
	db       *sql.DB
	mu       sync.Mutex
	progress map[int64]jobProgress
}

const schema = `
CREATE TABLE IF NOT EXISTS download_queue_state (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	paused INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO download_queue_state(id) VALUES (1);
CREATE TABLE IF NOT EXISTS download_queue_jobs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	provider TEXT NOT NULL,
	source_key TEXT NOT NULL,
	item_id TEXT NOT NULL,
	title TEXT NOT NULL,
	source_title TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('queued','running','retrying','succeeded','failed','cancelled')),
	error TEXT NOT NULL DEFAULT '',
	attempt INTEGER NOT NULL DEFAULT 0,
	max_attempts INTEGER NOT NULL,
	automatic INTEGER NOT NULL DEFAULT 0,
	skipped INTEGER NOT NULL DEFAULT 0,
	retry_at INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	payload BLOB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS download_queue_active_item
	ON download_queue_jobs(provider, item_id) WHERE status IN ('queued','running','retrying');
CREATE INDEX IF NOT EXISTS download_queue_source
	ON download_queue_jobs(provider, source_key, id DESC);
CREATE INDEX IF NOT EXISTS download_queue_claim
	ON download_queue_jobs(status, retry_at, created_at, id) WHERE status IN ('queued','retrying');`

const jobColumns = `id, provider, source_key, item_id, title, source_title, status, error,
	attempt, max_attempts, automatic, skipped, retry_at, created_at, updated_at, payload`

// Open attaches the queue to the application's database. Initialize one queue
// after opening the database, before starting its workers.
func Open(db *sql.DB) (*Queue, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(schema); err != nil {
		return nil, err
	}
	// An interrupted attempt did not finish and does not consume its retry budget.
	if _, err := tx.Exec(`UPDATE download_queue_jobs SET status='queued', attempt=max(attempt-1, 0),
		retry_at=NULL, updated_at=? WHERE status='running'`, time.Now().UnixMilli()); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &Queue{db: db, progress: make(map[int64]jobProgress)}, nil
}

type scanner interface{ Scan(...any) error }

func scanJob(row scanner) (Job, error) {
	var job Job
	var retryAt sql.NullInt64
	var createdAt, updatedAt int64
	var payload []byte
	if err := row.Scan(&job.ID, &job.Provider, &job.SourceKey, &job.ItemID, &job.Title, &job.SourceTitle,
		&job.Status, &job.Error, &job.Attempt, &job.MaxAttempts, &job.Automatic, &job.Skipped,
		&retryAt, &createdAt, &updatedAt, &payload); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Job{}, ErrNotFound
		}
		return Job{}, err
	}
	job.CreatedAt, job.UpdatedAt = time.UnixMilli(createdAt).UTC(), time.UnixMilli(updatedAt).UTC()
	if retryAt.Valid {
		next := time.UnixMilli(retryAt.Int64).UTC()
		job.RetryAt = &next
	}
	job.Payload = payload
	if job.Status == Running {
		job.Phase = "download"
	} else if job.Status == Succeeded && !job.Skipped {
		percentage := 100.0
		job.Progress = &percentage
	}
	return job, nil
}

// Enqueue returns the existing active job when the provider already has the
// same item queued, running, or waiting for retry.
func (q *Queue) Enqueue(ctx context.Context, job Job) (Job, error) {
	if job.Provider == "" || job.SourceKey == "" || job.ItemID == "" {
		return Job{}, errors.New("Download jobs require a provider, source, and item.")
	}
	if len(job.Payload) == 0 {
		job.Payload = json.RawMessage(`{}`)
	}
	if !json.Valid(job.Payload) {
		return Job{}, errors.New("Invalid download job payload.")
	}
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	inserted, err := scanJob(tx.QueryRowContext(ctx, `INSERT INTO download_queue_jobs
		(provider,source_key,item_id,title,source_title,status,attempt,max_attempts,automatic,created_at,updated_at,payload)
		SELECT ?,?,?,?,?,'queued',?,?,?,?,?,?
		WHERE (SELECT count(*) FROM download_queue_jobs WHERE status IN ('queued','running','retrying')) < ?
		ON CONFLICT(provider,item_id) WHERE status IN ('queued','running','retrying') DO NOTHING RETURNING `+jobColumns,
		job.Provider, job.SourceKey, job.ItemID, job.Title, job.SourceTitle, max(0, job.Attempt), max(1, job.MaxAttempts),
		job.Automatic, now, now, []byte(job.Payload), MaxActiveJobs))
	if errors.Is(err, ErrNotFound) {
		inserted, err = scanJob(tx.QueryRowContext(ctx, "SELECT "+jobColumns+` FROM download_queue_jobs
			WHERE provider=? AND item_id=? AND status IN ('queued','running','retrying')`, job.Provider, job.ItemID))
		if errors.Is(err, ErrNotFound) {
			return Job{}, ErrFull
		}
	}
	if err != nil {
		return Job{}, err
	}
	if err := tx.Commit(); err != nil {
		return Job{}, err
	}
	q.addProgress(&inserted)
	return inserted, nil
}

func (q *Queue) Active(ctx context.Context, provider, itemID string) (Job, error) {
	job, err := scanJob(q.db.QueryRowContext(ctx, "SELECT "+jobColumns+` FROM download_queue_jobs
		WHERE provider=? AND item_id=? AND status IN ('queued','running','retrying')`, provider, itemID))
	if err == nil {
		q.addProgress(&job)
	}
	return job, err
}

func (q *Queue) HasActive(ctx context.Context, provider, sourceKey, itemID string) (bool, error) {
	var active bool
	err := q.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM download_queue_jobs
		WHERE (provider=?1 OR ?1='') AND (source_key=?2 OR ?2='') AND (item_id=?3 OR ?3='')
		AND status IN ('queued','running','retrying'))`, provider, sourceKey, itemID).Scan(&active)
	return active, err
}

func (q *Queue) Get(ctx context.Context, id int64) (Job, error) {
	job, err := scanJob(q.db.QueryRowContext(ctx, "SELECT "+jobColumns+" FROM download_queue_jobs WHERE id=?", id))
	if err == nil {
		q.addProgress(&job)
	}
	return job, err
}

// List returns active jobs before history, with running jobs first.
func (q *Queue) List(ctx context.Context, provider, sourceKey string, limit int) ([]Job, error) {
	if limit <= 0 {
		limit = MaxActiveJobs
	}
	rows, err := q.db.QueryContext(ctx, "SELECT "+jobColumns+` FROM download_queue_jobs
		WHERE (provider=?1 OR ?1='') AND (source_key=?2 OR ?2='')
		ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'retrying' THEN 2 ELSE 3 END,
		CASE WHEN status='retrying' THEN retry_at WHEN status='queued' THEN created_at ELSE -updated_at END,
		CASE WHEN status IN ('queued','retrying') THEN id ELSE -id END
		LIMIT ?3`, provider, sourceKey, min(limit, 1000))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	jobs := []Job{}
	for rows.Next() {
		job, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	for i := range jobs {
		q.addProgress(&jobs[i])
	}
	return jobs, nil
}

func (q *Queue) CountPending(ctx context.Context) (int, error) {
	var count int
	err := q.db.QueryRowContext(ctx, "SELECT count(*) FROM download_queue_jobs WHERE status IN ('queued','retrying')").Scan(&count)
	return count, err
}

func (q *Queue) Paused(ctx context.Context) (bool, error) {
	var paused bool
	err := q.db.QueryRowContext(ctx, "SELECT paused FROM download_queue_state WHERE id=1").Scan(&paused)
	return paused, err
}

func (q *Queue) SetPaused(ctx context.Context, paused bool) error {
	_, err := q.db.ExecContext(ctx, "UPDATE download_queue_state SET paused=? WHERE id=1", paused)
	return err
}

func (q *Queue) Claim(ctx context.Context, now time.Time) (Job, error) {
	return q.ClaimFor(ctx, now, "")
}

// ClaimFor limits a worker to its provider. An empty provider can claim any
// work if the caller can dispatch jobs for every provider in the queue.
func (q *Queue) ClaimFor(ctx context.Context, now time.Time, provider string) (Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job, err := scanJob(q.db.QueryRowContext(ctx, `UPDATE download_queue_jobs
		SET status='running', attempt=attempt+1, error='', retry_at=NULL, updated_at=?1
		WHERE id=(SELECT id FROM download_queue_jobs
			WHERE (provider=?2 OR ?2='') AND (status='queued' OR (status='retrying' AND retry_at<=?1))
			AND (SELECT paused FROM download_queue_state WHERE id=1)=0
			ORDER BY coalesce(retry_at,created_at), id LIMIT 1)
		RETURNING `+jobColumns, now.UnixMilli(), provider))
	if err == nil {
		q.progress[job.ID] = jobProgress{phase: "download"}
	}
	return job, err
}

func (q *Queue) Progress(id int64, phase string, value *float64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	progress, ok := q.progress[id]
	if !ok {
		return
	}
	progress.phase = phase
	if value != nil && (progress.value == nil || *value > *progress.value) {
		percentage := *value
		progress.value = &percentage
	}
	q.progress[id] = progress
}

func (q *Queue) addProgress(job *Job) {
	if job.Status != Running {
		return
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if progress, ok := q.progress[job.ID]; ok {
		job.Phase = progress.phase
		if progress.value != nil {
			value := *progress.value
			job.Progress = &value
		}
	}
}

func (q *Queue) Cancel(ctx context.Context, id int64) (Job, error) {
	return q.CancelWith(ctx, id, nil)
}

// CancelWith lets a provider dispose of its own pending state in the same
// transaction. The hook must use tx, not the database handle.
func (q *Queue) CancelWith(ctx context.Context, id int64, transact func(*sql.Tx, Job) error) (Job, error) {
	return q.transition(ctx, id, Outcome{Status: Cancelled}, "status IN ('queued','retrying')", transact)
}

func (q *Queue) Finish(ctx context.Context, id int64, outcome Outcome) error {
	return q.FinishWith(ctx, id, outcome, nil)
}

func (q *Queue) FinishWith(ctx context.Context, id int64, outcome Outcome, transact func(*sql.Tx, Job) error) error {
	if outcome.Status != Succeeded && outcome.Status != Failed && outcome.Status != Retrying {
		return ErrConflict
	}
	if outcome.Status == Retrying && outcome.RetryAt == nil {
		return ErrConflict
	}
	_, err := q.transition(ctx, id, outcome, "status='running'", transact)
	return err
}

func (q *Queue) transition(ctx context.Context, id int64, outcome Outcome, condition string, transact func(*sql.Tx, Job) error) (Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	var retryAt sql.NullInt64
	if outcome.Status == Retrying {
		retryAt = sql.NullInt64{Int64: outcome.RetryAt.UnixMilli(), Valid: true}
	}
	job, err := scanJob(tx.QueryRowContext(ctx, `UPDATE download_queue_jobs
		SET status=?, error=?, skipped=?, retry_at=?, updated_at=? WHERE id=? AND `+condition+` RETURNING `+jobColumns,
		outcome.Status, outcome.Error, outcome.Skipped, retryAt, time.Now().UnixMilli(), id))
	if errors.Is(err, ErrNotFound) {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM download_queue_jobs WHERE id=?)", id).Scan(&exists); err != nil {
			return Job{}, err
		}
		if exists {
			return Job{}, ErrConflict
		}
	}
	if err != nil {
		return Job{}, err
	}
	if transact != nil {
		if err := transact(tx, job); err != nil {
			return Job{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Job{}, err
	}
	delete(q.progress, id)
	return job, nil
}
