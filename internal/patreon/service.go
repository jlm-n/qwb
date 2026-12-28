package patreon

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

const Provider = "patreon"

type Options struct {
	Binary              string
	CookieFile          string
	MediaRoot           string
	DownloadConcurrency int
}

type Service struct {
	db         *sql.DB
	queue      *downloadqueue.Queue
	dl         *downloader
	ctx        context.Context
	cancel     context.CancelFunc
	workers    sync.WaitGroup
	mutation   sync.Mutex
	refresh    chan struct{}
	download   chan struct{}
	closeOnce  sync.Once
	closeError error
}

func Open(database string, queue *downloadqueue.Queue, opts Options) (*Service, error) {
	if queue == nil {
		return nil, errors.New("Patreon requires the shared download queue")
	}
	db, err := openStore(database)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	workerCount := min(max(1, opts.DownloadConcurrency), 8)
	s := &Service{db: db, queue: queue, dl: newDownloader(opts.Binary, opts.CookieFile, opts.MediaRoot), ctx: ctx, cancel: cancel,
		refresh: make(chan struct{}, 1), download: make(chan struct{}, workerCount)}
	s.workers.Go(s.runRefreshes)
	s.workers.Go(s.runAutomatic)
	for range workerCount {
		s.workers.Go(s.runDownloads)
	}
	return s, nil
}

func (s *Service) Close() error {
	s.closeOnce.Do(func() {
		s.cancel()
		s.workers.Wait()
		s.closeError = s.db.Close()
	})
	return s.closeError
}

func (s *Service) Available() bool { return s.ctx.Err() == nil && s.dl.available() }

type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string   { return e.message }
func (e requestError) HTTPStatus() int { return e.status }

func failure(status int, message string) error { return requestError{status, message} }

var (
	errAlreadyDownloaded   = failure(http.StatusConflict, "This Patreon post already has local files.")
	errOtherSourceDownload = failure(http.StatusConflict, "This post is already queued for another Patreon source.")
)

func (s *Service) startRefresh(ctx context.Context, id int64) (Source, error) {
	if !s.dl.verificationAvailable() {
		return Source{}, failure(http.StatusServiceUnavailable, "Patreon refresh requires yt-dlp and a readable Patreon cookie file.")
	}
	source, err := scanSource(s.db.QueryRowContext(ctx, `UPDATE patreon_sources SET refresh_status='queued',refresh_automatic=0
		WHERE id=? AND refresh_status NOT IN ('queued','running')
		AND (SELECT count(*) FROM patreon_sources WHERE refresh_status IN ('queued','running')) < 32
		RETURNING `+sourceColumns, id))
	if errors.Is(err, downloadqueue.ErrNotFound) {
		source, err = readSource(ctx, s.db, id)
		if err == nil && !source.Refreshing {
			err = failure(http.StatusConflict, "The Patreon refresh queue is full.")
		}
	}
	if err == nil {
		s.wakeRefresh()
	}
	return source, err
}

func (s *Service) wakeRefresh() {
	select {
	case s.refresh <- struct{}{}:
	default:
	}
}

func (s *Service) wakeDownloads() {
	for range cap(s.download) {
		select {
		case s.download <- struct{}{}:
		default:
			return
		}
	}
}

func (s *Service) runRefreshes() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.refresh:
			for s.ctx.Err() == nil {
				source, err := scanSource(s.db.QueryRowContext(s.ctx, `UPDATE patreon_sources SET refresh_status='running'
					WHERE id=(SELECT id FROM patreon_sources WHERE refresh_status='queued' ORDER BY refresh_automatic,id LIMIT 1)
					RETURNING `+sourceColumns))
				if err != nil {
					if !errors.Is(err, downloadqueue.ErrNotFound) && s.ctx.Err() == nil {
						slog.Error("Could not claim a Patreon source refresh", "error", err)
					}
					break
				}
				s.refreshSource(source)
			}
		}
	}
}

func (s *Service) refreshSource(source Source) {
	ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
	title, posts, err := s.dl.discover(ctx, source.URL, source.Limit)
	cancel()
	if s.ctx.Err() != nil {
		return
	}
	ctx, cancel = context.WithTimeout(s.ctx, 5*time.Second)
	defer cancel()
	if err := s.recordRefresh(ctx, source, title, posts, err); err != nil {
		slog.Error("Could not save Patreon refresh", "source", source.ID, "error", err)
	}
}

