package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/jlm-n/qwb/internal/search"
	"golang.org/x/text/unicode/norm"
)

var roots = [...]string{"tvshows", "movies"}

type TorrentLink struct {
	Hash     string  `json:"hash"`
	Name     string  `json:"name"`
	Tracker  string  `json:"tracker,omitempty"`
	Index    int     `json:"index"`
	Progress float64 `json:"progress"`
	Priority int     `json:"priority"`
	Evidence string  `json:"evidence"`
}

type File struct {
	Root        string          `json:"root"`
	Path        string          `json:"path"`
	Size        int64           `json:"size"`
	ModifiedAt  string          `json:"modifiedAt"`
	Association string          `json:"association"`
	Torrents    []TorrentLink   `json:"torrents"`
	Stale       bool            `json:"stale"`
	Incomplete  bool            `json:"incompleteEvidence,omitempty"`
	MediaInfo   json.RawMessage `json:"mediaInfo,omitempty"`
}

type folder struct {
	Root        string         `json:"root"`
	Path        string         `json:"path"`
	Size        int64          `json:"size"`
	ModifiedAt  string         `json:"modifiedAt"`
	FileCount   int            `json:"fileCount"`
	Association string         `json:"association"`
	Counts      map[string]int `json:"counts"`
	Stale       bool           `json:"stale"`
}

type rootStatus struct {
	ID              string   `json:"id"`
	Stale           bool     `json:"stale"`
	LastScanAt      *string  `json:"lastScanAt"`
	Error           *string  `json:"error"`
	UnreadablePaths []string `json:"unreadablePaths,omitempty"`
}

type freshness struct {
	MetadataProgress *metadataProgress  `json:"metadataProgress,omitempty"`
	Progress         *inventoryProgress `json:"progress,omitempty"`
	Running          bool               `json:"running"`
	RefreshedAt      *string            `json:"lastRefreshedAt"`
	Stale            bool               `json:"stale"`
	Error            *string            `json:"error"`
}

type inventoryState struct {
	ScannedAt         *string
	FilesystemError   *string
	Roots             map[string]rootStatus
	TorrentRefreshed  *string
	TorrentError      *string
	TorrentInventory  string
	TorrentMaximumAge time.Duration
}

func (s *Service) column(table, column string) bool {
	var exists int
	return s.db.QueryRow("SELECT count(*) FROM pragma_table_info(?) WHERE name=?", table, column).Scan(&exists) == nil && exists > 0
}

func (s *Service) buildFileQuery() error {
	if !s.tables["roots"] {
		return nil
	}
	generations := s.column("roots", "generation")
	mediaInfo := s.tables["media_info_tags"]
	makeQuery := func(table, join, condition, stale, incomplete string) string {
		tags := "NULL"
		if mediaInfo {
			join += " LEFT JOIN media_info_tags m ON m.root=f.root AND m.path=f.path AND m.root_identity=r.identity" +
				" AND m.identity=f.identity AND m.size=f.size AND m.modified_at=f.modified_at"
			tags = "CASE WHEN " + stale + "=0 AND " + incomplete + "=0 THEN m.tags ELSE NULL END"
		}
		return "SELECT f.root,f.path,f.size,f.modified_at,f.association,f.torrents," + stale + " AS stale," + incomplete + " AS incomplete," +
			tags + " AS tags FROM roots r JOIN " + table + " f ON " + join + condition
	}
	queries := make([]string, 0, 2)
	if generations && s.tables["inventory_files"] {
		incomplete := "0"
		if s.column("inventory_files", "incomplete") {
			incomplete = "f.incomplete"
		}
		queries = append(queries, makeQuery("inventory_files", "f.root=r.id AND f.generation=r.generation", "", "f.stale", incomplete))
	}
	if s.tables["files"] {
		stale, condition := "0", ""
		if s.column("files", "stale") {
			stale = "f.stale"
		}
		if generations {
			condition = " WHERE r.generation IS NULL"
		}
		queries = append(queries, makeQuery("files", "f.root=r.id", condition, stale, "0"))
	}
	s.files = strings.Join(queries, " UNION ALL ")
	return nil
}

