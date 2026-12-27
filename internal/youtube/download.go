package youtube

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

const (
	maxDownloadQueue   = 16
	maxDownloadHistory = 100
	maxDownloadWorkers = 8
	downloadTimeout    = 6 * time.Hour
	maxDownloadLine    = 16 << 10
)

var (
	errDownloadUnavailable = errors.New("YouTube downloads require yt-dlp and a configured media root.")
	errDownloadQueueFull   = errors.New("The YouTube download queue is full.")
	errVideoOnDisk         = errors.New("This video is already on disk.")
	errInvalidOutput       = errors.New("yt-dlp did not produce a usable video file.")
	errAutomaticSatisfied  = errors.New("This video is already on disk or in the archive.")
	errAutomaticDisabled   = errors.New("Automatic downloads are disabled for this source.")
	errAutomaticBusy       = errors.New("This video is already queued for another download.")
)

type DownloadJob struct {
	ID        int64    `json:"id"`
	SourceID  int64    `json:"sourceId"`
	VideoID   string   `json:"videoId"`
	Status    string   `json:"status"`
	Phase     string   `json:"phase,omitempty"`
	Progress  *float64 `json:"progress,omitempty"`
	Error     string   `json:"error,omitempty"`
	Automatic bool     `json:"automatic,omitempty"`
	Skipped   bool     `json:"skipped,omitempty"`

	folderRevision    int64
	automaticRevision int64
	redownload        bool
}

type downloadQueue struct {
	binary string
	wake   chan struct{}
	mu     sync.Mutex
	nextID int64
	jobs   map[int64]DownloadJob
	queued []int64
}

func (s *Service) initDownloads(binary string, concurrency int) {
	if binary == "" || s.mediaRoot == "" {
		return
	}
	s.downloads = &downloadQueue{binary: binary, wake: make(chan struct{}, maxDownloadQueue), jobs: make(map[int64]DownloadJob)}
	for range min(max(concurrency, 1), maxDownloadWorkers) {
		s.worker.Go(s.runDownloads)
	}
}

func (s *Service) serveDownload(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	videoID := r.PathValue("videoId")
	if !validDownloadID(videoID) {
		writeError(w, errNotFound)
		return
	}
	redownload := r.URL.Query().Get("redownload") == "1"
	job, err := s.queueDownload(r.Context(), id, videoID, redownload)
	switch {
	case errors.Is(err, errDownloadUnavailable), errors.Is(err, errDownloadQueueFull):
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
	case errors.Is(err, errVideoOnDisk), errors.Is(err, errAutomaticBusy):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	default:
		respond(w, http.StatusAccepted, job, err)
	}
}

func (s *Service) serveDownloadJob(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	if s.downloads == nil {
		writeError(w, errNotFound)
		return
	}
	s.downloads.mu.Lock()
	job, found := s.downloads.jobs[id]
	s.downloads.mu.Unlock()
	if !found {
		writeError(w, errNotFound)
		return
	}
	writeJSON(w, http.StatusOK, job)
}

func (s *Service) serveSourceDownloads(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	if _, err := readSource(r.Context(), s.db, id); err != nil {
		writeError(w, err)
		return
	}
	jobs := []DownloadJob{}
	if s.downloads != nil {
		jobs = s.downloads.recentForSource(id)
	}
	writeJSON(w, http.StatusOK, map[string][]DownloadJob{"jobs": jobs})
}

func (q *downloadQueue) recentForSource(id int64) []DownloadJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	latest := make(map[string]DownloadJob)
	for _, job := range q.jobs {
		if job.SourceID == id && job.ID > latest[job.VideoID].ID {
			latest[job.VideoID] = job
		}
	}
	jobs := make([]DownloadJob, 0, len(latest))
	for _, job := range latest {
		jobs = append(jobs, job)
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].ID > jobs[j].ID })
	return jobs
}

func validDownloadID(id string) bool { return videoID.MatchString(id) }

func (s *Service) queueDownload(ctx context.Context, id int64, videoID string, redownload bool) (DownloadJob, error) {
	return s.enqueueDownload(ctx, id, videoID, false, redownload, nil)
}

