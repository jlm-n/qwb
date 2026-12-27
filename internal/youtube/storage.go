package youtube

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
	"golang.org/x/text/unicode/norm"
)

const (
	maxFolderBytes      = 2048
	maxFolderChoices    = 2000
	maxLocalScanEntries = 500_000
	maxLocalScanFiles   = 100_000
)

var (
	errStorageUnavailable     = errors.New("The YouTube media root is not configured or is unavailable.")
	errInvalidLocalFolder     = errors.New("Choose a folder inside the YouTube media root.")
	errNoLocalFolder          = errors.New("Choose a local folder for this YouTube source first.")
	errLocalFolderUnavailable = errors.New("This YouTube source folder could not be opened.")
	errLocalFolderOverlap     = errors.New("This folder overlaps a folder assigned to another YouTube source.")
	errLocalFolderChanged     = errors.New("The YouTube folder changed while this operation was in progress.")
	errLocalScanLimit         = errors.New("The YouTube source folder exceeds the scan limit.")
	errLocalScanEntries       = sourceScanLimitError("This YouTube source folder contains more than 500,000 entries. Select a smaller folder for this source.")
	errLocalScanFiles         = sourceScanLimitError("This YouTube source folder contains more than 100,000 recognized video files. Select a smaller folder for this source.")
	errLocalScanRead          = errors.New("Some files in the YouTube source folder could not be read.")
	localVideoSuffix          = regexp.MustCompile(`-?\[([A-Za-z0-9_-]{11})\]$`)
	legacyReleaseMarker       = regexp.MustCompile(`(?i)(?:^|[. _-])S(20[0-9]{2})E([0-9]{2})([0-9]{2})[0-9]{6}(?:[. _-]|$)`)
	localDatePrefix           = regexp.MustCompile(`^(20[0-9]{2}-[0-9]{2}-[0-9]{2}) `)
	localSeasonFolder         = regexp.MustCompile(`(?i)^Season[. _-]+(20[0-9]{2})$`)
)

type sourceScanLimitError string

func (err sourceScanLimitError) Error() string { return string(err) }
func (err sourceScanLimitError) Unwrap() error { return errLocalScanLimit }

type missingSourceFolder string

func (err missingSourceFolder) Error() string {
	return fmt.Sprintf("%s %q was not found inside the configured YouTube media root. Check the mount or save the folder again in Set local folder.", errLocalFolderUnavailable, string(err))
}

func (err missingSourceFolder) Unwrap() []error {
	return []error{errLocalFolderUnavailable, fs.ErrNotExist}
}

type LocalFile struct {
	Path      string          `json:"path"`
	Size      int64           `json:"size"`
	MediaInfo json.RawMessage `json:"mediaInfo,omitempty"`
}

type localEpisodeFile struct {
	LocalFile
	videoID    string
	title      string
	airDate    string
	seasonYear int
	published  bool
	identity   string
	modifiedAt string
}

func validateLocalFolder(folder string) error {
	if len(folder) > maxFolderBytes || folder == "." || !fs.ValidPath(folder) || strings.ContainsAny(folder, `\:`) ||
		strings.ContainsFunc(folder, unicode.IsControl) {
		return errInvalidLocalFolder
	}
	for part := range strings.SplitSeq(folder, "/") {
		if strings.HasPrefix(part, ".") {
			return errInvalidLocalFolder
		}
	}
	return nil
}

func (s *Service) openMediaRoot() (*os.Root, error) {
	if !filepath.IsAbs(s.mediaRoot) {
		return nil, errStorageUnavailable
	}
	root, err := os.OpenRoot(s.mediaRoot)
	if err != nil {
		return nil, errStorageUnavailable
	}
	return root, nil
}

func (s *Service) openMediaFolder(source Source) (*os.Root, error) {
	return s.openSourceFolder(source.LocalFolder, false)
}

func (s *Service) openSourceFolder(folder string, create bool) (*os.Root, error) {
	if folder == "" {
		return nil, errNoLocalFolder
	}
	if err := validateLocalFolder(folder); err != nil {
		return nil, err
	}
	root, err := s.openMediaRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return openSourceFolderAt(root, folder, create)
}

