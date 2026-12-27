package youtube

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
)

type mediaInfoTarget struct {
	Path        string `json:"path"`
	PreferSaved bool   `json:"preferSaved"`
}

type mediaInfoResult struct {
	Name  string `json:"name"`
	Text  string `json:"text"`
	Saved bool   `json:"saved,omitempty"`
}

func (s *Service) serveMediaInfo(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	var target mediaInfoTarget
	if !decodeBody(w, r, &target, 16<<10) {
		return
	}
	result, err := s.inspectMediaInfo(r.Context(), id, target)
	respond(w, http.StatusOK, result, err)
}

func (s *Service) inspectMediaInfo(ctx context.Context, id int64, target mediaInfoTarget) (mediaInfoResult, error) {
	if s.mediaRoot == "" {
		return mediaInfoResult{}, errStorageUnavailable
	}
	if s.mediaInfo == nil {
		return mediaInfoResult{}, mediaanalysis.Error{Status: http.StatusServiceUnavailable, Message: "MediaInfo is not installed on the QWB server."}
	}
	if target.Path == "." || !fs.ValidPath(target.Path) || strings.ContainsAny(target.Path, "\\\x00") {
		return mediaInfoResult{}, mediaanalysis.Error{Status: http.StatusBadRequest, Message: "Select an indexed YouTube file."}
	}
	source, err := readSource(ctx, s.db, id)
	if err != nil {
		return mediaInfoResult{}, err
	}
	if source.LocalFolder == "" {
		return mediaInfoResult{}, errNoLocalFolder
	}
	if !strings.HasPrefix(target.Path, source.LocalFolder+"/") {
		return mediaInfoResult{}, errNotFound
	}
	file := mediaanalysis.File{LocalRoot: s.mediaRoot, Path: target.Path}
	err = s.db.QueryRowContext(ctx, `SELECT size, identity, modified_at FROM source_files WHERE source_id = ? AND path = ?`, id, target.Path).
		Scan(&file.Size, &file.Identity, &file.Date)
	if errors.Is(err, sql.ErrNoRows) {
		return mediaInfoResult{}, errNotFound
	}
	if err != nil {
		return mediaInfoResult{}, err
	}
	return s.reportForMediaFile(ctx, source, file, target.PreferSaved, false)
}

func (s *Service) reportForMediaFile(ctx context.Context, source Source, file mediaanalysis.File, preferSaved, batch bool) (mediaInfoResult, error) {
	open := file.Open
	if batch {
		open = file.OpenCurrent
	}
	handle, err := open()
	if err != nil {
		return mediaInfoResult{}, err
	}
	defer handle.Close()
	_, fingerprint := handle.Fingerprint()
	result := mediaInfoResult{Name: file.Name()}
	if preferSaved {
		err := s.db.QueryRowContext(ctx, `SELECT CASE WHEN ? THEN '' ELSE m.report END FROM source_media_info m JOIN sources s ON s.id = m.source_id
			WHERE s.id = ? AND s.folder_revision = ? AND m.path = ? AND m.fingerprint = ?
			AND (NOT ? OR m.tags IS NOT NULL)`, batch, source.ID, source.folderRevision, file.Path, fingerprint, batch).Scan(&result.Text)
		if err == nil {
			return result, handle.Verify()
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return mediaInfoResult{}, err
		}
	}
	release, err := s.mediaInfo.Acquire(ctx, batch)
	if err != nil {
		return mediaInfoResult{}, err
	}
	defer release()
	result.Text, err = mediaanalysis.Report(ctx, handle)
	if err != nil {
		return mediaInfoResult{}, err
	}
	var tags *string
	if parsed, err := mediaanalysis.ReadTags(ctx, handle); err == nil {
		encoded, err := json.Marshal(parsed)
		if err != nil {
			return mediaInfoResult{}, err
		}
		tags = new(string(encoded))
	} else if batch {
		return mediaInfoResult{}, err
	}
	if err := handle.Verify(); err != nil {
		return mediaInfoResult{}, err
	}
	current, err := open()
	if err != nil {
		return mediaInfoResult{}, err
	}
	defer current.Close()
	if _, newFingerprint := current.Fingerprint(); newFingerprint != fingerprint {
		return mediaInfoResult{}, errLocalFolderChanged
	}
	info, err := current.Stat()
	if err != nil {
		return mediaInfoResult{}, errLocalFolderChanged
	}
	identity, _ := mediaanalysis.Identity(info)
	modified := info.ModTime().UTC().Format(time.RFC3339Nano)
	if err := s.saveMediaInfo(ctx, source, file, info.Size(), identity, modified, fingerprint, result.Text, tags, batch); err != nil {
		return mediaInfoResult{}, err
	}
	result.Saved = true
	return result, nil
}

func (s *Service) saveMediaInfo(ctx context.Context, source Source, file mediaanalysis.File, size int64,
	identity, modified, fingerprint, report string, tags *string, batch bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if batch {
		updated, err := tx.ExecContext(ctx, `UPDATE source_files SET size = ?, identity = ?, modified_at = ?
			WHERE source_id = ? AND path = ? AND size = ? AND identity = ? AND modified_at = ?
			AND EXISTS (SELECT 1 FROM sources WHERE id = ? AND folder_revision = ?)`,
			size, identity, modified, source.ID, file.Path, file.Size, file.Identity, file.Date, source.ID, source.folderRevision)
		if err != nil {
			return err
		}
		count, err := updated.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return errLocalFolderChanged
		}
	}
	wrote, err := tx.ExecContext(ctx, `
		INSERT INTO source_media_info(source_id, path, size, identity, modified_at, fingerprint, report, tags)
		SELECT f.source_id, f.path, f.size, ?, ?, ?, ?, ? FROM source_files f JOIN sources s ON s.id = f.source_id
		WHERE s.id = ? AND s.folder_revision = ? AND f.path = ? AND f.size = ?
		AND (f.identity = '' OR f.identity = ?) AND (f.modified_at = '' OR f.modified_at = ?)
		ON CONFLICT(source_id, path) DO UPDATE SET size=excluded.size, identity=excluded.identity,
			modified_at=excluded.modified_at, report=excluded.report,
			tags=CASE WHEN source_media_info.fingerprint=excluded.fingerprint
				THEN coalesce(excluded.tags, source_media_info.tags) ELSE excluded.tags END,
			fingerprint=excluded.fingerprint`, identity, modified, fingerprint, report, tags,
		source.ID, source.folderRevision, file.Path, size, identity, modified)
	if err != nil {
		return err
	}
	count, err := wrote.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return errLocalFolderChanged
	}
	return tx.Commit()
}
