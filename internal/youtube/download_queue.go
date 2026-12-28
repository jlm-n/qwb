package youtube

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strconv"
	"time"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

const youtubeDownloadProvider = "youtube"

type youtubeDownloadOptions struct {
	FolderRevision    int64 `json:"folderRevision"`
	AutomaticRevision int64 `json:"automaticRevision"`
	Redownload        bool  `json:"redownload"`
}

func youtubeDownloadJob(record downloadqueue.Job) (DownloadJob, error) {
	sourceID, err := strconv.ParseInt(record.SourceKey, 10, 64)
	if err != nil {
		return DownloadJob{}, err
	}
	var options youtubeDownloadOptions
	if err := json.Unmarshal(record.Payload, &options); err != nil {
		return DownloadJob{}, err
	}
	return DownloadJob{
		ID: record.ID, VideoID: record.ItemID, SourceID: sourceID, Status: record.Status, Phase: record.Phase,
		Progress: record.Progress, Error: record.Error, RetryAt: record.RetryAt, Attempt: record.Attempt,
		MaxAttempts: record.MaxAttempts, Automatic: record.Automatic, Skipped: record.Skipped,
		folderRevision: options.FolderRevision, automaticRevision: options.AutomaticRevision, redownload: options.Redownload,
	}, nil
}

func matchingYouTubeJob(record downloadqueue.Job, sourceID int64, automatic, redownload bool) (DownloadJob, error) {
	job, err := youtubeDownloadJob(record)
	if err != nil {
		return DownloadJob{}, err
	}
	if job.SourceID != sourceID || (automatic && !job.Automatic) || (redownload && !job.redownload) {
		return DownloadJob{}, errAutomaticBusy
	}
	return job, nil
}

func downloadSourceTitle(source Source) string {
	for _, value := range []string{source.Label, source.Title, source.URL} {
		if value != "" {
			return value
		}
	}
	return "YouTube"
}

func (s *Service) recentDownloads(ctx context.Context, id int64) ([]DownloadJob, error) {
	records, err := s.queue.List(ctx, youtubeDownloadProvider, strconv.FormatInt(id, 10), 640)
	if err != nil {
		return nil, err
	}
	slices.SortFunc(records, func(a, b downloadqueue.Job) int { return cmp.Compare(b.ID, a.ID) })
	seen := make(map[string]bool)
	jobs := make([]DownloadJob, 0, len(records))
	for _, record := range records {
		if seen[record.ItemID] {
			continue
		}
		job, err := youtubeDownloadJob(record)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
		seen[record.ItemID] = true
	}
	return jobs, nil
}

type downloadQueue struct {
	binary string
	store  *downloadqueue.Queue
	wake   chan struct{}
}

func (s *Service) initDownloads(binary string, concurrency int) {
	if binary == "" || s.mediaRoot == "" {
		return
	}
	workers := min(max(concurrency, 1), maxDownloadWorkers)
	s.downloads = &downloadQueue{binary: binary, store: s.queue, wake: make(chan struct{}, workers)}
	for range workers {
		s.worker.Go(s.runDownloads)
	}
	s.worker.Go(func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-ticker.C:
				s.downloads.wakeWorkers()
			}
		}
	})
	s.downloads.wakeWorkers()
}

// The database fixes which jobs are due. Wakes only tell idle workers when to
// look, and a full channel already has a wake queued for every worker.
func (q *downloadQueue) wakeWorkers() {
	for range cap(q.wake) {
		select {
		case q.wake <- struct{}{}:
		default:
			return
		}
	}
}

func (q *downloadQueue) canQueueAutomatic(ctx context.Context) bool {
	if q == nil {
		return false
	}
	pending, err := q.store.CountPending(ctx)
	return err == nil && pending < downloadqueue.MaxActiveJobs-16
}

func (s *Service) runDownloads() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.downloads.wake:
			for s.ctx.Err() == nil {
				record, err := s.queue.ClaimFor(s.ctx, time.Now(), youtubeDownloadProvider)
				if err != nil {
					if !errors.Is(err, downloadqueue.ErrNotFound) && s.ctx.Err() == nil {
						slog.Error("Could not claim a YouTube download", "error", err)
					}
					break
				}
				s.runDownload(record)
			}
		}
	}
}

func (s *Service) runDownload(record downloadqueue.Job) {
	job, failure := youtubeDownloadJob(record)
	if failure == nil {
		ctx, cancel := context.WithTimeout(s.ctx, downloadTimeout)
		failure = s.executeDownload(ctx, job)
		cancel()
	}
	if failure != nil && s.ctx.Err() != nil {
		return // Interrupted work will be requeued when the database opens again.
	}
	outcome := downloadqueue.Outcome{Status: "succeeded"}
	if job.Automatic && (errors.Is(failure, errAutomaticSatisfied) || errors.Is(failure, errAutomaticDisabled) || errors.Is(failure, errLocalFolderChanged)) {
		outcome.Skipped = true
	} else if failure != nil {
		outcome.Status, outcome.Error = "failed", compactError(failure.Error())
		if outcome.RetryAt = job.retryAfter(failure, time.Now()); outcome.RetryAt != nil {
			outcome.Status = "retrying"
		}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(s.ctx), 5*time.Second)
	defer cancel()
	err := s.queue.FinishWith(ctx, record.ID, outcome, func(tx *sql.Tx, _ downloadqueue.Job) error {
		if job.Automatic && outcome.Status != "retrying" {
			return s.finishPersistentAutomaticDownload(ctx, tx, job, failure)
		}
		return nil
	})
	if err != nil {
		slog.Error("Could not record YouTube download result", "job", record.ID, "error", err)
	}
}
