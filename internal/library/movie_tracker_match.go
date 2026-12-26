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

	"github.com/jlm-n/qwb/internal/trackers"
)

const maxMovieTorrentSize = 1<<53 - 1

type movieTrackerMatch struct {
	match   mediaMatch
	sources []trackers.MovieSource
}

type movieTorrentOwner struct {
	covered map[int]string
	shared  bool
}

type movieMemberManifest struct {
	valid  bool
	source *trackers.MovieSource
	sizes  map[int]*int64
}

func (s *Service) matchMovieFromTrackers(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	if group.kind != "movie" {
		return nil, absent("Tracker TMDB matching is available for movies.")
	}
	if group.match.Metadata != nil {
		return map[string]string{"status": "already-matched"}, nil
	}
	unlock, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer unlock()
	ctx := r.Context()
	match, status, err := s.readTrackerMovieMatch(ctx, group)
	if err != nil {
		return nil, err
	}
	if match == nil {
		return map[string]string{"status": status}, nil
	}
	key, err = s.saveTrackerMovieMatch(ctx, key, group, match)
	if err != nil {
		return nil, err
	}
	detail, err := s.lookupTitleDetail(ctx, "movie", key)
	return map[string]any{"status": status, "title": detail.Title}, err
}

func trackerConflict(review json.RawMessage) bool {
	var note struct{ Reason string }
	return json.Unmarshal(review, &note) == nil && note.Reason == "tracker-id-conflict"
}

func (s *Service) readTrackerMovieMatch(ctx context.Context, group *mediaGroup) (*movieTrackerMatch, string, error) {
	engine := s.trackerEngine.Load()
	if !engine.HasMovieLookup() {
		return nil, "no-eligible-torrents", nil
	}
	sources, err := s.movieTrackerSources(ctx, group)
	if err != nil || len(sources) == 0 {
		return nil, "no-eligible-torrents", err
	}
	if !s.canUseProvider("movie") {
		return nil, "", apiError{http.StatusServiceUnavailable, "Configure TMDB to match movies from tracker results."}
	}
	ids, trackerUnavailable := lookupMovieTorrentIDs(ctx, engine, sources)
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	candidates := make([]candidate, 0, len(ids))
	for _, id := range ids {
		metadata, err := s.opts.Providers.Movie(ctx, id)
		if err != nil {
			var status interface{ HTTPStatus() int }
			if errors.As(err, &status) && status.HTTPStatus() == http.StatusNotFound {
				continue
			}
			return nil, "", providerFailure("movie")
		}
		if metadata.ID != id || strings.TrimSpace(metadata.Title) == "" {
			return nil, "", providerFailure("movie")
		}
		candidates = append(candidates, candidateFromMovie(metadata))
	}
	switch len(candidates) {
	case 0:
		if trackerUnavailable {
			return nil, "tracker-unavailable", nil
		}
		return nil, "no-verified-id", nil
	case 1:
		return &movieTrackerMatch{mediaMatch{Metadata: &candidates[0], Candidates: candidates, Episodes: []providerEpisode{}, CheckedAt: time.Now().UnixMilli()}, sources}, "matched", nil
	default:
		return &movieTrackerMatch{mediaMatch{Candidates: candidates[:min(20, len(candidates))], Episodes: []providerEpisode{},
			CheckedAt: time.Now().UnixMilli(), Review: json.RawMessage(`{"reason":"tracker-id-conflict"}`)}, sources}, "needs-review", nil
	}
}

func lookupMovieTorrentIDs(ctx context.Context, engine *trackers.Service, sources []trackers.MovieSource) ([]int64, bool) {
	known := make(map[int64]bool)
	var ids []int64
	var failed bool
	const concurrency = 4
	for start := 0; start < len(sources) && ctx.Err() == nil; start += concurrency {
		batch := sources[start:min(start+concurrency, len(sources))]
		results := make([]struct {
			id  int64
			err error
		}, len(batch))
		var group sync.WaitGroup
		for i, source := range batch {
			group.Go(func() { results[i].id, results[i].err = engine.LookupMovieTMDBID(ctx, source) })
		}
		group.Wait()
		for _, result := range results {
			failed = failed || result.err != nil
			if result.id > 0 && !known[result.id] {
				ids = append(ids, result.id)
				known[result.id] = true
			}
		}
	}
	return ids, failed
}

