package library

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/mediaanalysis"
	"github.com/jlm-n/qwb/internal/qbittorrent"
)

var (
	analysisHash = regexp.MustCompile(`(?i)^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)
	videoSuffix  = regexp.MustCompile(`(?i)\.(?:mkv|mp4|m4v|avi|mov|wmv|webm|mpg|mpeg|ts|m2ts|mts|vob|ogm|flv)$`)
)

type MediaPath struct {
	LocalPath   string `json:"localPath"`
	TorrentPath string `json:"torrentPath"`
	Marker      string `json:"marker,omitempty"`
}

type MediaAnalysisOptions struct {
	Movies, TVShows MediaPath
	Mappings        []MediaPath
	TorrentMember   func(context.Context, string, int) (qbittorrent.Member, error)
}

type mediaAnalysis struct {
	engine *mediaanalysis.Analyzer
	ctx    context.Context
	cancel context.CancelFunc
	mu     sync.Mutex
	wg     sync.WaitGroup
	state  mediaInfoRefresh
}

type analysisSelection struct {
	ShowKey   string `json:"showKey"`
	Season    *int   `json:"season,omitempty"`
	EpisodeID *int64 `json:"episodeId,omitempty"`
}

type analysisTarget struct {
	Kind        string `json:"kind"`
	Root        string `json:"root"`
	Path        string `json:"path"`
	Hash        string `json:"hash"`
	Index       *int   `json:"index"`
	Format      string `json:"format"`
	PreferSaved bool   `json:"preferSaved"`
}

type indexedAnalysisFile struct {
	root, relative, rootID, id, modified string
	size                                 int64
	incomplete, stale, tagged            bool
}

type analysisFileFilter func(indexedAnalysisFile) bool

type analysisTargetPaths struct {
	files, folders map[string]bool
}

func bulkAnalysisFilter(raw json.RawMessage) (analysisFileFilter, bool) {
	var targets []struct {
		Root string          `json:"root"`
		Path *string         `json:"path"`
		Kind json.RawMessage `json:"kind"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&targets) != nil || len(targets) == 0 {
		return nil, false
	}
	pathsByRoot := make(map[string]analysisTargetPaths, 2)
	for _, target := range targets {
		if (target.Root != "movies" && target.Root != "tvshows") || target.Path == nil || !validFolder(*target.Path) {
			return nil, false
		}
		var kind string
		if target.Kind != nil && (json.Unmarshal(target.Kind, &kind) != nil || kind != "file" || *target.Path == "") {
			return nil, false
		}
		paths, exists := pathsByRoot[target.Root]
		if !exists {
			paths = analysisTargetPaths{files: make(map[string]bool), folders: make(map[string]bool)}
			pathsByRoot[target.Root] = paths
		}
		if kind == "file" {
			paths.files[*target.Path] = true
		} else {
			paths.folders[*target.Path] = true
		}
	}
	return func(file indexedAnalysisFile) bool {
		paths, exists := pathsByRoot[file.root]
		if !exists {
			return false
		}
		if paths.files[file.relative] {
			return true
		}
		separator := strings.LastIndexByte(file.relative, '/')
		if separator < 0 {
			return paths.folders[""]
		}
		for separator > 0 {
			parent := file.relative[:separator]
			if paths.folders[parent] {
				return true
			}
			separator = strings.LastIndexByte(parent, '/')
		}
		return false
	}, true
}

