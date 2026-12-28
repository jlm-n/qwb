package youtube

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/downloadqueue"
	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

const maxActiveJobs = 32
const maxJobHistory = 1000
const defaultTimeout = 45 * time.Second
const interruptedError = "Verification was interrupted. Run it again to refresh this source."

var (
	errUnavailable  = errors.New("YouTube verification requires yt-dlp on the server.")
	errQueueFull    = errors.New("The YouTube verification queue is full.")
	errSourcePaused = errors.New("The YouTube source is paused.")
	errorURL        = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://[^\s\x00-\x20\x7f]+`)
	terminalEscape  = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]`)
)

type Options struct {
	QueueOnly           bool
	Binary              string
	MediaRoot           string
	Timeout             time.Duration
	Probe               func(context.Context, string, int) (ProbeResult, error)
	TVDB                TVDBProvider
	DownloadConcurrency int
}

type Job struct {
	ID                int64   `json:"id"`
	SourceID          int64   `json:"sourceId"`
	Status            string  `json:"status"`
	Error             *string `json:"error,omitempty"`
	StartedAt         *string `json:"startedAt,omitempty"`
	FinishedAt        *string `json:"finishedAt,omitempty"`
	automatic         bool
	automaticRevision int64
	folderRevision    int64
}

type Service struct {
	db             *sql.DB
	probe          func(context.Context, string, int) (ProbeResult, error)
	probeBinary    string
	playlistLookup chan struct{}
	tvdb           TVDBProvider
	timeout        time.Duration
	wake           chan struct{}
	ctx            context.Context
	cancel         context.CancelFunc
	worker         sync.WaitGroup
	mediaRoot      string
	mediaMutation  sync.Mutex
	folderReviews  folderReviewCache
	refresh        *refreshQueue
	queue          *downloadqueue.Queue
	queueOnly      bool
	downloads      *downloadQueue
	mediaInfo      *mediaanalysis.Analyzer
	mediaInfoScans *mediaInfoScanQueue

	closeOnce sync.Once
	closeErr  error
}

func Open(databasePath string, opts Options) (*Service, error) {
	db, err := openStore(databasePath)
	if err != nil {
		return nil, err
	}
	queue, err := downloadqueue.Open(db)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	if opts.QueueOnly {
		ctx, cancel := context.WithCancel(context.Background())
		return &Service{db: db, queue: queue, queueOnly: true, ctx: ctx, cancel: cancel}, nil
	}
	if err := markInterrupted(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	binary := opts.Binary
	if binary == "" {
		binary = "yt-dlp"
	}
	executable, _ := exec.LookPath(binary)
	probe := opts.Probe
	if probe == nil && executable != "" {
		client := &http.Client{
			Timeout:       4 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
		probe = func(ctx context.Context, sourceURL string, limit int) (ProbeResult, error) {
			return runProbe(ctx, executable, sourceURL, limit, client)
		}
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	ctx, cancel := context.WithCancel(context.Background())
	service := &Service{
		db: db, probe: probe, probeBinary: executable, playlistLookup: make(chan struct{}, 1),
		tvdb: opts.TVDB, timeout: timeout, wake: make(chan struct{}, 1), ctx: ctx, cancel: cancel,
		mediaRoot: opts.MediaRoot, refresh: newRefreshQueue(), queue: queue,
	}
	if service.mediaRoot != "" {
		if _, err := exec.LookPath("mediainfo"); err == nil {
			service.mediaInfo = mediaanalysis.New()
			service.mediaInfoScans = newMediaInfoScanQueue()
			service.worker.Go(service.runMediaInfoScanWorker)
		}
	}
	if probe != nil {
		service.worker.Go(service.runWorker)
	}
	service.worker.Go(service.runRefreshWorker)
	service.initDownloads(executable, opts.DownloadConcurrency)
	if service.automaticDownloadAvailable() {
		service.worker.Go(service.runAutomatic)
	}
	return service, nil
}

func (s *Service) automaticDownloadAvailable() bool {
	return s.probe != nil && s.downloads != nil
}

func (s *Service) Close() error {
	s.closeOnce.Do(func() {
		s.cancel()
		s.worker.Wait()
		if !s.queueOnly {
			s.closeErr = markInterrupted(s.db)
		}
		s.closeErr = errors.Join(s.closeErr, s.db.Close())
	})
	return s.closeErr
}

func nowText() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func markInterrupted(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE sources SET last_error = ?
		WHERE id IN (SELECT source_id FROM jobs WHERE status IN ('queued', 'running'))`, interruptedError); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE jobs SET status = 'failed', error = ?, finished_at = ?
		WHERE status IN ('queued', 'running')`, interruptedError, nowText()); err != nil {
		return err
	}
	// An interrupted producer may have leased an item without enqueuing it.
	// A persisted job still owns its lease, including while it waits for a retry.
	if _, err := tx.Exec(`UPDATE automatic_pending AS p SET leased_folder_revision=NULL
		WHERE p.leased_folder_revision IS NOT NULL AND NOT EXISTS (
			SELECT 1 FROM download_queue_jobs AS q WHERE q.provider='youtube' AND q.automatic=1
			AND q.source_key=CAST(p.source_id AS TEXT) AND q.item_id=p.video_id
			AND q.status IN ('queued','running','retrying')
			AND CASE WHEN json_valid(CAST(q.payload AS TEXT))
				THEN json_extract(CAST(q.payload AS TEXT), '$.folderRevision') END=p.leased_folder_revision
		)`); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) queueVerification(ctx context.Context, id int64) (Job, error) {
	return s.queueSourceVerification(ctx, id, false)
}

func (s *Service) queueSourceVerification(ctx context.Context, id int64, enabledOnly bool) (Job, error) {
	return s.queueVerificationJob(ctx, id, enabledOnly, nil)
}

func (s *Service) queueVerificationJob(ctx context.Context, id int64, enabledOnly bool, scheduledSource *Source) (Job, error) {
	if s.probe == nil || s.ctx.Err() != nil {
		return Job{}, errUnavailable
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Job{}, err
	}
	defer tx.Rollback()
	source, err := readSource(ctx, tx, id)
	if err != nil {
		return Job{}, err
	}
	if enabledOnly && source.Paused {
		return Job{}, errSourcePaused
	}
	if scheduledSource != nil && (!source.automaticEnabled() || source.automaticRevision != scheduledSource.automaticRevision ||
		source.folderRevision != scheduledSource.folderRevision) {
		return Job{}, errAutomaticScheduleChanged
	}
	active, err := hasActiveJob(ctx, tx, id)
	if err != nil {
		return Job{}, err
	}
	if active {
		return Job{}, errActiveJob
	}
	var queued int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE status IN ('queued', 'running')").Scan(&queued); err != nil {
		return Job{}, err
	}
	if queued >= maxActiveJobs {
		return Job{}, errQueueFull
	}

	job := Job{SourceID: id, Status: "queued", automatic: scheduledSource != nil,
		automaticRevision: source.automaticRevision, folderRevision: source.folderRevision}
	if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(source_id, status, automatic, automatic_revision, folder_revision)
		VALUES (?, ?, ?, ?, ?) RETURNING id`, id, job.Status, job.automatic, job.automaticRevision, job.folderRevision).Scan(&job.ID); err != nil {
		return Job{}, err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM jobs WHERE id <= ? AND status NOT IN ('queued', 'running')", job.ID-maxJobHistory)
	if err != nil {
		return Job{}, err
	}
	if err := tx.Commit(); err != nil {
		return Job{}, err
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
	return job, nil
}

func (s *Service) readJob(ctx context.Context, id int64) (Job, error) {
	var job Job
	err := s.db.QueryRowContext(ctx, "SELECT id, source_id, status, error, started_at, finished_at FROM jobs WHERE id = ?", id).
		Scan(&job.ID, &job.SourceID, &job.Status, &job.Error, &job.StartedAt, &job.FinishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNotFound
	}
	return job, err
}

func (s *Service) claimVerification() (Job, Source, error) {
	tx, err := s.db.BeginTx(s.ctx, nil)
	if err != nil {
		return Job{}, Source{}, err
	}
	defer tx.Rollback()
	var job Job
	err = tx.QueryRowContext(s.ctx, `SELECT id, source_id, automatic, automatic_revision, folder_revision FROM jobs
		WHERE status = 'queued' ORDER BY automatic, id LIMIT 1`).
		Scan(&job.ID, &job.SourceID, &job.automatic, &job.automaticRevision, &job.folderRevision)
	if err != nil {
		return Job{}, Source{}, err
	}
	source, err := readSource(s.ctx, tx, job.SourceID)
	if err != nil {
		return Job{}, Source{}, err
	}
	now := nowText()
	if _, err := tx.ExecContext(s.ctx, "UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?", now, job.ID); err != nil {
		return Job{}, Source{}, err
	}
	if job.matchesSchedule(source) {
		if _, err := tx.ExecContext(s.ctx, "UPDATE sources SET last_checked_at = ? WHERE id = ?", now, source.ID); err != nil {
			return Job{}, Source{}, err
		}
	}
	return job, source, tx.Commit()
}

func (s *Service) runWorker() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.wake:
			s.drainVerifications()
		}
	}
}

