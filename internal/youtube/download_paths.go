package youtube

import (
	"context"
	"database/sql"
	"errors"
	"hash/crc32"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

type publishedVideo struct {
	localEpisodeFile
	checksum     uint32
	episodeIndex int
}

func scanPublishedVideo(row scanner) (publishedVideo, error) {
	var file publishedVideo
	err := row.Scan(&file.Path, &file.videoID, &file.title, &file.airDate, &file.seasonYear,
		&file.Size, &file.identity, &file.modifiedAt, &file.checksum)
	file.published = true
	return file, err
}

const publishedVideoColumns = `path,video_id,title,air_date,season_year,size,identity,modified_at,crc32`

func (s *Service) downloadPaths(ctx context.Context, sourceID int64, videoID string) (map[string]publishedVideo, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+publishedVideoColumns+` FROM source_download_paths
		WHERE source_id=? AND (?='' OR video_id=?)`, sourceID, videoID, videoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := make(map[string]publishedVideo)
	for rows.Next() {
		file, err := scanPublishedVideo(rows)
		if err != nil {
			return nil, err
		}
		files[file.Path] = file
	}
	return files, rows.Err()
}

func (s *Service) recoverDownload(ctx context.Context, source Source, folder *os.Root, videoID string) (bool, error) {
	files, err := s.downloadPaths(ctx, source.ID, videoID)
	if err != nil {
		return false, err
	}
	for _, file := range files {
		relative, inside := strings.CutPrefix(file.Path, source.LocalFolder+"/")
		dir := path.Dir(relative)
		if !inside || strings.Contains(dir, "/") || validateLocalFolder(dir) != nil {
			continue
		}
		season, err := openSourceFolderAt(folder, dir, false)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return false, err
		}
		recovered, err := s.recoverDownloadFile(ctx, source, folder, season, dir, file)
		season.Close()
		if recovered || err != nil {
			return recovered, err
		}
	}
	return false, nil
}

func (s *Service) recoverDownloadFile(ctx context.Context, source Source, folder, season *os.Root, dir string, file publishedVideo) (bool, error) {
	name := path.Base(file.Path)
	observed, err := season.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	valid, err := file.verify(ctx, season, name, observed)
	if !valid || err != nil {
		return false, err
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	current, err := readSource(ctx, s.db, source.ID)
	if err != nil || current.folderRevision != source.folderRevision {
		return false, errLocalFolderChanged
	}
	if err := s.validateDownloadFolders(source, folder, season, dir); err != nil {
		return false, err
	}
	info, err := season.Lstat(name)
	if err != nil || !samePublishedFile(observed, info) {
		return false, errLocalFolderChanged
	}
	if file.airDate != "" {
		err := s.db.QueryRowContext(ctx, `SELECT episode_index FROM source_episode_numbers
			WHERE source_id=? AND air_date=? AND video_id=?`, source.ID, file.airDate, file.videoID).Scan(&file.episodeIndex)
		if err == nil {
			publishEpisodeAssets(season, file, nil)
		} else if !errors.Is(err, sql.ErrNoRows) {
			logEpisodeAssetError(file.Path, "episode number", err)
		}
	}
	return true, s.recordDownload(ctx, source.ID, file)
}

func (file *publishedVideo) verify(ctx context.Context, root *os.Root, name string, observed fs.FileInfo) (bool, error) {
	if !observed.Mode().IsRegular() || observed.Size() != file.Size {
		return false, nil
	}
	identity, _ := mediaanalysis.Identity(observed)
	modified := observed.ModTime().UTC().Format(time.RFC3339Nano)
	if identity != "" && file.identity == identity && file.modifiedAt == modified {
		return true, nil
	}
	opened, err := root.Open(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer opened.Close()
	before, err := opened.Stat()
	if err != nil || !samePublishedFile(observed, before) {
		return false, errLocalFolderChanged
	}
	checksum := crc32.NewIEEE()
	if _, err := io.Copy(checksum, downloadReader{ctx: ctx, Reader: opened}); err != nil {
		return false, err
	}
	after, err := root.Lstat(name)
	if err != nil || !after.Mode().IsRegular() || !samePublishedFile(before, after) {
		return false, errLocalFolderChanged
	}
	if checksum.Sum32() != file.checksum {
		return false, nil
	}
	file.identity, file.modifiedAt = identity, modified
	return true, nil
}

func samePublishedFile(a, b fs.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

func savePublicationIntent(ctx context.Context, tx *sql.Tx, sourceID int64, file publishedVideo) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO source_download_paths (source_id,`+publishedVideoColumns+`)
		VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id,path) DO UPDATE SET video_id=excluded.video_id,
			title=excluded.title,air_date=excluded.air_date,season_year=excluded.season_year,size=excluded.size,
			identity=excluded.identity,modified_at=excluded.modified_at,crc32=excluded.crc32`,
		sourceID, file.Path, file.videoID, file.title, file.airDate, file.seasonYear,
		file.Size, file.identity, file.modifiedAt, file.checksum)
	return err
}
