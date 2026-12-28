package youtube

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"slices"

	_ "modernc.org/sqlite"
)

const applicationID = 1364678996
const schemaV1 = `
CREATE TABLE sources (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	url TEXT NOT NULL UNIQUE,
	kind TEXT NOT NULL,
	label TEXT NOT NULL,
	paused INTEGER NOT NULL,
	entry_limit INTEGER NOT NULL,
	interval_seconds INTEGER NOT NULL,
	last_checked_at TEXT,
	last_successful_at TEXT,
	last_error TEXT
);
CREATE TABLE archive (
	video_id TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE source_videos (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	video_id TEXT NOT NULL,
	position INTEGER NOT NULL,
	title TEXT NOT NULL,
	channel TEXT NOT NULL,
	PRIMARY KEY (source_id, video_id)
);
CREATE TABLE jobs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	status TEXT NOT NULL,
	error TEXT,
	started_at TEXT,
	finished_at TEXT
);
CREATE UNIQUE INDEX one_active_job_per_source ON jobs(source_id) WHERE status IN ('queued', 'running');
PRAGMA application_id = 1364678996;
PRAGMA user_version = 1;
`
const addPreviewMetadata = `
ALTER TABLE sources ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN thumbnail_url TEXT NOT NULL DEFAULT '';
ALTER TABLE source_videos ADD COLUMN thumbnail_url TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 2;
`
const addSeriesMetadata = `
ALTER TABLE sources ADD COLUMN tvdb_id INTEGER;
ALTER TABLE sources ADD COLUMN tvdb_title TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN tvdb_year INTEGER;
ALTER TABLE sources ADD COLUMN tvdb_slug TEXT;
ALTER TABLE sources ADD COLUMN tvdb_poster_url TEXT;
ALTER TABLE sources ADD COLUMN match_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE source_videos ADD COLUMN air_date TEXT NOT NULL DEFAULT '';
ALTER TABLE source_videos ADD COLUMN duration INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 3;
`
const addLocalStorage = `
ALTER TABLE sources ADD COLUMN local_folder TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN last_scan_at TEXT;
ALTER TABLE sources ADD COLUMN scan_error TEXT;
ALTER TABLE sources ADD COLUMN folder_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN scan_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE source_videos ADD COLUMN date_approximate INTEGER NOT NULL DEFAULT 0;
CREATE TABLE source_files (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	video_id TEXT NOT NULL,
	size INTEGER NOT NULL,
	title TEXT NOT NULL,
	air_date TEXT NOT NULL,
	season_year INTEGER NOT NULL,
	PRIMARY KEY (source_id, path)
);
CREATE INDEX source_files_by_video ON source_files(source_id, video_id);
PRAGMA user_version = 4;
`
const addAutomaticDownloads = `
ALTER TABLE sources ADD COLUMN automatic_checked_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN automatic_error TEXT;
ALTER TABLE sources ADD COLUMN automatic_baselined INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN automatic_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN automatic_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN folder_revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE automatic_seen (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	video_id TEXT NOT NULL,
	PRIMARY KEY (source_id, video_id)
);
CREATE TABLE automatic_pending (
	source_id INTEGER NOT NULL,
	video_id TEXT NOT NULL,
	not_before INTEGER NOT NULL DEFAULT 0,
	attempts INTEGER NOT NULL DEFAULT 0,
	leased_folder_revision INTEGER,
	PRIMARY KEY (source_id, video_id),
	FOREIGN KEY (source_id, video_id) REFERENCES source_videos(source_id, video_id) ON DELETE CASCADE
);
CREATE INDEX automatic_pending_due ON automatic_pending(not_before, source_id) WHERE leased_folder_revision IS NULL;
CREATE INDEX source_files_by_id ON source_files(video_id);
PRAGMA user_version = 5;
`
const addDownloadSettings = `
CREATE TABLE youtube_download_settings (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	settings TEXT NOT NULL
);
CREATE TABLE youtube_source_download_settings (
	source_id INTEGER PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
	settings TEXT NOT NULL
);
PRAGMA user_version = 6;
`
const addMediaInfo = `
ALTER TABLE source_files ADD COLUMN identity TEXT NOT NULL DEFAULT '';
ALTER TABLE source_files ADD COLUMN modified_at TEXT NOT NULL DEFAULT '';
CREATE TABLE source_media_info (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	size INTEGER NOT NULL,
	identity TEXT NOT NULL,
	modified_at TEXT NOT NULL,
	fingerprint TEXT NOT NULL,
	report TEXT NOT NULL,
	tags TEXT,
	PRIMARY KEY (source_id, path)
);
PRAGMA user_version = 7;
`
const addDownloadNaming = `
ALTER TABLE source_videos ADD COLUMN youtube_index INTEGER NOT NULL DEFAULT 0;
ALTER TABLE source_videos ADD COLUMN publication_time INTEGER NOT NULL DEFAULT 0;
CREATE TABLE source_episode_numbers (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	air_date TEXT NOT NULL,
	video_id TEXT NOT NULL,
	episode_index INTEGER NOT NULL,
	PRIMARY KEY (source_id, air_date, video_id),
	UNIQUE (source_id, air_date, episode_index)
);
CREATE TABLE source_download_paths (
	source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	video_id TEXT NOT NULL,
	title TEXT NOT NULL,
	air_date TEXT NOT NULL,
	season_year INTEGER NOT NULL,
	size INTEGER NOT NULL,
	identity TEXT NOT NULL,
	modified_at TEXT NOT NULL,
	crc32 INTEGER NOT NULL,
	PRIMARY KEY (source_id, path)
);
CREATE INDEX source_download_paths_by_video ON source_download_paths(source_id, video_id);
PRAGMA user_version = 8;
`
const addChannelSync = `
ALTER TABLE sources ADD COLUMN sync_mode TEXT NOT NULL DEFAULT 'all';
ALTER TABLE sources ADD COLUMN playlist_urls TEXT NOT NULL DEFAULT '[]';
UPDATE sources SET sync_mode='playlists', playlist_urls=json_array(url) WHERE kind='playlist';
PRAGMA user_version = 9;
`