func (s *Service) queueAutomaticDownload(ctx context.Context, id int64, videoID string, expectedRevision ...int64) (DownloadJob, error) {
	var expected *int64
	if len(expectedRevision) != 0 {
		expected = &expectedRevision[0]
	}
	return s.enqueueDownload(ctx, id, videoID, true, false, expected)
}

func (s *Service) enqueueDownload(ctx context.Context, id int64, videoID string, automatic, redownload bool, expectedRevision *int64) (DownloadJob, error) {
	q := s.downloads
	if q == nil {
		return DownloadJob{}, errDownloadUnavailable
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	if s.ctx.Err() != nil {
		return DownloadJob{}, errDownloadUnavailable
	}
	source, video, err := s.downloadDestination(ctx, id, videoID)
	if automatic && errors.Is(err, errNoLocalFolder) {
		return DownloadJob{}, errAutomaticDisabled
	}
	if err != nil {
		return DownloadJob{}, err
	}
	if expectedRevision != nil && source.folderRevision != *expectedRevision {
		return DownloadJob{}, errLocalFolderChanged
	}
	// Other enqueues hold mediaMutation. An active job may finish while checking
	// the inventory, but a second job cannot be added for this video in that gap.
	q.mu.Lock()
	var active DownloadJob
	for _, job := range q.jobs {
		if job.VideoID != videoID || (job.Status != "queued" && job.Status != "running") {
			continue
		}
		active = job
		break
	}
	q.mu.Unlock()
	if active.ID != 0 {
		if active.SourceID == id && (!automatic || active.Automatic) && (!redownload || active.redownload) {
			return active, nil
		}
		return DownloadJob{}, errAutomaticBusy
	}
	if automatic {
		if err := s.checkAutomaticDownload(ctx, id, videoID); err != nil {
			return DownloadJob{}, err
		}
	} else if !redownload && len(video.LocalFiles) != 0 {
		return DownloadJob{}, errVideoOnDisk
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.queued) >= maxDownloadQueue {
		return DownloadJob{}, errDownloadQueueFull
	}
	q.nextID++
	job := DownloadJob{
		ID: q.nextID, SourceID: id, VideoID: videoID, Status: "queued", Automatic: automatic,
		folderRevision: source.folderRevision, automaticRevision: source.automaticRevision, redownload: redownload,
	}
	q.jobs[job.ID] = job
	q.queued = append(q.queued, job.ID)
	for id, previous := range q.jobs {
		if id <= q.nextID-maxDownloadHistory && (previous.Status == "failed" || previous.Status == "succeeded") {
			delete(q.jobs, id)
		}
	}
	// Each queue slot contributes one signal. Workers take one FIFO job per signal.
	q.wake <- struct{}{}
	return job, nil
}

func (s *Service) checkAutomaticDownload(ctx context.Context, sourceID int64, videoID string) error {
	if err := checkAutomaticDuplicate(ctx, s.db, videoID); err != nil {
		return err
	}
	allowed, err := s.autoDownloadAllowed(ctx, sourceID, videoID)
	if err != nil {
		return err
	}
	if !allowed {
		return errAutomaticDisabled
	}
	return nil
}

func checkAutomaticDuplicate(ctx context.Context, db sourceReader, videoID string) error {
	var known bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM archive WHERE video_id=?1)
		OR EXISTS(SELECT 1 FROM source_files WHERE video_id=?1)`, videoID).Scan(&known); err != nil {
		return err
	}
	if known {
		return errAutomaticSatisfied
	}
	return nil
}

func (q *downloadQueue) next() (DownloadJob, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.queued) == 0 {
		return DownloadJob{}, false
	}
	id := q.queued[0]
	q.queued = q.queued[1:]
	job := q.jobs[id]
	job.Status, job.Phase = "running", "download"
	q.jobs[id] = job
	return job, true
}

func (q *downloadQueue) progress(id int64, phase string, value *float64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := q.jobs[id]
	job.Phase = phase
	if value != nil && (job.Progress == nil || *job.Progress < *value) {
		job.Progress = value
	}
	q.jobs[id] = job
}

func (q *downloadQueue) finish(id int64, err error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	job := q.jobs[id]
	job.Phase = ""
	if job.Automatic && (errors.Is(err, errAutomaticSatisfied) || errors.Is(err, errAutomaticDisabled) || errors.Is(err, errLocalFolderChanged)) {
		job.Status, job.Skipped = "succeeded", true
	} else if err != nil {
		job.Status, job.Error = "failed", compactError(err.Error())
	} else {
		done := float64(100)
		job.Status, job.Progress = "succeeded", &done
	}
	q.jobs[id] = job
}

func (s *Service) runDownloads() {
	q := s.downloads
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-q.wake:
			if s.ctx.Err() != nil {
				return
			}
			job, ok := q.next()
			if !ok {
				continue
			}
			ctx, cancel := context.WithTimeout(s.ctx, downloadTimeout)
			err := s.executeDownload(ctx, job)
			cancel()
			q.finish(job.ID, err)
			if job.Automatic {
				s.finishAutomaticDownload(job, err)
			}
		}
	}
}

func (s *Service) checkAutomaticRevision(source Source, job DownloadJob) error {
	if source.folderRevision != job.folderRevision {
		return errLocalFolderChanged
	}
	if source.Paused || source.IntervalSeconds <= 0 || source.LocalFolder == "" || source.automaticRevision != job.automaticRevision {
		return errAutomaticDisabled
	}
	return nil
}

func (s *Service) executeDownload(ctx context.Context, job DownloadJob) error {
	if !job.Automatic {
		return s.downloadVideo(ctx, job)
	}
	active, cancel := context.WithCancelCause(ctx)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-active.Done():
				return
			case <-ticker.C:
				source, err := readSource(active, s.db, job.SourceID)
				if errors.Is(err, errNotFound) {
					cancel(errAutomaticDisabled)
				} else if err == nil {
					if changed := s.checkAutomaticRevision(source, job); changed != nil {
						cancel(changed)
					}
				}
			}
		}
	}()
	err := s.downloadVideo(active, job)
	cause := context.Cause(active)
	cancel(nil)
	<-stopped
	if err != nil && (errors.Is(cause, errAutomaticDisabled) || errors.Is(cause, errLocalFolderChanged)) {
		return cause
	}
	return err
}

func downloadArgs(id string, settings DownloadSettings) []string {
	args := []string{
		"--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-remote-components",
		"--no-playlist", "--no-simulate", "--no-overwrites",
		"--socket-timeout", "30", "--retries", "3", "--fragment-retries", "3",
		"--output", "video.%(ext)s",
		"--color", "never", "--newline", "--progress", "--progress-delta", "0.5",
		"--progress-template", "download:QWB_PROGRESS %(progress.downloaded_bytes)j %(progress.total_bytes)j %(progress.total_bytes_estimate)j",
		"--progress-template", "postprocess:QWB_POSTPROCESS",
		"--print", "after_move:QWB_FILE %(filepath)j",
		"--print", "after_move:QWB_DATE %(release_date,release_timestamp>%Y%m%d,upload_date,timestamp>%Y%m%d)j",
		"--print", "after_move:QWB_INDEX %(playlist_index)j",
		"--print", "after_move:QWB_TIMESTAMP %(release_timestamp,timestamp)j",
	}
	args = append(args, downloadFormatArgs(settings)...)
	if settings.Subtitles == "manual" || settings.Subtitles == "auto" {
		args = append(args, "--write-subs", "--embed-subs", "--convert-subs", "srt", "--compat-options", "no-live-chat")
		if settings.Subtitles == "auto" {
			args = append(args, "--write-auto-subs")
		}
		if len(settings.SubtitleLanguages) != 0 {
			args = append(args, "--sub-langs", strings.Join(settings.SubtitleLanguages, ","))
		}
	}
	if settings.EmbedMetadata {
		args = append(args, "--embed-metadata", "--embed-chapters", "--no-embed-info-json")
	}
	if settings.EmbedThumbnail {
		args = append(args, "--embed-thumbnail")
	}
	return append(args, "--", watchURL(id))
}

func downloadFormatArgs(settings DownloadSettings) []string {
	format := "bv*+ba/b"
	if settings.MaxHeight > 0 {
		filter := fmt.Sprintf("[height<=%d]", settings.MaxHeight)
		format = "bv*" + filter + "+ba/b" + filter
	}
	container := settings.Container
	if container == "auto" {
		container = "mkv"
	}
	sort := "ext:mp4:m4a"
	if container == "mp4" {
		sort = "vcodec:h264,lang,quality,res,fps,hdr:12,acodec:aac,ext:mp4:m4a"
	}
	args := []string{"--format", format, "--format-sort", sort}
	if container == "mp4" || container == "mkv" {
		args = append(args, "--merge-output-format", container, "--remux-video", container)
	}
	return args
}

type downloadOutput struct {
	line       []byte
	truncated  bool
	diagnostic string
	filename   string
	date       string
	index      int
	timestamp  int64
	progress   func(phase string, value *float64)
}

func (output *downloadOutput) Write(buffer []byte) (int, error) {
	for _, character := range buffer {
		if character == '\n' || character == '\r' {
			output.flush()
			continue
		}
		if len(output.line) < maxDownloadLine {
			output.line = append(output.line, character)
		} else {
			output.truncated = true
		}
	}
	return len(buffer), nil
}

func (output *downloadOutput) flush() {
	line := strings.TrimSpace(string(output.line))
	truncated := output.truncated
	output.line = output.line[:0]
	output.truncated = false
	if truncated || line == "" {
		return
	}
	switch {
	case strings.HasPrefix(line, "QWB_PROGRESS "):
		if value, ok := parseDownloadProgress(strings.Fields(strings.TrimPrefix(line, "QWB_PROGRESS "))); ok {
			output.progress("download", &value)
		}
	case line == "QWB_POSTPROCESS":
		output.progress("postprocess", nil)
	case strings.HasPrefix(line, "QWB_FILE "):
		_ = json.Unmarshal([]byte(strings.TrimPrefix(line, "QWB_FILE ")), &output.filename)
	case strings.HasPrefix(line, "QWB_DATE "):
		_ = json.Unmarshal([]byte(strings.TrimPrefix(line, "QWB_DATE ")), &output.date)
	case strings.HasPrefix(line, "QWB_INDEX "):
		if n, err := strconv.Atoi(strings.Trim(strings.TrimPrefix(line, "QWB_INDEX "), `"`)); err == nil && n > 0 {
			output.index = n
		}
	case strings.HasPrefix(line, "QWB_TIMESTAMP "):
		if ts, err := strconv.ParseFloat(strings.Trim(strings.TrimPrefix(line, "QWB_TIMESTAMP "), `"`), 64); err == nil && ts > 0 && ts < 253402300800 {
			output.timestamp = int64(ts)
		}
	case strings.HasPrefix(line, "ERROR:"):
		output.diagnostic = compactError(line)
	}
}

