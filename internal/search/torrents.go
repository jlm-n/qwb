package search

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

var torrentSearchFields = [...]string{"name", "state", "size", "tracker", "category", "tags"}

type indexedTorrent struct {
	fields qbittorrent.Fields
	entry  Entry
}

type torrentSearchSnapshot struct {
	entries []Entry
}

// TorrentIndex projects the shared qBittorrent stream onto searchable fields.
// Readers never wait on a network poll or copy the raw torrent snapshot.
type TorrentIndex struct {
	mu       sync.Mutex
	records  map[string]*indexedTorrent
	snapshot atomic.Pointer[torrentSearchSnapshot]
}

func (index *TorrentIndex) Entries(ctx context.Context) ([]Entry, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	snapshot := index.snapshot.Load()
	if snapshot == nil {
		return nil, errors.New("qBittorrent search is unavailable")
	}
	return snapshot.entries, nil
}

// Observe receives full snapshots and sparse patches in upstream cursor order.
func (index *TorrentIndex) Observe(data qbittorrent.MainData, err error) {
	index.mu.Lock()
	defer index.mu.Unlock()
	if err != nil {
		index.snapshot.Store(nil)
		return
	}
	if data.FullUpdate {
		index.records = make(map[string]*indexedTorrent, len(data.Torrents))
	} else if index.records == nil {
		return
	}
	changed := data.FullUpdate
	for hash, patch := range data.Torrents {
		record := index.records[hash]
		if record == nil {
			record = &indexedTorrent{fields: make(qbittorrent.Fields, len(torrentSearchFields))}
			index.records[hash] = record
		}
		updated := false
		for _, field := range torrentSearchFields {
			if raw, ok := patch[field]; ok && !bytes.Equal(record.fields[field], raw) {
				record.fields[field] = raw
				updated = true
			}
		}
		if updated {
			record.entry = torrentEntry(hash, record.fields)
			changed = true
		}
	}
	for _, hash := range data.TorrentsRemoved {
		if _, ok := index.records[hash]; ok {
			delete(index.records, hash)
			changed = true
		}
	}
	if !changed && index.snapshot.Load() != nil {
		return
	}
	entries := make([]Entry, 0, len(index.records))
	for _, record := range index.records {
		if record.entry.Result != nil {
			entries = append(entries, record.entry)
		}
	}
	index.snapshot.Store(&torrentSearchSnapshot{entries: entries})
}

func torrentEntry(hash string, fields qbittorrent.Fields) Entry {
	name := rawText(fields["name"])
	if name == nil || *name == "" {
		return Entry{}
	}
	state := rawText(fields["state"])
	var trackerHost string
	if tracker := rawText(fields["tracker"]); tracker != nil {
		if parsed, err := url.Parse(*tracker); err == nil && parsed.IsAbs() {
			trackerHost = strings.ToLower(parsed.Hostname())
		}
	}
	searchFields := []string{hash, trackerHost}
	for _, field := range []*string{state, rawText(fields["category"]), rawText(fields["tags"])} {
		if field != nil {
			searchFields = append(searchFields, *field)
		}
	}
	var size any
	if raw := fields["size"]; len(raw) > 0 && (raw[0] == '-' || raw[0] >= '0' && raw[0] <= '9') {
		size = raw
	}
	return NewEntry(map[string]any{"kind": "torrent", "hash": hash, "title": *name, "state": state, "size": size}, searchFields)
}

func rawText(raw json.RawMessage) *string {
	var value *string
	if json.Unmarshal(raw, &value) != nil {
		return nil
	}
	return value
}