func openSourceFolderAt(root *os.Root, folder string, create bool) (*os.Root, error) {
	var name string
	var observed fs.FileInfo
	var err error
	for part := range strings.SplitSeq(folder, "/") {
		name = filepath.Join(name, part)
		observed, err = inspectSourceFolder(root, name, create)
		if err != nil {
			return nil, err
		}
	}
	return openInspectedSourceFolder(root, name, observed)
}

func inspectSourceFolder(root *os.Root, name string, create bool) (fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if create && errors.Is(err, fs.ErrNotExist) {
		if mkdirErr := root.Mkdir(name, 0o755); mkdirErr != nil && !errors.Is(mkdirErr, fs.ErrExist) {
			slog.Warn("Could not create YouTube source folder", "folder", name, "error", mkdirErr)
			return nil, fmt.Errorf("%w Could not create %q. Check that the YouTube media root is writable by QWB.", errLocalFolderUnavailable, name)
		}
		info, err = root.Lstat(name)
	}
	if err != nil {
		return nil, sourceFolderOpenError(name, err)
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w %q is a symbolic link. Choose the actual directory inside the YouTube media root.", errLocalFolderUnavailable, name)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%w %q is not a directory.", errLocalFolderUnavailable, name)
	}
	return info, nil
}

func openInspectedSourceFolder(root *os.Root, name string, observed fs.FileInfo) (*os.Root, error) {
	opened, err := root.OpenRoot(name)
	if err != nil {
		return nil, sourceFolderOpenError(name, err)
	}
	actual, err := opened.Stat(".")
	if err != nil || !os.SameFile(observed, actual) {
		_ = opened.Close()
		return nil, errLocalFolderChanged
	}
	return opened, nil
}

func sourceFolderOpenError(name string, err error) error {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return missingSourceFolder(name)
	case errors.Is(err, fs.ErrPermission):
		return fmt.Errorf("%w QWB does not have permission to open %q. Check the server process permissions and the YouTube mount.", errLocalFolderUnavailable, name)
	default:
		slog.Warn("Could not open YouTube source folder", "folder", name, "error", err)
		return fmt.Errorf("%w Check that %q is accessible inside the YouTube media root.", errLocalFolderUnavailable, name)
	}
}

func (s *Service) serveFolders(w http.ResponseWriter, r *http.Request) {
	root, err := s.openMediaRoot()
	if err != nil {
		writeError(w, err)
		return
	}
	defer root.Close()
	directory, err := root.Open(".")
	if err != nil {
		writeError(w, errStorageUnavailable)
		return
	}
	defer directory.Close()
	entries, err := directory.ReadDir(maxFolderChoices + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		writeError(w, errStorageUnavailable)
		return
	}
	if len(entries) > maxFolderChoices {
		writeError(w, errLocalScanLimit)
		return
	}
	folders := []string{}
	for _, entry := range entries {
		if entry.IsDir() && validateLocalFolder(entry.Name()) == nil {
			folders = append(folders, entry.Name())
		}
	}
	slices.Sort(folders)
	writeJSON(w, http.StatusOK, map[string][]string{"folders": folders})
}

func (s *Service) serveSetLocalFolder(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	var body struct {
		Folder *string `json:"folder"`
	}
	if !decodeBody(w, r, &body, 8192) {
		return
	}
	if body.Folder == nil {
		writeError(w, errInvalidLocalFolder)
		return
	}
	source, err := s.setLocalFolder(r.Context(), id, *body.Folder)
	respond(w, http.StatusOK, source, err)
}