func parseDownloadProgress(fields []string) (float64, bool) {
	if len(fields) != 3 {
		return 0, false
	}
	done, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || done < 0 || math.IsNaN(done) || math.IsInf(done, 0) {
		return 0, false
	}
	for _, value := range fields[1:] {
		total, err := strconv.ParseFloat(value, 64)
		if err == nil && total > 0 && !math.IsInf(total, 0) {
			// Leave room for remuxing and the local publication.
			return min(done/total*95, 95), true
		}
	}
	return 0, false
}

func (s *Service) downloadVideo(ctx context.Context, job DownloadJob) error {
	source, video, err := s.downloadDestination(ctx, job.SourceID, job.VideoID)
	if job.Automatic && errors.Is(err, errNoLocalFolder) {
		return errAutomaticDisabled
	}
	if err != nil {
		return err
	}
	if source.folderRevision != job.folderRevision {
		return errLocalFolderChanged
	}
	if job.Automatic {
		if err := s.checkAutomaticRevision(source, job); err != nil {
			return err
		}
		if err := s.checkAutomaticDownload(ctx, source.ID, video.ID); err != nil {
			return err
		}
	} else if !job.redownload && len(video.LocalFiles) != 0 {
		return errVideoOnDisk
	}
	folder, err := s.prepareDownloadFolder(ctx, source, job.Automatic)
	if err != nil {
		return err
	}
	defer folder.Close()
	if !job.redownload {
		if recovered, err := s.recoverDownload(ctx, source, folder, video.ID); recovered || err != nil {
			return err
		}
	}
	if job.Automatic {
		if err := s.checkAutomaticFolder(ctx, folder, source, video.ID); err != nil {
			return err
		}
	}
	if err := checkDownloadSeasonWritable(folder, source.LocalFolder, video); err != nil {
		return err
	}
	settings, err := s.effectiveDownloadSettings(ctx, source.ID)
	if err != nil {
		return fmt.Errorf("Could not load YouTube download settings: %w", err)
	}

	// A private process-owned directory is the only destination passed to yt-dlp.
	// The final copy and publication use rooted operations on the configured media folder.
	staging, err := os.MkdirTemp("", "qwb-youtube-download-*")
	if err != nil {
		return errors.New("Could not create the temporary YouTube download folder.")
	}
	defer os.RemoveAll(staging)
	staging, err = filepath.EvalSymlinks(staging)
	if err != nil {
		return errors.New("Could not resolve the temporary YouTube download folder.")
	}
	output := downloadOutput{progress: func(phase string, value *float64) {
		s.downloads.progress(job.ID, phase, value)
	}}
	cmd := exec.CommandContext(ctx, s.downloads.binary, downloadArgs(video.ID, settings)...)
	configureDownloadProcess(cmd)
	cmd.Dir = staging
	cmd.Stdout, cmd.Stderr = &output, &output
	cmd.WaitDelay = 5 * time.Second
	if err := cmd.Run(); err != nil {
		output.flush()
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return errors.New("The YouTube download timed out.")
		case ctx.Err() != nil:
			return errors.New("The YouTube download was interrupted.")
		case output.diagnostic != "":
			return errors.New(strings.ReplaceAll(output.diagnostic, staging, "[temporary folder]"))
		default:
			return errors.New("yt-dlp could not download this video.")
		}
	}
	output.flush()
	movie, ext, err := openDownloadOutput(staging, output.filename)
	if err != nil {
		return err
	}
	defer movie.Close()

	current, err := readSource(ctx, s.db, source.ID)
	if err != nil || current.folderRevision != source.folderRevision {
		return errLocalFolderChanged
	}

	exactDate := downloadAirDate(output.date)
	if output.index > 0 {
		video.YouTubeIndex = output.index
	}
	if output.timestamp > 0 {
		video.PublishedTimestamp = output.timestamp
	}
	if exactDate == "" && video.PublishedTimestamp > 0 {
		exactDate = downloadAirDate(time.Unix(video.PublishedTimestamp, 0).UTC().Format("20060102"))
	}
	seasonDate := exactDate
	if seasonDate == "" {
		seasonDate = video.AirDate
	}
	seasonName := downloadSeason(seasonDate)
	destination := path.Join(source.LocalFolder, seasonName)
	season, err := openDownloadSeason(folder, seasonName, destination)
	if err != nil {
		return err
	}
	defer season.Close()
	s.downloads.progress(job.ID, "publish", nil)
	pending, checksum, err := copyDownload(ctx, season, movie, destination)
	if err != nil {
		return err
	}
	defer season.Remove(pending)
	if job.Automatic {
		if err := s.checkAutomaticFolder(ctx, folder, source, video.ID); err != nil {
			return err
		}
	}
	namingDate := exactDate
	if namingDate == "" && !video.DateApproximate {
		namingDate = downloadAirDate(strings.ReplaceAll(seasonDate, "-", ""))
	}
	return s.publishDownload(ctx, job, source, folder, season, seasonName, stagedDownload{
		video: video, pending: pending, extension: ext, namingDate: namingDate, exactDate: exactDate, checksum: checksum,
	})
}

