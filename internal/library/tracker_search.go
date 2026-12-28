package library

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

const (
	trackerSearchPath    = prefix + "/media/tracker-search"
	trackerOptionsPath   = prefix + "/media/tracker-search-options"
	trackerMediaInfoPath = prefix + "/media/tracker-release-mediainfo"
	trackerResultTTL     = 30 * time.Minute
	maxTrackerResults    = 2_500
	maxTrackerCursors    = 750
	maxTrackerPages      = 20
)

var (
	trackerResultID     = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	trackerHash         = regexp.MustCompile(`^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$`)
	trackerTechnicalTag = regexp.MustCompile(`(?i)(?:^|[ ._()-])(?:[0-9]{3,4}[pi]|[48]k|uhd|web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|hdtv|remux|[hx][ ._-]?26[45]|avc|hevc|av0?1|hdr(?:10p?)?|dovi|dv|dts(?:[ ._-]?hd)?|aac|flac)(?:$|[ ._()-])`)
	trackerNameSpace    = regexp.MustCompile(`[.()\[\]_\s-]+`)
)

type TrackerSource interface {
	Snapshot(context.Context) (qbittorrent.Snapshot, error)
	Torrent(context.Context, string) (qbittorrent.Fields, bool, error)
}

// TrackerSearch serves the native tracker search endpoints behind QWB authentication.
type TrackerSearch struct {
	library    *Service
	engine     *trackers.Service
	owner      func(*http.Request) string
	torrents   TrackerSource
	now        func() time.Time
	jobs       trackerJobStore
	recoveryMu sync.Mutex
	recovery   *trackerAddRecovery

	mu      sync.Mutex
	results map[string]trackerSelection
	cursors map[string]*trackerCursor
}

func (s *Service) NewTrackerSearch(options trackers.Options, owner func(*http.Request) string, torrents TrackerSource) (*TrackerSearch, error) {
	if owner == nil {
		return nil, errors.New("tracker search requires an authenticated user identity")
	}
	if options.Database == nil && (s.opts.Writable || s.tables["unit3d_media_matches"]) {
		options.Database = s.db
	}
	engine, err := trackers.New(options)
	if err != nil {
		return nil, err
	}
	jobs, err := newTrackerJobStore(s.db, s.opts.Writable, s.tables["torrent_add_requests"])
	if err != nil {
		return nil, err
	}
	s.trackerEngine.Store(engine)
	return &TrackerSearch{
		library: s, engine: engine, owner: owner, torrents: torrents, now: time.Now,
		jobs: jobs, results: make(map[string]trackerSelection), cursors: make(map[string]*trackerCursor),
	}, nil
}

func (search *TrackerSearch) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+trackerSearchPath, search.handleSearch)
	mux.HandleFunc("POST "+trackerOptionsPath, endpoint(search.options))
	mux.HandleFunc("POST "+trackerMediaInfoPath, endpoint(search.releaseMediaInfo))
	return mux
}

type trackerInput struct {
	Target   TrackerTargetRef `json:"target"`
	Query    string           `json:"query"`
	Trackers *[]string        `json:"trackers"`
	Criteria json.RawMessage  `json:"criteria"`
	More     string           `json:"continuationId"`
}

type trackerPageRef struct {
	Tracker string `json:"tracker"`
	ID      string `json:"id"`
}

type trackerSearchResponse struct {
	TraceID         string                     `json:"traceId,omitempty"`
	TargetLabel     string                     `json:"targetLabel"`
	Trackers        []string                   `json:"trackers,omitempty"`
	Criteria        *trackers.Criteria         `json:"criteria,omitempty"`
	TrackerCriteria []trackers.TrackerCriteria `json:"trackerCriteria,omitempty"`
	SourceTorrent   *trackerSourceTorrent      `json:"sourceTorrent,omitempty"`
	Releases        []trackers.Candidate       `json:"releases"`
	Errors          []trackers.TrackerError    `json:"errors"`
	More            []trackerPageRef           `json:"more"`
}

type trackerSourceTorrent struct {
	Name string `json:"name"`
	Size *int64 `json:"size"`
}