func (s *Service) drainVerifications() {
	for s.ctx.Err() == nil {
		job, source, err := s.claimVerification()
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) && s.ctx.Err() == nil {
				slog.Error("Could not claim YouTube verification", "error", err)
			}
			return
		}
		if !job.matchesSchedule(source) {
			if err := s.finishVerification(job, ProbeResult{}, errAutomaticScheduleChanged.Error()); err != nil {
				slog.Error("Could not clear obsolete automatic verification", "job", job.ID, "error", err)
			}
			continue
		}
		ctx, cancel := context.WithTimeout(s.ctx, s.timeout)
		result, probeErr := s.probeSource(ctx, source)
		probeErr = errors.Join(probeErr, ctx.Err())
		cancel()
		message := ""
		switch {
		case s.ctx.Err() != nil:
			message = interruptedError
		case errors.Is(probeErr, context.DeadlineExceeded):
			message = "The YouTube verification timed out."
		case probeErr != nil:
			message = compactError(probeErr.Error())
		}
		if message == "" {
			result.Title = boundedText(strings.TrimSpace(result.Title), 200)
			result.ThumbnailURL = safeThumbnailURL(result.ThumbnailURL)
		}
		if err := s.finishVerification(job, result, message); err != nil {
			slog.Error("Could not save YouTube verification", "job", job.ID, "error", err)
			if err := s.finishVerification(job, ProbeResult{}, "Could not save YouTube verification results."); err != nil {
				slog.Error("Could not mark YouTube verification as failed", "job", job.ID, "error", err)
			}
		}
	}
}

