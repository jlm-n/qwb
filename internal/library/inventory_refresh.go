package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"golang.org/x/text/unicode/norm"
)

type InventoryRefreshIntervals struct {
	Movies, TVShows, Torrents time.Duration
}

func (intervals InventoryRefreshIntervals) interval(source string) time.Duration {
	switch source {
	case "movies":
		return intervals.Movies
	case "tvshows":
		return intervals.TVShows
	case "torrents":
		return intervals.Torrents
	default:
		return 0
	}
}

func (intervals InventoryRefreshIntervals) MaximumAge(source string) time.Duration {
	return refreshWarningAge(intervals.interval(source))
}

type InventoryRefreshOptions struct {
	Intervals      InventoryRefreshIntervals
	QBittorrentURL string
	ReadTorrents   func(context.Context, func(read, total int)) (qbittorrent.Inventory, error)
}

type inventoryJobs struct {
	ctx     context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup
	mu      sync.Mutex
	pending []string
	active  *inventoryProgress
}

type inventoryProgress struct {
	Source              string `json:"-"`
	Phase               string `json:"phase"`
	FilesFound          int    `json:"filesFound"`
	TorrentsRead        int    `json:"torrentsRead"`
	TorrentsTotal       int    `json:"torrentsTotal"`
	TorrentFilesChecked int    `json:"torrentFilesChecked"`
	TorrentFilesTotal   int    `json:"torrentFilesTotal"`
	FilesSaved          int    `json:"filesSaved,omitempty"`
	FilesToSave         int    `json:"filesToSave,omitempty"`
}

type indexedFile struct {
	File
	Identity string
	mismatch bool
}

type rootInventory struct {
	rootStatus
	Configuration string
	Identity      string
	Files         []indexedFile
}

type filesystemRefresh struct {
	Roots           []rootStatus      `json:"roots"`
	MappedFiles     []json.RawMessage `json:"mappedFiles"`
	LastRefreshedAt *string           `json:"lastRefreshedAt"`
	Error           *string           `json:"error"`
}

type torrentRefresh struct {
	Inventory       *qbittorrent.Inventory `json:"inventory"`
	LastRefreshedAt *string                `json:"lastRefreshedAt"`
	Error           *string                `json:"error"`
}