// TrackerSelection is the server-side release and resolved destination context for acquisition.
type TrackerSelection struct {
	Release        trackers.Candidate
	Source         TrackerTargetRef
	Target         TrackerTarget
	SourceSavePath string
}

type trackerSession struct {
	owner, label, traceID string
	target                TrackerSelection
	expires               time.Time
	seen                  map[string]bool
	torrentHashes         map[string]struct{}
}

type trackerSelection struct {
	session *trackerSession
	release trackers.Candidate
}

type trackerCursor struct {
	session  *trackerSession
	load     trackers.Continuation
	page     int
	response *trackerSearchResponse
	pending  *trackerCursorCall
}

type trackerCursorCall struct {
	done     chan struct{}
	response trackerSearchResponse
	err      error
}

func (search *TrackerSearch) principal(r *http.Request) (string, error) {
	owner := search.owner(r)
	if owner == "" {
		return "", apiError{http.StatusUnauthorized, "Sign in to search trackers."}
	}
	return owner, nil
}

func (search *TrackerSearch) options(r *http.Request) (any, error) {
	if _, err := search.principal(r); err != nil {
		return nil, err
	}
	var input trackerInput
	if err := decodeBody(r, &input); err != nil {
		return nil, err
	}
	resolved, err := search.resolve(r.Context(), input.Target)
	if err != nil {
		return nil, err
	}
	request := resolved.request
	if input.Target.Kind == "file" || input.Target.Kind == "folder" {
		switch resolved.target.Target.Root {
		case "movies":
			request.Target.Kind = "movie"
		case "tvshows":
			request.Target.Kind = "show"
		}
	}
	return struct {
		trackers.SearchOptions
		SourceTorrent *trackerSourceTorrent `json:"sourceTorrent,omitempty"`
	}{SearchOptions: search.engine.SearchOptions(request), SourceTorrent: resolved.sourceTorrent}, nil
}

func (search *TrackerSearch) releaseMediaInfo(r *http.Request) (any, error) {
	owner, err := search.principal(r)
	if err != nil {
		return nil, err
	}
	var input struct {
		ResultID string `json:"resultId"`
	}
	if err := decodeBody(r, &input); err != nil {
		return nil, err
	}
	if !trackerResultID.MatchString(input.ResultID) {
		return nil, bad("Select a valid tracker release.")
	}
	selection, err := search.Selection(owner, input.ResultID)
	if err != nil {
		return nil, err
	}
	result, err := search.engine.ReleaseMediaInfo(r.Context(), selection.Release)
	if err == nil {
		return result, nil
	}
	tracker := selection.Release.Tracker
	var upstream interface{ HTTPStatus() int }
	if errors.As(err, &upstream) {
		switch upstream.HTTPStatus() {
		case http.StatusUnauthorized, http.StatusForbidden:
			return nil, apiError{http.StatusBadGateway, tracker + " refused MediaInfo access. Check the configured API key."}
		case http.StatusTooManyRequests:
			return nil, apiError{http.StatusTooManyRequests, err.Error()}
		}
	}
	return nil, apiError{http.StatusBadGateway, "Could not load MediaInfo from " + tracker + "."}
}

func (search *TrackerSearch) readSearch(r *http.Request) (string, trackerInput, error) {
	owner, err := search.principal(r)
	if err != nil {
		return "", trackerInput{}, err
	}
	var input trackerInput
	err = decodeBody(r, &input)
	return owner, input, err
}

func (search *TrackerSearch) search(r *http.Request) (any, error) {
	owner, input, err := search.readSearch(r)
	if err != nil {
		return nil, err
	}
	return search.searchInput(r.Context(), owner, input)
}

func (search *TrackerSearch) searchInput(ctx context.Context, owner string, input trackerInput) (trackerSearchResponse, error) {
	if input.More != "" {
		if !trackerResultID.MatchString(input.More) {
			return trackerSearchResponse{}, bad("Select a valid tracker continuation.")
		}
		return search.more(ctx, owner, input.More)
	}
	resolved, err := search.prepareSearch(ctx, input)
	if err != nil {
		return trackerSearchResponse{}, err
	}
	result, err := search.engine.Search(ctx, resolved.request)
	if err != nil {
		return trackerSearchResponse{}, bad("Enter valid tracker search criteria.")
	}
	session := search.newTrackerSession(ctx, owner, result.TraceID, resolved.target)
	response := search.storeSearchBatch(session, result)
	response.TraceID, response.TargetLabel = session.traceID, session.label
	response.Trackers, response.Criteria = result.AvailableTrackers, &result.Criteria
	response.SourceTorrent = resolved.sourceTorrent
	return response, nil
}