func (s *Service) readState(ctx context.Context, db reader) (inventoryState, error) {
	state := inventoryState{
		Roots: make(map[string]rootStatus), TorrentInventory: "unavailable",
		TorrentMaximumAge: s.opts.InventoryRefresh.Intervals.MaximumAge("torrents"),
	}
	if s.tables["roots"] {
		rows, err := db.QueryContext(ctx, "SELECT id, last_scan_at FROM roots")
		if err != nil {
			return state, err
		}
		for rows.Next() {
			var root rootStatus
			if err := rows.Scan(&root.ID, &root.LastScanAt); err != nil {
				_ = rows.Close()
				return state, err
			}
			state.Roots[root.ID] = root
			if root.LastScanAt != nil && (state.ScannedAt == nil || *root.LastScanAt > *state.ScannedAt) {
				state.ScannedAt = root.LastScanAt
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return state, err
		}
		_ = rows.Close()
	}
	if !s.tables["library_inventory_refresh"] {
		return state, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT source,state FROM library_inventory_refresh WHERE source IN ('filesystem','torrents')")
	if err != nil {
		return state, err
	}
	defer rows.Close()
	for rows.Next() {
		var source, body string
		if err := rows.Scan(&source, &body); err != nil {
			return state, err
		}
		switch source {
		case "filesystem":
			var saved struct {
				Roots       []rootStatus `json:"roots"`
				RefreshedAt *string      `json:"lastRefreshedAt"`
				Error       *string      `json:"error"`
			}
			if err := json.Unmarshal([]byte(body), &saved); err != nil {
				return state, err
			}
			state.ScannedAt, state.FilesystemError = saved.RefreshedAt, saved.Error
			for _, root := range saved.Roots {
				state.Roots[root.ID] = root
			}
		case "torrents":
			var saved struct {
				RefreshedAt *string `json:"lastRefreshedAt"`
				Error       *string `json:"error"`
				Inventory   *struct {
					Complete bool `json:"complete"`
				} `json:"inventory"`
			}
			if err := json.Unmarshal([]byte(body), &saved); err != nil {
				return state, err
			}
			state.TorrentRefreshed, state.TorrentError = saved.RefreshedAt, saved.Error
			if saved.Inventory != nil {
				state.TorrentInventory = "incomplete"
				if saved.Inventory.Complete {
					state.TorrentInventory = "ready"
				}
			}
		}
	}
	return state, rows.Err()
}

func (s *Service) readFiles(ctx context.Context, db reader, state inventoryState, root, folder string, catalogue ...bool) ([]File, error) {
	files := make([]File, 0)
	if s.files == "" {
		return files, nil
	}
	conditions, args := "", []any{}
	if root != "all" {
		conditions, args = " WHERE root = ?", append(args, root)
	}
	if folder != "" {
		conditions += " AND path >= ? AND path < ?"
		args = append(args, folder+"/", folder+"0")
	}
	// Scope both active and legacy branches in the same statement.
	rows, err := db.QueryContext(ctx, "SELECT * FROM ("+s.files+")"+conditions+" ORDER BY root,path", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var file File
		var links string
		var info sql.NullString
		if err := rows.Scan(&file.Root, &file.Path, &file.Size, &file.ModifiedAt, &file.Association, &links, &file.Stale, &file.Incomplete, &info); err != nil {
			return nil, err
		}
		if len(catalogue) == 0 || !catalogue[0] {
			file.Stale = file.Stale || state.Roots[file.Root].Stale
		}
		if !slices.Contains([]string{"linked", "unassociated", "unknown"}, file.Association) {
			file.Association = "unknown"
		}
		if err := json.Unmarshal([]byte(links), &file.Torrents); err != nil {
			return nil, err
		}
		if file.Torrents == nil {
			file.Torrents = []TorrentLink{}
		}
		if info.Valid && !file.Stale && json.Valid([]byte(info.String)) {
			file.MediaInfo = json.RawMessage(info.String)
		}
		files = append(files, file)
	}
	return files, rows.Err()
}

func (s *Service) inventory(ctx context.Context, root, folder string) (inventoryState, []File, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return inventoryState{}, nil, err
	}
	defer tx.Rollback()
	state, err := s.readState(ctx, tx)
	if err != nil {
		return inventoryState{}, nil, err
	}
	files, err := s.readFiles(ctx, tx, state, root, folder)
	if err != nil {
		return inventoryState{}, nil, err
	}
	return state, files, tx.Commit()
}

func refreshWarningAge(interval time.Duration) time.Duration {
	return 2 * max(interval, 0)
}

func refreshExpired(now, refreshedAt time.Time, maximumAge time.Duration) bool {
	return maximumAge > 0 && now.After(refreshedAt.Add(maximumAge))
}

func refresh(last, failure *string, maximumAge time.Duration) freshness {
	if last == nil {
		return freshness{RefreshedAt: last, Error: failure, Stale: true}
	}
	at, err := time.Parse(time.RFC3339Nano, *last)
	return freshness{RefreshedAt: last, Error: failure, Stale: failure != nil && *failure != "" || err != nil || refreshExpired(time.Now(), at, maximumAge)}
}

func (s *Service) rootFreshness(root rootStatus) freshness {
	result := refresh(root.LastScanAt, root.Error, s.opts.InventoryRefresh.Intervals.MaximumAge(root.ID))
	result.Stale = result.Stale || root.Stale || len(root.UnreadablePaths) > 0
	return result
}

func (s *Service) status(ctx context.Context) (any, error) {
	state, err := s.readState(ctx, s.db)
	if err != nil {
		return nil, err
	}
	refreshes := make(map[string]freshness, 8)
	list := make([]rootStatus, 0, len(roots))
	for _, root := range roots {
		entry, known := state.Roots[root]
		if !known {
			entry = rootStatus{ID: root, Stale: true}
		}
		list = append(list, entry)
		refreshes[root] = s.rootFreshness(entry)
	}
	filesystem := refresh(state.ScannedAt, state.FilesystemError, 0)
	filesystem.Stale = filesystem.Stale || refreshes["movies"].Stale || refreshes["tvshows"].Stale
	refreshes["filesystem"] = filesystem
	refreshes["torrents"] = refresh(state.TorrentRefreshed, state.TorrentError, state.TorrentMaximumAge)
	for key, freshness := range s.metadataStatus(ctx) {
		refreshes[key] = freshness
	}
	info := s.mediaInfoStatus(ctx)
	infoFreshness := refresh(info.RefreshedAt, info.Error, 0)
	infoFreshness.Running = info.Running
	refreshes["mediainfo"] = infoFreshness
	progress := s.inventoryProgress()
	if progress != nil && progress.Source == "relocation" {
		progress = nil
	}
	if progress != nil {
		switch progress.Source {
		case "combined":
			for _, name := range []string{"filesystem", "movies", "tvshows", "torrents"} {
				state := refreshes[name]
				state.Running = true
				if name == "torrents" {
					state.Progress = progress
				}
				refreshes[name] = state
			}
		case "filesystem", "movies", "tvshows", "torrents":
			state := refreshes[progress.Source]
			state.Running = true
			if progress.Source == "torrents" {
				state.Progress = progress
			}
			refreshes[progress.Source] = state
		}
	}
	return map[string]any{
		"scanning": progress != nil, "progress": progress, "lastScanAt": state.ScannedAt, "roots": list,
		"torrentInventory": state.TorrentInventory, "refreshes": refreshes, "mediainfo": info,
		"providers": s.providers(), "trackerSearchAvailable": s.opts.TrackerSearch, "crossSeedAvailable": s.opts.CrossSeed,
	}, nil
}

type mediaInfoRefresh struct {
	Running     bool               `json:"running"`
	Root        *string            `json:"root"`
	Processed   int                `json:"processed"`
	Total       int                `json:"total"`
	Failed      int                `json:"failed"`
	Skipped     int                `json:"skipped"`
	StartedAt   *string            `json:"startedAt"`
	RefreshedAt *string            `json:"lastRefreshedAt"`
	Error       *string            `json:"error"`
	Scope       *analysisSelection `json:"scope,omitempty"`
}

func (s *Service) mediaInfoStatus(ctx context.Context) mediaInfoRefresh {
	if s.analysis != nil {
		s.analysis.mu.Lock()
		defer s.analysis.mu.Unlock()
		return s.analysis.state
	}
	var result mediaInfoRefresh
	if !s.tables["media_info_refresh"] {
		return result
	}
	var body string
	if s.db.QueryRowContext(ctx, "SELECT state FROM media_info_refresh WHERE id=1").Scan(&body) == nil {
		_ = json.Unmarshal([]byte(body), &result)
		result.Running = false
	}
	return result
}

func (s *Service) UnassociatedTotals(ctx context.Context) (map[string]any, error) {
	state, err := s.readState(ctx, s.db)
	if err != nil || state.TorrentRefreshed == nil || state.ScannedAt == nil || state.TorrentInventory != "ready" || s.files == "" {
		return nil, err
	}
	var bytes, count int64
	err = s.db.QueryRowContext(ctx, "SELECT coalesce(sum(size),0),count(*) FROM ("+s.files+") WHERE association='unassociated' AND stale=0").Scan(&bytes, &count)
	if err != nil {
		return nil, err
	}
	date, _ := time.Parse(time.RFC3339Nano, *state.TorrentRefreshed)
	stale := refresh(state.TorrentRefreshed, state.TorrentError, state.TorrentMaximumAge).Stale
	for _, root := range roots {
		value := state.Roots[root]
		stale = stale || s.rootFreshness(value).Stale
		if value.LastScanAt != nil {
			saved, err := time.Parse(time.RFC3339Nano, *value.LastScanAt)
			if err == nil && saved.Before(date) {
				date = saved
			}
		}
	}
	var asOf *int64
	if !date.IsZero() {
		value := date.UnixMilli()
		asOf = &value
	}
	return map[string]any{"bytes": bytes, "fileCount": count, "asOf": asOf, "stale": stale}, nil
}

var inventoryPatternSlots = make(chan struct{}, 2)

func matcher(query string) (func(context.Context, ...string) (bool, error), error) {
	pattern, err := search.CompilePattern(query)
	if err != nil {
		return nil, bad(err.Error())
	}
	if pattern == nil {
		needle := strings.ToLower(norm.NFC.String(strings.TrimSpace(query)))
		return func(_ context.Context, fields ...string) (bool, error) {
			return strings.Contains(strings.ToLower(norm.NFC.String(strings.Join(fields, "\n"))), needle), nil
		}, nil
	}
	return func(ctx context.Context, fields ...string) (bool, error) {
		for _, field := range fields {
			ok, err := pattern.Match(ctx, field)
			if errors.Is(err, search.ErrPatternTimeout) || errors.Is(err, context.DeadlineExceeded) {
				return false, apiError{http.StatusUnprocessableEntity, "This regular expression took too long to evaluate."}
			}
			if err != nil || ok {
				return ok, err
			}
		}
		return false, nil
	}, nil
}

func (q inventoryQuery) matchContext(ctx context.Context) (context.Context, func(), error) {
	if !q.pattern {
		return ctx, func() {}, nil
	}
	select {
	case inventoryPatternSlots <- struct{}{}:
		deadline, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
		return deadline, func() { cancel(); <-inventoryPatternSlots }, nil
	default:
		return ctx, nil, apiError{http.StatusTooManyRequests, "Search is busy. Try again."}
	}
}

type pageQuery struct {
	offset int
	limit  int
}

func pagination(query url.Values, allowAll bool) (pageQuery, error) {
	offset, err := strconv.Atoi(defaultQuery(query, "offset", "0"))
	if err != nil || offset < 0 || uint64(offset) > 9007199254740991 {
		return pageQuery{}, bad("Invalid inventory page.")
	}
	limitString := defaultQuery(query, "limit", "50")
	if allowAll && limitString == "all" && offset == 0 {
		return pageQuery{limit: -1}, nil
	}
	limit, err := strconv.Atoi(limitString)
	if err != nil || limit < 1 || limit > 200 {
		return pageQuery{}, bad("Invalid inventory page.")
	}
	return pageQuery{offset: offset, limit: limit}, nil
}

func pageSlice[T any](items []T, query pageQuery) []T {
	start := min(query.offset, len(items))
	end := len(items)
	if query.limit >= 0 {
		end = start + min(query.limit, end-start)
	}
	return items[start:end]
}

func defaultQuery(query url.Values, field, fallback string) string {
	if values := query[field]; len(values) > 0 {
		return values[0]
	}
	return fallback
}

type inventoryQuery struct {
	pageQuery
	root, association, fileType, sortBy string
	descending, pattern                 bool
	matches                             func(context.Context, ...string) (bool, error)
}

func loadInventoryQuery(query url.Values, byFolder bool) (inventoryQuery, error) {
	paging, err := pagination(query, byFolder)
	if err != nil {
		return inventoryQuery{}, err
	}
	association, root := defaultQuery(query, "association", "all"), defaultQuery(query, "root", "all")
	kind, sortBy := defaultQuery(query, "type", "all"), defaultQuery(query, "sort", "path")
	direction := defaultQuery(query, "direction", "asc")
	needle := query.Get("q")
	if (!slices.Contains([]string{"all", "linked", "unknown", "unassociated"}, association) && !(byFolder && association == "mixed")) ||
		(root != "all" && !slices.Contains(roots[:], root)) ||
		!slices.Contains([]string{"all", "video", "subtitle", "other"}, kind) ||
		!slices.Contains([]string{"path", "size", "modified", "association"}, sortBy) ||
		(direction != "asc" && direction != "desc") || len(utf16.Encode([]rune(needle))) > 200 {
		return inventoryQuery{}, bad("Invalid inventory filter or page.")
	}
	matches, err := matcher(needle)
	if err != nil {
		return inventoryQuery{}, err
	}
	return inventoryQuery{paging, root, association, kind, sortBy, direction == "desc", strings.HasPrefix(needle, "/"), matches}, nil
}

func videoFile(name string) bool {
	return slices.Contains([]string{".mkv", ".mp4", ".m4v", ".avi", ".mov", ".wmv", ".webm", ".mpg", ".mpeg", ".ts", ".m2ts", ".mts", ".vob", ".ogm", ".flv", ".iso"}, path.Ext(strings.TrimSuffix(strings.ToLower(name), ".!qb")))
}

func fileType(name string) string {
	if videoFile(name) {
		return "video"
	}
	ext := path.Ext(strings.TrimSuffix(strings.ToLower(name), ".!qb"))
	if slices.Contains([]string{".srt", ".vtt", ".ass", ".ssa", ".sub", ".idx", ".sup", ".smi", ".ttml"}, ext) {
		return "subtitle"
	}
	return "other"
}

func (q inventoryQuery) matchesFile(ctx context.Context, file File, top *string) (bool, error) {
	if q.fileType != "all" && q.fileType != fileType(file.Path) {
		return false, nil
	}
	fields := []string{"/" + file.Root + "/" + file.Path}
	if q.pattern {
		fields = append(fields, path.Base(file.Path))
		if top != nil {
			if *top == "" {
				fields = append(fields, file.Root, "/"+file.Root)
			} else {
				fields = append(fields, *top, "/"+file.Root+"/"+*top)
			}
		}
	}
	for _, torrent := range file.Torrents {
		fields = append(fields, torrent.Hash, torrent.Name)
	}
	return q.matches(ctx, fields...)
}

func (q inventoryQuery) compare(a, b folder) int {
	order := 0
	switch q.sortBy {
	case "path":
		order = cmp.Compare(strings.ToLower(a.Path), strings.ToLower(b.Path))
	case "size":
		order = cmp.Compare(a.Size, b.Size)
	case "modified":
		order = cmp.Compare(a.ModifiedAt, b.ModifiedAt)
	case "association":
		order = cmp.Or(cmp.Compare(a.Association, b.Association), cmp.Compare(a.Counts["linked"], b.Counts["linked"]))
	}
	if q.descending {
		order = -order
	}
	return cmp.Or(order, cmp.Compare(a.Root, b.Root), cmp.Compare(a.Path, b.Path))
}

func fileSortValue(file File) folder {
	var counts map[string]int
	if file.Association == "linked" {
		counts = map[string]int{"linked": len(file.Torrents)}
	}
	return folder{Root: file.Root, Path: file.Path, Size: file.Size, ModifiedAt: file.ModifiedAt, Association: file.Association, Counts: counts}
}

func (s *Service) filePage(r *http.Request) (any, error) {
	q, err := loadInventoryQuery(r.URL.Query(), false)
	if err != nil {
		return nil, err
	}
	_, files, err := s.inventory(r.Context(), q.root, "")
	if err != nil {
		return nil, err
	}
	ctx, release, err := q.matchContext(r.Context())
	if err != nil {
		return nil, err
	}
	defer release()
	filtered := files[:0]
	for _, file := range files {
		if q.association != "all" && file.Association != q.association {
			continue
		}
		ok, err := q.matchesFile(ctx, file, nil)
		if err != nil {
			return nil, err
		}
		if ok {
			filtered = append(filtered, file)
		}
	}
	slices.SortFunc(filtered, func(a, b File) int { return q.compare(fileSortValue(a), fileSortValue(b)) })
	return map[string]any{"files": pageSlice(filtered, q.pageQuery), "total": len(filtered)}, nil
}

func addFile(folders map[[2]string]*folder, name string, file File) *folder {
	key := [2]string{file.Root, name}
	current := folders[key]
	if current == nil {
		current = &folder{Root: file.Root, Path: name, Counts: map[string]int{"linked": 0, "unassociated": 0, "unknown": 0}}
		folders[key] = current
	}
	current.ModifiedAt = max(current.ModifiedAt, file.ModifiedAt)
	current.FileCount++
	current.Size += file.Size
	current.Stale = current.Stale || file.Stale
	current.Counts[file.Association]++
	current.Association = "mixed"
	if current.Counts[file.Association] == current.FileCount {
		current.Association = file.Association
	}
	return current
}

func (s *Service) folderPage(r *http.Request) (any, error) {
	q, err := loadInventoryQuery(r.URL.Query(), true)
	if err != nil {
		return nil, err
	}
	_, files, err := s.inventory(r.Context(), q.root, "")
	if err != nil {
		return nil, err
	}
	ctx, release, err := q.matchContext(r.Context())
	if err != nil {
		return nil, err
	}
	defer release()
	folders := make(map[[2]string]*folder)
	matched := make(map[*folder]bool)
	for _, file := range files {
		top, _, nested := strings.Cut(file.Path, "/")
		if !nested {
			top = ""
		}
		current := addFile(folders, top, file)
		if matched[current] {
			continue
		}
		ok, err := q.matchesFile(ctx, file, &top)
		if err != nil {
			return nil, err
		}
		if ok {
			matched[current] = true
		}
	}
	results := make([]folder, 0, len(matched))
	for value := range matched {
		if q.association == "all" || value.Association == q.association {
			results = append(results, *value)
		}
	}
	slices.SortFunc(results, q.compare)
	return map[string]any{"folders": pageSlice(results, q.pageQuery), "total": len(results)}, nil
}

func validFolder(folder string) bool {
	if len(folder) > 4096 || strings.ContainsAny(folder, "\\\x00") {
		return false
	}
	if folder == "" {
		return true
	}
	return !slices.ContainsFunc(strings.Split(folder, "/"), func(part string) bool {
		return part == "" || part == "." || part == ".."
	})
}

func (s *Service) folderChildren(r *http.Request) (any, error) {
	q := r.URL.Query()
	root, folderPath := q.Get("root"), q.Get("path")
	if !slices.Contains(roots[:], root) || !q.Has("path") || !validFolder(folderPath) {
		return nil, bad("Select an indexed library folder.")
	}
	paging, err := pagination(q, false)
	if err != nil {
		return nil, err
	}
	_, files, err := s.inventory(r.Context(), root, folderPath)
	if err != nil {
		return nil, err
	}
	type child struct {
		Kind   string  `json:"kind"`
		Folder *folder `json:"folder,omitempty"`
		File   *File   `json:"file,omitempty"`
	}
	children := make([]child, 0)
	folders := make(map[[2]string]*folder)
	relativePrefix := ""
	if folderPath != "" {
		relativePrefix = folderPath + "/"
	}
	for _, file := range files {
		remainder := strings.TrimPrefix(file.Path, relativePrefix)
		next, _, nested := strings.Cut(remainder, "/")
		if !nested {
			children = append(children, child{Kind: "file", File: &file})
		} else if folderPath != "" {
			addFile(folders, relativePrefix+next, file)
		}
	}
	for _, folder := range folders {
		children = append(children, child{Kind: "folder", Folder: folder})
	}
	childPath := func(entry child) string {
		if entry.Folder != nil {
			return entry.Folder.Path
		}
		return entry.File.Path
	}
	slices.SortFunc(children, func(a, b child) int {
		first, second := childPath(a), childPath(b)
		return cmp.Or(cmp.Compare(b.Kind, a.Kind), cmp.Compare(strings.ToLower(first), strings.ToLower(second)), cmp.Compare(first, second))
	})
	return map[string]any{"entries": pageSlice(children, paging), "total": len(children)}, nil
}
