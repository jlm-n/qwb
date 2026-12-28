package library

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/providers"
	"github.com/jlm-n/qwb/internal/trackers"
)

const maxTrackerTorrentSize = 1<<53 - 1

type torrentMediaMatch struct {
	match   mediaMatch
	sources []trackers.MovieSource
}

type trackerTorrentOwner struct {
	covered   map[int]string
	ambiguous bool
}

type trackerTorrentManifest struct {
	valid  bool
	source *trackers.MovieSource
	sizes  map[int]*int64
}

type matchFromTrackersResponse struct {
	Status string      `json:"status"`
	Title  *mediaTitle `json:"title,omitempty"`
}

func (s *Service) matchFromTrackers(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	catalog, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	if group.match.Metadata != nil {
		detail := catalog.detail(key, group, today(), s.providers())
		return matchFromTrackersResponse{Status: "already-matched", Title: &detail.Title}, nil
	}
	unlock, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer unlock()
	ctx := r.Context()
	match, status, err := s.readTrackerMediaMatch(ctx, group)
	if err != nil || match == nil {
		return matchFromTrackersResponse{Status: status}, err
	}
	key, err = s.saveTrackerMediaMatch(ctx, key, group, match)
	if err != nil {
		return nil, err
	}
	detail, err := s.lookupTitleDetail(ctx, group.kind, key)
	return matchFromTrackersResponse{Status: status, Title: &detail.Title}, err
}

func trackerConflict(review json.RawMessage) bool {
	var note struct{ Reason string }
	return json.Unmarshal(review, &note) == nil && note.Reason == "tracker-id-conflict"
}