func (s *Service) initializeInventoryRefresh() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS roots (
			id TEXT PRIMARY KEY, configuration TEXT NOT NULL, identity TEXT NOT NULL, last_scan_at TEXT NOT NULL, generation TEXT
		);
		CREATE TABLE IF NOT EXISTS files (
			root TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,path TEXT NOT NULL,size INTEGER NOT NULL,
			modified_at TEXT NOT NULL,identity TEXT NOT NULL,association TEXT NOT NULL,torrents TEXT NOT NULL,
			stale INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(root,path)
		);
		CREATE TABLE IF NOT EXISTS inventory_generations (
			id TEXT PRIMARY KEY,started_at INTEGER NOT NULL,published INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE IF NOT EXISTS inventory_files (
			root TEXT NOT NULL,generation TEXT NOT NULL,path TEXT NOT NULL,size INTEGER NOT NULL,modified_at TEXT NOT NULL,
			identity TEXT NOT NULL,association TEXT NOT NULL,torrents TEXT NOT NULL,stale INTEGER NOT NULL,
			incomplete INTEGER NOT NULL,type TEXT NOT NULL,search_text TEXT NOT NULL,PRIMARY KEY(root,generation,path)
		);
		CREATE INDEX IF NOT EXISTS inventory_files_by_type ON inventory_files(root,generation,type,path);
		CREATE TABLE IF NOT EXISTS media_torrent_evidence (
			id INTEGER PRIMARY KEY CHECK(id=1), members_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS library_inventory_refresh (source TEXT PRIMARY KEY,configuration TEXT NOT NULL,state TEXT NOT NULL);
	`)
	if err != nil {
		return err
	}
	for _, col := range []struct{ table, name, declaration string }{
		{"roots", "configuration", "TEXT NOT NULL DEFAULT ''"}, {"roots", "generation", "TEXT"},
		{"files", "stale", "INTEGER NOT NULL DEFAULT 0"},
		{"library_inventory_refresh", "configuration", "TEXT NOT NULL DEFAULT ''"},
	} {
		if !s.column(col.table, col.name) {
			if _, err := s.db.Exec("ALTER TABLE " + col.table + " ADD COLUMN " + col.name + " " + col.declaration); err != nil {
				return err
			}
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.inventoryJobs = &inventoryJobs{ctx: ctx, cancel: cancel}
	return nil
}

// StartInventoryRefresh starts timers after the server is ready. A zero interval
// leaves that source manual. Opening a database never reads the media mounts.
func (s *Service) StartInventoryRefresh() {
	job := s.inventoryJobs
	if job == nil {
		return
	}
	for _, source := range []string{"movies", "tvshows", "torrents"} {
		interval := s.opts.InventoryRefresh.Intervals.interval(source)
		if interval <= 0 {
			continue
		}
		job.wg.Go(func() {
			ticker := time.NewTicker(interval)
			defer ticker.Stop()
			for {
				select {
				case <-job.ctx.Done():
					return
				case <-ticker.C:
					_ = s.requestInventoryRefresh(source, true)
				}
			}
		})
	}
}

func (s *Service) registerInventoryRefresh(mux *http.ServeMux) {
	if s.inventoryJobs == nil {
		return
	}
	for route, source := range map[string]string{
		"/scans": "combined", "/refresh/filesystem": "filesystem", "/refresh/filesystem/movies": "movies",
		"/refresh/filesystem/tvshows": "tvshows", "/refresh/torrents": "torrents",
	} {
		mux.HandleFunc("POST "+prefix+route, func(w http.ResponseWriter, r *http.Request) {
			if err := s.beginInventoryRefresh(source); err != nil {
				writeAnalysisJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
				return
			}
			status, err := s.status(r.Context())
			if err != nil {
				writeAnalysisJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not read refresh status."})
				return
			}
			writeAnalysisJSON(w, http.StatusAccepted, status)
		})
	}
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/refresh-filesystem", endpoint(s.refreshTitleInventory))
	mux.HandleFunc("POST "+prefix+"/media/titles/{key}/rescan-match", endpoint(s.refreshTitleInventory))
}

func (s *Service) beginInventoryRefresh(source string) error {
	return s.requestInventoryRefresh(source, false)
}

func (s *Service) requestInventoryRefresh(source string, schedule bool) error {
	job := s.inventoryJobs
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.ctx.Err() != nil {
		return errors.New("The library is shutting down.")
	}
	if job.active == nil {
		s.launchInventoryRefresh(job, source)
		return nil
	}
	if !schedule {
		return errors.New("Wait for the current inventory refresh to finish.")
	}
	if job.active.Source != source && !slices.Contains(job.pending, source) {
		job.pending = append(job.pending, source)
	}
	return nil
}

func (s *Service) launchInventoryRefresh(job *inventoryJobs, source string) {
	phase := "discovering"
	if source == "torrents" {
		phase = "reading-torrents"
	}
	job.active = &inventoryProgress{Source: source, Phase: phase}
	job.wg.Go(func() {
		defer s.finishInventoryRefresh(job)
		if err := s.doInventoryRefresh(job.ctx, source); err != nil && job.ctx.Err() == nil {
			slog.Error("Library inventory refresh failed", "source", source, "error", err)
			s.recordInventoryFailure(job.ctx, source)
		}
	})
}

func (s *Service) finishInventoryRefresh(job *inventoryJobs) {
	job.mu.Lock()
	defer job.mu.Unlock()
	job.active = nil
	if job.ctx.Err() == nil && len(job.pending) > 0 {
		source := job.pending[0]
		job.pending = job.pending[1:]
		s.launchInventoryRefresh(job, source)
	}
}

func (s *Service) changeProgress(update func(*inventoryProgress)) {
	job := s.inventoryJobs
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.active != nil {
		update(job.active)
	}
}

func (s *Service) inventoryProgress() *inventoryProgress {
	if s.inventoryJobs == nil {
		return nil
	}
	s.inventoryJobs.mu.Lock()
	defer s.inventoryJobs.mu.Unlock()
	if s.inventoryJobs.active == nil {
		return nil
	}
	result := *s.inventoryJobs.active
	return &result
}

func (s *Service) filesystemConfig() string {
	configs := make([]string, 0, len(roots))
	all := make([]any, 0, len(roots)+len(s.opts.MediaAnalysis.Mappings))
	for _, root := range roots {
		mapping := s.analysisMapping(root)
		var marker *string
		if mapping.Marker != "" {
			marker = &mapping.Marker
		}
		configs = append(configs, inventoryJSON([]any{mapping.LocalPath, mapping.TorrentPath, marker}))
		all = append(all, struct {
			ID          string  `json:"id"`
			LocalPath   string  `json:"localPath"`
			TorrentPath string  `json:"torrentPath"`
			Marker      *string `json:"marker,omitempty"`
		}{root, mapping.LocalPath, mapping.TorrentPath, marker})
	}
	for _, mapping := range s.opts.MediaAnalysis.Mappings {
		all = append(all, mapping)
	}
	return inventoryJSON([]any{configs, all})
}

func (s *Service) torrentConfig() string {
	config, err := url.Parse(strings.TrimSpace(s.opts.InventoryRefresh.QBittorrentURL))
	if err != nil {
		return ""
	}
	config.Path = strings.TrimRight(config.Path, "/")
	return config.String()
}

func inventoryJSON(value any) string {
	out, _ := json.Marshal(value)
	return string(out)
}

func (s *Service) rootConfig(root string) string {
	mapping := s.analysisMapping(root)
	var marker *string
	if mapping.Marker != "" {
		marker = &mapping.Marker
	}
	return inventoryJSON([]any{mapping.LocalPath, mapping.TorrentPath, marker})
}

func (s *Service) cachedInventoryRefresh(ctx context.Context) (filesystemRefresh, torrentRefresh, error) {
	fileState := filesystemRefresh{Roots: []rootStatus{}, MappedFiles: []json.RawMessage{}}
	var torrentState torrentRefresh
	rows, err := s.db.QueryContext(ctx, "SELECT source,configuration,state FROM library_inventory_refresh WHERE source IN ('filesystem','torrents')")
	if err != nil {
		return fileState, torrentState, err
	}
	defer rows.Close()
	for rows.Next() {
		var source, config, body string
		if err = rows.Scan(&source, &config, &body); err != nil {
			return fileState, torrentState, err
		}
		switch {
		case source == "filesystem" && config == s.filesystemConfig():
			err = json.Unmarshal([]byte(body), &fileState)
		case source == "torrents" && config != "" && config == s.torrentConfig():
			err = json.Unmarshal([]byte(body), &torrentState)
		}
		if err != nil {
			return fileState, torrentState, err
		}
	}
	return fileState, torrentState, rows.Err()
}

func (s *Service) cachedInventoryRoot(ctx context.Context, root string, fileState filesystemRefresh) (rootInventory, error) {
	result := rootInventory{rootStatus: rootStatus{ID: root, Stale: true}, Files: make([]indexedFile, 0)}
	for _, previous := range fileState.Roots {
		if previous.ID == root {
			result.rootStatus = previous
			break
		}
	}
	var generation *string
	err := s.db.QueryRowContext(ctx, "SELECT configuration,identity,last_scan_at,generation FROM roots WHERE id=?", root).
		Scan(&result.Configuration, &result.Identity, &result.LastScanAt, &generation)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	const fields = "path,size,modified_at,identity,association,torrents,stale"
	var rows *sql.Rows
	if generation == nil {
		rows, err = s.db.QueryContext(ctx, "SELECT "+fields+",0 FROM files WHERE root=? ORDER BY path", root)
	} else {
		rows, err = s.db.QueryContext(ctx, "SELECT "+fields+",incomplete FROM inventory_files WHERE root=? AND generation=? ORDER BY path", root, *generation)
	}
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		file := indexedFile{File: File{Root: root, Torrents: []TorrentLink{}}}
		var links string
		if err := rows.Scan(&file.Path, &file.Size, &file.ModifiedAt, &file.Identity, &file.Association, &links, &file.Stale, &file.Incomplete); err != nil {
			return result, err
		}
		if err := json.Unmarshal([]byte(links), &file.Torrents); err != nil {
			return result, err
		}
		result.Files = append(result.Files, file)
	}
	return result, rows.Err()
}

func (s *Service) doInventoryRefresh(ctx context.Context, source string) error {
	startedAt := time.Now()
	slog.Info("Refreshing library inventory", "source", source)
	fileState, torrentState, err := s.cachedInventoryRefresh(ctx)
	if err != nil {
		return err
	}
	all := make([]rootInventory, 0, len(roots))
	changed := make(map[string]bool)
	for _, root := range roots {
		old, err := s.cachedInventoryRoot(ctx, root, fileState)
		if err != nil {
			return err
		}
		next := old
		if source == root || source == "filesystem" || source == "combined" {
			next, err = s.scanInventoryRoot(ctx, old)
			if err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				next = old
				next.Stale = true
				next.Error = new(err.Error())
				slog.Warn("Library mount refresh failed", "root", root, "error", err)
			} else {
				changed[root] = true
			}
		}
		all = append(all, next)
	}

	if source == "combined" || source == "torrents" {
		s.changeProgress(func(p *inventoryProgress) { p.Phase = "reading-torrents" })
		torrentState, err = s.refreshTorrentInventory(ctx, torrentState)
		if err != nil {
			return err
		}
		if torrentState.Error == nil {
			for _, root := range all {
				if root.Identity != "" {
					changed[root.ID] = true
				}
			}
		}
	}

	if ctx.Err() != nil {
		return ctx.Err()
	}
	fileState.Roots = fileState.Roots[:0]
	fileState.Error = nil
	for _, root := range all {
		fileState.Roots = append(fileState.Roots, root.rootStatus)
		if root.Error != nil {
			fileState.Error = new("One or more library mounts could not be refreshed.")
		}
		if root.LastScanAt != nil && (fileState.LastRefreshedAt == nil || *root.LastScanAt > *fileState.LastRefreshedAt) {
			fileState.LastRefreshedAt = root.LastScanAt
		}
	}
	if len(changed) != 0 {
		s.reconcileInventory(all, changed, torrentState.Inventory)
	}
	s.changeProgress(func(p *inventoryProgress) {
		p.Phase = "saving"
		for _, root := range all {
			if changed[root.ID] {
				p.FilesToSave += len(root.Files)
			}
		}
	})
	if err := s.publishInventory(ctx, all, changed, fileState, torrentState); err != nil {
		return err
	}
	slog.Info("Finished library inventory refresh", "source", source, "rootsUpdated", len(changed), "duration", time.Since(startedAt))
	return nil
}

func (s *Service) refreshTorrentInventory(ctx context.Context, previous torrentRefresh) (torrentRefresh, error) {
	read := s.opts.InventoryRefresh.ReadTorrents
	if read == nil {
		previous.Error = new("qBittorrent is unavailable.")
		return previous, nil
	}
	deadline, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	inventory, err := read(deadline, func(read, total int) {
		s.changeProgress(func(p *inventoryProgress) {
			p.TorrentsRead, p.TorrentsTotal = read, total
		})
	})
	if err != nil {
		previous.Error = new("Could not refresh the qBittorrent inventory.")
		return previous, ctx.Err()
	}
	if !inventory.Complete {
		previous.Error = new("qBittorrent returned an incomplete inventory.")
		if previous.Inventory == nil {
			previous.Inventory = &inventory
			previous.LastRefreshedAt = new(nowISO())
		}
		return previous, nil
	}
	return torrentRefresh{Inventory: &inventory, LastRefreshedAt: new(nowISO())}, nil
}

func (s *Service) recordInventoryFailure(ctx context.Context, source string) {
	fileState, torrentState, err := s.cachedInventoryRefresh(ctx)
	if err != nil {
		return
	}
	if source != "torrents" {
		fileState.Error = new("Could not save the filesystem refresh.")
	}
	if source == "combined" || source == "torrents" {
		torrentState.Error = new("Could not save the qBittorrent inventory refresh.")
	}
	_ = s.publishInventory(ctx, nil, nil, fileState, torrentState)
}

func (s *Service) publishInventory(ctx context.Context, all []rootInventory, changed map[string]bool, filesystem filesystemRefresh, torrents torrentRefresh) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	writeState := func(source, config string, state any) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO library_inventory_refresh(source,configuration,state) VALUES(?,?,?)
			ON CONFLICT(source) DO UPDATE SET configuration=excluded.configuration,state=excluded.state
		`, source, config, inventoryJSON(state))
		return err
	}
	if len(changed) > 0 {
		if err := s.publishGeneration(ctx, tx, all, changed); err != nil {
			return err
		}
		if err := writeState("links", inventoryJSON([]string{s.filesystemConfig(), s.torrentConfig()}), struct{}{}); err != nil {
			return err
		}
	}
	if len(changed) > 0 && torrents.Inventory != nil {
		if err := s.writeTorrentEvidence(ctx, tx, torrents.Inventory.Members); err != nil {
			return err
		}
	}
	if err := writeState("filesystem", s.filesystemConfig(), filesystem); err != nil {
		return err
	}
	if err := writeState("torrents", s.torrentConfig(), torrents); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) publishGeneration(ctx context.Context, tx *sql.Tx, all []rootInventory, changed map[string]bool) error {
	generation, err := randomGeneration()
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO inventory_generations(id,started_at,published) VALUES(?,?,1)", generation, time.Now().UnixMilli()); err != nil {
		return err
	}
	insert, err := tx.PrepareContext(ctx, `
		INSERT INTO inventory_files(root,generation,path,size,modified_at,identity,association,torrents,stale,incomplete,type,search_text)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
	`)
	if err != nil {
		return err
	}
	defer insert.Close()
	for _, root := range all {
		if !changed[root.ID] || root.Identity == "" || root.LastScanAt == nil {
			continue
		}
		reported := 0
		for i, file := range root.Files {
			search := []string{"/" + root.ID + "/" + file.Path}
			for _, link := range file.Torrents {
				search = append(search, link.Hash, link.Name)
			}
			if _, err := insert.ExecContext(ctx, root.ID, generation, file.Path, file.Size, file.ModifiedAt, file.Identity,
				file.Association, inventoryJSON(file.Torrents), file.Stale, file.Incomplete, fileType(file.Path),
				strings.ToLower(norm.NFC.String(strings.Join(search, "\n")))); err != nil {
				return err
			}
			if i%64 == 63 || i+1 == len(root.Files) {
				s.changeProgress(func(p *inventoryProgress) { p.FilesSaved += i + 1 - reported })
				reported = i + 1
			}
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO roots(id,configuration,identity,last_scan_at,generation) VALUES(?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET configuration=excluded.configuration,identity=excluded.identity,
				last_scan_at=excluded.last_scan_at,generation=excluded.generation
		`, root.ID, root.Configuration, root.Identity, root.LastScanAt, generation); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM inventory_files WHERE generation<>? AND generation IN (
			SELECT id FROM inventory_generations WHERE published=1
		) AND NOT EXISTS (SELECT 1 FROM roots r WHERE r.id=inventory_files.root AND r.generation=inventory_files.generation)`, generation); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM inventory_generations WHERE published=1
		AND NOT EXISTS (SELECT 1 FROM roots WHERE generation=id)
		AND NOT EXISTS (SELECT 1 FROM inventory_files WHERE generation=id)`)
	return err
}

func (s *Service) scanInventoryRoot(ctx context.Context, old rootInventory, folders ...string) (rootInventory, error) {
	mapping := s.analysisMapping(old.ID)
	base, err := os.Lstat(mapping.LocalPath)
	if err != nil || !base.IsDir() {
		return old, errors.New("Library root is not an available directory.")
	}
	identity, _ := volumeID(base)
	if identity == "" {
		return old, errors.New("Could not identify the library volume.")
	}
	canonical, err := filepath.EvalSymlinks(mapping.LocalPath)
	if err != nil || !markerCurrent(canonical, mapping.Marker) {
		return old, errors.New("The library root marker is unavailable.")
	}
	if old.Identity != "" && old.Configuration == s.rootConfig(old.ID) && old.Identity != identity &&
		!mountMatchesInventory(ctx, canonical, old, identity) {
		return old, errors.New("Library mount identity changed. The previous inventory was kept.")
	}
	if old.Configuration != "" && old.Configuration != s.rootConfig(old.ID) {
		return old, errors.New("The configured library root differs from the indexed root.")
	}

	opened, err := os.OpenRoot(canonical)
	if err != nil {
		return old, errors.New("Could not open the library mount.")
	}
	defer opened.Close()
	checked, err := opened.Stat(".")
	if err != nil || !os.SameFile(base, checked) {
		return old, errors.New("The library root changed before the scan.")
	}

	observed := make(map[string]bool)
	unreadable := make(map[string]bool)
	result := rootInventory{rootStatus: rootStatus{ID: old.ID}, Identity: identity, Configuration: s.rootConfig(old.ID)}
	before := make(map[string]indexedFile, len(old.Files))
	for _, file := range old.Files {
		before[file.Path] = file
	}
	count := 0
	if len(folders) == 0 {
		folders = []string{"."}
	}
	visit := func(relative string, entry fs.DirEntry, walkError error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if walkError != nil {
			unreadable[relative] = true
			return nil
		}
		if mapping.Marker != "" && relative == mapping.Marker {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			unreadable[relative] = true
			return nil
		}
		if entry.IsDir() || !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			unreadable[relative] = true
			return nil
		}
		fileID, hardlink := volumeID(info)
		if !hardlink {
			fileID = ""
		}
		observed[relative] = true
		file := indexedFile{File: File{
			Root: old.ID, Path: relative, Size: info.Size(), ModifiedAt: isoStat(info), Association: "unknown", Torrents: []TorrentLink{},
		}, Identity: fileID}
		if previous, found := before[relative]; found && previous.Identity == file.Identity &&
			previous.Size == file.Size && previous.ModifiedAt == file.ModifiedAt {
			file.Association, file.Torrents, file.Incomplete = previous.Association, previous.Torrents, previous.Incomplete
		}
		result.Files = append(result.Files, file)
		count++
		if count%128 == 0 {
			s.changeProgress(func(p *inventoryProgress) { p.FilesFound += 128 })
		}
		return nil
	}
	for _, folder := range folders {
		if folder != "." {
			absolute := filepath.Join(canonical, filepath.FromSlash(folder))
			real, err := filepath.EvalSymlinks(absolute)
			if os.IsNotExist(err) {
				continue
			}
			if err != nil || real != absolute {
				unreadable[folder] = true
				continue
			}
		}
		if err = fs.WalkDir(opened.FS(), folder, visit); err != nil {
			break
		}
	}
	after, statErr := os.Lstat(mapping.LocalPath)
	if err != nil || statErr != nil || !os.SameFile(base, after) || unreadable["."] || !markerCurrent(canonical, mapping.Marker) {
		return old, errors.New("Library root changed or became inaccessible during the scan.")
	}
	for _, file := range old.Files {
		if observed[file.Path] {
			continue
		}
		if !slices.ContainsFunc(folders, func(folder string) bool {
			return folder == "." || folder == file.Path || strings.HasPrefix(file.Path, folder+"/")
		}) {
			result.Files = append(result.Files, file)
			continue
		}
		for relative := file.Path; relative != "."; relative = filepath.ToSlash(filepath.Dir(relative)) {
			if unreadable[relative] {
				file.Stale = true
				result.Files = append(result.Files, file)
				break
			}
		}
	}
	for relative := range unreadable {
		result.UnreadablePaths = append(result.UnreadablePaths, relative)
	}
	slices.Sort(result.UnreadablePaths)
	result.LastScanAt = new(nowISO())
	if !slices.Contains(folders, ".") && old.LastScanAt != nil {
		result.LastScanAt = old.LastScanAt
	}
	s.changeProgress(func(p *inventoryProgress) { p.FilesFound += count % 128 })
	return result, nil
}

func mountMatchesInventory(ctx context.Context, root string, old rootInventory, newID string) bool {
	device, _, found := strings.Cut(newID, ":")
	if !found {
		return false
	}
	oldDevice, _, found := strings.Cut(old.Identity, ":")
	if !found || device == oldDevice {
		return false
	}
	// Revalidate device ID changes only with three independent, unchanged samples.
	samples := 0
	for _, file := range old.Files {
		if ctx.Err() != nil {
			return false
		}
		if file.Size <= 0 || file.Stale || file.Incomplete || !validFolder(file.Path) {
			continue
		}
		full := filepath.Join(root, filepath.FromSlash(file.Path))
		real, err := filepath.EvalSymlinks(full)
		if err != nil || real != full {
			continue
		}
		info, err := os.Lstat(full)
		if err != nil || !info.Mode().IsRegular() || info.Size() != file.Size || isoStat(info) != file.ModifiedAt {
			continue
		}
		fileID, _ := volumeID(info)
		_, previousInode, _ := strings.Cut(file.Identity, ":")
		newDevice, inode, _ := strings.Cut(fileID, ":")
		if newDevice == device && (previousInode == "" || previousInode == inode) {
			samples++
			if samples >= 3 {
				return true
			}
		}
	}
	return false
}

func markerCurrent(root, marker string) bool {
	if marker == "" {
		return true
	}
	if !validFolder(marker) {
		return false
	}
	file := filepath.Join(root, filepath.FromSlash(marker))
	real, err := filepath.EvalSymlinks(file)
	if err != nil || real != file {
		return false
	}
	info, err := os.Lstat(file)
	return err == nil && info.Mode().IsRegular()
}

func isoStat(info fs.FileInfo) string { return info.ModTime().UTC().Format("2006-01-02T15:04:05.000Z") }

func (s *Service) writeTorrentEvidence(ctx context.Context, tx *sql.Tx, members []qbittorrent.InventoryMember) error {
	type evidenceFile struct {
		Root    *string     `json:"root"`
		Path    string      `json:"path"`
		Size    int64       `json:"size"`
		Torrent TorrentLink `json:"torrent"`
	}
	evidence := make([]evidenceFile, 0, len(members))
	for _, member := range members {
		entry := evidenceFile{Path: member.Path, Size: member.Size, Torrent: TorrentLink{
			Hash: member.Hash, Name: member.TorrentName, Tracker: member.Tracker,
			Index: member.Index, Progress: member.Progress, Priority: member.Priority, Evidence: "path",
		}}
		mapping, relative := s.torrentMapping(member.Path)
		if mapping.LocalPath != "" && relative != "" {
			full := filepath.Join(mapping.LocalPath, filepath.FromSlash(relative))
			for _, root := range roots {
				mounted := s.analysisMapping(root).LocalPath
				if mounted == "" {
					continue
				}
				local, err := filepath.Rel(mounted, full)
				local = filepath.ToSlash(local)
				if err == nil && local != "" && validFolder(local) {
					entry.Root, entry.Path = new(root), local
					break
				}
			}
		}
		evidence = append(evidence, entry)
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO media_torrent_evidence(id,members_json) VALUES(1,?)
		ON CONFLICT(id) DO UPDATE SET members_json=excluded.members_json
	`, inventoryJSON(evidence))
	return err
}