func (s *Service) prepareDownloadFolder(ctx context.Context, source Source, automatic bool) (*os.Root, error) {
	folder, err := s.openMediaFolder(source)
	if !errors.Is(err, fs.ErrNotExist) {
		return folder, err
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	current, err := readSource(ctx, s.db, source.ID)
	if err != nil {
		return nil, err
	}
	if current.folderRevision != source.folderRevision {
		return nil, errLocalFolderChanged
	}
	if automatic && (!current.automaticEnabled() || current.automaticRevision != source.automaticRevision) {
		return nil, errAutomaticDisabled
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return s.openSourceFolder(current.LocalFolder, true)
}

func (s *Service) checkAutomaticFolder(ctx context.Context, folder *os.Root, source Source, videoID string) error {
	published, err := s.downloadPaths(ctx, source.ID, "")
	if err != nil {
		return err
	}
	files, err := readLocalFilesWithPublished(ctx, folder, source.LocalFolder, published, maxLocalScanEntries, maxLocalScanFiles)
	if err != nil {
		return err
	}
	for _, file := range files {
		if file.videoID == videoID {
			return errAutomaticSatisfied
		}
	}
	return nil
}

func openDownloadOutput(staging, output string) (*os.File, string, error) {
	if output == "" {
		return nil, "", errInvalidOutput
	}
	if !filepath.IsAbs(output) {
		output = filepath.Join(staging, output)
	}
	filename := filepath.Base(output)
	ext := strings.ToLower(filepath.Ext(filename))
	if filepath.Clean(output) != filepath.Join(staging, filename) ||
		strings.TrimSuffix(filename, filepath.Ext(filename)) != "video" || !isLocalVideoExtension(ext) {
		return nil, "", errInvalidOutput
	}
	info, err := os.Lstat(output)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return nil, "", errInvalidOutput
	}
	file, err := os.Open(output)
	if err != nil {
		return nil, "", errInvalidOutput
	}
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) {
		file.Close()
		return nil, "", errInvalidOutput
	}
	return file, ext, nil
}

