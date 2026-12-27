package youtube

import (
	"net/http"
	"time"
)

type recentVideo struct {
	SourceID      int64    `json:"sourceId"`
	SourceName    string   `json:"sourceName"`
	ID            string   `json:"id"`
	Title         string   `json:"title"`
	Date          string   `json:"airDate"`
	ThumbnailURL  string   `json:"thumbnailUrl,omitempty"`
	Local         bool     `json:"local"`
	DownloadState string   `json:"downloadState,omitempty"`
	Progress      *float64 `json:"progress,omitempty"`
}

type overview struct {
	Sources int           `json:"sources"`
	Recent  []recentVideo `json:"recent"`
}

func (s *Service) serveOverview(w http.ResponseWriter, r *http.Request) {
	day := r.URL.Query().Get("today")
	if day == "" {
		day = time.Now().UTC().Format(time.DateOnly)
	}
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a valid calendar date (YYYY-MM-DD)."})
		return
	}
	value, err := s.readOverview(r, day)
	respond(w, http.StatusOK, value, err)
}

func (s *Service) readOverview(r *http.Request, day string) (overview, error) {
	ctx := r.Context()
	value := overview{Recent: []recentVideo{}}
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM sources`).Scan(&value.Sources); err != nil {
		return value, err
	}
	rows, err := s.db.QueryContext(ctx, `WITH local AS (
		SELECT source_id, video_id, max(title) AS title, max(air_date) AS air_date
		FROM source_files GROUP BY source_id, video_id
	), stored AS (
		SELECT v.source_id, v.video_id, v.title, v.thumbnail_url,
			CASE WHEN v.date_approximate = 0 AND v.air_date <> '' THEN v.air_date ELSE coalesce(nullif(l.air_date, ''), v.air_date) END AS air_date,
			l.video_id IS NOT NULL AS on_disk
		FROM source_videos v LEFT JOIN local l USING(source_id, video_id)
		UNION ALL
		SELECT l.source_id, l.video_id, l.title, '', l.air_date, 1 FROM local l
		WHERE NOT EXISTS (SELECT 1 FROM source_videos v WHERE v.source_id = l.source_id AND v.video_id = l.video_id)
	), dated AS (
		SELECT stored.*, row_number() OVER (PARTITION BY video_id ORDER BY on_disk DESC, source_id) AS ranking
		FROM stored WHERE air_date <> '' AND air_date <= ?
	)
	SELECT s.id, coalesce(nullif(s.label,''), nullif(s.tvdb_title,''), nullif(s.title,''), s.url),
		d.video_id, d.title, d.air_date, d.thumbnail_url, d.on_disk
	FROM dated d JOIN sources s ON s.id = d.source_id WHERE ranking = 1
	ORDER BY d.air_date DESC, s.id, d.video_id LIMIT 5`, day)
	if err != nil {
		return value, err
	}
	defer rows.Close()
	for rows.Next() {
		var video recentVideo
		if err := rows.Scan(&video.SourceID, &video.SourceName, &video.ID, &video.Title, &video.Date, &video.ThumbnailURL, &video.Local); err != nil {
			return value, err
		}
		video.ThumbnailURL = safeThumbnailURL(video.ThumbnailURL)
		if video.ThumbnailURL == "" && validDownloadID(video.ID) {
			video.ThumbnailURL = videoThumbnailURL(video.ID)
		}
		value.Recent = append(value.Recent, video)
	}
	if err := rows.Err(); err != nil {
		return value, err
	}
	if s.downloads != nil {
		s.downloads.fillRecentProgress(value.Recent)
	}
	return value, nil
}

func (q *downloadQueue) fillRecentProgress(videos []recentVideo) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for i := range videos {
		video := &videos[i]
		var latest DownloadJob
		for _, job := range q.jobs {
			if job.SourceID == video.SourceID && job.VideoID == video.ID && job.ID > latest.ID {
				latest = job
			}
		}
		if latest.Status == "queued" || latest.Status == "running" {
			video.DownloadState, video.Progress = latest.Status, latest.Progress
		}
	}
}