func (s *Service) readTrackerMediaMatch(ctx context.Context, group *mediaGroup) (*torrentMediaMatch, string, error) {
	engine := s.trackerEngine.Load()
	canQueryTracker := (group.kind == "movie" && engine.HasMovieLookup()) || (group.kind == "show" && engine.HasShowLookup())
	if !canQueryTracker && s.opts.TorrentMatchComment == nil {
		return nil, "no-eligible-torrents", nil
	}
	sources, err := s.trackerMediaSources(ctx, group)
	if err != nil || len(sources) == 0 {
		return nil, "no-eligible-torrents", err
	}
	if !s.canUseProvider(group.kind) {
		return nil, "", unavailable()
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	lookup := s.lookupTorrentMediaIDs(lookupCtx, engine, group.kind, sources, canQueryTracker)
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	if lookup.conflict || len(lookup.ids) > 1 {
		review := mediaMatch{Candidates: s.trackerReviewCandidates(lookupCtx, group.kind, lookup.ids), Episodes: []providerEpisode{},
			CheckedAt: time.Now().UnixMilli(), Review: json.RawMessage(`{"reason":"tracker-id-conflict"}`)}
		return &torrentMediaMatch{match: review, sources: sources}, "needs-review", nil
	}
	if lookupCtx.Err() != nil || (len(lookup.ids) == 0 && lookup.failed) {
		return nil, "tracker-unavailable", nil
	}
	if len(lookup.ids) == 0 {
		return nil, "no-verified-id", nil
	}
	match, err := s.readSelectedMatch(ctx, group.kind, lookup.ids[0])
	if errors.Is(err, errMetadataTitleMissing) {
		return nil, "no-verified-id", nil
	}
	if err != nil {
		return nil, "", err
	}
	match.Candidates = []candidate{*match.Metadata}
	return &torrentMediaMatch{match: match, sources: sources}, "matched", nil
}

func (s *Service) trackerReviewCandidates(ctx context.Context, kind string, ids []int64) []candidate {
	candidates := make([]candidate, 0, min(len(ids), 20))
	for _, id := range ids[:min(len(ids), 20)] {
		if ctx.Err() != nil {
			break
		}
		if provider, ok := s.opts.Providers.(interface {
			ShowTitle(context.Context, int64, string) (providers.ShowMetadata, error)
		}); ok && kind == "show" {
			metadata, err := provider.ShowTitle(ctx, id, "")
			if err == nil && metadata.ID == id && strings.TrimSpace(metadata.Title) != "" {
				candidates = append(candidates, candidateFromShow(metadata))
			}
			continue
		}
		match, err := s.readSelectedMatch(ctx, kind, id)
		if err == nil {
			candidates = append(candidates, *match.Metadata)
		}
	}
	return candidates
}

type torrentIDs struct {
	ids      []int64
	conflict bool
	failed   bool
}

func (s *Service) lookupTorrentMediaIDs(ctx context.Context, engine *trackers.Service, kind string, sources []trackers.MovieSource, queryTracker bool) torrentIDs {
	var lookup torrentIDs
	known := make(map[int64]bool)
	const concurrency = 4
	for start := 0; start < len(sources) && ctx.Err() == nil; start += concurrency {
		batch := sources[start:min(start+concurrency, len(sources))]
		results := make([]torrentIDs, len(batch))
		var group sync.WaitGroup
		for i, source := range batch {
			group.Go(func() { results[i] = s.lookupTorrentMediaID(ctx, engine, kind, source, queryTracker) })
		}
		group.Wait()
		for _, result := range results {
			lookup.failed = lookup.failed || result.failed
			lookup.conflict = lookup.conflict || result.conflict
			for _, id := range result.ids {
				if id > 0 && !known[id] {
					lookup.ids = append(lookup.ids, id)
					known[id] = true
				}
			}
		}
	}
	return lookup
}

func (s *Service) lookupTorrentMediaID(ctx context.Context, engine *trackers.Service, kind string, source trackers.MovieSource, queryTracker bool) torrentIDs {
	ids, detailsURL := s.torrentMatchMetadata(ctx, source, kind)
	result := torrentIDs{ids: ids}
	if !queryTracker || (len(ids) > 0 && detailsURL == "") {
		return result
	}
	source.DetailsURL = detailsURL
	lookup := engine.LookupMovieTMDBID
	if kind == "show" {
		lookup = engine.LookupShowTVDBID
	}
	id, err := lookup(ctx, source)
	if id > 0 {
		result.ids = append(result.ids, id)
	}
	result.conflict = errors.Is(err, trackers.ErrTorrentMediaConflict)
	result.failed = err != nil && !result.conflict
	return result
}

func (s *Service) saveTrackerMediaMatch(ctx context.Context, key string, group *mediaGroup, result *torrentMediaMatch) (string, error) {
	target := key
	if result.match.Metadata != nil {
		target = mediaKey(group.kind, result.match.Metadata.ID)
		if target != key {
			unlock, err := s.metadataOps.acquire(target)
			if err != nil {
				return "", err
			}
			defer unlock()
		}
	}
	current, err := s.catalog(ctx, group.kind, false)
	if err != nil {
		return "", err
	}
	resolved, visible := current.resolve(key)
	changed := apiError{http.StatusConflict, "The library changed while the tracker was being checked. Try again."}
	if visible == nil || resolved != key || visible.match.Metadata != nil || !slices.Equal(visible.keys, group.keys) {
		return "", changed
	}
	sources, err := s.trackerMediaSources(ctx, visible)
	if err != nil {
		return "", err
	}
	if !slices.Equal(sources, result.sources) {
		return "", changed
	}
	if err := s.persistMatch(ctx, group.kind, group.keys, result.match, nil, &group.match, false); err != nil {
		return "", err
	}
	return target, nil
}

func (s *Service) trackerMediaSources(ctx context.Context, group *mediaGroup) ([]trackers.MovieSource, error) {
	if !s.tables["media_torrent_evidence"] {
		return nil, nil
	}
	root := "movies"
	if group.kind == "show" {
		root = "tvshows"
	}
	paths := make(map[string]bool, len(group.files))
	owners := make(map[string]*trackerTorrentOwner)
	for _, file := range group.files {
		if file.Root != root || !trackerMediaVideo(file.Path) {
			continue
		}
		paths[file.Path] = true
		if file.Association != "linked" || file.Stale || file.Incomplete || file.Size <= 0 || strings.HasSuffix(strings.ToLower(file.Path), ".!qb") {
			continue
		}
		for _, link := range file.Torrents {
			if tracker, hash := movieTrackerHost(link.Tracker), strings.ToLower(link.Hash); trackerHash.MatchString(hash) && fileMembershipLink(link) && completeTrackerLink(link) {
				owner := owners[hash]
				if owner == nil {
					owner = &trackerTorrentOwner{covered: make(map[int]string)}
					owners[hash] = owner
				}
				if previous, recorded := owner.covered[link.Index]; !recorded || previous == tracker {
					owner.covered[link.Index] = tracker
				} else {
					owner.ambiguous = true
				}
			}
		}
	}
	if len(owners) == 0 {
		return nil, nil
	}
	return s.verifyTrackerMediaSources(ctx, root, paths, owners)
}

func (s *Service) verifyTrackerMediaSources(ctx context.Context, root string, paths map[string]bool, owners map[string]*trackerTorrentOwner) ([]trackers.MovieSource, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	state, err := s.readState(ctx, tx)
	if err != nil || state.TorrentInventory != "ready" || state.Roots[root].LastScanAt == nil || state.Roots[root].Stale {
		return nil, err
	}
	members, _, err := s.savedTorrentEvidence(ctx, tx)
	if err != nil {
		return nil, err
	}
	files, err := s.readFiles(ctx, tx, state, "all", "", true)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	for _, file := range files {
		if (file.Root == root && paths[file.Path]) || !trackerMediaVideo(file.Path) {
			continue
		}
		for _, link := range file.Torrents {
			if owner := owners[strings.ToLower(link.Hash)]; owner != nil && fileMembershipLink(link) {
				owner.ambiguous = true
			}
		}
	}
	return buildTrackerManifests(root, owners, members), nil
}

func buildTrackerManifests(root string, owners map[string]*trackerTorrentOwner, members []savedTorrentFile) []trackers.MovieSource {
	manifests := make(map[string]*trackerTorrentManifest, len(owners))
	for _, member := range members {
		link := member.Torrent
		hash := strings.ToLower(link.Hash)
		owner := owners[hash]
		if owner == nil || owner.ambiguous {
			continue
		}
		manifest := manifests[hash]
		if manifest == nil {
			manifest = &trackerTorrentManifest{valid: true, sizes: make(map[int]*int64)}
			manifests[hash] = manifest
		}
		if !manifest.valid {
			continue
		}
		if old, seen := manifest.sizes[link.Index]; member.Size == nil || *member.Size < 0 || (seen && (old == nil || *old != *member.Size)) {
			manifest.sizes[link.Index] = nil
		} else {
			manifest.sizes[link.Index] = member.Size
		}
		if !trackerMediaVideo(member.Path) {
			continue
		}
		tracker := movieTrackerHost(link.Tracker)
		trackedHost, covered := owner.covered[link.Index]
		if (member.Root != "" && member.Root != root) || !completeTrackerLink(link) || link.Name == "" || !covered || trackedHost != tracker ||
			(manifest.source != nil && (manifest.source.Name != link.Name || manifest.source.Tracker != tracker)) {
			manifest.valid = false
			continue
		}
		manifest.source = &trackers.MovieSource{Hash: hash, Name: link.Name, Tracker: tracker}
	}
	sources := make([]trackers.MovieSource, 0, len(manifests))
	for _, manifest := range manifests {
		if manifest.valid && manifest.source != nil {
			manifest.source.Size = manifestSize(manifest.sizes)
			manifest.source.FileCount = len(manifest.sizes)
			sources = append(sources, *manifest.source)
		}
	}
	slices.SortFunc(sources, func(a, b trackers.MovieSource) int { return strings.Compare(a.Hash, b.Hash) })
	return sources
}

func trackersVideoFolders(value string) bool {
	for _, folder := range strings.Split(path.Dir(value), "/") {
		if extraDirectory.MatchString(folder) {
			return false
		}
	}
	return true
}

func trackerMediaVideo(value string) bool {
	return videoFile(value) && !sampleName.MatchString(videoStem(value)) && trackersVideoFolders(value)
}

func movieTrackerHost(value string) string {
	if !strings.Contains(value, "://") {
		value = "https://" + value
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	return strings.TrimPrefix(strings.TrimSuffix(strings.ToLower(parsed.Hostname()), "."), "www.")
}

func completeTrackerLink(link TorrentLink) bool {
	return link.Progress == 1 && link.Priority > 0 && link.Index >= 0
}

func fileMembershipLink(link TorrentLink) bool {
	return link.Evidence == "path" || link.Evidence == "hardlink"
}

func manifestSize(sizes map[int]*int64) int64 {
	var size int64
	for _, value := range sizes {
		if value == nil || *value > maxTrackerTorrentSize-size {
			return 0
		}
		size += *value
	}
	return size
}
