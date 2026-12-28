package youtube

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

var (
	errInvalidSourceFile     = errors.New("Select a valid indexed YouTube file to delete.")
	errSourceFileNotFound    = errors.New("This file is no longer indexed for the YouTube source.")
	errSourceFileChanged     = errors.New("The indexed file has changed. Scan the source and review the file before deleting it.")
	errSourceFileDelete      = errors.New("Could not delete the selected YouTube file. Check its filesystem permissions and try again.")
	errEpisodeDownloadActive = errors.New("Wait for this episode’s download to finish before deleting its files.")
)

func (s *Service) serveDeleteSourceFile(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	paths := query["path"]
	if err != nil || len(paths) != 1 {
		writeError(w, errInvalidSourceFile)
		return
	}
	if err := s.deleteSourceFile(r.Context(), id, paths[0]); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) deleteSourceFile(ctx context.Context, id int64, filePath string) error {
	if !fs.ValidPath(filePath) || strings.ContainsAny(filePath, "\\\x00") || !isLocalVideoExtension(path.Ext(filePath)) {
		return errInvalidSourceFile
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	source, err := readSource(ctx, s.db, id)
	if err != nil {
		return err
	}
	if source.LocalFolder == "" {
		return errNoLocalFolder
	}
	relative, inSource := strings.CutPrefix(filePath, source.LocalFolder+"/")
	if !inSource {
		return errSourceFileNotFound
	}
	file := localEpisodeFile{LocalFile: LocalFile{Path: filePath}}
	err = s.db.QueryRowContext(ctx, `SELECT video_id, size, title, air_date, identity, modified_at
		FROM source_files WHERE source_id=? AND path=?`, id, filePath).
		Scan(&file.videoID, &file.Size, &file.title, &file.airDate, &file.identity, &file.modifiedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return errSourceFileNotFound
	}
	if err != nil {
		return err
	}
	queueActive, err := s.queue.HasActive(ctx, youtubeDownloadProvider, strconv.FormatInt(id, 10), file.videoID)
	if err != nil {
		return err
	}
	if queueActive {
		return errEpisodeDownloadActive
	}
	folder, err := s.openMediaFolder(source)
	if err != nil {
		return err
	}
	defer folder.Close()
	if err := unlinkIndexedSourceFile(ctx, folder, relative, file); err != nil {
		return err
	}
	// Once the file is absent, update the inventory even if the request disconnects.
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return s.forgetDeletedSourceFile(save, id, file)
}

func unlinkIndexedSourceFile(ctx context.Context, folder *os.Root, relative string, file localEpisodeFile) error {
	parent := folder
	dir := path.Dir(relative)
	if dir != "." {
		opened, err := openSourceFolderAt(folder, dir, false)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		defer opened.Close()
		parent = opened
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	name := path.Base(relative)
	info, err := parent.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return sourceFileDeleteError(file.Path, err)
	}
	identity, _ := mediaanalysis.Identity(info)
	if !info.Mode().IsRegular() || info.Size() != file.Size ||
		(file.identity != "" && file.identity != identity) ||
		file.modifiedAt != info.ModTime().UTC().Format(time.RFC3339Nano) {
		return errSourceFileChanged
	}
	if dir != "." {
		opened, err := parent.Stat(".")
		if err != nil {
			return sourceFileDeleteError(file.Path, err)
		}
		current, err := folder.Lstat(dir)
		if err != nil || !current.IsDir() || !os.SameFile(opened, current) {
			return errSourceFileChanged
		}
	}
	if err := parent.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return sourceFileDeleteError(file.Path, err)
	}
	return nil
}

func sourceFileDeleteError(filePath string, err error) error {
	slog.Warn("Could not delete YouTube file", "path", filePath, "error", err)
	return errSourceFileDelete
}

func (s *Service) forgetDeletedSourceFile(ctx context.Context, id int64, file localEpisodeFile) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM source_files WHERE source_id=? AND path=?`, id, file.Path); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM source_media_info WHERE source_id=? AND path=?`, id, file.Path); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM source_download_paths WHERE source_id=? AND path=?`, id, file.Path); err != nil {
		return err
	}
	// Keep an episode that came from disk visible after its last indexed file is removed.
	if _, err := tx.ExecContext(ctx, `INSERT INTO source_videos (source_id, video_id, position, title, channel, air_date)
		SELECT ?, ?, (SELECT coalesce(max(position),0)+1 FROM source_videos WHERE source_id=?), ?, '', ?
		WHERE NOT EXISTS (SELECT 1 FROM source_files WHERE source_id=? AND video_id=?)
		ON CONFLICT(source_id,video_id) DO NOTHING`, id, file.videoID, id, file.title, file.airDate, id, file.videoID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM automatic_pending WHERE source_id=? AND video_id=?
		AND NOT EXISTS (SELECT 1 FROM source_files WHERE source_id=? AND video_id=?)`, id, file.videoID, id, file.videoID); err != nil {
		return err
	}
	// Invalidate scans that observed the file before it was unlinked.
	if _, err := tx.ExecContext(ctx, `UPDATE sources SET scan_revision=scan_revision+1 WHERE id=?`, id); err != nil {
		return err
	}
	return tx.Commit()
}