func (search *TrackerSearch) prepareSearch(ctx context.Context, input trackerInput) (resolvedTrackerSearch, error) {
	if len(search.engine.Names()) == 0 {
		return resolvedTrackerSearch{}, apiError{http.StatusServiceUnavailable, "Configure tracker credentials on the server to find torrents."}
	}
	if utf8.RuneCountInString(input.Query) > 200 {
		return resolvedTrackerSearch{}, bad("Enter a search query of up to 200 characters.")
	}
	criteria, err := parseTrackerCriteria(input.Criteria)
	if err != nil {
		return resolvedTrackerSearch{}, err
	}
	if criteria != nil && strings.TrimSpace(input.Query) == "" && criteria.TMDBID == 0 && criteria.TVDBID == 0 && criteria.IMDBID == "" {
		return resolvedTrackerSearch{}, bad("Enter a search query or a metadata ID.")
	}
	selected := []string(nil)
	if input.Trackers != nil {
		selected = *input.Trackers
		if len(selected) == 0 {
			return resolvedTrackerSearch{}, bad("Select one or more trackers to search.")
		}
		for i, name := range selected {
			selected[i] = strings.TrimSpace(name)
			if selected[i] == "" {
				return resolvedTrackerSearch{}, bad("Select one or more trackers to search.")
			}
		}
	}
	resolved, err := search.resolve(ctx, input.Target)
	if err != nil {
		return resolvedTrackerSearch{}, err
	}
	resolved.request.Advanced = criteria
	resolved.request.Query = strings.TrimSpace(input.Query)
	resolved.request.Trackers = selected
	if resolved.request.Target.Kind == "torrent" && criteria == nil &&
		(resolved.request.Query == resolved.target.Target.Title || resolved.request.Query == resolved.request.Target.Title) {
		resolved.request.Query = ""
	}
	return resolved, nil
}

func (search *TrackerSearch) newTrackerSession(ctx context.Context, owner, traceID string, selection TrackerSelection) *trackerSession {
	return &trackerSession{
		owner: owner, label: trackerLabel(selection.Target), traceID: traceID,
		target: selection, expires: search.now().Add(trackerResultTTL), seen: make(map[string]bool),
		torrentHashes: search.trackerTorrentHashes(ctx),
	}
}

func (search *TrackerSearch) storeSearchBatch(session *trackerSession, result trackers.Result) trackerSearchResponse {
	search.mu.Lock()
	defer search.mu.Unlock()
	search.pruneLocked()
	response := trackerSearchResponse{
		TrackerCriteria: result.TrackerCriteria, Errors: result.Errors, Releases: search.storeReleasesLocked(session, result.Releases),
		More: make([]trackerPageRef, 0, len(result.Pages)),
	}
	for _, cursor := range result.Pages {
		response.More = append(response.More, search.storeCursorLocked(session, 2, cursor))
	}
	return response
}

