package youtube

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"time"
)

var (
	errDeleteFolderConfirmation = errors.New("Confirm the current YouTube source folder before deleting. Reopen the confirmation and try again.")
	errSourceDownloadActive     = errors.New("A video download is queued or running for this YouTube source. Wait for it to finish before deleting it.")
	errSourceFolderDelete       = errors.New("Could not finish deleting the YouTube source folder.")
)

func (s *Service) deleteSource(ctx context.Context, id int64, confirmedFolder string) error {
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	source, err := readSource(ctx, s.db, id)
	if err != nil {
		return err
	}
	if source.LocalFolder != confirmedFolder {
		return errDeleteFolderConfirmation
	}
	active, err := hasActiveJob(ctx, s.db, id)
	if err != nil {
		return err
	}
	if active {
		return errActiveJob
	}
	if s.downloads.hasActiveDownload(id, "") {
		return errSourceDownloadActive
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if source.LocalFolder != "" {
		if err := checkFolderOverlap(ctx, s.db, id, source.LocalFolder); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := s.removeSourceFolder(source.LocalFolder); err != nil {
			return err
		}
	}
	// Complete the database deletion if the client disconnects after the files are gone.
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err = s.db.ExecContext(save, "DELETE FROM sources WHERE id = ?", id)
	return err
}

func (q *downloadQueue) hasActiveDownload(id int64, videoID string) bool {
	if q == nil {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, job := range q.jobs {
		if job.SourceID == id && (videoID == "" || job.VideoID == videoID) && (job.Status == "queued" || job.Status == "running") {
			return true
		}
	}
	return false
}

func (s *Service) removeSourceFolder(folder string) error {
	if err := validateLocalFolder(folder); err != nil {
		return err
	}
	root, err := s.openMediaRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	parent := root
	if dir := path.Dir(folder); dir != "." {
		parent, err = openSourceFolderAt(root, dir, false)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		defer parent.Close()
	}
	name := path.Base(folder)
	info, err := inspectSourceFolder(parent, name, false)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	opened, err := openInspectedSourceFolder(parent, name, info)
	if err != nil {
		return err
	}
	defer opened.Close()
	// Remove contents relative to the verified directory handle. A replacement at
	// the original path will not be traversed during the recursive removal.
	directory, err := opened.Open(".")
	if err != nil {
		return sourceFolderDeleteError(folder, err)
	}
	entries, err := directory.Readdirnames(-1)
	directory.Close()
	if err != nil {
		return sourceFolderDeleteError(folder, err)
	}
	for _, entry := range entries {
		if err := opened.RemoveAll(entry); err != nil {
			return sourceFolderDeleteError(folder, err)
		}
	}
	current, err := parent.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil || !os.SameFile(info, current) {
		return errLocalFolderChanged
	}
	if err := parent.Remove(name); err != nil {
		return sourceFolderDeleteError(folder, err)
	}
	return nil
}

func sourceFolderDeleteError(folder string, err error) error {
	slog.Warn("Could not delete YouTube source folder", "folder", folder, "error", err)
	return fmt.Errorf("%w Check that %q and its contents are writable by QWB, then try again.", errSourceFolderDelete, folder)
}
