package library

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"path"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type ShowRelocationOptions struct {
	Owner       func(*http.Request) string
	Find        func(context.Context, string) (*qbittorrent.TorrentPlacement, error)
	SetLocation func(context.Context, string, string) error
	Poll        time.Duration
	Timeout     time.Duration
}

type showRelocation struct {
	ctx      context.Context
	cancel   context.CancelFunc
	wg       sync.WaitGroup
	mu       sync.Mutex
	closed   bool
	active   string
	progress map[string]showRelocationProgress
	plans    map[string]showRelocationPlan
}

type linkedRelocationTorrent struct {
	Hash, Name string
	Indexes    []int
	Explicit   bool
}

type showRelocationPlan struct {
	Owner, Key, Folder, Destination string
	Previous                        *string
	Sources                         []string
	Linked                          []linkedRelocationTorrent
	Rows                            []showRelocationItem
	Expires                         time.Time
}

type showRelocationItem struct {
	Hash        string  `json:"hash"`
	Name        string  `json:"name"`
	CurrentPath *string `json:"currentPath"`
	NewPath     *string `json:"newPath"`
	State       string  `json:"state"`
	Reason      string  `json:"reason,omitempty"`
}

type relocationFailure struct {
	Name    string `json:"name"`
	Message string `json:"message"`
}

type showRelocationProgress struct {
	ID        string              `json:"id"`
	State     string              `json:"state"`
	Total     int                 `json:"total"`
	Completed int                 `json:"completed"`
	Moved     int                 `json:"moved"`
	Skipped   int                 `json:"skipped"`
	Failed    []relocationFailure `json:"failed"`
	Current   string              `json:"current,omitempty"`
}

var staleRelocation = apiError{http.StatusConflict, "The relocation plan changed. Review the current paths before relocating torrents."}

func (s *Service) initializeShowRelocation() {
	if !s.opts.Writable || s.opts.Relocation.Owner == nil || s.opts.Relocation.Find == nil || s.opts.Relocation.SetLocation == nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.relocation = &showRelocation{ctx: ctx, cancel: cancel, progress: make(map[string]showRelocationProgress), plans: make(map[string]showRelocationPlan)}
}

func (s *Service) closeShowRelocation() {
	state := s.relocation
	if state == nil {
		return
	}
	state.mu.Lock()
	state.closed = true
	state.cancel()
	state.mu.Unlock()
	state.wg.Wait()
}

