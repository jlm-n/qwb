package youtube

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"
)

var errRefreshUnavailable = errors.New("YouTube refresh requires yt-dlp or a configured media folder.")
var errScanUnavailable = errors.New("Set a local folder before scanning this YouTube source.")

const refreshHistory = 128

type refreshJob struct {
	ID         int64  `json:"id"`
	SourceID   int64  `json:"sourceId,omitempty"`
	Status     string `json:"status"`
	Total      int    `json:"total"`
	Completed  int    `json:"completed"`
	Failed     int    `json:"failed"`
	Skipped    int    `json:"skipped"`
	Current    string `json:"current,omitempty"`
	Error      string `json:"error,omitempty"`
	FinishedAt string `json:"finishedAt,omitempty"`
}

type refreshQueue struct {
	mu      sync.Mutex
	next    int64
	jobs    map[int64]refreshJob
	latest  map[int64]int64
	pending chan int64
}

func newRefreshQueue() *refreshQueue {
	return &refreshQueue{jobs: make(map[int64]refreshJob), latest: make(map[int64]int64), pending: make(chan int64, 16)}
}

func (q *refreshQueue) start(sourceID int64) (refreshJob, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if job := q.jobs[q.latest[sourceID]]; job.Status == "queued" || job.Status == "running" {
		return job, nil
	}
	q.next++
	job := refreshJob{ID: q.next, SourceID: sourceID, Status: "queued"}
	select {
	case q.pending <- job.ID:
	default:
		return refreshJob{}, errQueueFull
	}
	q.jobs[job.ID], q.latest[sourceID] = job, job.ID
	for id, previous := range q.jobs {
		if id <= job.ID-refreshHistory && previous.FinishedAt != "" {
			delete(q.jobs, id)
			if q.latest[previous.SourceID] == id {
				delete(q.latest, previous.SourceID)
			}
		}
	}
	return job, nil
}

func (q *refreshQueue) update(id int64, update func(*refreshJob)) refreshJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := q.jobs[id]
	if update != nil {
		update(&job)
		q.jobs[id] = job
	}
	return job
}

func (q *refreshQueue) latestFor(sourceID int64) refreshJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.jobs[q.latest[sourceID]]
}

func (s *Service) serveRefresh(w http.ResponseWriter, r *http.Request) {
	s.serveRefreshScope(w, r, 0)
}

func (s *Service) serveScan(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if ok {
		s.serveRefreshScope(w, r, id)
	}
}

func (s *Service) serveRefreshScope(w http.ResponseWriter, r *http.Request, sourceID int64) {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		job := s.refresh.latestFor(sourceID)
		if job.ID == 0 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, http.StatusOK, job)
		return
	}
	if sourceID != 0 {
		source, err := readSource(r.Context(), s.db, sourceID)
		if err != nil {
			writeError(w, err)
			return
		}
		if s.mediaRoot == "" || source.LocalFolder == "" {
			writeError(w, errScanUnavailable)
			return
		}
	} else if s.probe == nil && s.mediaRoot == "" {
		writeError(w, errRefreshUnavailable)
		return
	}
	job, err := s.refresh.start(sourceID)
	respond(w, http.StatusAccepted, job, err)
}

func (s *Service) serveRefreshJob(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	job := s.refresh.update(id, nil)
	if job.ID == 0 {
		writeError(w, errNotFound)
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Service) runRefreshWorker() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case id := <-s.refresh.pending:
			s.runRefresh(id)
		}
	}
}

func (s *Service) refreshSources(ctx context.Context, sourceID int64) ([]Source, int, error) {
	if sourceID != 0 {
		source, err := readSource(ctx, s.db, sourceID)
		return []Source{source}, 0, err
	}
	sources, err := s.listSources(ctx)
	if err != nil {
		return nil, 0, err
	}
	// An explicit refresh includes sources paused for automatic downloads.
	if s.probe != nil {
		return sources, 0, nil
	}
	eligible := make([]Source, 0, len(sources))
	for _, source := range sources {
		if s.mediaRoot != "" && source.LocalFolder != "" {
			eligible = append(eligible, source)
		}
	}
	return eligible, len(sources) - len(eligible), nil
}

