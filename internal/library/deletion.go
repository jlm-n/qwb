package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type DeletionOptions struct {
	Owner  func(*http.Request) string
	List   func(context.Context, []string) ([]qbittorrent.TorrentEntry, error)
	Remove func(context.Context, []string) error
}

type deletionState struct {
	mu    sync.Mutex
	plans map[string]deletionPlan
}

type deletionRequest struct {
	Root string `json:"root"`
	Path string `json:"path"`
	Kind string `json:"kind,omitempty"`
}

type deletionFile struct {
	Path        string `json:"path"`
	Size        int64  `json:"size"`
	Association string `json:"association"`
	ID          string `json:"-"`
	Modified    int64  `json:"-"`
	DirectoryID string `json:"-"`
}

type deletionDirectory struct {
	Path, ID string
}

type deletionFailure struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

type deletionPlan struct {
	Owner, Root, Title, RootID, Canonical string
	FileRef                               *deletionRequest
	Batch                                 *batchDeletionPlan
	DeleteFiles, DeleteTorrents           bool
	Files                                 []deletionFile
	Directories                           []deletionDirectory
	Torrents                              []qbittorrent.TorrentEntry
	Expires                               time.Time
}

const maxDeletionFiles = 20_000

var deletionChanged = apiError{http.StatusConflict, "The folder or its indexed files changed. Review the current files before deleting."}

func (s *Service) registerDeletion(mux *http.ServeMux) {
	if s.opts.Deletion.Owner == nil || s.inventoryJobs == nil {
		return
	}
	mux.HandleFunc("POST "+prefix+"/folders/delete-preview", endpoint(s.previewDeletion))
	mux.HandleFunc("POST "+prefix+"/folders/delete", endpoint(s.confirmDeletion))
	mux.HandleFunc("POST "+prefix+"/folders/batch-delete-preview", endpoint(s.previewBatchDeletion))
	mux.HandleFunc("POST "+prefix+"/folders/batch-delete", endpoint(s.confirmBatchDeletion))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/delete-preview", endpoint(s.previewDeletion))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/delete-files", endpoint(s.confirmDeletion))
}

func (d *deletionState) store(plan deletionPlan) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.plans == nil {
		d.plans = make(map[string]deletionPlan)
	}
	for id, pending := range d.plans {
		if time.Now().After(pending.Expires) || len(d.plans) >= 20 {
			delete(d.plans, id)
		}
	}
	id := opaqueTrackerID()
	plan.Expires = time.Now().Add(5 * time.Minute)
	d.plans[id] = plan
	return id
}

func (d *deletionState) take(owner, id string) (deletionPlan, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	plan, exists := d.plans[id]
	if !exists || owner == "" || owner != plan.Owner || !time.Now().Before(plan.Expires) {
		return deletionPlan{}, false
	}
	delete(d.plans, id)
	return plan, true
}

func (s *Service) previewDeletion(r *http.Request) (any, error) {
	owner := s.opts.Deletion.Owner(r)
	if owner == "" {
		return nil, apiError{http.StatusUnauthorized, "Sign in to manage library files."}
	}
	plan := deletionPlan{Owner: owner, DeleteFiles: true}
	if r.PathValue("key") == "" {
		var ref deletionRequest
		if err := decodeBody(r, &ref); err != nil {
			return nil, err
		}
		if !ref.valid() {
			return nil, bad("Select an indexed library file or folder.")
		}
		plan.FileRef, plan.Root = &ref, ref.Root
	} else {
		files, torrents, err := titleDeletionOptions(r)
		if err != nil {
			return nil, err
		}
		plan.DeleteFiles, plan.DeleteTorrents = files, torrents
	}
	resolved, err := s.inspectDeletion(r, plan)
	if err != nil {
		return nil, err
	}
	id := s.deletion.store(resolved)
	if resolved.FileRef != nil {
		result := map[string]any{"id": id, "root": resolved.Root, "path": resolved.FileRef.Path, "files": resolved.Files}
		if resolved.FileRef.Kind != "" {
			result["kind"] = resolved.FileRef.Kind
		}
		return result, nil
	}
	folders := make([]string, len(resolved.Directories))
	for i, directory := range resolved.Directories {
		folders[i] = directory.Path
	}
	slices.Sort(folders)
	result := map[string]any{"id": id, "files": resolved.Files, "folders": folders}
	if resolved.DeleteTorrents {
		result["torrents"] = resolved.Torrents
	}
	return result, nil
}