func (s *Service) initializeAnalysis() error {
	if s.opts.MediaAnalysis.Movies.LocalPath == "" && s.opts.MediaAnalysis.TVShows.LocalPath == "" {
		return nil
	}
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS media_info_tags (
			root TEXT NOT NULL, path TEXT NOT NULL, root_identity TEXT NOT NULL, identity TEXT NOT NULL,
			size INTEGER NOT NULL, modified_at TEXT NOT NULL, tags TEXT NOT NULL, report TEXT,
			PRIMARY KEY (root,path)
		);
		CREATE TABLE IF NOT EXISTS media_info_refresh (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS media_info_torrent_reports (
			path TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL, report TEXT NOT NULL
		);
	`)
	if err != nil {
		return err
	}
	if !s.column("media_info_tags", "report") {
		if _, err := s.db.Exec("ALTER TABLE media_info_tags ADD COLUMN report TEXT"); err != nil {
			return err
		}
	}
	var state mediaInfoRefresh
	var saved string
	if s.db.QueryRow("SELECT state FROM media_info_refresh WHERE id=1").Scan(&saved) == nil {
		_ = json.Unmarshal([]byte(saved), &state)
	}
	state.Running = false
	ctx, cancel := context.WithCancel(context.Background())
	s.analysis = &mediaAnalysis{engine: mediaanalysis.New(), ctx: ctx, cancel: cancel, state: state}
	return nil
}

func (s *Service) registerAnalysis(mux *http.ServeMux) {
	mux.HandleFunc("GET "+prefix+"/mediainfo/refresh", endpoint(func(r *http.Request) (any, error) {
		return s.mediaInfoStatus(r.Context()), nil
	}))
	if s.analysis == nil {
		return
	}
	mux.HandleFunc("POST "+prefix+"/mediainfo", endpoint(s.inspectMedia))
	mux.HandleFunc("POST "+prefix+"/mediainfo/plot", endpoint(s.inspectMedia))
	mux.HandleFunc("POST "+prefix+"/refresh/mediainfo", s.startAnalysis)
}

func (s *Service) analysisInventory() string {
	if s.files == "" || !s.tables["roots"] {
		return ""
	}
	var parts []string
	generation := s.column("roots", "generation")
	if generation && s.tables["inventory_files"] {
		incomplete := "0"
		if s.column("inventory_files", "incomplete") {
			incomplete = "f.incomplete"
		}
		parts = append(parts, "SELECT f.root,f.path,r.identity AS root_id,f.identity,f.modified_at,f.size,"+
			""+incomplete+" AS incomplete,f.stale FROM inventory_files f JOIN roots r ON f.root=r.id AND f.generation=r.generation")
	}
	if s.tables["files"] {
		filter, stale := "", "0"
		if generation {
			filter = " WHERE r.generation IS NULL"
		}
		if s.column("files", "stale") {
			stale = "f.stale"
		}
		parts = append(parts, "SELECT f.root,f.path,r.identity AS root_id,f.identity,f.modified_at,f.size,0 AS incomplete,"+
			stale+" AS stale FROM files f JOIN roots r ON f.root=r.id"+filter)
	}
	return strings.Join(parts, " UNION ALL ")
}

func readIndexedAnalysis(row interface{ Scan(...any) error }) (indexedAnalysisFile, error) {
	var file indexedAnalysisFile
	err := row.Scan(&file.root, &file.relative, &file.rootID, &file.id, &file.modified,
		&file.size, &file.incomplete, &file.stale, &file.tagged)
	return file, err
}

const tagMatch = "m.root=f.root AND m.path=f.path AND m.root_identity=f.root_id AND m.identity=f.identity AND m.size=f.size AND m.modified_at=f.modified_at"

func (s *Service) analysisFilesSQL() string {
	inventory := s.analysisInventory()
	if inventory == "" {
		return ""
	}
	return "SELECT f.*,coalesce(m.tags<>'null',0) FROM (" + inventory + ") f LEFT JOIN media_info_tags m ON " + tagMatch
}

func (s *Service) indexedAnalysisFile(ctx context.Context, root, relative string) (indexedAnalysisFile, error) {
	files := s.analysisFilesSQL()
	if files == "" {
		return indexedAnalysisFile{}, sql.ErrNoRows
	}
	return readIndexedAnalysis(s.db.QueryRowContext(ctx, files+" WHERE f.root=? AND f.path=?", root, relative))
}

func (s *Service) analysisMapping(root string) MediaPath {
	if root == "movies" {
		return s.opts.MediaAnalysis.Movies
	}
	return s.opts.MediaAnalysis.TVShows
}

func makeProbe(mapping MediaPath, file indexedAnalysisFile) mediaanalysis.File {
	return mediaanalysis.File{LocalRoot: mapping.LocalPath, Marker: mapping.Marker, Path: file.relative,
		RootIdentity: file.rootID, Identity: file.id, Date: file.modified, Size: file.size}
}

func (s *Service) analysisTarget(ctx context.Context, target analysisTarget) (mediaanalysis.File, *indexedAnalysisFile, error) {
	switch target.Kind {
	case "file":
		if (target.Root != "movies" && target.Root != "tvshows") || !validFolder(target.Path) || target.Path == "" {
			return mediaanalysis.File{}, nil, bad("Select an indexed file or a file in a torrent.")
		}
		file, err := s.indexedAnalysisFile(ctx, target.Root, target.Path)
		if errors.Is(err, sql.ErrNoRows) {
			return mediaanalysis.File{}, nil, absent("This file is no longer in the library inventory.")
		}
		if err != nil {
			return mediaanalysis.File{}, nil, err
		}
		if file.incomplete || strings.HasSuffix(strings.ToLower(file.relative), ".!qb") {
			return mediaanalysis.File{}, nil, apiError{409, "Wait for this file to finish downloading before running MediaInfo."}
		}
		probe := makeProbe(s.analysisMapping(file.root), file)
		if file.stale {
			return probe, nil, nil
		}
		return probe, &file, nil
	case "torrent":
		if target.Index == nil || *target.Index < 0 || !analysisHash.MatchString(target.Hash) {
			return mediaanalysis.File{}, nil, bad("Select an indexed file or a file in a torrent.")
		}
		if s.opts.MediaAnalysis.TorrentMember == nil {
			return mediaanalysis.File{}, nil, apiError{503, "qBittorrent is unavailable."}
		}
		member, err := s.opts.MediaAnalysis.TorrentMember(ctx, strings.ToLower(target.Hash), *target.Index)
		switch {
		case errors.Is(err, qbittorrent.ErrMemberMissing):
			return mediaanalysis.File{}, nil, absent("This file is no longer in the selected torrent.")
		case errors.Is(err, qbittorrent.ErrMemberLocation):
			return mediaanalysis.File{}, nil, apiError{409, "qBittorrent could not verify the current location of this file."}
		case err != nil:
			return mediaanalysis.File{}, nil, apiError{502, "Could not load this file from qBittorrent."}
		}
		if member.Progress < 1 || strings.HasSuffix(strings.ToLower(member.Path), ".!qb") {
			return mediaanalysis.File{}, nil, apiError{409, "Wait for this file to finish downloading before running MediaInfo."}
		}
		mapping, relative := s.torrentMapping(member.Path)
		if mapping.LocalPath == "" {
			return mediaanalysis.File{}, nil, absent("The torrent file location has no path mapping on the QWB server.")
		}
		probe := mediaanalysis.File{LocalRoot: mapping.LocalPath, Marker: mapping.Marker, Path: relative, Size: member.Size}
		for _, root := range roots {
			rootMapping := s.analysisMapping(root)
			relative, err := filepath.Rel(rootMapping.LocalPath, filepath.Join(mapping.LocalPath, relative))
			if err != nil || relative == "." || !validFolder(filepath.ToSlash(relative)) {
				continue
			}
			file, err := s.indexedAnalysisFile(ctx, root, filepath.ToSlash(relative))
			if err == nil && !file.stale && !file.incomplete && file.size == member.Size {
				indexedProbe := makeProbe(rootMapping, file)
				handle, err := indexedProbe.Open()
				if err == nil {
					_ = handle.Close()
					return indexedProbe, &file, nil
				}
			}
		}
		return probe, nil, nil
	default:
		return mediaanalysis.File{}, nil, bad("Select an indexed file or a file in a torrent.")
	}
}

func (s *Service) torrentMapping(fullPath string) (MediaPath, string) {
	var selected MediaPath
	var relative string
	mappings := append([]MediaPath{s.opts.MediaAnalysis.Movies, s.opts.MediaAnalysis.TVShows}, s.opts.MediaAnalysis.Mappings...)
	for _, mapping := range mappings {
		base := path.Clean(mapping.TorrentPath)
		if !path.IsAbs(base) || mapping.LocalPath == "" {
			continue
		}
		remainder, ok := strings.CutPrefix(fullPath, strings.TrimSuffix(base, "/")+"/")
		if ok && remainder != "" && validFolder(remainder) && len(base) >= len(selected.TorrentPath) {
			mapping.TorrentPath = base
			selected, relative = mapping, remainder
		}
	}
	return selected, relative
}

func analysisError(err error) error {
	var failure mediaanalysis.Error
	if errors.As(err, &failure) {
		return apiError{failure.Status, failure.Message}
	}
	return err
}

func (s *Service) inspectMedia(r *http.Request) (any, error) {
	var target analysisTarget
	if err := decodeBody(r, &target); err != nil {
		return nil, err
	}
	ctx := r.Context()
	release, err := s.analysis.engine.Acquire(ctx, false)
	if err != nil {
		return nil, analysisError(err)
	}
	defer release()
	probe, current, err := s.analysisTarget(ctx, target)
	if err != nil {
		return nil, err
	}
	handle, err := probe.Open()
	if err != nil {
		return nil, analysisError(err)
	}
	defer handle.Close()
	if strings.HasSuffix(r.URL.Path, "/plot") {
		plot, err := s.analysis.engine.Plot(ctx, handle, target.Format)
		return plot, analysisError(err)
	}

	saved := ""
	filePath, fingerprint := handle.Fingerprint()
	if target.PreferSaved {
		if current != nil {
			_ = s.db.QueryRowContext(ctx, `SELECT report FROM media_info_tags WHERE root=? AND path=?
				AND root_identity=? AND identity=? AND size=? AND modified_at=?`,
				current.root, current.relative, current.rootID, current.id, current.size, current.modified).Scan(&saved)
		} else if target.Kind == "torrent" {
			_ = s.db.QueryRowContext(ctx, "SELECT report FROM media_info_torrent_reports WHERE path=? AND fingerprint=?", filePath, fingerprint).Scan(&saved)
		}
		if saved != "" {
			return map[string]any{"name": probe.Name(), "text": saved}, analysisError(handle.Verify())
		}
	}
	report, err := mediaanalysis.Report(ctx, handle)
	if err != nil {
		return nil, analysisError(err)
	}
	result := map[string]any{"name": probe.Name(), "text": report}
	if current != nil {
		var tags *mediaanalysis.Tags
		if videoSuffix.MatchString(current.relative) {
			if parsed, err := mediaanalysis.ReadTags(ctx, handle); err == nil {
				tags = &parsed
			}
		}
		if err = handle.Verify(); err != nil {
			return nil, analysisError(err)
		}
		if s.saveAnalysis(ctx, *current, tags, &report) {
			result["saved"] = true
		}
	} else if target.Kind == "torrent" {
		_, err := s.db.ExecContext(ctx, `
			INSERT INTO media_info_torrent_reports(path,fingerprint,report) VALUES(?,?,?)
			ON CONFLICT(path) DO UPDATE SET fingerprint=excluded.fingerprint,report=excluded.report
		`, filePath, fingerprint, report)
		if err == nil {
			result["saved"] = true
		}
	}
	return result, nil
}

func (s *Service) saveAnalysis(ctx context.Context, file indexedAnalysisFile, tags *mediaanalysis.Tags, report *string) bool {
	inventory := s.analysisInventory()
	if inventory == "" {
		return false
	}
	encoded, err := json.Marshal(tags)
	if err != nil {
		return false
	}
	const same = `media_info_tags.root_identity=excluded.root_identity AND media_info_tags.identity=excluded.identity
		AND media_info_tags.size=excluded.size AND media_info_tags.modified_at=excluded.modified_at`
	result, err := s.db.ExecContext(ctx, `
		INSERT INTO media_info_tags(root,path,root_identity,identity,size,modified_at,tags,report)
		SELECT f.root,f.path,f.root_id,f.identity,f.size,f.modified_at,?,? FROM (`+inventory+`) f
		WHERE f.root=? AND f.path=? AND f.root_id=? AND f.identity=? AND f.size=? AND f.modified_at=? AND f.stale=0 AND f.incomplete=0
		ON CONFLICT(root,path) DO UPDATE SET root_identity=excluded.root_identity,identity=excluded.identity,
		size=excluded.size,modified_at=excluded.modified_at,
		tags=CASE WHEN ? OR NOT (`+same+`) THEN excluded.tags ELSE media_info_tags.tags END,
		report=CASE WHEN NOT (`+same+`) THEN excluded.report ELSE coalesce(excluded.report,media_info_tags.report) END
	`, string(encoded), report, file.root, file.relative, file.rootID, file.id, file.size, file.modified, tags != nil)
	if err != nil {
		slog.Error("Could not save MediaInfo", "error", err)
		return false
	}
	wrote, err := result.RowsAffected()
	return err == nil && wrote == 1
}

func (s *Service) startAnalysis(w http.ResponseWriter, r *http.Request) {
	var input map[string]json.RawMessage
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBulkLibraryBody+1))
	if err != nil || len(body) > maxBulkLibraryBody || (len(bytes.TrimSpace(body)) != 0 && (json.Unmarshal(body, &input) != nil || input == nil)) {
		writeAnalysisJSON(w, http.StatusBadRequest, map[string]string{"error": "Select movies, TV shows, or the whole library."})
		return
	}
	var root *string
	var scope *analysisSelection
	var filter analysisFileFilter
	rootInput, showInput := input["root"], input["showKey"]
	if targetsInput := input["targets"]; targetsInput != nil {
		var ok bool
		filter, ok = bulkAnalysisFilter(targetsInput)
		if !ok || rootInput != nil || showInput != nil || input["season"] != nil || input["episodeId"] != nil {
			writeAnalysisJSON(w, http.StatusBadRequest, map[string]string{"error": "Select indexed library files or folders."})
			return
		}
	} else if showInput != nil {
		var selected analysisSelection
		if rootInput != nil || json.Unmarshal(body, &selected) != nil || selected.ShowKey == "" ||
			len(selected.ShowKey) > 2048 || (selected.Season != nil && *selected.Season < 0) ||
			(selected.EpisodeID != nil && *selected.EpisodeID < 1) || (selected.Season != nil && selected.EpisodeID != nil) ||
			string(input["season"]) == "null" || string(input["episodeId"]) == "null" {
			writeAnalysisJSON(w, http.StatusBadRequest, map[string]string{"error": "Select a TV show, season, or episode."})
			return
		}
		r.SetPathValue("key", selected.ShowKey)
		data, key, group, err := s.loadTitle(r)
		if err != nil || group.kind != "show" {
			writeAnalysisJSON(w, http.StatusNotFound, map[string]string{"error": "Could not find this TV show."})
			return
		}
		detail := data.detail(key, group, today(), s.providers())
		files := detail.Files
		if selected.Season != nil || selected.EpisodeID != nil {
			files = nil
			found := false
			for _, episode := range detail.Episodes {
				if (selected.Season == nil || *selected.Season == episode.Season) &&
					(selected.EpisodeID == nil || *selected.EpisodeID == int64(episode.ID)) {
					found = true
					files = append(files, episode.Files...)
				}
			}
			if !found {
				writeAnalysisJSON(w, http.StatusNotFound, map[string]string{"error": "Could not find this season or episode."})
				return
			}
		}
		scoped := make(map[string]bool, len(files))
		for _, file := range files {
			scoped[file.Path] = true
		}
		filter = func(file indexedAnalysisFile) bool { return scoped[file.relative] }
		root, scope = new("tvshows"), &selected
	} else if input["season"] != nil || input["episodeId"] != nil {
		writeAnalysisJSON(w, http.StatusBadRequest, map[string]string{"error": "Select a TV show, season, or episode."})
		return
	} else if rootInput != nil {
		var value string
		if json.Unmarshal(rootInput, &value) != nil || (value != "movies" && value != "tvshows") {
			writeAnalysisJSON(w, http.StatusBadRequest, map[string]string{"error": "Select movies, TV shows, or the whole library."})
			return
		}
		root = &value
	}
	job := s.analysis
	job.mu.Lock()
	if job.state.Running || job.ctx.Err() != nil {
		job.mu.Unlock()
		writeAnalysisJSON(w, http.StatusConflict, map[string]string{"error": "Wait for the current MediaInfo refresh to finish."})
		return
	}
	job.state = mediaInfoRefresh{Running: true, Root: root, Scope: scope, StartedAt: new(nowISO()), RefreshedAt: job.state.RefreshedAt}
	job.wg.Add(1)
	job.mu.Unlock()
	go s.runAnalysis(root, filter)
	status, err := s.status(r.Context())
	if err != nil {
		writeAnalysisJSON(w, http.StatusInternalServerError, map[string]string{"error": "Could not load MediaInfo refresh status."})
		return
	}
	writeAnalysisJSON(w, http.StatusAccepted, status)
}

func nowISO() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func writeAnalysisJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func (s *Service) listAnalysisFiles(ctx context.Context, root *string, filter analysisFileFilter) ([]indexedAnalysisFile, error) {
	sqlText := s.analysisFilesSQL()
	if sqlText == "" {
		return nil, nil
	}
	sqlText += " WHERE f.size>0 AND f.stale=0 AND f.incomplete=0"
	var args []any
	if root != nil {
		sqlText += " AND f.root=?"
		args = append(args, *root)
	}
	rows, err := s.db.QueryContext(ctx, sqlText+" ORDER BY f.root,f.path", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []indexedAnalysisFile
	for rows.Next() {
		file, err := readIndexedAnalysis(rows)
		if err != nil {
			return nil, err
		}
		if (filter == nil || filter(file)) && videoSuffix.MatchString(file.relative) {
			result = append(result, file)
		}
	}
	return result, rows.Err()
}

func (s *Service) runAnalysis(root *string, filter analysisFileFilter) {
	job := s.analysis
	defer job.wg.Done()
	ctx := job.ctx
	files, err := s.listAnalysisFiles(ctx, root, filter)
	job.mu.Lock()
	job.state.Total = len(files)
	if err != nil {
		job.state.Error = new("Could not refresh the MediaInfo tags.")
	}
	job.mu.Unlock()
	for _, file := range files {
		if ctx.Err() != nil || err != nil {
			break
		}
		skipped := filter == nil && file.tagged
		if !skipped {
			skipped, err = s.analyzeFile(ctx, file)
		}
		job.mu.Lock()
		job.state.Processed++
		if skipped {
			job.state.Skipped++
		}
		var failed mediaanalysis.Error
		switch {
		case errors.As(err, &failed) && failed.Status == http.StatusServiceUnavailable:
			job.state.Failed++
			job.state.Error = &failed.Message
		case err != nil:
			job.state.Failed++
			err = nil
		}
		job.mu.Unlock()
	}
	job.mu.Lock()
	defer job.mu.Unlock()
	job.state.Running = false
	if ctx.Err() != nil {
		return
	}
	if job.state.Error == nil && job.state.Failed > 0 {
		job.state.Error = new(fmt.Sprintf("MediaInfo could not analyze %d of %d files.", job.state.Failed, job.state.Total))
	}
	if filter == nil && err == nil && (job.state.Failed == 0 || job.state.Failed < job.state.Total) {
		job.state.RefreshedAt = new(nowISO())
	}
	raw, err := json.Marshal(job.state)
	if err == nil {
		_, err = s.db.ExecContext(ctx, "INSERT OR REPLACE INTO media_info_refresh(id,state) VALUES(1,?)", string(raw))
	}
	if err != nil {
		job.state.Error = new("Could not save the MediaInfo refresh status.")
	}
}

func (s *Service) analyzeFile(ctx context.Context, file indexedAnalysisFile) (bool, error) {
	release, err := s.analysis.engine.Acquire(ctx, true)
	if err != nil {
		return false, err
	}
	defer release()
	probe := makeProbe(s.analysisMapping(file.root), file)
	handle, err := probe.Open()
	if err != nil {
		return false, err
	}
	defer handle.Close()
	tags, err := mediaanalysis.ReadTags(ctx, handle)
	if err != nil {
		return false, err
	}
	if err := handle.Verify(); err != nil {
		return false, err
	}
	return !s.saveAnalysis(ctx, file, &tags, nil), nil
}