func parseTrackerCriteria(raw json.RawMessage) (*trackers.Criteria, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var entries map[string]json.RawMessage
	if err := json.Unmarshal(raw, &entries); err != nil || entries == nil {
		return nil, bad("Enter valid tracker search criteria.")
	}
	criteria := &trackers.Criteria{}
	for name, value := range entries {
		switch name {
		case "mediaType":
			if err := json.Unmarshal(value, &criteria.MediaType); err != nil || (criteria.MediaType != "movie" && criteria.MediaType != "tv") {
				return nil, bad("Select a valid media type.")
			}
		case "tmdbId", "tvdbId":
			var id int64
			if err := json.Unmarshal(value, &id); err != nil || id <= 0 || id > 9_007_199_254_740_991 {
				return nil, bad("Enter a valid metadata ID.")
			}
			if name == "tmdbId" {
				criteria.TMDBID = id
			} else {
				criteria.TVDBID = id
			}
		case "season", "episode":
			var number *int
			if err := json.Unmarshal(value, &number); err != nil || number == nil || *number < 0 || *number > 9_999 {
				return nil, bad("Enter a valid season or episode number.")
			}
			if name == "season" {
				criteria.Season = number
			} else {
				criteria.Episode = number
			}
		case "imdbId":
			var text string
			if err := json.Unmarshal(value, &text); err != nil {
				text = string(value)
			}
			criteria.IMDBID = trackers.NormalizeIMDBID(text)
			if criteria.IMDBID == "" {
				return nil, bad("Enter a valid IMDb ID.")
			}
		default:
			return nil, bad("Unknown advanced search criterion.")
		}
	}
	if criteria.MediaType == "movie" && (criteria.TVDBID > 0 || criteria.Season != nil || criteria.Episode != nil) {
		return nil, bad("Select TV for a TVDB ID, season, or episode.")
	}
	return criteria, nil
}

type resolvedTrackerSearch struct {
	target        TrackerSelection
	request       trackers.Request
	sourceTorrent *trackerSourceTorrent
}

func prepareTrackerTarget(target TrackerTarget) trackers.Target {
	return trackers.Target{
		Kind: target.Kind, Title: target.Title, Aliases: target.Aliases, Year: target.Year, TMDBID: target.TMDBID,
		TVDBID: target.TVDBID, IMDBID: target.IMDBID, Season: target.Season, Episode: target.Episode, Seasons: target.Seasons,
		AbsoluteEpisodes: target.AbsoluteEpisodes,
	}
}

func (search *TrackerSearch) resolve(ctx context.Context, ref TrackerTargetRef) (resolvedTrackerSearch, error) {
	if ref.Kind == "torrent" || ref.Kind == "cross-seed" {
		return search.torrentTarget(ctx, ref)
	}
	target, err := search.library.ResolveTrackerTarget(ctx, ref)
	if err != nil {
		return resolvedTrackerSearch{}, err
	}
	return resolvedTrackerSearch{
		target: TrackerSelection{Source: ref, Target: target}, request: trackers.Request{Target: prepareTrackerTarget(target)},
	}, nil
}

func (search *TrackerSearch) torrentTarget(ctx context.Context, ref TrackerTargetRef) (resolvedTrackerSearch, error) {
	if !trackerHash.MatchString(ref.Hash) {
		return resolvedTrackerSearch{}, bad("Select a valid torrent to search.")
	}
	if search.torrents == nil {
		return resolvedTrackerSearch{}, apiError{http.StatusServiceUnavailable, "qBittorrent torrent data is unavailable."}
	}
	ref.Hash = strings.ToLower(ref.Hash)
	var (
		state  qbittorrent.Snapshot
		fields qbittorrent.Fields
		exists bool
		err    error
	)
	if ref.Kind == "cross-seed" {
		state, err = search.torrents.Snapshot(ctx)
		fields, exists = state.Torrents[ref.Hash]
	} else {
		fields, exists, err = search.torrents.Torrent(ctx, ref.Hash)
	}
	if err != nil {
		return resolvedTrackerSearch{}, apiError{http.StatusBadGateway, "Could not read the selected torrent from qBittorrent."}
	}
	if !exists {
		return resolvedTrackerSearch{}, absent("The selected torrent is no longer available.")
	}
	var source struct {
		Name      string  `json:"name"`
		SavePath  string  `json:"save_path"`
		Tracker   string  `json:"tracker"`
		Progress  float64 `json:"progress"`
		TotalSize *int64  `json:"total_size"`
		Size      *int64  `json:"size"`
	}
	data, _ := json.Marshal(fields)
	if err := json.Unmarshal(data, &source); err != nil || source.Name == "" {
		return resolvedTrackerSearch{}, apiError{http.StatusBadGateway, "The selected torrent is unavailable from qBittorrent."}
	}
	if ref.Kind == "cross-seed" && source.Progress < 1 {
		return resolvedTrackerSearch{}, bad("Select a completed torrent to find cross-seeds.")
	}
	target, err := search.library.ResolveTorrentTrackerMatch(ctx, ref.Hash)
	if err != nil {
		return resolvedTrackerSearch{}, err
	}
	target.Kind, target.Title = ref.Kind, source.Name
	selection := TrackerSelection{Source: ref, Target: target, SourceSavePath: source.SavePath}
	outbound := prepareTrackerTarget(target)
	if ref.Kind == "torrent" {
		outbound.Title = torrentSearchName(source.Name)
	}
	size := source.TotalSize
	if size == nil {
		size = source.Size
	}
	var sourceTorrent *trackerSourceTorrent
	if ref.Kind == "torrent" {
		sourceTorrent = &trackerSourceTorrent{Name: source.Name, Size: size}
	}
	request := trackers.Request{Target: outbound, SourceSize: size, ExcludedHashes: []string{ref.Hash}}
	if ref.Kind == "cross-seed" {
		for hash, fields := range state.Torrents {
			var name string
			_ = json.Unmarshal(fields["name"], &name)
			if hash != ref.Hash && strings.EqualFold(name, source.Name) {
				request.ExcludedHashes = append(request.ExcludedHashes, hash)
			}
		}
		if source.Tracker != "" {
			request.ExistingTrackerHosts = append(request.ExistingTrackerHosts, source.Tracker)
		}
		for tracker, hashes := range state.Trackers {
			if slices.ContainsFunc(hashes, func(hash string) bool { return slices.Contains(request.ExcludedHashes, hash) }) {
				request.ExistingTrackerHosts = append(request.ExistingTrackerHosts, tracker)
			}
		}
	}
	return resolvedTrackerSearch{target: selection, request: request, sourceTorrent: sourceTorrent}, nil
}