func (s *Service) setLocalFolder(ctx context.Context, id int64, folder string) (Source, error) {
	if folder != "" {
		if err := validateLocalFolder(folder); err != nil {
			return Source{}, err
		}
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	source, err := readSource(ctx, s.db, id)
	if err != nil {
		return Source{}, err
	}
	changed := source.LocalFolder != folder
	missing := false
	if folder != "" {
		if changed {
			if err := checkFolderOverlap(ctx, s.db, id, folder); err != nil {
				return Source{}, err
			}
		}
		if err := ctx.Err(); err != nil {
			return Source{}, err
		}
		opened, err := s.openSourceFolder(folder, false)
		missing = errors.Is(err, fs.ErrNotExist)
		if missing {
			opened, err = s.openSourceFolder(folder, true)
		}
		if err != nil {
			return Source{}, err
		}
		opened.Close()
	}
	if !changed && !missing {
		return readSource(ctx, s.db, id)
	}
	// An existing assignment that was recreated has no current file inventory.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	source, err = updateLocalFolder(ctx, tx, id, folder)
	if err != nil {
		return Source{}, err
	}
	return source, tx.Commit()
}

func updateLocalFolder(ctx context.Context, tx *sql.Tx, id int64, folder string) (Source, error) {
	if folder != "" {
		if err := checkFolderOverlap(ctx, tx, id, folder); err != nil {
			return Source{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM source_files WHERE source_id = ?", id); err != nil {
		return Source{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE sources SET local_folder = ?, last_scan_at = NULL, scan_error = NULL,
		folder_revision = folder_revision + 1 WHERE id = ?`, folder, id); err != nil {
		return Source{}, err
	}
	return readSource(ctx, tx, id)
}

func checkFolderOverlap(ctx context.Context, db videosReader, id int64, folder string) error {
	rows, err := db.QueryContext(ctx, "SELECT local_folder FROM sources WHERE id <> ? AND local_folder <> ''", id)
	if err != nil {
		return err
	}
	defer rows.Close()
	folder = localFolderKey(folder)
	for rows.Next() {
		var other string
		if err := rows.Scan(&other); err != nil {
			return err
		}
		other = localFolderKey(other)
		if folder == other || strings.HasPrefix(folder, other+"/") || strings.HasPrefix(other, folder+"/") {
			return errLocalFolderOverlap
		}
	}
	return rows.Err()
}

func localFolderKey(folder string) string {
	return strings.ToLower(norm.NFC.String(folder))
}

func isLocalVideoExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".mp4", ".mkv", ".webm", ".m4v", ".mov", ".avi", ".ts", ".m2ts", ".mpeg", ".mpg", ".3gp", ".ogv", ".flv":
		return true
	default:
		return false
	}
}

func identifyLocalFile(scope, name string, size int64) (localEpisodeFile, bool) {
	base := path.Base(name)
	ext := path.Ext(base)
	if size <= 0 || !isLocalVideoExtension(ext) {
		return localEpisodeFile{}, false
	}
	stem := strings.TrimSuffix(base, ext)
	match := localVideoSuffix.FindStringSubmatchIndex(stem)
	if match == nil {
		return localEpisodeFile{}, false
	}
	id := stem[match[2]:match[3]]
	title := stem[:match[0]]
	file := localEpisodeFile{LocalFile: LocalFile{Path: path.Join(scope, name), Size: size}, videoID: id}
	if date := localDatePrefix.FindStringSubmatchIndex(title); date != nil {
		if parsed, err := time.Parse(time.DateOnly, title[date[2]:date[3]]); err == nil {
			file.airDate, file.seasonYear = parsed.Format(time.DateOnly), parsed.Year()
			title = title[date[1]:]
		}
	} else if date := legacyReleaseMarker.FindStringSubmatchIndex(title); date != nil {
		parsed, err := time.Parse("20060102", title[date[2]:date[3]]+title[date[4]:date[5]]+title[date[6]:date[7]])
		if err == nil {
			file.airDate, file.seasonYear = parsed.Format(time.DateOnly), parsed.Year()
		}
		title = title[date[1]:]
	}
	for parent := path.Dir(name); parent != "." && file.seasonYear == 0; parent = path.Dir(parent) {
		if components := localSeasonFolder.FindStringSubmatch(path.Base(parent)); components != nil {
			file.seasonYear, _ = strconv.Atoi(components[1])
		}
	}
	file.title = boundedText(strings.Trim(title, " ._-"), 1000)
	if file.title == "" {
		file.title = id
	}
	return file, true
}

func walkLocalVideoEntries(ctx context.Context, root *os.Root, visited *int, maxEntries int, visit func(name string) error) error {
	pending := []string{"."}
	for len(pending) > 0 {
		if err := ctx.Err(); err != nil {
			return err
		}
		name := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		children, err := walkLocalDirectory(ctx, root, name, visited, maxEntries, visit)
		if err != nil {
			return err
		}
		pending = append(pending, children...)
	}
	return nil
}

func walkLocalDirectory(ctx context.Context, root *os.Root, name string, visited *int, maxEntries int, visit func(name string) error) ([]string, error) {
	info, err := root.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil, errLocalScanRead
	}
	directory, err := openDiscoveryDirectory(root, name)
	if err != nil {
		return nil, errLocalScanRead
	}
	defer directory.Close()
	opened, err := directory.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errLocalScanRead
	}
	var children []string
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entries, err := directory.ReadDir(256)
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, errLocalScanRead
		}
		*visited += len(entries)
		if *visited > maxEntries {
			return nil, errLocalScanLimit
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") {
				continue
			}
			if entry.IsDir() {
				children = append(children, path.Join(name, entry.Name()))
				continue
			}
			if entry.Type().IsRegular() && isLocalVideoExtension(path.Ext(entry.Name())) {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				if err := visit(path.Join(name, entry.Name())); err != nil {
					return nil, err
				}
			}
		}
		if errors.Is(err, io.EOF) {
			return children, nil
		}
	}
}

func readLocalFilesWithLimits(ctx context.Context, root *os.Root, scope string, maxEntries, maxFiles int) ([]localEpisodeFile, error) {
	return readLocalFilesWithPublished(ctx, root, scope, nil, maxEntries, maxFiles)
}

func readLocalFilesWithPublished(ctx context.Context, root *os.Root, scope string, published map[string]publishedVideo, maxEntries, maxFiles int) ([]localEpisodeFile, error) {
	files := []localEpisodeFile{}
	entries := 0
	err := walkLocalVideoEntries(ctx, root, &entries, maxEntries, func(name string) error {
		known, mapped := published[path.Join(scope, name)]
		if !mapped && !localVideoSuffix.MatchString(strings.TrimSuffix(path.Base(name), path.Ext(name))) {
			return nil
		}
		info, err := root.Lstat(name)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return errLocalScanRead
		}
		if mapped {
			valid, err := known.verify(ctx, root, name, info)
			if err != nil {
				return err
			}
			if valid {
				if len(files) >= maxFiles {
					return errLocalScanFiles
				}
				files = append(files, known.localEpisodeFile)
			}
		} else if info.Mode().IsRegular() {
			if file, ok := identifyLocalFile(scope, name, info.Size()); ok {
				if len(files) >= maxFiles {
					return errLocalScanFiles
				}
				file.identity, _ = mediaanalysis.Identity(info)
				file.modifiedAt = info.ModTime().UTC().Format(time.RFC3339Nano)
				files = append(files, file)
			}
		}
		return nil
	})
	if err == errLocalScanLimit {
		return nil, errLocalScanEntries
	}
	if err != nil {
		return nil, err
	}
	return files, nil
}

func (s *Service) startLocalScan(ctx context.Context, id int64) (Source, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	source, err := readSource(ctx, tx, id)
	if err != nil {
		return Source{}, err
	}
	if source.LocalFolder == "" {
		return Source{}, errNoLocalFolder
	}
	if err := tx.QueryRowContext(ctx, "UPDATE sources SET scan_revision = scan_revision + 1 WHERE id = ? RETURNING scan_revision", id).
		Scan(&source.scanRevision); err != nil {
		return Source{}, err
	}
	return source, tx.Commit()
}

func (s *Service) scanLocal(ctx context.Context, id int64) (Source, error) {
	source, err := s.startLocalScan(ctx, id)
	if err != nil {
		return Source{}, err
	}
	files, scanErr := s.observeLocalFiles(ctx, source)
	if ctx.Err() != nil {
		return Source{}, ctx.Err()
	}
	updated, err := s.finishLocalScan(ctx, source, files, scanErr)
	if err != nil {
		return Source{}, err
	}
	return updated, scanErr
}

func (s *Service) observeLocalFiles(ctx context.Context, source Source) ([]localEpisodeFile, error) {
	root, err := s.openMediaFolder(source)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	published, err := s.downloadPaths(ctx, source.ID, "")
	if err != nil {
		return nil, err
	}
	files, err := readLocalFilesWithPublished(ctx, root, source.LocalFolder, published, maxLocalScanEntries, maxLocalScanFiles)
	if err != nil {
		return nil, err
	}
	current, err := s.openMediaFolder(source)
	if err != nil {
		return nil, err
	}
	defer current.Close()
	before, err := root.Stat(".")
	if err != nil {
		return nil, errLocalFolderChanged
	}
	after, err := current.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		return nil, errLocalFolderChanged
	}
	return files, nil
}

func (s *Service) finishLocalScan(ctx context.Context, source Source, files []localEpisodeFile, scanErr error) (Source, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	current, err := readSource(ctx, tx, source.ID)
	if err != nil {
		return Source{}, err
	}
	if source.folderRevision != current.folderRevision || source.scanRevision != current.scanRevision {
		return Source{}, errLocalFolderChanged
	}
	if scanErr != nil {
		if _, err = tx.ExecContext(ctx, "UPDATE sources SET scan_error = ? WHERE id = ?", scanErr.Error(), source.ID); err != nil {
			return Source{}, err
		}
	} else if err := replaceLocalFiles(ctx, tx, source.ID, files); err != nil {
		return Source{}, err
	}
	current, err = readSource(ctx, tx, source.ID)
	if err != nil {
		return Source{}, err
	}
	return current, tx.Commit()
}

func replaceLocalFiles(ctx context.Context, tx *sql.Tx, id int64, files []localEpisodeFile) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM source_files WHERE source_id = ?", id); err != nil {
		return err
	}
	insert, err := tx.PrepareContext(ctx, `INSERT INTO source_files(source_id, path, video_id, size, title, air_date, season_year, identity, modified_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer insert.Close()
	for _, file := range files {
		if _, err := insert.ExecContext(ctx, id, file.Path, file.videoID, file.Size, file.title, file.airDate, file.seasonYear, file.identity, file.modifiedAt); err != nil {
			return err
		}
		if file.published {
			if _, err := tx.ExecContext(ctx, `INSERT INTO archive(video_id) VALUES (?) ON CONFLICT(video_id) DO NOTHING`, file.videoID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE source_download_paths SET identity=?, modified_at=?
				WHERE source_id=? AND path=? AND video_id=? AND (identity<>? OR modified_at<>?)`,
				file.identity, file.modifiedAt, id, file.Path, file.videoID, file.identity, file.modifiedAt); err != nil {
				return err
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM source_media_info AS m WHERE m.source_id = ? AND NOT EXISTS (
		SELECT 1 FROM source_files f WHERE f.source_id = m.source_id AND f.path = m.path
		AND f.size = m.size AND f.identity = m.identity AND f.modified_at = m.modified_at)`, id); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE sources SET last_scan_at = ?, scan_error = NULL WHERE id = ?", nowText(), id)
	return err
}

func (s *Service) downloadDestination(ctx context.Context, sourceID int64, episodeID string) (Source, Video, error) {
	if !videoID.MatchString(episodeID) {
		return Source{}, Video{}, errNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, Video{}, err
	}
	defer tx.Rollback()
	source, err := readSource(ctx, tx, sourceID)
	if err != nil {
		return Source{}, Video{}, err
	}
	if source.LocalFolder == "" {
		return Source{}, Video{}, errNoLocalFolder
	}
	videos, err := readVideos(ctx, tx, sourceID, episodeID)
	if err != nil {
		return Source{}, Video{}, err
	}
	if len(videos) != 1 {
		return Source{}, Video{}, errNotFound
	}
	return source, videos[0], tx.Commit()
}