var (
	errNotFound    = errors.New("YouTube source or verification not found.")
	errSourceTaken = errors.New("This YouTube source already exists.")
	errActiveJob   = errors.New("This source already has a verification in progress.")
	errSourceLimit = errors.New("The maximum number of YouTube sources has been reached.")
)

const sourceColumns = `id, url, kind, sync_mode, playlist_urls, label, paused, entry_limit, interval_seconds,
	last_checked_at, last_successful_at, last_error, title, thumbnail_url, match_revision,
	tvdb_id, tvdb_title, tvdb_year, tvdb_slug, tvdb_poster_url,
	local_folder, last_scan_at, scan_error, folder_revision, scan_revision,
	automatic_checked_at, automatic_error, automatic_baselined, automatic_revision,
	(SELECT count(*) FROM source_files WHERE source_id = sources.id),
	(SELECT count(*) FROM source_videos WHERE source_id = sources.id)
	+ (SELECT count(DISTINCT sf.video_id) FROM source_files sf WHERE sf.source_id = sources.id
		AND NOT EXISTS (SELECT 1 FROM source_videos sv WHERE sv.source_id = sf.source_id AND sv.video_id = sf.video_id)),
	CASE WHEN kind = 'playlist' AND thumbnail_url = '' THEN coalesce(
		(SELECT video_id FROM source_videos WHERE source_id = sources.id ORDER BY position, video_id LIMIT 1),
		(SELECT video_id FROM source_files WHERE source_id = sources.id ORDER BY path LIMIT 1), '') ELSE '' END`

type scanner interface {
	Scan(...any) error
}

type sourceReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func openStore(path string) (*sql.DB, error) {
	if path == "" {
		return nil, errors.New("The YouTube service requires a database path.")
	}
	if path != ":memory:" {
		absolute, err := filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(absolute), 0700); err != nil {
			return nil, err
		}
		file, err := os.OpenFile(absolute, os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return nil, err
		}
		if err := file.Close(); err != nil {
			return nil, err
		}
		location := url.URL{Scheme: "file", Path: filepath.ToSlash(absolute)}
		path = location.String() + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := initializeStore(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func initializeStore(db *sql.DB) error {
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var identifier, version int
	if err := tx.QueryRow("PRAGMA application_id").Scan(&identifier); err != nil {
		return err
	}
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch {
	case identifier == applicationID && version >= 1 && version <= 9:
	case identifier == 0 && version == 0:
		var objectCount int
		if err := tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").Scan(&objectCount); err != nil {
			return err
		}
		if objectCount != 0 {
			return errors.New("The YouTube service requires a separate database.")
		}
		if _, err := tx.Exec(schemaV1); err != nil {
			return err
		}
		version = 1
	default:
		return errors.New("Unsupported YouTube database.")
	}
	if version == 1 {
		if _, err := tx.Exec(addPreviewMetadata); err != nil {
			return err
		}
	}
	if version <= 2 {
		if _, err := tx.Exec(addSeriesMetadata); err != nil {
			return err
		}
	}
	if version <= 3 {
		if _, err := tx.Exec(addLocalStorage); err != nil {
			return err
		}
	}
	if version <= 4 {
		if _, err := tx.Exec(addAutomaticDownloads); err != nil {
			return err
		}
	}
	if version <= 5 {
		if _, err := tx.Exec(addDownloadSettings); err != nil {
			return err
		}
	}
	if version <= 6 {
		if _, err := tx.Exec(addMediaInfo); err != nil {
			return err
		}
	}
	if version <= 7 {
		if _, err := tx.Exec(addDownloadNaming); err != nil {
			return err
		}
	}
	if version <= 8 {
		if _, err := tx.Exec(addChannelSync); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = db.Exec("PRAGMA journal_mode = WAL")
	return err
}

func scanSource(row scanner) (Source, error) {
	var source Source
	var match TVDBMatch
	var tvdbID sql.NullInt64
	var firstVideoID string
	var urls string
	err := row.Scan(&source.ID, &source.URL, &source.Kind, &source.SyncMode, &urls, &source.Label, &source.Paused, &source.Limit, &source.IntervalSeconds,
		&source.LastCheckedAt, &source.LastSuccessfulAt, &source.LastError, &source.Title, &source.ThumbnailURL, &source.matchRevision,
		&tvdbID, &match.Title, &match.Year, &match.Slug, &match.PosterURL,
		&source.LocalFolder, &source.LastScanAt, &source.ScanError, &source.folderRevision, &source.scanRevision,
		&source.automaticCheckedAt, &source.AutomaticError, &source.automaticBaselined, &source.automaticRevision, &source.LocalFileCount,
		&source.VideoCount, &firstVideoID)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNotFound
	}
	if err == nil {
		if err := json.Unmarshal([]byte(urls), &source.PlaylistURLs); err != nil {
			return Source{}, err
		}
		if tvdbID.Valid {
			match.ID = tvdbID.Int64
			source.TVDBMatch = &match
		}
		source.ThumbnailURL = safeThumbnailURL(source.ThumbnailURL)
		if source.ThumbnailURL == "" {
			source.ThumbnailURL = videoThumbnailURL(firstVideoID)
		}
		source.setAutomaticDates()
	}
	return source, err
}

func readSource(ctx context.Context, db sourceReader, id int64) (Source, error) {
	return scanSource(db.QueryRowContext(ctx, "SELECT "+sourceColumns+" FROM sources WHERE id = ?", id))
}

func (s *Service) listSources(ctx context.Context) ([]Source, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT "+sourceColumns+" FROM sources ORDER BY label COLLATE NOCASE, url")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sources := []Source{}
	for rows.Next() {
		source, err := scanSource(rows)
		if err != nil {
			return nil, err
		}
		sources = append(sources, source)
	}
	return sources, rows.Err()
}

func insertSource(ctx context.Context, tx *sql.Tx, source Source) (int64, error) {
	if source.SyncMode == "" {
		source.setDefaultSyncMode()
	}
	urls, err := json.Marshal(source.PlaylistURLs)
	if err != nil {
		return 0, err
	}
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO sources(url, kind, sync_mode, playlist_urls, label, paused, entry_limit, interval_seconds)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(url) DO NOTHING RETURNING id`,
		source.URL, source.Kind, source.SyncMode, string(urls), source.Label, source.Paused, source.Limit, source.IntervalSeconds).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		err = errSourceTaken
	}
	return id, err
}

func (s *Service) addSource(ctx context.Context, input sourceInput) (Source, error) {
	source, err := updatedSource(Source{Limit: defaultLimit, Paused: true}, input)
	if err != nil {
		return Source{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM sources").Scan(&count); err != nil {
		return Source{}, err
	}
	if count >= maxSources {
		return Source{}, errSourceLimit
	}
	source.ID, err = insertSource(ctx, tx, source)
	if err != nil {
		return Source{}, err
	}
	return source, tx.Commit()
}

func hasActiveJob(ctx context.Context, db sourceReader, id int64) (bool, error) {
	var active bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM jobs WHERE source_id = ? AND status IN ('queued', 'running'))", id).Scan(&active)
	return active, err
}

func (s *Service) editSource(ctx context.Context, id int64, input sourceInput) (Source, error) {
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	old, err := readSource(ctx, tx, id)
	if err != nil {
		return Source{}, err
	}
	source, err := updatedSource(old, input)
	if err != nil {
		return Source{}, err
	}

	urlChanged := source.URL != old.URL
	convertingPlaylist := urlChanged && old.Kind == "playlist" && source.Kind == "channel"
	if convertingPlaylist && (source.SyncMode != syncPlaylists || !slices.Contains(source.PlaylistURLs, old.URL)) {
		return Source{}, errLegacyPlaylistConversion
	}
	syncChanged := urlChanged || source.SyncMode != old.SyncMode || !slices.Equal(source.PlaylistURLs, old.PlaylistURLs)
	if syncChanged {
		active, err := hasActiveJob(ctx, tx, id)
		if err != nil {
			return Source{}, err
		}
		if active {
			return Source{}, errActiveJob
		}
	}
	if urlChanged {
		var occupied bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sources WHERE url = ?)", source.URL).Scan(&occupied); err != nil {
			return Source{}, err
		}
		if occupied {
			return Source{}, errSourceTaken
		}
	}
	if urlChanged && !convertingPlaylist {
		if _, err := tx.ExecContext(ctx, "DELETE FROM source_videos WHERE source_id = ?", id); err != nil {
			return Source{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM automatic_seen WHERE source_id = ?", id); err != nil {
			return Source{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM source_files WHERE source_id = ?", id); err != nil {
			return Source{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM source_episode_numbers WHERE source_id = ?", id); err != nil {
			return Source{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM source_download_paths WHERE source_id = ?", id); err != nil {
			return Source{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE sources SET title='', thumbnail_url='',
			tvdb_id=NULL, tvdb_title='', tvdb_year=NULL, tvdb_slug=NULL, tvdb_poster_url=NULL,
			match_revision=match_revision+1, folder_revision=folder_revision+1,
			local_folder='', last_scan_at=NULL, scan_error=NULL,
			automatic_checked_at=0, automatic_baselined=0, automatic_error=NULL WHERE id = ?`, id); err != nil {
			return Source{}, err
		}
		source.LastCheckedAt, source.LastSuccessfulAt, source.LastError = nil, nil, nil
		source.VideoCount = 0
		source.Title, source.ThumbnailURL = "", ""
		source.TVDBMatch = nil
		source.LocalFolder, source.LocalFileCount = "", 0
		source.LastScanAt, source.ScanError = nil, nil
		source.automaticCheckedAt, source.automaticBaselined, source.AutomaticError = 0, false, nil
	}

	if syncChanged {
		// Pending retries belong to the previous selection. Preserve the observed
		// episodes, and baseline the new selection before scheduling its downloads.
		if _, err := tx.ExecContext(ctx, "DELETE FROM automatic_pending WHERE source_id=?", id); err != nil {
			return Source{}, err
		}
		source.automaticCheckedAt, source.automaticBaselined, source.AutomaticError = 0, false, nil
	} else if source.Limit > old.Limit {
		// Expanding the visible window may expose old videos we have never observed.
		// Keep already queued discoveries and establish a new baseline for that window.
		source.automaticCheckedAt, source.automaticBaselined, source.AutomaticError = 0, false, nil
	}
	if syncChanged || source.Paused != old.Paused || source.IntervalSeconds != old.IntervalSeconds || source.Limit != old.Limit {
		source.automaticRevision++
	}
	urls, err := json.Marshal(source.PlaylistURLs)
	if err != nil {
		return Source{}, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE sources SET url=?, kind=?, sync_mode=?, playlist_urls=?, label=?, paused=?, entry_limit=?, interval_seconds=?,
		last_checked_at=?, last_successful_at=?, last_error=?,
		automatic_revision=?, automatic_checked_at=?, automatic_baselined=?, automatic_error=? WHERE id=?`, source.URL, source.Kind, source.SyncMode, string(urls), source.Label,
		source.Paused, source.Limit, source.IntervalSeconds, source.LastCheckedAt, source.LastSuccessfulAt, source.LastError,
		source.automaticRevision, source.automaticCheckedAt, source.automaticBaselined, source.AutomaticError, id)
	if err != nil {
		return Source{}, err
	}
	source.setAutomaticDates()
	return source, tx.Commit()
}

func (s *Service) listVideos(ctx context.Context, id int64) ([]Video, error) {
	if _, err := readSource(ctx, s.db, id); err != nil {
		return nil, err
	}
	return readVideos(ctx, s.db, id, "")
}

type videosReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readVideos(ctx context.Context, db videosReader, id int64, videoID string) ([]Video, error) {
	rows, err := db.QueryContext(ctx, `WITH episode_ids AS (
		SELECT video_id FROM source_videos WHERE source_id = ?1 AND (?2 = '' OR video_id = ?2)
		UNION SELECT video_id FROM source_files WHERE source_id = ?1 AND (?2 = '' OR video_id = ?2)
	)
	SELECT e.video_id, coalesce(nullif(sv.title, ''), sf.title, ''), coalesce(sv.channel, ''),
		coalesce(sv.thumbnail_url, ''), coalesce(sv.air_date, ''), coalesce(sv.duration, 0),
		a.video_id IS NOT NULL, coalesce(sv.date_approximate, 0), coalesce(sv.youtube_index, 0), coalesce(sv.publication_time, 0),
		coalesce(sf.path, ''), coalesce(sf.size, 0), coalesce(sf.air_date, ''), coalesce(sf.season_year, 0), m.tags
	FROM episode_ids e
	LEFT JOIN source_videos sv ON sv.source_id = ?1 AND sv.video_id = e.video_id
	LEFT JOIN source_files sf ON sf.source_id = ?1 AND sf.video_id = e.video_id
	LEFT JOIN source_media_info m ON m.source_id = sf.source_id AND m.path = sf.path AND m.size = sf.size
		AND (sf.identity = '' OR m.identity = sf.identity) AND (sf.modified_at = '' OR m.modified_at = sf.modified_at)
	LEFT JOIN archive a ON a.video_id = e.video_id
	ORDER BY sv.position IS NULL, sv.position, e.video_id, sf.path`, id, videoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	videos := []Video{}
	for rows.Next() {
		var video Video
		var file LocalFile
		var localDate string
		var localYear int
		var tags sql.NullString
		if err := rows.Scan(&video.ID, &video.Title, &video.Channel, &video.ThumbnailURL, &video.AirDate, &video.Duration,
			&video.Archived, &video.DateApproximate, &video.YouTubeIndex, &video.PublishedTimestamp, &file.Path, &file.Size, &localDate, &localYear, &tags); err != nil {
			return nil, err
		}
		if len(videos) == 0 || videos[len(videos)-1].ID != video.ID {
			video.URL = watchURL(video.ID)
			video.ThumbnailURL = safeThumbnailURL(video.ThumbnailURL)
			if video.ThumbnailURL == "" {
				video.ThumbnailURL = videoThumbnailURL(video.ID)
			}
			videos = append(videos, video)
		}
		current := &videos[len(videos)-1]
		if file.Path == "" {
			continue
		}
		if tags.Valid {
			file.MediaInfo = json.RawMessage(tags.String)
		}
		current.LocalFiles = append(current.LocalFiles, file)
		if current.SeasonYear == 0 {
			current.SeasonYear = localYear
		}
		if localDate != "" && (current.AirDate == "" || current.DateApproximate) {
			current.AirDate, current.DateApproximate = localDate, false
		}
	}
	return videos, rows.Err()
}
