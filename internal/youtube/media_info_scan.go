package youtube

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

type mediaInfoScanJob struct {
	ID        int64  `json:"id"`
	SourceID  int64  `json:"sourceId"`
	Season    *int   `json:"season,omitempty"`
	Status    string `json:"status"`
	Total     int    `json:"total"`
	Completed int    `json:"completed"`
	Analyzed  int    `json:"analyzed"`
	Skipped   int    `json:"skipped"`
	Failed    int    `json:"failed"`
	Current   string `json:"current,omitempty"`
	Error     string `json:"error,omitempty"`
	source    Source
}

func (job mediaInfoScanJob) active() bool {
	return job.Status == "queued" || job.Status == "running"
}

type mediaInfoScanQueue struct {
	mu      sync.Mutex
	next    int64
	latest  map[int64]mediaInfoScanJob
	pending chan int64
}

func newMediaInfoScanQueue() *mediaInfoScanQueue {
	return &mediaInfoScanQueue{latest: make(map[int64]mediaInfoScanJob), pending: make(chan int64, 16)}
}

func (q *mediaInfoScanQueue) start(source Source, season *int) (mediaInfoScanJob, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if job := q.latest[source.ID]; job.active() {
		sameScope := job.Season == nil && season == nil || job.Season != nil && season != nil && *job.Season == *season
		if sameScope && job.source.folderRevision == source.folderRevision {
			return job, nil
		}
		return mediaInfoScanJob{}, mediaanalysis.Error{Status: http.StatusConflict, Message: "A MediaInfo scan is already running for this YouTube source."}
	}
	q.next++
	job := mediaInfoScanJob{ID: q.next, SourceID: source.ID, Season: season, Status: "queued", source: source}
	select {
	case q.pending <- source.ID:
	default:
		return mediaInfoScanJob{}, errQueueFull
	}
	q.latest[source.ID] = job
	for id, previous := range q.latest {
		if !previous.active() && previous.ID <= job.ID-refreshHistory {
			delete(q.latest, id)
		}
	}
	return job, nil
}

func (q *mediaInfoScanQueue) update(sourceID int64, change func(*mediaInfoScanJob)) mediaInfoScanJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := q.latest[sourceID]
	if change != nil {
		change(&job)
		q.latest[sourceID] = job
	}
	return job
}

func (s *Service) serveMediaInfoScan(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	source, err := readSource(r.Context(), s.db, id)
	if err != nil {
		writeError(w, err)
		return
	}
	queue := s.mediaInfoScans
	if r.Method != http.MethodPost {
		if queue != nil {
			if job := queue.update(id, nil); job.ID != 0 {
				writeJSON(w, http.StatusOK, job)
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if queue == nil {
		writeError(w, mediaanalysis.Error{Status: http.StatusServiceUnavailable, Message: "MediaInfo requires an installed executable and a configured YouTube media root."})
		return
	}
	if source.LocalFolder == "" {
		writeError(w, errNoLocalFolder)
		return
	}
	var scope struct {
		Season *int `json:"season"`
	}
	if !decodeBody(w, r, &scope, 1024) {
		return
	}
	if scope.Season != nil && (*scope.Season < 0 || *scope.Season > 9999) {
		writeError(w, mediaanalysis.Error{Status: http.StatusBadRequest, Message: "Select a valid season year or Undated."})
		return
	}
	job, err := queue.start(source, scope.Season)
	respond(w, http.StatusAccepted, job, err)
}

func (s *Service) runMediaInfoScanWorker() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case id := <-s.mediaInfoScans.pending:
			s.runMediaInfoScan(id)
		}
	}
}

func (s *Service) runMediaInfoScan(id int64) {
	queue := s.mediaInfoScans
	job := queue.update(id, func(job *mediaInfoScanJob) { job.Status = "running" })
	err := s.scanMediaInfoFiles(s.ctx, job)
	queue.update(id, func(job *mediaInfoScanJob) {
		job.Status, job.Current = "succeeded", ""
		if err != nil {
			job.Status, job.Error = "failed", compactError(err.Error())
		} else if job.Failed != 0 && job.Failed == job.Total {
			job.Status = "failed"
		}
	})
}

func (s *Service) scanMediaInfoFiles(ctx context.Context, job mediaInfoScanJob) error {
	files, err := s.mediaInfoFiles(ctx, job.source, job.Season)
	if err != nil {
		return err
	}
	s.mediaInfoScans.update(job.SourceID, func(job *mediaInfoScanJob) { job.Total = len(files) })
	for _, file := range files {
		var current bool
		if err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM sources WHERE id = ? AND folder_revision = ?)`,
			job.SourceID, job.source.folderRevision).Scan(&current); err != nil {
			return err
		}
		if !current {
			return errLocalFolderChanged
		}
		s.mediaInfoScans.update(job.SourceID, func(job *mediaInfoScanJob) { job.Current = file.Name() })
		result, err := s.reportForMediaFile(ctx, job.source, file, true, true)
		s.mediaInfoScans.update(job.SourceID, func(job *mediaInfoScanJob) {
			job.Completed++
			switch {
			case err != nil:
				job.Failed++
				if job.Error == "" {
					job.Error = compactError(err.Error())
				}
			case result.Saved:
				job.Analyzed++
			default:
				job.Skipped++
			}
		})
	}
	return nil
}

func (s *Service) mediaInfoFiles(ctx context.Context, source Source, season *int) ([]mediaanalysis.File, error) {
	var paths map[string]bool
	if season != nil {
		videos, err := readVideos(ctx, s.db, source.ID, "")
		if err != nil {
			return nil, err
		}
		paths = make(map[string]bool)
		for _, video := range videos {
			if youtubeEpisodeYear(video) != *season {
				continue
			}
			for _, file := range video.LocalFiles {
				paths[file.Path] = true
			}
		}
	}
	rows, err := s.db.QueryContext(ctx, `SELECT path, size, identity, modified_at FROM source_files WHERE source_id = ? ORDER BY path`, source.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []mediaanalysis.File
	prefix := source.LocalFolder + "/"
	for rows.Next() {
		file := mediaanalysis.File{LocalRoot: s.mediaRoot}
		if err := rows.Scan(&file.Path, &file.Size, &file.Identity, &file.Date); err != nil {
			return nil, err
		}
		if strings.HasPrefix(file.Path, prefix) && (paths == nil || paths[file.Path]) {
			files = append(files, file)
		}
	}
	return files, rows.Err()
}

func youtubeEpisodeYear(video Video) int {
	// This mirrors the publication year grouping in the YouTube episode table.
	if video.AirDate != "" {
		year, _, _ := strings.Cut(video.AirDate, "-")
		number, _ := strconv.Atoi(year)
		return number
	}
	return video.SeasonYear
}
