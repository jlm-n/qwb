package youtube

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log/slog"
	"time"
)

const (
	automaticTickInterval = 2 * time.Second
	automaticBatchSize    = 4
	automaticBusyRetry    = 15 * time.Second
	automaticStorageRetry = time.Minute
)

var errAutomaticScheduleChanged = errors.New("The automatic schedule changed before verification finished.")

func (job Job) matchesSchedule(source Source) bool {
	return !job.automatic || (source.automaticEnabled() && job.automaticRevision == source.automaticRevision &&
		job.folderRevision == source.folderRevision)
}

func (s *Service) runAutomatic() {
	ticker := time.NewTicker(automaticTickInterval)
	defer ticker.Stop()
	for s.ctx.Err() == nil {
		s.checkAutomaticSources(s.ctx, time.Now())
		s.dispatchAutomaticDownloads(s.ctx, time.Now())
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func automaticSourceIDs(ctx context.Context, db *sql.DB, query string, args ...any) ([]int64, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Service) checkAutomaticSources(ctx context.Context, now time.Time) {
	ids, err := automaticSourceIDs(ctx, s.db, `SELECT s.id FROM sources s
		WHERE s.paused=0 AND s.interval_seconds>0 AND s.local_folder<>''
		AND (s.automatic_checked_at=0 OR s.automatic_checked_at+s.interval_seconds<=?)
		AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.source_id=s.id AND j.status IN ('queued','running'))
		ORDER BY s.automatic_checked_at+s.interval_seconds, s.id LIMIT ?`, now.Unix(), automaticBatchSize)
	if err != nil {
		s.logAutomaticError("Could not select due YouTube sources", err)
		return
	}
	for _, id := range ids {
		if err := s.startAutomaticVerification(ctx, id, now); err != nil {
			s.logAutomaticError("Could not schedule YouTube source verification", err, "source", id)
		}
	}
}

func (s *Service) startAutomaticVerification(ctx context.Context, id int64, now time.Time) error {
	source, err := readSource(ctx, s.db, id)
	if err != nil || !source.automaticEnabled() {
		return err
	}
	folder, err := s.openMediaFolder(source)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		_, updateErr := s.db.ExecContext(ctx, `UPDATE sources SET automatic_checked_at=?, automatic_error=?
			WHERE id=? AND automatic_revision=? AND folder_revision=?`, now.Unix(), compactError(err.Error()), id,
			source.automaticRevision, source.folderRevision)
		return errors.Join(err, updateErr)
	}
	if folder != nil {
		folder.Close()
	}
	_, err = s.queueVerificationJob(ctx, id, true, &source)
	if errors.Is(err, errSourcePaused) || errors.Is(err, errAutomaticScheduleChanged) ||
		errors.Is(err, errActiveJob) || errors.Is(err, errQueueFull) {
		return nil
	}
	return err
}

func recordAutomaticVerification(ctx context.Context, tx *sql.Tx, id int64, videos []Video, failure string, now time.Time) error {
	if failure != "" {
		_, err := tx.ExecContext(ctx, "UPDATE sources SET automatic_checked_at=?, automatic_error=? WHERE id=?", now.Unix(), failure, id)
		return err
	}
	var baselined bool
	if err := tx.QueryRowContext(ctx, "SELECT automatic_baselined FROM sources WHERE id=?", id).Scan(&baselined); err != nil {
		return err
	}
	for _, video := range videos {
		inserted, err := tx.ExecContext(ctx, `INSERT INTO automatic_seen(source_id,video_id) VALUES (?,?)
			ON CONFLICT(source_id,video_id) DO NOTHING`, id, video.ID)
		if err != nil {
			return err
		}
		count, err := inserted.RowsAffected()
		if err != nil {
			return err
		}
		if !baselined || count == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO automatic_pending(source_id,video_id)
			SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM archive WHERE video_id=?)
			ON CONFLICT(source_id,video_id) DO NOTHING`, id, video.ID, video.ID); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `UPDATE sources SET automatic_checked_at=?, automatic_error=NULL,
		automatic_baselined=1 WHERE id=?`, now.Unix(), id)
	return err
}

func (s *Service) dispatchAutomaticDownloads(ctx context.Context, now time.Time) {
	if !s.downloads.canQueueAutomatic(ctx) {
		return
	}
	ids, err := automaticSourceIDs(ctx, s.db, `SELECT s.id FROM sources s JOIN automatic_pending p ON p.source_id=s.id
		WHERE s.paused=0 AND s.interval_seconds>0 AND s.local_folder<>''
		AND p.not_before<=? AND p.leased_folder_revision IS NULL
		GROUP BY s.id ORDER BY min(p.not_before), s.id LIMIT ?`, now.Unix(), automaticBatchSize)
	if err != nil {
		s.logAutomaticError("Could not read the automatic YouTube queue", err)
		return
	}
	for _, id := range ids {
		if !s.downloads.canQueueAutomatic(ctx) {
			break
		}
		if err := s.dispatchAutomaticSource(ctx, id, now); err != nil {
			s.logAutomaticError("Could not queue automatic YouTube downloads", err, "source", id)
		}
	}
}

func (s *Service) dispatchAutomaticSource(ctx context.Context, id int64, now time.Time) error {
	source, err := s.scanLocal(ctx, id)
	if errors.Is(err, fs.ErrNotExist) {
		folder, prepareErr := s.prepareDownloadFolder(ctx, source, true)
		if prepareErr != nil {
			err = prepareErr
		} else {
			folder.Close()
			source, err = s.scanLocal(ctx, id)
		}
	}
	if err != nil {
		_, updateErr := s.db.ExecContext(ctx, `UPDATE automatic_pending SET not_before=?
			WHERE source_id=? AND leased_folder_revision IS NULL AND not_before<=?`,
			now.Add(automaticStorageRetry).Unix(), id, now.Unix())
		return errors.Join(err, updateErr)
	}
	videos, err := s.leaseAutomaticVideos(ctx, source, now)
	if err != nil {
		return err
	}
	for _, videoID := range videos {
		_, err := s.queueAutomaticDownload(ctx, id, videoID, source.folderRevision)
		if err != nil {
			releaseErr := releaseAutomaticPending(ctx, s.db, id, videoID, source.folderRevision, err, now)
			if releaseErr != nil {
				s.logAutomaticError("Could not release automatic YouTube download", releaseErr, "source", id)
			}
		}
	}
	return nil
}

func (s *Service) leaseAutomaticVideos(ctx context.Context, source Source, now time.Time) ([]string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	current, err := readSource(ctx, tx, source.ID)
	if err != nil || !current.automaticEnabled() || current.folderRevision != source.folderRevision {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM automatic_pending AS p WHERE p.source_id=?
		AND p.leased_folder_revision IS NULL
		AND (EXISTS (SELECT 1 FROM archive a WHERE a.video_id=p.video_id)
			OR EXISTS (SELECT 1 FROM source_files f WHERE f.video_id=p.video_id))`, source.ID); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `UPDATE automatic_pending SET leased_folder_revision=? WHERE source_id=? AND video_id IN (
		SELECT video_id FROM automatic_pending WHERE source_id=? AND leased_folder_revision IS NULL AND not_before<=?
		ORDER BY not_before,video_id LIMIT ?
	) RETURNING video_id`, source.folderRevision, source.ID, source.ID, now.Unix(), automaticBatchSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var videos []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		videos = append(videos, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return videos, tx.Commit()
}

func (s *Service) autoDownloadAllowed(ctx context.Context, sourceID int64, videoID string) (bool, error) {
	var allowed bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM sources s JOIN automatic_pending p ON p.source_id=s.id
		WHERE s.id=? AND p.video_id=? AND s.paused=0 AND s.interval_seconds>0 AND s.local_folder<>'')`, sourceID, videoID).Scan(&allowed)
	return allowed, err
}

func (s *Service) automaticDownloadAttempts(ctx context.Context, sourceID int64, videoID string) (int, error) {
	var attempts int
	err := s.db.QueryRowContext(ctx, `SELECT attempts FROM automatic_pending WHERE source_id=? AND video_id=?`, sourceID, videoID).Scan(&attempts)
	if errors.Is(err, sql.ErrNoRows) {
		err = errAutomaticDisabled
	}
	return attempts, err
}

func (s *Service) finishPersistentAutomaticDownload(ctx context.Context, tx *sql.Tx, job DownloadJob, failure error) error {
	var ytDLPError *ytDLPDownloadError
	if errors.As(failure, &ytDLPError) {
		// Only terminal outcomes reach this hook. The persistent queue handles
		// the yt-dlp retry delay and budget while the producer lease stays held.
		failure = nil
	}
	return releaseAutomaticPending(ctx, tx, job.SourceID, job.VideoID, job.folderRevision, failure, time.Now())
}

type automaticPendingWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func releaseAutomaticPending(ctx context.Context, db automaticPendingWriter, sourceID int64, videoID string, revision int64, failure error, now time.Time) error {
	if failure == nil || errors.Is(failure, errAutomaticSatisfied) {
		_, err := db.ExecContext(ctx, "DELETE FROM automatic_pending WHERE source_id=? AND video_id=? AND leased_folder_revision=?",
			sourceID, videoID, revision)
		return err
	}
	if errors.Is(failure, errAutomaticBusy) || errors.Is(failure, errDownloadQueueFull) ||
		errors.Is(failure, errAutomaticDisabled) || errors.Is(failure, errLocalFolderChanged) {
		_, err := db.ExecContext(ctx, `UPDATE automatic_pending SET leased_folder_revision=NULL, not_before=?
			WHERE source_id=? AND video_id=? AND leased_folder_revision=?`,
			now.Add(automaticBusyRetry).Unix(), sourceID, videoID, revision)
		return err
	}
	// A storage or bookkeeping failure gives the producer time to recover before
	// submitting the item again. yt-dlp failures are handled by the queue itself.
	_, err := db.ExecContext(ctx, `UPDATE automatic_pending SET leased_folder_revision=NULL,
		not_before=?+min(60 << min(attempts, 9), 21600), attempts=attempts+1
		WHERE source_id=? AND video_id=? AND leased_folder_revision=?`, now.Unix(), sourceID, videoID, revision)
	return err
}

func (s *Service) logAutomaticError(message string, err error, args ...any) {
	if !errors.Is(err, context.Canceled) && s.ctx.Err() == nil {
		slog.Warn(message, append(args, "error", err)...)
	}
}