func (ref deletionRequest) valid() bool {
	return slices.Contains(roots[:], ref.Root) && validFolder(ref.Path) &&
		(ref.Kind == "" || (ref.Kind == "file" && ref.Path != ""))
}

func titleDeletionOptions(r *http.Request) (bool, bool, error) {
	if r.Body == nil || r.Body == http.NoBody {
		return true, false, nil
	}
	var selected struct{ DeleteFiles, RemoveTorrents *bool }
	if err := decodeBody(r, &selected); err != nil {
		return false, false, err
	}
	if selected.DeleteFiles == nil || selected.RemoveTorrents == nil || !(*selected.DeleteFiles || *selected.RemoveTorrents) {
		return false, false, bad("Choose whether to delete local files or remove linked torrents.")
	}
	return *selected.DeleteFiles, *selected.RemoveTorrents, nil
}

func (s *Service) inspectDeletion(r *http.Request, plan deletionPlan) (deletionPlan, error) {
	plan.Files, plan.Directories, plan.Torrents = []deletionFile{}, []deletionDirectory{}, []qbittorrent.TorrentEntry{}
	ctx := r.Context()
	var scopes []deletionRequest
	var associated []File
	if plan.FileRef != nil {
		scopes = append(scopes, *plan.FileRef)
	} else {
		data, canonical, group, err := s.loadTitle(r)
		if err != nil || (plan.Title != "" && plan.Title != canonical) {
			return plan, deletionChanged
		}
		plan.Title, plan.Root = canonical, "movies"
		if group.kind == "show" {
			plan.Root = "tvshows"
		}
		for _, folder := range group.folders {
			if folder != "" && validFolder(folder) {
				scopes = append(scopes, deletionRequest{Root: plan.Root, Path: folder})
			}
		}
		detail := data.detail(canonical, group, today(), s.providers())
		associated = slices.Clone(detail.Files)
		for _, file := range detail.Files {
			if !strings.ContainsRune(file.Path, '/') {
				scopes = append(scopes, deletionRequest{Root: plan.Root, Path: file.Path, Kind: "file"})
			}
		}
		for _, episode := range detail.Episodes {
			associated = append(associated, File{Torrents: episode.Torrents})
		}
	}
	if plan.DeleteTorrents {
		if s.opts.Deletion.List == nil || s.opts.Deletion.Remove == nil {
			return plan, apiError{http.StatusServiceUnavailable, "qBittorrent is unavailable."}
		}
		var hashes []string
		seen := make(map[string]bool)
		for _, file := range associated {
			for _, torrent := range file.Torrents {
				hash := strings.ToLower(torrent.Hash)
				if trackerHash.MatchString(hash) && !seen[hash] {
					seen[hash] = true
					hashes = append(hashes, hash)
				}
			}
		}
		if len(hashes) != 0 && s.torrentConfig() != "" {
			var source string
			err := s.db.QueryRowContext(ctx, "SELECT configuration FROM library_inventory_refresh WHERE source='torrents'").Scan(&source)
			if err == nil && source != s.torrentConfig() {
				return plan, apiError{http.StatusConflict, "Refresh torrent associations for the configured qBittorrent instance before removing torrents."}
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return plan, err
			}
		}
		live, err := s.opts.Deletion.List(ctx, hashes)
		if err != nil {
			return plan, apiError{http.StatusBadGateway, "Could not verify the linked torrents in qBittorrent."}
		}
		slices.SortFunc(live, func(a, b qbittorrent.TorrentEntry) int { return strings.Compare(a.Hash, b.Hash) })
		plan.Torrents = live
	}
	if !plan.DeleteFiles || len(scopes) == 0 {
		return plan, nil
	}
	return s.inspectDeletionFiles(ctx, plan, scopes)
}

