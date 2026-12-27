package qbittorrent

import (
	"bytes"
	"context"
	"maps"
	"slices"
	"sync"
	"time"
)

// PollResult summarizes the state after one successful upstream poll.
type PollResult struct {
	RID          int64 `json:"rid"`
	FullUpdate   bool  `json:"fullUpdate"`
	TorrentCount int   `json:"torrentCount"`
}

// Syncer keeps the last successful qBittorrent state in memory.
type Syncer struct {
	client   *Client
	pollGate chan struct{}
	nextRID  int64 // Protected by pollGate.

	stateMu      sync.RWMutex
	state        Snapshot
	lastSampleAt time.Time
	connected    bool
}

func NewSyncer(client *Client) *Syncer {
	return &Syncer{client: client, pollGate: make(chan struct{}, 1)}
}

// Poll sends the last upstream RID and applies a complete update or a sparse patch.
func (syncer *Syncer) Poll(ctx context.Context) (PollResult, error) {
	result, _, err := syncer.poll(ctx)
	return result, err
}

func (syncer *Syncer) poll(ctx context.Context) (PollResult, MainData, error) {
	select {
	case syncer.pollGate <- struct{}{}:
		defer func() { <-syncer.pollGate }()
	case <-ctx.Done():
		return PollResult{}, MainData{}, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return PollResult{}, MainData{}, err
	}

	data, err := syncer.client.MainData(ctx, syncer.nextRID)
	if err != nil {
		syncer.nextRID = 0
		syncer.stateMu.Lock()
		syncer.connected = false
		syncer.stateMu.Unlock()
		return PollResult{}, MainData{}, err
	}
	syncer.nextRID = data.RID

	syncer.stateMu.Lock()
	defer syncer.stateMu.Unlock()
	applyMainData(&syncer.state, data)
	syncer.lastSampleAt = time.Now().UTC()
	syncer.connected = true
	return PollResult{
		RID:          syncer.state.RID,
		FullUpdate:   data.FullUpdate,
		TorrentCount: len(syncer.state.Torrents),
	}, data, nil
}

// Current returns an independent copy of the last successfully updated snapshot.
func (syncer *Syncer) Current() (Snapshot, bool) {
	syncer.stateMu.RLock()
	defer syncer.stateMu.RUnlock()
	if syncer.state.RID == 0 {
		return Snapshot{}, false
	}

	trackers := make(map[string][]string, len(syncer.state.Trackers))
	for url, hashes := range syncer.state.Trackers {
		trackers[url] = slices.Clone(hashes)
	}
	return Snapshot{
		RID:         syncer.state.RID,
		Torrents:    cloneEntries(syncer.state.Torrents),
		Categories:  cloneEntries(syncer.state.Categories),
		Trackers:    trackers,
		Tags:        slices.Clone(syncer.state.Tags),
		ServerState: cloneFields(syncer.state.ServerState),
	}, true
}

func applyMainData(state *Snapshot, data MainData) {
	if data.FullUpdate {
		*state = Snapshot{
			Torrents:    make(map[string]Fields, len(data.Torrents)),
			Categories:  make(map[string]Fields, len(data.Categories)),
			Trackers:    make(map[string][]string, len(data.Trackers)),
			Tags:        make([]string, 0, len(data.Tags)),
			ServerState: make(Fields, len(data.ServerState)),
		}
	}

	state.RID = data.RID
	mergeEntries(state.Torrents, data.Torrents, data.TorrentsRemoved)
	mergeEntries(state.Categories, data.Categories, data.CategoriesRemoved)
	maps.Copy(state.Trackers, data.Trackers)
	for _, url := range data.TrackersRemoved {
		delete(state.Trackers, url)
	}
	state.Tags = mergeTags(state.Tags, data.Tags, data.TagsRemoved)
	maps.Copy(state.ServerState, data.ServerState)
}

func mergeEntries(entries, updates map[string]Fields, removed []string) {
	for key, patch := range updates {
		if fields, exists := entries[key]; exists {
			maps.Copy(fields, patch)
			continue
		}
		// Browser history may keep the original patch after this poll.
		entries[key] = maps.Clone(patch)
	}
	for _, key := range removed {
		delete(entries, key)
	}
}

func mergeTags(tags, added, removed []string) []string {
	if len(added) == 0 && len(removed) == 0 {
		return tags
	}
	seen := make(map[string]struct{}, len(tags)+len(added)+len(removed))
	for _, tag := range removed {
		seen[tag] = struct{}{}
	}
	merged := tags[:0]
	for _, group := range [][]string{tags, added} {
		for _, tag := range group {
			if _, exists := seen[tag]; !exists {
				seen[tag] = struct{}{}
				merged = append(merged, tag)
			}
		}
	}
	return merged
}

func cloneEntries(entries map[string]Fields) map[string]Fields {
	clone := make(map[string]Fields, len(entries))
	for key, fields := range entries {
		clone[key] = cloneFields(fields)
	}
	return clone
}

func cloneFields(fields Fields) Fields {
	clone := make(Fields, len(fields))
	for key, value := range fields {
		clone[key] = bytes.Clone(value)
	}
	return clone
}