func downloadAirDate(value string) string {
	date, err := time.Parse("20060102", value)
	if err != nil || date.Year() < 1900 || date.Year() > 9998 {
		return ""
	}
	return date.Format(time.DateOnly)
}

func downloadSeason(airDate string) string {
	date, err := time.Parse(time.DateOnly, airDate)
	if err != nil || date.Year() < 1900 || date.Year() > 9998 {
		return "Undated"
	}
	return "Season." + date.Format("2006")
}

func openDownloadSeason(folder *os.Root, name, destination string) (*os.Root, error) {
	if err := folder.Mkdir(name, 0755); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, downloadWriteError("prepare the season folder", destination, err)
	}
	info, err := folder.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil, errors.New("The YouTube season destination is not a regular folder.")
	}
	season, err := folder.OpenRoot(name)
	if err != nil {
		return nil, errors.New("Could not open the YouTube season folder.")
	}
	opened, statErr := season.Stat(".")
	if statErr != nil || !os.SameFile(info, opened) {
		season.Close()
		return nil, errLocalFolderChanged
	}
	return season, nil
}

func checkDownloadSeasonWritable(folder *os.Root, sourcePath string, video Video) error {
	name := downloadSeason(video.AirDate)
	if video.DateApproximate || name == "Undated" {
		return nil
	}
	// An existing season with a known publication year is a useful early check.
	// Leave new folders and dates not yet confirmed to the publication step.
	info, err := inspectSourceFolder(folder, name, false)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	season, err := openInspectedSourceFolder(folder, name, info)
	if err != nil {
		return err
	}
	defer season.Close()
	file, temporary, err := createDownloadStage(season)
	if err == nil {
		err = errors.Join(file.Close(), season.Remove(temporary))
	}
	if err != nil {
		return downloadWriteError("write to the YouTube season folder", path.Join(sourcePath, name), err)
	}
	return nil
}