func (s *Service) inspectDeletionFiles(ctx context.Context, plan deletionPlan, scopes []deletionRequest) (deletionPlan, error) {
	state, err := s.readState(ctx, s.db)
	if err != nil {
		return plan, err
	}
	if state.Roots[plan.Root].Stale {
		return plan, apiError{http.StatusConflict, "Refresh the filesystem inventory before deleting stale files."}
	}
	var identity string
	if err := s.db.QueryRowContext(ctx, "SELECT identity FROM roots WHERE id=?", plan.Root).Scan(&identity); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return plan, absent("This folder has no files in the library inventory.")
		}
		return plan, err
	}
	open, canonical, err := s.openDeletionRoot(plan.Root, identity)
	if err != nil {
		return plan, err
	}
	defer open.Close()
	plan.RootID, plan.Canonical = identity, canonical
	sqlText := s.analysisFilesSQL()
	if sqlText == "" {
		return plan, absent("This folder has no files in the library inventory.")
	}
	files, err := s.readFiles(ctx, s.db, state, plan.Root, "")
	if err != nil {
		return plan, err
	}
	matchedScopes := make(map[deletionRequest]bool, len(scopes))
	for _, scope := range scopes {
		matchedScopes[scope] = false
	}
	directories := make(map[string]string)
	for _, file := range files {
		if !validFolder(file.Path) || file.Path == "" {
			continue
		}
		if !matchDeletionScopes(plan.Root, file.Path, matchedScopes) {
			continue
		}
		if file.Stale || file.Incomplete {
			return plan, apiError{http.StatusConflict, "Refresh the filesystem inventory before deleting stale files."}
		}
		indexed, err := s.indexedAnalysisFile(ctx, plan.Root, file.Path)
		if err != nil {
			return plan, deletionChanged
		}
		live, parent, err := deletionStat(open, canonical, file.Path)
		if err != nil || live.Size() != file.Size || isoStat(live) != indexed.modified {
			return plan, deletionChanged
		}
		fileID, _ := volumeID(live)
		if indexed.id != "" && indexed.id != fileID {
			return plan, deletionChanged
		}
		plan.Files = append(plan.Files, deletionFile{file.Path, file.Size, file.Association, fileID, live.ModTime().UnixNano(), parent})
		if len(plan.Files) > maxDeletionFiles {
			return plan, bad("Select a smaller set of files to delete.")
		}
		if plan.Title == "" {
			continue
		}
		for current := path.Dir(file.Path); current != "."; current = path.Dir(current) {
			if !slices.ContainsFunc(scopes, func(scope deletionRequest) bool {
				return scope.Kind != "file" && (scope.Path == current || strings.HasPrefix(current, scope.Path+"/"))
			}) {
				break
			}
			if _, found := directories[current]; found {
				break
			}
			info, err := open.Lstat(current)
			if err != nil || !info.IsDir() {
				return plan, deletionChanged
			}
			id, _ := volumeID(info)
			directories[current] = id
		}
	}
	if len(plan.Files) == 0 {
		return plan, absent("This file or folder is no longer in the library inventory.")
	}
	if plan.Title == "" {
		for _, matched := range matchedScopes {
			if !matched {
				return plan, absent("A selected file or folder is no longer in the library inventory.")
			}
		}
	}
	for path, id := range directories {
		plan.Directories = append(plan.Directories, deletionDirectory{path, id})
	}
	slices.SortFunc(plan.Directories, func(a, b deletionDirectory) int {
		if depth := strings.Count(b.Path, "/") - strings.Count(a.Path, "/"); depth != 0 {
			return depth
		}
		return strings.Compare(a.Path, b.Path)
	})
	return plan, nil
}

func matchDeletionScopes(root, filename string, scopes map[deletionRequest]bool) bool {
	file := deletionRequest{Root: root, Path: filename, Kind: "file"}
	_, matched := scopes[file]
	if matched {
		scopes[file] = true
	}
	for folder := path.Dir(filename); ; folder = path.Dir(folder) {
		scope := deletionRequest{Root: root, Path: folder}
		if folder == "." {
			scope.Path = ""
		}
		if _, selected := scopes[scope]; selected && scopeContains(scope, filename) {
			scopes[scope], matched = true, true
		}
		if folder == "." {
			return matched
		}
	}
}

func scopeContains(scope deletionRequest, value string) bool {
	if scope.Kind == "file" {
		return scope.Path == value
	}
	if scope.Path == "" {
		return !strings.ContainsRune(value, '/')
	}
	return strings.HasPrefix(value, scope.Path+"/")
}

