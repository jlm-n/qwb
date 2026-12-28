package youtube

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
)

func (s *Service) probeSource(ctx context.Context, source Source) (ProbeResult, error) {
	if source.Kind != "channel" || source.SyncMode != syncPlaylists {
		result, err := s.probe(ctx, source.URL, source.Limit)
		result.Videos = normalizedVideos(result.Videos, source.Limit)
		return result, err
	}

	type playlistResult struct {
		videos []Video
		err    error
	}
	results := make([]playlistResult, len(source.PlaylistURLs))
	const maxWorkers = 3
	workers := min(maxWorkers, len(results))
	var group sync.WaitGroup
	for worker := range workers {
		group.Go(func() {
			for i := worker; i < len(results) && ctx.Err() == nil; i += workers {
				result, err := s.probe(ctx, source.PlaylistURLs[i], source.Limit)
				results[i] = playlistResult{videos: result.Videos[:min(len(result.Videos), source.Limit)], err: err}
			}
		})
	}
	group.Wait()
	if err := ctx.Err(); err != nil {
		return ProbeResult{}, err
	}
	var combined []Video
	for i, result := range results {
		if result.err != nil {
			// An incomplete baseline could turn older entries into automatic downloads
			// when a failed playlist becomes available again.
			return ProbeResult{}, fmt.Errorf("Playlist %d could not be checked: %w", i+1, result.err)
		}
		combined = append(combined, result.videos...)
	}
	// Each video belongs to the channel inventory once, even if several of its
	// playlists contain it. The first configured playlist supplies its index.
	return ProbeResult{Videos: normalizedVideos(combined, len(combined))}, nil
}

type channelPlaylist struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

func parseChannelPlaylists(data []byte) ([]channelPlaylist, error) {
	var listing struct {
		Entries *[]struct {
			URL   string `json:"url"`
			Title string `json:"title"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(data, &listing); err != nil || listing.Entries == nil {
		return nil, errors.New("YouTube returned an invalid playlist list.")
	}
	playlists := make([]channelPlaylist, 0, min(len(*listing.Entries), maxLimit))
	seen := make(map[string]bool)
	for _, entry := range *listing.Entries {
		canonical, kind, err := normalizeSource(entry.URL)
		if err != nil || kind != "playlist" || seen[canonical] {
			continue
		}
		seen[canonical] = true
		title := boundedText(strings.TrimSpace(entry.Title), 200)
		if title == "" {
			title = canonical
		}
		playlists = append(playlists, channelPlaylist{URL: canonical, Title: title})
		if len(playlists) == maxLimit {
			break
		}
	}
	return playlists, nil
}

func (s *Service) serveChannelPlaylists(w http.ResponseWriter, r *http.Request) {
	var input struct {
		URL string `json:"url"`
	}
	if !decodeBody(w, r, &input, 4096) {
		return
	}
	canonical, kind, err := normalizeSource(input.URL)
	if err != nil || kind != "channel" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter an HTTPS YouTube channel URL."})
		return
	}
	if s.probeBinary == "" {
		writeError(w, errUnavailable)
		return
	}
	select {
	case s.playlistLookup <- struct{}{}:
		defer func() { <-s.playlistLookup }()
	default:
		writeJSON(w, http.StatusConflict, map[string]string{"error": "YouTube playlist discovery is already running."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.timeout)
	defer cancel()
	data, err := probeJSON(ctx, s.probeBinary, strings.TrimSuffix(canonical, "/videos")+"/playlists", maxLimit)
	var playlists []channelPlaylist
	if err == nil {
		playlists, err = parseChannelPlaylists(data)
	}
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, context.DeadlineExceeded) {
			status = http.StatusGatewayTimeout
		}
		writeJSON(w, status, map[string]string{"error": compactError(err.Error())})
		return
	}
	writeJSON(w, http.StatusOK, map[string][]channelPlaylist{"playlists": playlists})
}