type downloadReader struct {
	ctx context.Context
	io.Reader
}

func (reader downloadReader) Read(buffer []byte) (int, error) {
	if err := reader.ctx.Err(); err != nil {
		return 0, err
	}
	return reader.Reader.Read(buffer)
}

func createDownloadStage(folder *os.Root) (*os.File, string, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, "", err
	}
	name := ".qwb-download-" + hex.EncodeToString(random[:])
	file, err := folder.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	return file, name, err
}

func copyDownload(ctx context.Context, folder *os.Root, movie *os.File, destination string) (string, uint32, error) {
	file, name, err := createDownloadStage(folder)
	if err != nil {
		return "", 0, downloadWriteError("stage the video", destination, err)
	}
	checksum := crc32.NewIEEE()
	_, copyErr := io.Copy(io.MultiWriter(file, checksum), downloadReader{ctx: ctx, Reader: movie})
	if err := errors.Join(copyErr, file.Sync(), file.Close()); err != nil {
		_ = folder.Remove(name)
		return "", 0, downloadWriteError("stage the video", destination, err)
	}
	return name, checksum.Sum32(), nil
}

func downloadWriteError(operation, destination string, err error) error {
	slog.Warn("YouTube download filesystem operation failed", "operation", operation, "folder", destination, "error", err)
	var detail string
	switch {
	case errors.Is(err, syscall.EROFS):
		detail = "The YouTube mount is read-only."
	case errors.Is(err, fs.ErrPermission):
		detail = "QWB does not have write permission in this folder."
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		detail = "The YouTube mount is out of space or has reached a quota."
	default:
		detail = "Check access to the YouTube mount."
	}
	cause := err
	var fileError *fs.PathError
	if errors.As(err, &fileError) {
		cause = fileError.Err
	}
	return fmt.Errorf("Could not %s at %q: %s (%w)", operation, destination, detail, cause)
}