func (s *Service) currentRelocation(key string) *showRelocationProgress {
	state := s.relocation
	if state == nil {
		return nil
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	value, ok := state.progress[key]
	if !ok {
		return nil
	}
	value.Failed = append(make([]relocationFailure, 0, len(value.Failed)), value.Failed...)
	return &value
}

func (s *Service) showTorrentRoot() string {
	root := s.opts.MediaAnalysis.TVShows.TorrentPath
	if root == "" {
		root = s.opts.TVShowsRoot
	}
	if root == "" {
		root = "/tvshows"
	}
	return cleanLocation(root)
}

func cleanLocation(value string) string {
	if value == "/" {
		return value
	}
	return strings.TrimRight(value, "/")
}

func relativeLocation(folder, value string) (string, bool) {
	if value == folder {
		return "", true
	}
	return strings.CutPrefix(value, strings.TrimRight(folder, "/")+"/")
}

func (s *Service) relativeShowFolder(value string) (string, error) {
	folder := cleanLocation(strings.TrimSpace(value))
	if strings.HasPrefix(folder, "/") {
		var underRoot bool
		folder, underRoot = relativeLocation(s.showTorrentRoot(), folder)
		if !underRoot {
			return "", bad("Choose a show folder under the configured TV shows root.")
		}
	}
	if folder == "" || !validFolder(folder) || !qbittorrent.ValidTorrentPath(path.Join(s.showTorrentRoot(), folder), true) {
		return "", bad("Choose a show folder under the configured TV shows root.")
	}
	return folder, nil
}

func (s *Service) relocationPlan(ctx context.Context, data catalog, canonical string, group *mediaGroup, folder string) (showRelocationPlan, error) {
	if group.kind != "show" {
		return showRelocationPlan{}, bad("Torrent relocation is available for TV shows.")
	}
	if err := validateFolderPreference(data, canonical, group, &folder); err != nil {
		return showRelocationPlan{}, err
	}
	root := s.showTorrentRoot()
	plan := showRelocationPlan{
		Key: canonical, Folder: folder, Previous: group.preferred, Destination: path.Join(root, folder),
		Sources: []string{}, Linked: []linkedRelocationTorrent{},
	}
	for _, location := range group.folders {
		if validFolder(location) && location != "" {
			plan.Sources = append(plan.Sources, path.Join(root, location))
		}
	}
	if group.preferred != nil && *group.preferred != "" && validFolder(*group.preferred) {
		plan.Sources = append(plan.Sources, path.Join(root, *group.preferred))
	}
	slices.SortFunc(plan.Sources, func(a, b string) int {
		if n := len(b) - len(a); n != 0 {
			return n
		}
		return strings.Compare(a, b)
	})
	plan.Sources = slices.Compact(plan.Sources)
	found := make(map[string]linkedRelocationTorrent)
	for _, link := range mergeTorrentLinks(joinedTorrents(group.files), group.torrents) {
		hash := strings.ToLower(link.Hash)
		current, exists := found[hash]
		if !exists {
			match, err := s.ResolveTorrentTrackerMatch(ctx, hash)
			if err != nil {
				return plan, err
			}
			explicit := match.Kind == "episode" && match.TVDBID == group.match.Metadata.ID
			if match.Kind != "" && !explicit {
				continue
			}
			current = linkedRelocationTorrent{Hash: hash, Name: link.Name, Explicit: explicit}
		}
		current.Indexes = append(current.Indexes, link.Index)
		found[hash] = current
	}
	for _, torrent := range found {
		slices.Sort(torrent.Indexes)
		plan.Linked = append(plan.Linked, torrent)
	}
	slices.SortFunc(plan.Linked, func(a, b linkedRelocationTorrent) int { return strings.Compare(a.Hash, b.Hash) })
	return plan, nil
}

func (s *Service) inspectRelocation(ctx context.Context, plan showRelocationPlan, item linkedRelocationTorrent) showRelocationItem {
	row := showRelocationItem{Hash: item.Hash, Name: item.Name, State: "blocked"}
	torrent, err := s.opts.Relocation.Find(ctx, item.Hash)
	if err != nil {
		row.Reason = "Could not verify the torrent in qBittorrent."
		return row
	}
	if torrent == nil {
		row.State, row.Reason = "skip", "The torrent is no longer in qBittorrent."
		return row
	}
	current := cleanLocation(torrent.SavePath)
	row.CurrentPath = &current
	next, err := relocatedPath(current, torrent.Files, plan.Sources, plan.Destination)
	if err != nil {
		row.Reason = err.Error()
		return row
	}
	row.NewPath = &next
	if current == next {
		row.State, row.Reason = "skip", "The torrent is already at the proposed save path."
		return row
	}
	if torrent.State == "moving" {
		row.Reason = "The torrent is already moving in qBittorrent."
		return row
	}
	if len(torrent.Files) == 0 {
		row.Reason = "Could not verify that all video files in this torrent belong to this show."
		return row
	}
	if !item.Explicit {
		for index, name := range torrent.Files {
			if videoFile(name) && !slices.Contains(item.Indexes, index) {
				row.Reason = "Could not verify that all video files in this torrent belong to this show."
				return row
			}
		}
	}
	row.State = "move"
	return row
}

func relocatedPath(current string, files, sources []string, destination string) (string, error) {
	if !qbittorrent.ValidTorrentPath(current, true) {
		return "", errors.New("qBittorrent reported an invalid current save path.")
	}
	var source, relative string
	for _, folder := range sources {
		if suffix, within := relativeLocation(folder, current); within {
			source, relative = folder, suffix
			break
		}
	}
	if _, inside := relativeLocation(destination, current); inside && len(destination) >= len(source) {
		return current, nil
	}
	if source != "" {
		return path.Join(destination, relative), nil
	}
	for _, folder := range sources {
		suffix, embedded := relativeLocation(current, folder)
		if embedded && suffix != "" && len(files) > 0 && !slices.ContainsFunc(files, func(name string) bool { return !strings.HasPrefix(name, suffix+"/") }) {
			if prefix, ok := strings.CutSuffix(destination, "/"+suffix); ok {
				if prefix == "" {
					prefix = "/"
				}
				return prefix, nil
			}
			return "", errors.New("The torrent contains the current show folder. qBittorrent cannot rename that folder during a move.")
		}
	}
	leaf := path.Base(current)
	if bareSeasonDirectory.MatchString(leaf) || strings.EqualFold(leaf, "specials") {
		return path.Join(destination, leaf), nil
	}
	return destination, nil
}

func relocationID() (string, error) {
	data := make([]byte, 32)
	if _, err := rand.Read(data); err != nil {
		return "", err
	}
	return hex.EncodeToString(data), nil
}

func (s *Service) previewShowRelocation(r *http.Request) (any, error) {
	if s.relocation == nil {
		return nil, unavailable()
	}
	owner := s.opts.Relocation.Owner(r)
	if owner == "" {
		return nil, apiError{http.StatusUnauthorized, "Sign in to review a torrent relocation."}
	}
	var body struct{ Folder string }
	if err := decodeBody(r, &body); err != nil {
		return nil, err
	}
	folder, err := s.relativeShowFolder(body.Folder)
	if err != nil {
		return nil, err
	}
	data, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	plan, err := s.relocationPlan(ctx, data, key, group, folder)
	if err != nil {
		return nil, err
	}
	plan.Rows = make([]showRelocationItem, 0, len(plan.Linked))
	for _, linked := range plan.Linked {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		plan.Rows = append(plan.Rows, s.inspectRelocation(ctx, plan, linked))
	}
	token, err := relocationID()
	if err != nil {
		return nil, err
	}
	plan.Owner, plan.Expires = owner, time.Now().Add(10*time.Minute)
	s.relocation.mu.Lock()
	defer s.relocation.mu.Unlock()
	for id, preview := range s.relocation.plans {
		if time.Now().After(preview.Expires) {
			delete(s.relocation.plans, id)
		}
	}
	if len(s.relocation.plans) >= 256 {
		return nil, apiError{http.StatusTooManyRequests, "Too many relocation previews are pending."}
	}
	s.relocation.plans[token] = plan
	return map[string]any{"token": token, "torrents": plan.Rows}, nil
}

func (s *Service) startShowRelocation(r *http.Request, data catalog, key string, group *mediaGroup, folder, token string) (any, error) {
	if s.relocation == nil {
		return nil, unavailable()
	}
	if folder == "" || token == "" {
		return nil, bad("Review a new save path before relocating linked torrents.")
	}
	if s.inventoryProgress() != nil {
		return nil, apiError{http.StatusConflict, "Wait for the current library operation to finish before relocating torrents."}
	}
	state := s.relocation
	owner := s.opts.Relocation.Owner(r)
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer exit()
	current, err := s.relocationPlan(r.Context(), data, key, group, folder)
	if err != nil {
		return nil, err
	}
	state.mu.Lock()
	planned, exists := state.plans[token]
	state.mu.Unlock()
	if !exists || owner == "" || planned.Owner != owner || time.Now().After(planned.Expires) {
		return nil, staleRelocation
	}
	for i, linked := range current.Linked {
		if i >= len(planned.Rows) || !reflect.DeepEqual(planned.Rows[i], s.inspectRelocation(r.Context(), current, linked)) {
			return nil, staleRelocation
		}
	}
	releaseInventory := func() {}
	handoff := false
	defer func() {
		if !handoff {
			releaseInventory()
		}
	}()
	if len(current.Linked) > 0 && s.inventoryJobs != nil {
		release, err := s.reserveInventoryProgress("relocation")
		if err != nil {
			return nil, err
		}
		releaseInventory = sync.OnceFunc(release)
	}
	latestData, latestKey, latestGroup, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	latest, err := s.relocationPlan(r.Context(), latestData, latestKey, latestGroup, folder)
	if err != nil || !reflect.DeepEqual(current, latest) {
		return nil, staleRelocation
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	plan, ok := state.plans[token]
	if !ok || owner == "" || plan.Owner != owner || time.Now().After(plan.Expires) ||
		current.Key != plan.Key || current.Folder != plan.Folder || !reflect.DeepEqual(current.Previous, plan.Previous) ||
		!slices.Equal(current.Sources, plan.Sources) || !reflect.DeepEqual(current.Linked, plan.Linked) {
		return nil, staleRelocation
	}
	if state.closed || state.active != "" {
		return nil, apiError{http.StatusConflict, "Wait for the current library operation to finish before relocating torrents."}
	}
	id, err := relocationID()
	if err != nil {
		return nil, err
	}
	if err := s.persistFolderPreference(r.Context(), key, folderPtr(folder), group.preferred); err != nil {
		return nil, err
	}
	delete(state.plans, token)
	job := showRelocationProgress{ID: id, State: "complete", Total: len(plan.Rows), Failed: []relocationFailure{}}
	if len(plan.Rows) > 0 {
		job.State = "running"
		state.active = key
		handoff = true
		state.wg.Go(func() { s.runShowRelocation(plan, releaseInventory) })
	}
	state.progress[key] = job
	group.preferred = folderPtr(folder)
	return struct {
		mediaDetail
		Relocation showRelocationProgress `json:"relocation"`
	}{data.detail(key, group, today(), s.providers()), job}, nil
}

func folderPtr(folder string) *string { return &folder }

func (s *Service) runShowRelocation(plan showRelocationPlan, releaseInventory func()) {
	defer releaseInventory()
	state := s.relocation
	for i, item := range plan.Linked {
		if state.ctx.Err() != nil {
			break
		}
		s.updateRelocation(plan.Key, func(job *showRelocationProgress) { job.Current = item.Name })
		reviewed := plan.Rows[i]
		var failure error
		switch reviewed.State {
		case "move":
			live := s.inspectRelocation(state.ctx, plan, item)
			if !reflect.DeepEqual(reviewed, live) {
				failure = staleRelocation
			} else if err := s.opts.Relocation.SetLocation(state.ctx, item.Hash, *live.NewPath); err != nil {
				failure = errors.New("qBittorrent refused the move.")
			} else {
				failure = s.waitForRelocation(state.ctx, item.Hash, *live.NewPath)
			}
		case "blocked":
			failure = errors.New(reviewed.Reason)
		}
		s.updateRelocation(plan.Key, func(job *showRelocationProgress) {
			job.Completed++
			if failure != nil {
				job.Failed = append(job.Failed, relocationFailure{item.Name, failure.Error()})
			} else if reviewed.State == "skip" {
				job.Skipped++
			} else {
				job.Moved++
			}
		})
	}
	state.mu.Lock()
	job := state.progress[plan.Key]
	job.State, job.Current = "complete", ""
	state.progress[plan.Key] = job
	state.active = ""
	state.mu.Unlock()
	releaseInventory()
	if job.Moved > 0 && state.ctx.Err() == nil && s.inventoryJobs != nil {
		s.refreshRelocatedFolders(state.ctx, plan)
	}
}

func (s *Service) updateRelocation(key string, update func(*showRelocationProgress)) {
	state := s.relocation
	state.mu.Lock()
	defer state.mu.Unlock()
	job := state.progress[key]
	update(&job)
	state.progress[key] = job
}

func (s *Service) waitForRelocation(ctx context.Context, hash, location string) error {
	timeout, poll := s.opts.Relocation.Timeout, s.opts.Relocation.Poll
	if timeout <= 0 {
		timeout = 30 * time.Minute
	}
	if poll <= 0 {
		poll = time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("qBittorrent did not confirm the new save path before the timeout.")
		case <-timer.C:
		}
		torrent, err := s.opts.Relocation.Find(ctx, hash)
		if err != nil || torrent == nil || torrent.State == "error" || torrent.State == "missingFiles" {
			return errors.New("qBittorrent could not confirm the move.")
		}
		if cleanLocation(torrent.SavePath) == location && torrent.State != "moving" {
			return nil
		}
		timer.Reset(poll)
	}
}

func (s *Service) refreshRelocatedFolders(ctx context.Context, plan showRelocationPlan) {
	root := s.showTorrentRoot()
	folders := []string{plan.Folder}
	for _, source := range plan.Sources {
		if relative, underRoot := relativeLocation(root, source); underRoot && validFolder(relative) && relative != "" {
			folders = append(folders, relative)
		}
	}
	slices.Sort(folders)
	folders = slices.Compact(folders)
	if _, err := s.refreshIndexedFolders(ctx, "tvshows", folders); err != nil && ctx.Err() == nil {
		slog.Warn("Could not refresh relocated TV show folders", "error", err)
	}
	if ctx.Err() == nil && s.opts.InventoryRefresh.ReadTorrents != nil {
		_ = s.beginInventoryRefresh("torrents")
	}
}