func (s *Service) saveTrackerMovieMatch(ctx context.Context, key string, group *mediaGroup, result *movieTrackerMatch) (string, error) {
	target := key
	if result.match.Metadata != nil {
		target = mediaKey("movie", result.match.Metadata.ID)
		if target != key {
			unlock, err := s.metadataOps.acquire(target)
			if err != nil {
				return "", err
			}
			defer unlock()
		}
	}
	current, err := s.catalog(ctx, "movie", false)
	if err != nil {
		return "", err
	}
	resolved, visible := current.resolve(key)
	changed := apiError{http.StatusConflict, "The library changed while the tracker was being checked. Try again."}
	if visible == nil || resolved != key || visible.match.Metadata != nil || !slices.Equal(visible.keys, group.keys) {
		return "", changed
	}
	sources, err := s.movieTrackerSources(ctx, visible)
	if err != nil {
		return "", err
	}
	if !slices.Equal(sources, result.sources) {
		return "", changed
	}
	if err := s.persistMatch(ctx, "movie", group.keys, result.match, nil, &group.match, false); err != nil {
		return "", err
	}
	return target, nil
}

func (s *Service) movieTrackerSources(ctx context.Context, group *mediaGroup) ([]trackers.MovieSource, error) {
	if !s.tables["media_torrent_evidence"] {
		return nil, nil
	}
	paths := make(map[string]bool, len(group.files))
	owners := make(map[string]*movieTorrentOwner)
	for _, file := range group.files {
		if file.Root != "movies" || !trackerMediaVideo(file.Path) {
			continue
		}
		paths[file.Path] = true
		if file.Association != "linked" || file.Stale || file.Incomplete || file.Size <= 0 || strings.HasSuffix(strings.ToLower(file.Path), ".!qb") {
			continue
		}
		for _, link := range file.Torrents {
			if tracker, hash := movieTrackerHost(link.Tracker), strings.ToLower(link.Hash); tracker != "" && trackerHash.MatchString(hash) && movieMembershipLink(link) && movieCompleteLink(link) {
				owner := owners[hash]
				if owner == nil {
					owner = &movieTorrentOwner{covered: make(map[int]string)}
					owners[hash] = owner
				}
				if previous, recorded := owner.covered[link.Index]; !recorded || previous == tracker {
					owner.covered[link.Index] = tracker
				} else {
					owner.covered[link.Index] = ""
				}
			}
		}
	}
	if len(owners) == 0 {
		return nil, nil
	}
	return s.verifyMovieTrackerSources(ctx, paths, owners)
}

func (s *Service) verifyMovieTrackerSources(ctx context.Context, paths map[string]bool, owners map[string]*movieTorrentOwner) ([]trackers.MovieSource, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	state, err := s.readState(ctx, tx)
	if err != nil || state.TorrentInventory != "ready" || state.Roots["movies"].LastScanAt == nil || state.Roots["movies"].Stale {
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
		if (file.Root == "movies" && paths[file.Path]) || !trackerMediaVideo(file.Path) {
			continue
		}
		for _, link := range file.Torrents {
			if owner := owners[strings.ToLower(link.Hash)]; owner != nil && movieMembershipLink(link) {
				owner.shared = true
			}
		}
	}
	return buildMovieManifests(owners, members), nil
}

func buildMovieManifests(owners map[string]*movieTorrentOwner, members []savedTorrentFile) []trackers.MovieSource {
	manifests := make(map[string]*movieMemberManifest, len(owners))
	for _, member := range members {
		link := member.Torrent
		hash := strings.ToLower(link.Hash)
		owner := owners[hash]
		if owner == nil || owner.shared {
			continue
		}
		manifest := manifests[hash]
		if manifest == nil {
			manifest = &movieMemberManifest{valid: true, sizes: make(map[int]*int64)}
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
		if member.Root == "tvshows" || !movieCompleteLink(link) || tracker == "" || link.Name == "" || owner.covered[link.Index] != tracker ||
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

func movieCompleteLink(link TorrentLink) bool {
	return link.Progress == 1 && link.Priority > 0 && link.Index >= 0
}

func movieMembershipLink(link TorrentLink) bool {
	return link.Evidence == "path" || link.Evidence == "hardlink"
}

func manifestSize(sizes map[int]*int64) int64 {
	var size int64
	for _, value := range sizes {
		if value == nil || *value > maxMovieTorrentSize-size {
			return 0
		}
		size += *value
	}
	return size
}