func torrentSearchName(name string) string {
	stem := strings.TrimSpace(name)
	if technical := trackerTechnicalTag.FindStringIndex(stem); technical != nil && technical[0] > 0 {
		stem = stem[:technical[0]]
	}
	return strings.TrimSpace(trackerNameSpace.ReplaceAllString(stem, " "))
}

func trackerLabel(target TrackerTarget) string {
	switch {
	case target.Kind == "episode" && target.Season != nil && target.Episode != nil:
		return fmt.Sprintf("%s S%02dE%02d", target.Title, *target.Season, *target.Episode)
	case target.Kind == "season" && target.Season != nil:
		if *target.Season == 0 {
			return target.Title + " Specials"
		}
		return fmt.Sprintf("%s S%02d", target.Title, *target.Season)
	case target.Kind == "show":
		return target.Title + " (all seasons)"
	case target.Year > 0 && target.Kind == "movie":
		return fmt.Sprintf("%s (%d)", target.Title, target.Year)
	default:
		return target.Title
	}
}

func opaqueTrackerID() string {
	var bytes [16]byte
	_, _ = rand.Read(bytes[:])
	bytes[6] = 0x40 | bytes[6]&0x0f
	bytes[8] = 0x80 | bytes[8]&0x3f
	text := hex.EncodeToString(bytes[:])
	return text[:8] + "-" + text[8:12] + "-" + text[12:16] + "-" + text[16:20] + "-" + text[20:]
}

func (search *TrackerSearch) pruneLocked() {
	now := search.now()
	for id, entry := range search.results {
		if !entry.session.expires.After(now) {
			delete(search.results, id)
		}
	}
	for id, entry := range search.cursors {
		if !entry.session.expires.After(now) {
			delete(search.cursors, id)
		}
	}
}

func (search *TrackerSearch) trackerTorrentHashes(ctx context.Context) map[string]struct{} {
	if search.torrents == nil {
		return nil
	}
	if cached, ok := search.torrents.(interface{ CachedTorrentHashes() map[string]struct{} }); ok {
		return cached.CachedTorrentHashes()
	}
	snapshot, err := search.torrents.Snapshot(ctx)
	if err != nil {
		return nil
	}
	return snapshot.TorrentHashes()
}