type stagedDownload struct {
	video      Video
	pending    string
	extension  string
	namingDate string
	exactDate  string
	checksum   uint32
}

func (s *Service) publishDownload(ctx context.Context, job DownloadJob, source Source, folder, season *os.Root, seasonName string, staged stagedDownload) error {
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	fresh, err := readSource(ctx, s.db, source.ID)
	if err != nil || fresh.folderRevision != source.folderRevision {
		return errLocalFolderChanged
	}
	if err := s.validateDownloadFolders(source, folder, season, seasonName); err != nil {
		return err
	}
	if job.Automatic {
		if err := s.checkAutomaticRevision(fresh, job); err != nil {
			return err
		}
		if err := s.checkAutomaticDownload(ctx, source.ID, job.VideoID); err != nil {
			return err
		}
	}
	file, recovered, err := s.preparePublication(ctx, source, season, seasonName, staged)
	if err != nil {
		return err
	}
	if !recovered {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := season.Link(staged.pending, path.Base(file.Path)); err != nil {
			if errors.Is(err, fs.ErrExist) {
				return errVideoOnDisk
			}
			return downloadWriteError("publish the video", path.Join(source.LocalFolder, seasonName), err)
		}
	}

	// The path-to-ID intent was committed before linking the file, so a later
	// folder scan can recover the inventory and archive if this write fails.
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := s.recordDownload(saveCtx, source.ID, file); err != nil {
		slog.Error("Could not record the published YouTube video", "source", source.ID, "error", err)
		return errors.New("The video is on disk, but its archive entry could not be saved.")
	}
	return nil
}