func (s *Service) runAutomatic() {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	s.wakeDownloads()
	for {
		select {
		case <-s.ctx.Done():
			return
		case now := <-ticker.C:
			s.wakeDownloads()
			if s.Available() {
				s.scheduleDiscovery(now)
				if err := s.dispatchPending(s.ctx); err != nil && s.ctx.Err() == nil {
					slog.Error("Could not dispatch pending Patreon downloads", "error", err)
				}
			}
		}
	}
}

func (s *Service) scheduleDiscovery(now time.Time) {
	result, err := s.db.ExecContext(s.ctx, `UPDATE patreon_sources SET refresh_status='queued',refresh_automatic=1
		WHERE id IN (SELECT id FROM patreon_sources WHERE paused=0 AND folder<>'' AND interval_seconds>0
		AND refresh_status NOT IN ('queued','running') AND last_automatic_at+interval_seconds<=?
		ORDER BY last_automatic_at+interval_seconds,id LIMIT 4)
		AND (SELECT count(*) FROM patreon_sources WHERE refresh_status IN ('queued','running')) < 12`, now.Unix())
	if err != nil {
		if s.ctx.Err() == nil {
			slog.Error("Could not schedule Patreon refreshes", "error", err)
		}
		return
	}
	if changed, err := result.RowsAffected(); err == nil && changed != 0 {
		s.wakeRefresh()
	}
}

func (s *Service) dispatchPending(ctx context.Context) error {
	type discoveredPost struct {
		sourceID int64
		postID   string
	}
	rows, err := s.db.QueryContext(ctx, `SELECT p.source_id,p.post_id FROM patreon_pending p
		JOIN patreon_sources s ON s.id=p.source_id WHERE s.paused=0 AND s.interval_seconds>0 AND s.folder<>''
		ORDER BY p.source_id, length(p.post_id),p.post_id LIMIT 8`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var posts []discoveredPost
	for rows.Next() {
		var post discoveredPost
		if err := rows.Scan(&post.sourceID, &post.postID); err != nil {
			return err
		}
		posts = append(posts, post)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, post := range posts {
		_, err := s.enqueue(ctx, post.sourceID, post.postID, true)
		if errors.Is(err, downloadqueue.ErrFull) {
			break
		}
		if err != nil && !errors.Is(err, errAlreadyDownloaded) && !errors.Is(err, errOtherSourceDownload) && !errors.Is(err, downloadqueue.ErrNotFound) {
			var APIError requestError
			if errors.Is(err, downloadqueue.ErrConflict) || errors.As(err, &APIError) {
				continue
			}
			return err
		}
		if _, err := s.db.ExecContext(ctx, "DELETE FROM patreon_pending WHERE source_id=? AND post_id=?", post.sourceID, post.postID); err != nil {
			return err
		}
	}
	return nil
}

type downloadOptions struct {
	FolderRevision int64 `json:"folderRevision"`
}

func (s *Service) enqueue(ctx context.Context, sourceID int64, postID string, automatic bool) (downloadqueue.Job, error) {
	if !s.Available() {
		return downloadqueue.Job{}, failure(http.StatusServiceUnavailable, "Patreon downloads require yt-dlp, a readable cookie file and a media root.")
	}
	s.mutation.Lock()
	defer s.mutation.Unlock()
	source, err := readSource(ctx, s.db, sourceID)
	if err != nil {
		return downloadqueue.Job{}, err
	}
	if source.Folder == "" {
		return downloadqueue.Job{}, failure(http.StatusConflict, "Assign a local folder before downloading Patreon posts.")
	}
	if automatic && (source.Paused || source.IntervalSeconds == 0) {
		return downloadqueue.Job{}, downloadqueue.ErrConflict
	}
	post, err := readPost(ctx, s.db, sourceID, postID)
	if err != nil {
		return downloadqueue.Job{}, err
	}
	if post.Downloaded {
		return downloadqueue.Job{}, errAlreadyDownloaded
	}
	if automatic {
		var published bool
		if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM patreon_posts WHERE id=? AND files<>'[]')", postID).Scan(&published); err != nil {
			return downloadqueue.Job{}, err
		}
		if published {
			return downloadqueue.Job{}, errAlreadyDownloaded
		}
	}
	payload, err := json.Marshal(downloadOptions{FolderRevision: source.folderRevision})
	if err != nil {
		return downloadqueue.Job{}, err
	}
	label := source.Label
	if label == "" {
		label = source.Title
	}
	if label == "" {
		label = source.URL
	}
	key := strconv.FormatInt(sourceID, 10)
	job, err := s.queue.Enqueue(ctx, downloadqueue.Job{Provider: Provider, SourceKey: key, ItemID: postID, Title: post.Title,
		SourceTitle: label, MaxAttempts: 3, Automatic: automatic, Payload: payload})
	if err != nil {
		return downloadqueue.Job{}, err
	}
	if job.SourceKey != key {
		return downloadqueue.Job{}, errOtherSourceDownload
	}
	s.wakeDownloads()
	return job, nil
}