func compactError(value string) string {
	value = terminalEscape.ReplaceAllString(value, "")
	value = errorURL.ReplaceAllString(value, "[URL]")
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return ' '
		}
		return r
	}, value)
	value = strings.Join(strings.Fields(value), " ")
	if value == "" {
		return "YouTube verification failed."
	}
	return boundedText(value, 500)
}

func (s *Service) finishVerification(job Job, result ProbeResult, message string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var running bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM jobs WHERE id = ? AND status = 'running')", job.ID).Scan(&running); err != nil {
		return err
	}
	if !running {
		return nil
	}
	now := nowText()
	if job.automatic {
		source, err := readSource(ctx, tx, job.SourceID)
		if err != nil {
			return err
		}
		if !job.matchesSchedule(source) {
			if _, err := tx.ExecContext(ctx, "UPDATE jobs SET status='failed', finished_at=?, error=? WHERE id=?",
				now, errAutomaticScheduleChanged.Error(), job.ID); err != nil {
				return err
			}
			return tx.Commit()
		}
	}
	if message == "" {
		if err := saveObservedVideos(ctx, tx, job.SourceID, result.Videos); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE sources SET last_successful_at = ?, last_error = NULL,
			title = COALESCE(NULLIF(?, ''), title), thumbnail_url = COALESCE(NULLIF(?, ''), thumbnail_url) WHERE id = ?`,
			now, result.Title, result.ThumbnailURL, job.SourceID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE id = ?", now, job.ID)
	} else {
		if _, err := tx.ExecContext(ctx, "UPDATE sources SET last_error = ? WHERE id = ?", message, job.SourceID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?", now, message, job.ID)
	}
	if err != nil {
		return err
	}
	if job.automatic && s.ctx.Err() == nil {
		if err := recordAutomaticVerification(ctx, tx, job.SourceID, result.Videos, message, time.Now()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func saveObservedVideos(ctx context.Context, tx *sql.Tx, sourceID int64, videos []Video) error {
	if len(videos) == 0 {
		return nil
	}
	var first int
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(min(position), 0) - ? FROM source_videos WHERE source_id = ?", len(videos), sourceID).Scan(&first); err != nil {
		return err
	}
	for i, video := range videos {
		if _, err := tx.ExecContext(ctx, `INSERT INTO source_videos
			(source_id, video_id, position, title, channel, thumbnail_url, air_date, duration, date_approximate, youtube_index, publication_time)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, video_id) DO UPDATE SET
			position=excluded.position,
			title=CASE WHEN excluded.title=excluded.video_id THEN source_videos.title ELSE excluded.title END,
			channel=coalesce(nullif(excluded.channel,''), source_videos.channel),
			thumbnail_url=coalesce(nullif(excluded.thumbnail_url,''), source_videos.thumbnail_url),
			duration=coalesce(nullif(excluded.duration,0), source_videos.duration),
			youtube_index=coalesce(nullif(excluded.youtube_index,0), source_videos.youtube_index),
			publication_time=coalesce(nullif(excluded.publication_time,0), source_videos.publication_time),
			air_date=CASE WHEN excluded.air_date='' OR
				(excluded.date_approximate AND source_videos.air_date<>'' AND NOT source_videos.date_approximate)
				THEN source_videos.air_date ELSE excluded.air_date END,
			date_approximate=CASE WHEN excluded.air_date='' OR
				(excluded.date_approximate AND source_videos.air_date<>'' AND NOT source_videos.date_approximate)
				THEN source_videos.date_approximate ELSE excluded.date_approximate END`, sourceID, video.ID, first+i, video.Title,
			video.Channel, video.ThumbnailURL, video.AirDate, video.Duration, video.DateApproximate, video.YouTubeIndex, video.PublishedTimestamp); err != nil {
			return err
		}
	}
	return nil
}