func (s *Service) preparePublication(ctx context.Context, source Source, season *os.Root, seasonName string, staged stagedDownload) (publishedVideo, bool, error) {
	info, err := season.Lstat(staged.pending)
	if err != nil || !info.Mode().IsRegular() {
		return publishedVideo{}, false, errLocalFolderChanged
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return publishedVideo{}, false, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE source_videos SET air_date=CASE WHEN ?='' THEN air_date ELSE ? END,
		date_approximate=CASE WHEN ?='' THEN date_approximate ELSE 0 END,
		youtube_index=CASE WHEN ?>0 THEN ? ELSE youtube_index END,
		publication_time=CASE WHEN ?>0 THEN ? ELSE publication_time END WHERE source_id=? AND video_id=?`,
		staged.exactDate, staged.exactDate, staged.exactDate, staged.video.YouTubeIndex, staged.video.YouTubeIndex,
		staged.video.PublishedTimestamp, staged.video.PublishedTimestamp, source.ID, staged.video.ID); err != nil {
		return publishedVideo{}, false, err
	}
	index := 0
	if staged.namingDate != "" {
		index, err = reserveEpisodeIndex(ctx, tx, source.ID, staged.video, staged.namingDate)
		if err != nil {
			return publishedVideo{}, false, err
		}
	}
	final := downloadFilename(source, staged.video, staged.namingDate, staged.extension, index, staged.checksum)
	file := publishedVideo{localEpisodeFile: localEpisodeFile{
		LocalFile: LocalFile{Path: path.Join(source.LocalFolder, seasonName, final), Size: info.Size()},
		videoID:   staged.video.ID, title: staged.video.Title, airDate: staged.namingDate,
		modifiedAt: info.ModTime().UTC().Format(time.RFC3339Nano), published: true,
	}, checksum: staged.checksum}
	file.identity, _ = mediaanalysis.Identity(info)
	file.seasonYear, _ = strconv.Atoi(strings.TrimPrefix(seasonName, "Season."))
	if existing, err := season.Lstat(final); err == nil {
		known, err := scanPublishedVideo(tx.QueryRowContext(ctx, `SELECT `+publishedVideoColumns+` FROM source_download_paths
			WHERE source_id=? AND path=?`, source.ID, file.Path))
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (known.videoID != file.videoID || known.checksum != file.checksum)) {
			return publishedVideo{}, false, errVideoOnDisk
		}
		if err != nil {
			return publishedVideo{}, false, err
		}
		if err := tx.Commit(); err != nil {
			return publishedVideo{}, false, err
		}
		valid, err := known.verify(ctx, season, final, existing)
		if err != nil {
			return publishedVideo{}, false, err
		}
		if !valid {
			return publishedVideo{}, false, errVideoOnDisk
		}
		return known, true, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return publishedVideo{}, false, errLocalFolderChanged
	}
	if err := savePublicationIntent(ctx, tx, source.ID, file); err != nil {
		return publishedVideo{}, false, err
	}
	return file, false, tx.Commit()
}

func (s *Service) validateDownloadFolders(source Source, folder, season *os.Root, seasonName string) error {
	currentFolder, err := s.openMediaFolder(source)
	if err != nil {
		return err
	}
	defer currentFolder.Close()
	original, originalErr := folder.Stat(".")
	current, currentErr := currentFolder.Stat(".")
	originalSeason, originalSeasonErr := season.Stat(".")
	currentSeason, currentSeasonErr := currentFolder.Lstat(seasonName)
	if originalErr != nil || currentErr != nil || originalSeasonErr != nil || currentSeasonErr != nil ||
		!os.SameFile(original, current) || !os.SameFile(originalSeason, currentSeason) {
		return errLocalFolderChanged
	}
	return nil
}

func (s *Service) recordDownload(ctx context.Context, sourceID int64, file publishedVideo) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := savePublicationIntent(ctx, tx, sourceID, file); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO source_files (source_id,path,video_id,size,title,air_date,season_year,identity,modified_at)
		VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id,path) DO UPDATE SET video_id=excluded.video_id,size=excluded.size,
			title=excluded.title,air_date=excluded.air_date,season_year=excluded.season_year,identity=excluded.identity,modified_at=excluded.modified_at`,
		sourceID, file.Path, file.videoID, file.Size, file.title, file.airDate, file.seasonYear, file.identity, file.modifiedAt); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO archive(video_id) VALUES (?) ON CONFLICT(video_id) DO NOTHING", file.videoID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE sources SET scan_revision=scan_revision+1 WHERE id=?`, sourceID); err != nil {
		return err
	}
	return tx.Commit()
}