func (s *Service) runRefresh(id int64) {
	job := s.refresh.update(id, func(job *refreshJob) { job.Status = "running" })
	sources, skipped, err := s.refreshSources(s.ctx, job.SourceID)
	if err != nil {
		s.refresh.update(id, func(job *refreshJob) {
			job.Status, job.FinishedAt, job.Error = "failed", nowText(), "Could not read the YouTube sources."
		})
		return
	}
	s.refresh.update(id, func(job *refreshJob) { job.Total, job.Skipped = len(sources), skipped })
	for _, source := range sources {
		if s.ctx.Err() != nil {
			break
		}
		s.refresh.update(id, func(job *refreshJob) { job.Current = refreshSourceName(source) })
		err := s.refreshOneSource(s.ctx, source.ID, job.SourceID != 0)
		if err != nil {
			slog.Warn("YouTube refresh could not process source", "source", source.ID, "error", err)
		}
		s.refresh.update(id, func(job *refreshJob) {
			job.Completed++
			if err != nil {
				job.Failed++
				if job.Error == "" {
					job.Error = compactError(err.Error())
				}
			}
		})
	}
	s.refresh.update(id, func(job *refreshJob) {
		job.Status, job.FinishedAt, job.Current = "succeeded", nowText(), ""
		if (job.Failed == job.Total && job.Failed != 0) || s.ctx.Err() != nil {
			job.Status = "failed"
		}
	})
}

func refreshSourceName(source Source) string {
	if source.Label != "" {
		return source.Label
	}
	if source.Title != "" {
		return source.Title
	}
	return source.URL
}

func (s *Service) refreshOneSource(ctx context.Context, sourceID int64, scanOnly bool) error {
	source, err := readSource(ctx, s.db, sourceID)
	if err != nil {
		return err
	}
	var scanErr error
	if s.mediaRoot != "" && source.LocalFolder != "" {
		_, scanErr = s.scanLocal(ctx, sourceID)
	} else if scanOnly {
		return errScanUnavailable
	}
	if scanOnly || s.probe == nil {
		return scanErr
	}
	return errors.Join(scanErr, s.refreshVerification(ctx, sourceID))
}

func (s *Service) refreshVerification(ctx context.Context, sourceID int64) error {
	job, err := s.startRefreshVerification(ctx, sourceID)
	if err != nil {
		return err
	}
	return s.awaitRefreshVerification(ctx, job)
}

func (s *Service) startRefreshVerification(ctx context.Context, sourceID int64) (Job, error) {
	job, err := s.queueVerification(ctx, sourceID)
	if errors.Is(err, errActiveJob) {
		job.SourceID = sourceID
		err = s.db.QueryRowContext(ctx, `SELECT id, automatic FROM jobs WHERE source_id=? AND status IN ('queued','running')`, sourceID).
			Scan(&job.ID, &job.automatic)
		if errors.Is(err, sql.ErrNoRows) {
			return s.queueVerification(ctx, sourceID)
		}
	}
	return job, err
}

func (s *Service) awaitRefreshVerification(ctx context.Context, job Job) error {
	canRetry := job.automatic
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		current, err := s.readJob(ctx, job.ID)
		if err != nil {
			return err
		}
		switch current.Status {
		case "succeeded":
			return nil
		case "failed":
			if current.Error == nil {
				return errors.New("YouTube verification failed.")
			}
			if !canRetry || *current.Error != errAutomaticScheduleChanged.Error() {
				return errors.New(*current.Error)
			}
			// A paused or rescheduled automatic check was discarded. Finish the explicit refresh anyway.
			canRetry = false
			job, err = s.startRefreshVerification(ctx, job.SourceID)
			if err != nil {
				return err
			}
			continue
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}