func (s *Service) openDeletionRoot(root, expected string) (*os.Root, string, error) {
	mapping := s.analysisMapping(root)
	canonical, err := filepath.EvalSymlinks(mapping.LocalPath)
	if err != nil || !markerCurrent(canonical, mapping.Marker) {
		return nil, "", deletionChanged
	}
	opened, err := os.OpenRoot(canonical)
	if err != nil {
		return nil, "", deletionChanged
	}
	info, err := opened.Stat(".")
	if err != nil {
		_ = opened.Close()
		return nil, "", deletionChanged
	}
	identity, _ := volumeID(info)
	if identity == "" || identity != expected {
		_ = opened.Close()
		return nil, "", deletionChanged
	}
	return opened, canonical, nil
}

func deletionStat(root *os.Root, canonical, relative string) (fs.FileInfo, string, error) {
	absolute := filepath.Join(canonical, filepath.FromSlash(relative))
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil || absolute != resolved {
		return nil, "", deletionChanged
	}
	parent, err := root.Lstat(path.Dir(relative))
	if err != nil || !parent.IsDir() {
		return nil, "", deletionChanged
	}
	info, err := root.Lstat(relative)
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", deletionChanged
	}
	id, _ := volumeID(parent)
	return info, id, nil
}

func (s *Service) confirmDeletion(r *http.Request) (any, error) {
	var request struct {
		ID string `json:"id"`
	}
	if err := decodeBody(r, &request); err != nil {
		return nil, err
	}
	plan, exists := s.deletion.take(s.opts.Deletion.Owner(r), request.ID)
	if !exists || plan.Batch != nil || (plan.FileRef != nil) != (r.PathValue("key") == "") {
		return nil, apiError{http.StatusGone, "This deletion preview expired. Review the selection again."}
	}
	release, err := s.reserveInventoryProgress("deletion")
	if err != nil {
		return nil, err
	}
	defer release()
	current, err := s.inspectDeletion(r, plan)
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(plan, current) {
		return nil, deletionChanged
	}
	ctx := r.Context()
	result := map[string]any{"errors": []deletionFailure{}}
	if plan.DeleteTorrents {
		removed, failures := s.applyTorrentDeletion(ctx, plan.Torrents)
		result["deletedTorrents"], result["torrentErrors"] = len(removed), failures
		if len(removed) != 0 {
			save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			forgetError := s.forgetRemovedTorrents(save, removed)
			cancel()
			if forgetError != nil {
				result["errors"] = []deletionFailure{{"", "Torrents were removed, but their saved associations could not be updated."}}
			}
		}
		if len(failures) > 0 {
			result["deleted"], result["deletedFiles"], result["deletedFolders"] = false, 0, 0
			return result, nil
		}
	}
	deleted, folders, failures := 0, 0, []deletionFailure{}
	if len(plan.Files) > 0 {
		deleted, folders, failures = s.applyFileDeletion(ctx, plan)
	}
	result["errors"] = append(result["errors"].([]deletionFailure), failures...)
	if plan.FileRef != nil {
		result["deleted"] = deleted
		return result, nil
	}
	result["deletedFiles"], result["deletedFolders"], result["deleted"] = deleted, folders, false
	if len(failures) == 0 {
		if _, err := s.hideTitle(r); err != nil {
			// A fully removed title may already have disappeared from the live catalogue.
			var failure apiError
			if !errors.As(err, &failure) || failure.code != http.StatusNotFound {
				return nil, err
			}
		}
		result["deleted"] = true
	}
	return result, nil
}