func (search *TrackerSearch) storeReleasesLocked(session *trackerSession, releases []trackers.Candidate) []trackers.Candidate {
	projected := make([]trackers.Candidate, 0, len(releases))
	for _, release := range releases {
		key := trackers.CandidateKey(release)
		if session.seen[key] {
			continue
		}
		session.seen[key] = true
		if len(search.results) >= maxTrackerResults {
			var earliest time.Time
			var oldest string
			for id, entry := range search.results {
				if oldest == "" || entry.session.expires.Before(earliest) {
					earliest, oldest = entry.session.expires, id
				}
			}
			delete(search.results, oldest)
		}
		release.ID = opaqueTrackerID()
		_, release.AlreadyInQbittorrent = session.torrentHashes[strings.ToLower(release.InfoHash)]
		search.results[release.ID] = trackerSelection{session: session, release: release}
		projected = append(projected, release)
	}
	return projected
}

func (search *TrackerSearch) storeCursorLocked(session *trackerSession, page int, cursor trackers.Continuation) trackerPageRef {
	if len(search.cursors) >= maxTrackerCursors {
		var earliest time.Time
		var oldest string
		for id, entry := range search.cursors {
			if oldest == "" || entry.session.expires.Before(earliest) {
				earliest, oldest = entry.session.expires, id
			}
		}
		delete(search.cursors, oldest)
	}
	id := opaqueTrackerID()
	search.cursors[id] = &trackerCursor{session: session, page: page, load: cursor}
	return trackerPageRef{Tracker: cursor.Tracker, ID: id}
}

func (search *TrackerSearch) more(ctx context.Context, owner, id string) (trackerSearchResponse, error) {
	search.mu.Lock()
	search.pruneLocked()
	entry := search.cursors[id]
	if entry == nil || entry.session.owner != owner {
		search.mu.Unlock()
		return trackerSearchResponse{}, expiredTrackerSearch()
	}
	if entry.response != nil {
		response := *entry.response
		search.mu.Unlock()
		return response, nil
	}
	if call := entry.pending; call != nil {
		search.mu.Unlock()
		select {
		case <-ctx.Done():
			return trackerSearchResponse{}, ctx.Err()
		case <-call.done:
			return call.response, call.err
		}
	}
	call := &trackerCursorCall{done: make(chan struct{})}
	entry.pending = call
	search.mu.Unlock()
	page, err := entry.load.Next(ctx)

	search.mu.Lock()
	defer search.mu.Unlock()
	defer close(call.done)
	entry.pending = nil
	if !entry.session.expires.After(search.now()) {
		call.err = expiredTrackerSearch()
	} else if err != nil {
		call.err = apiError{http.StatusBadGateway, "Could not load more releases for this tracker."}
	} else {
		call.response = trackerSearchResponse{
			TraceID: entry.session.traceID, TargetLabel: entry.session.label,
			Releases: search.storeReleasesLocked(entry.session, page.Releases), Errors: make([]trackers.TrackerError, 0),
			More: make([]trackerPageRef, 0),
		}
		if page.Error != "" {
			call.response.Errors = append(call.response.Errors, trackers.TrackerError{Tracker: entry.load.Tracker, Message: page.Error})
		}
		if page.Next != nil && entry.page < maxTrackerPages {
			next := trackers.Continuation{Tracker: entry.load.Tracker, Next: page.Next}
			call.response.More = append(call.response.More, search.storeCursorLocked(entry.session, entry.page+1, next))
		}
		entry.response = &call.response
	}
	return call.response, call.err
}

func expiredTrackerSearch() error {
	return apiError{http.StatusGone, "This search has expired. Run the tracker search again."}
}

func (search *TrackerSearch) Selection(owner, id string) (TrackerSelection, error) {
	search.mu.Lock()
	defer search.mu.Unlock()
	entry, exists := search.results[id]
	if !exists || owner == "" || entry.session.owner != owner || !entry.session.expires.After(search.now()) {
		return TrackerSelection{}, expiredTrackerSearch()
	}
	selection := entry.session.target
	selection.Release = entry.release
	return selection, nil
}

func (search *TrackerSearch) Download(ctx context.Context, owner, id string) (TrackerSelection, []byte, error) {
	selection, err := search.Selection(owner, id)
	if err != nil {
		return TrackerSelection{}, nil, err
	}
	body, err := search.engine.Download(ctx, selection.Release)
	if err != nil {
		return TrackerSelection{}, nil, apiError{http.StatusBadGateway, "Could not download the torrent file from this tracker."}
	}
	return selection, body, nil
}
