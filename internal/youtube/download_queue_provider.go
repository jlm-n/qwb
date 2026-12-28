package youtube

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

const queueAPI = downloadqueue.APIPath

func (s *Service) DownloadQueue() *downloadqueue.Queue { return s.queue }

func (s *Service) DownloadQueueHandler() http.Handler {
	return s.queue.Handler(map[string]downloadqueue.Provider{youtubeDownloadProvider: s.DownloadProvider()})
}

func (s *Service) DownloadProvider() downloadqueue.Provider {
	return downloadqueue.Provider{
		Available: func() bool { return s.downloads != nil },
		Wake: func() {
			if s.downloads != nil {
				s.downloads.wakeWorkers()
			}
		},
		Cancel: s.cancelQueuedDownload,
		Retry:  s.retryQueuedDownload,
	}
}

func (s *Service) cancelQueuedDownload(ctx context.Context, tx *sql.Tx, record downloadqueue.Job) error {
	if !record.Automatic {
		return nil
	}
	job, err := youtubeDownloadJob(record)
	if err != nil {
		return err
	}
	return s.finishPersistentAutomaticDownload(ctx, tx, job, nil)
}

func (s *Service) retryQueuedDownload(ctx context.Context, record downloadqueue.Job) (downloadqueue.Job, error) {
	job, err := youtubeDownloadJob(record)
	if err != nil {
		return downloadqueue.Job{}, err
	}
	job, err = s.queueDownload(ctx, job.SourceID, job.VideoID, job.redownload)
	switch {
	case errors.Is(err, errDownloadUnavailable), errors.Is(err, errDownloadQueueFull):
		return downloadqueue.Job{}, downloadqueue.RequestError(http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, errAutomaticBusy), errors.Is(err, errVideoOnDisk):
		return downloadqueue.Job{}, downloadqueue.RequestError(http.StatusConflict, err.Error())
	case errors.Is(err, errNotFound):
		return downloadqueue.Job{}, downloadqueue.ErrNotFound
	case errors.Is(err, errNoLocalFolder):
		return downloadqueue.Job{}, downloadqueue.RequestError(http.StatusBadRequest, err.Error())
	case err != nil:
		return downloadqueue.Job{}, err
	}
	return s.queue.Get(ctx, job.ID)
}