func (s *Service) applyFileDeletion(ctx context.Context, plan deletionPlan) (int, int, []deletionFailure) {
	root, canonical, err := s.openDeletionRoot(plan.Root, plan.RootID)
	if err != nil || canonical != plan.Canonical {
		if root != nil {
			_ = root.Close()
		}
		return 0, 0, []deletionFailure{{"", deletionChanged.message}}
	}
	defer root.Close()
	failed := make([]deletionFailure, 0)
	deleted := 0
	for _, file := range plan.Files {
		if ctx.Err() != nil {
			return deleted, 0, append(failed, deletionFailure{file.Path, "The deletion request was cancelled."})
		}
		info, parent, err := deletionStat(root, canonical, file.Path)
		if err != nil || parent != file.DirectoryID || info.Size() != file.Size || info.ModTime().UnixNano() != file.Modified {
			failed = append(failed, deletionFailure{file.Path, deletionChanged.message})
			continue
		}
		id, _ := volumeID(info)
		if id != file.ID {
			failed = append(failed, deletionFailure{file.Path, deletionChanged.message})
			continue
		}
		dir, err := root.OpenRoot(path.Dir(file.Path))
		if err != nil {
			failed = append(failed, deletionFailure{file.Path, deletionChanged.message})
			continue
		}
		verified, checkErr := dir.Stat(".")
		if checkErr == nil {
			openedID, _ := volumeID(verified)
			if openedID == file.DirectoryID {
				leaf, leafErr := dir.Lstat(path.Base(file.Path))
				if leafErr == nil && os.SameFile(info, leaf) && leaf.Mode().IsRegular() && leaf.ModTime().UnixNano() == file.Modified {
					checkErr = dir.Remove(path.Base(file.Path))
				} else {
					checkErr = deletionChanged
				}
			} else {
				checkErr = deletionChanged
			}
		}
		_ = dir.Close()
		if checkErr != nil {
			failed = append(failed, deletionFailure{file.Path, "Could not remove this file."})
			continue
		}
		deleted++
		// Once the unlink succeeds, persist that fact even if the request disconnects.
		save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		err = s.forgetDeletedFile(save, plan.Root, file.Path)
		cancel()
		if err != nil {
			failed = append(failed, deletionFailure{file.Path, "The file was removed, but the inventory could not be updated."})
		}
	}
	folders := 0
	for _, directory := range plan.Directories {
		info, err := root.Lstat(directory.Path)
		if err == nil && info.IsDir() {
			id, _ := volumeID(info)
			if id == directory.ID {
				err = root.Remove(directory.Path)
				if err == nil {
					folders++
					continue
				}
			}
		}
		failed = append(failed, deletionFailure{directory.Path, "Could not remove this folder."})
	}
	return deleted, folders, failed
}

func (s *Service) forgetDeletedFile(ctx context.Context, root, filename string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if s.tables["inventory_files"] && s.column("roots", "generation") {
		if _, err = tx.ExecContext(ctx, "DELETE FROM inventory_files WHERE root=? AND path=? AND generation=(SELECT generation FROM roots WHERE id=?)",
			root, filename, root); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM files WHERE root=? AND path=?", root, filename); err != nil {
		return err
	}
	return tx.Commit()
}

type torrentDeletionFailure struct {
	qbittorrent.TorrentEntry
	Message string `json:"message"`
}

func (s *Service) applyTorrentDeletion(ctx context.Context, expected []qbittorrent.TorrentEntry) ([]string, []torrentDeletionFailure) {
	if len(expected) == 0 {
		return nil, []torrentDeletionFailure{}
	}
	hashes := make([]string, len(expected))
	for i, torrent := range expected {
		hashes[i] = torrent.Hash
	}
	for offset := 0; offset < len(hashes) && ctx.Err() == nil; offset += 100 {
		_ = s.opts.Deletion.Remove(ctx, hashes[offset:min(offset+100, len(hashes))])
	}
	live, err := s.opts.Deletion.List(ctx, hashes)
	for attempt := 0; err == nil && len(live) > 0 && attempt < 2; attempt++ {
		select {
		case <-ctx.Done():
			err = ctx.Err()
		case <-time.After(100 * time.Millisecond):
			live, err = s.opts.Deletion.List(ctx, hashes)
		}
	}
	result := make([]torrentDeletionFailure, 0)
	verified := make(map[string]bool, len(live))
	for _, torrent := range live {
		verified[torrent.Hash] = true
	}
	removed := make([]string, 0, len(expected))
	for _, torrent := range expected {
		if err != nil {
			result = append(result, torrentDeletionFailure{torrent, "Could not verify removal in qBittorrent."})
		} else if verified[torrent.Hash] {
			result = append(result, torrentDeletionFailure{torrent, "This torrent is still in qBittorrent."})
		} else {
			removed = append(removed, torrent.Hash)
		}
	}
	return removed, result
}