func (s *Service) Retry(ctx context.Context, job downloadqueue.Job) (downloadqueue.Job, error) {
	if job.Provider != Provider || !validPostID(job.ItemID) {
		return downloadqueue.Job{}, downloadqueue.ErrNotFound
	}
	if job.Status != downloadqueue.Failed && job.Status != downloadqueue.Cancelled {
		return downloadqueue.Job{}, downloadqueue.ErrConflict
	}
	sourceID, err := strconv.ParseInt(job.SourceKey, 10, 64)
	if err != nil || sourceID < 1 {
		return downloadqueue.Job{}, downloadqueue.ErrNotFound
	}
	return s.enqueue(ctx, sourceID, job.ItemID, false)
}

func (s *Service) runDownloads() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.download:
			for s.Available() {
				job, err := s.queue.ClaimFor(s.ctx, time.Now(), Provider)
				if err != nil {
					if !errors.Is(err, downloadqueue.ErrNotFound) && s.ctx.Err() == nil {
						slog.Error("Could not claim a Patreon download", "error", err)
					}
					break
				}
				s.runDownload(job)
			}
		}
	}
}

func (s *Service) runDownload(job downloadqueue.Job) {
	ctx, cancel := context.WithTimeout(s.ctx, 6*time.Hour)
	err := s.downloadPost(ctx, job)
	cancel()
	if err != nil && s.ctx.Err() != nil {
		return
	}
	outcome := downloadqueue.Outcome{Status: downloadqueue.Succeeded}
	if errors.Is(err, errAlreadyDownloaded) {
		outcome.Skipped = true
	} else if err != nil {
		outcome.Error, outcome.Status = err.Error(), downloadqueue.Failed
		if job.Attempt < job.MaxAttempts {
			outcome.RetryAt = retryAt(err, job.Attempt, time.Now())
			if outcome.RetryAt != nil {
				outcome.Status = downloadqueue.Retrying
			}
		}
	}
	save, done := context.WithTimeout(context.WithoutCancel(s.ctx), 5*time.Second)
	defer done()
	if err := s.queue.Finish(save, job.ID, outcome); err != nil {
		slog.Error("Could not save Patreon download result", "job", job.ID, "error", err)
	}
}

func (s *Service) downloadPost(ctx context.Context, job downloadqueue.Job) error {
	sourceID, err := strconv.ParseInt(job.SourceKey, 10, 64)
	var options downloadOptions
	if err != nil || sourceID < 1 || json.Unmarshal(job.Payload, &options) != nil || !validPostID(job.ItemID) {
		return errors.New("Invalid Patreon download job.")
	}
	source, err := readSource(ctx, s.db, sourceID)
	if err != nil {
		return errors.New("Could not read the Patreon download source.")
	}
	if source.Folder == "" || source.folderRevision != options.FolderRevision {
		return errors.New("The Patreon source folder changed before this download started.")
	}
	post, err := readPost(ctx, s.db, sourceID, job.ItemID)
	if err != nil {
		return errors.New("Could not read the Patreon post.")
	}
	if post.Downloaded {
		return errAlreadyDownloaded
	}
	files, err := s.dl.download(ctx, source.Folder, postMetadata{ID: post.ID, URL: post.URL, Title: post.Title, AirDate: post.AirDate},
		func(phase string, percentage *float64) { s.queue.Progress(job.ID, phase, percentage) })
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return errors.New("Patreon did not produce any local media files.")
	}
	encoded, err := json.Marshal(files)
	if err != nil {
		return errors.New("Could not record the Patreon download files.")
	}
	save, done := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer done()
	if _, err := s.db.ExecContext(save, "UPDATE patreon_posts SET files=? WHERE source_id=? AND id=?", string(encoded), sourceID, post.ID); err != nil {
		return errors.New("Could not record the Patreon download files.")
	}
	return nil
}