func (s *Service) forgetRemovedTorrents(ctx context.Context, removed []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	hashes := inventoryJSON(removed)
	var snapshot torrentRefresh
	var raw string
	err = tx.QueryRowContext(ctx, "SELECT state FROM library_inventory_refresh WHERE source='torrents' AND configuration=?", s.torrentConfig()).Scan(&raw)
	if err == nil {
		if err = json.Unmarshal([]byte(raw), &snapshot); err != nil {
			return err
		}
		if snapshot.Inventory != nil {
			snapshot.Inventory.Members = slices.DeleteFunc(snapshot.Inventory.Members, func(member qbittorrent.InventoryMember) bool {
				return slices.Contains(removed, strings.ToLower(member.Hash))
			})
			if _, err := tx.ExecContext(ctx, "UPDATE library_inventory_refresh SET state=? WHERE source='torrents'",
				inventoryJSON(snapshot)); err != nil {
				return err
			}
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	complete := snapshot.Inventory != nil && snapshot.Inventory.Complete
	for _, item := range []struct{ table, active, incomplete string }{
		{"inventory_files", "AND generation=(SELECT generation FROM roots WHERE id=f.root)", "f.incomplete<>0 OR"},
		{"files", "AND (SELECT generation FROM roots WHERE id=f.root) IS NULL", ""},
	} {
		query := `
			SELECT root,path,torrents,(` + item.incomplete + ` EXISTS (SELECT 1 FROM json_each(torrents) WHERE json_extract(value,'$.progress')<1))
			FROM ` + item.table + ` AS f WHERE EXISTS (
				SELECT 1 FROM json_each(torrents) WHERE lower(json_extract(value,'$.hash')) IN (SELECT value FROM json_each(?))
			) ` + item.active
		rows, err := tx.QueryContext(ctx, query, hashes)
		if err != nil {
			return err
		}
		type update struct{ root, path, links, association, search string }
		var updates []update
		for rows.Next() {
			var root, filename, serialized string
			var incomplete bool
			if err = rows.Scan(&root, &filename, &serialized, &incomplete); err != nil {
				break
			}
			var links []TorrentLink
			if err = json.Unmarshal([]byte(serialized), &links); err != nil {
				break
			}
			links = slices.DeleteFunc(links, func(link TorrentLink) bool { return slices.Contains(removed, strings.ToLower(link.Hash)) })
			association := "unknown"
			if len(links) > 0 {
				association = "linked"
			} else if complete && !incomplete {
				association = "unassociated"
			}
			index := []string{"/" + root + "/" + filename}
			for _, link := range links {
				index = append(index, link.Hash, link.Name)
			}
			updates = append(updates, update{root, filename, inventoryJSON(links), association, strings.ToLower(strings.Join(index, "\n"))})
		}
		rowError := rows.Err()
		_ = rows.Close()
		if err != nil || rowError != nil {
			return errors.Join(err, rowError)
		}
		for _, update := range updates {
			if item.table == "inventory_files" {
				_, err = tx.ExecContext(ctx, "UPDATE inventory_files SET association=?,torrents=?,search_text=? WHERE root=? AND path=? AND generation=(SELECT generation FROM roots WHERE id=?)",
					update.association, update.links, update.search, update.root, update.path, update.root)
			} else {
				_, err = tx.ExecContext(ctx, "UPDATE files SET association=?,torrents=? WHERE root=? AND path=?",
					update.association, update.links, update.root, update.path)
			}
			if err != nil {
				return err
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE media_torrent_evidence SET members_json=(
			SELECT json_group_array(json(value)) FROM json_each(members_json)
			WHERE lower(json_extract(value,'$.torrent.hash')) NOT IN (SELECT value FROM json_each(?))
		) WHERE id=1
	`, hashes); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE library_inventory_refresh SET state=(
			SELECT json_group_array(json(value)) FROM json_each(state)
			WHERE lower(json_extract(value,'$.hash')) NOT IN (SELECT value FROM json_each(?))
		) WHERE source='pending-torrents' AND configuration=?
	`, hashes, s.torrentConfig()); err != nil {
		return err
	}
	return tx.Commit()
}
