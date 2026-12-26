package library

import (
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type crossSeedSource struct {
	Hash          string          `json:"hash"`
	Name          string          `json:"name"`
	Size          *int64          `json:"size"`
	TrackerHosts  []string        `json:"trackerHosts"`
	RelatedHashes []string        `json:"relatedHashes,omitempty"`
	Copies        []crossSeedCopy `json:"copies,omitempty"`
}

type crossSeedCopy struct {
	Hash         string   `json:"hash"`
	TrackerHosts []string `json:"trackerHosts"`
}

func (search *TrackerSearch) CrossSeedSourcesHandler() http.Handler {
	return endpoint(func(r *http.Request) (any, error) {
		if _, err := search.principal(r); err != nil {
			return nil, err
		}
		if search.torrents == nil {
			return nil, apiError{http.StatusServiceUnavailable, "qBittorrent torrent data is unavailable."}
		}
		snapshot, err := search.torrents.Snapshot(r.Context())
		if err != nil {
			return nil, apiError{http.StatusBadGateway, "Could not read completed torrents from qBittorrent."}
		}
		return map[string]any{"sources": groupCrossSeeds(snapshot), "trackers": search.engine.Names()}, nil
	})
}

func groupCrossSeeds(snapshot qbittorrent.Snapshot) []crossSeedSource {
	groups := make(map[string][]crossSeedSource)
	hosts := make(map[string][]string)
	for tracker, hashes := range snapshot.Trackers {
		if host := trackerHost(tracker); host != "" {
			for _, hash := range hashes {
				hosts[hash] = append(hosts[hash], host)
			}
		}
	}
	for hash, record := range snapshot.Torrents {
		if !trackerHash.MatchString(hash) {
			continue
		}
		var name, tracker string
		var progress float64
		_ = json.Unmarshal(record["name"], &name)
		_ = json.Unmarshal(record["tracker"], &tracker)
		_ = json.Unmarshal(record["progress"], &progress)
		if strings.TrimSpace(name) == "" || progress != 1 {
			continue
		}
		var size *int64
		for _, field := range []string{"total_size", "size"} {
			_ = json.Unmarshal(record[field], &size)
			if size != nil && *size >= 0 {
				break
			}
			size = nil
		}
		trackers := hosts[hash]
		if host := trackerHost(tracker); host != "" {
			trackers = append(trackers, host)
		}
		slices.Sort(trackers)
		trackers = slices.Compact(trackers)
		if trackers == nil {
			trackers = []string{}
		}
		key := strings.ToLower(name)
		groups[key] = append(groups[key], crossSeedSource{Hash: hash, Name: name, Size: size, TrackerHosts: trackers})
	}
	result := make([]crossSeedSource, 0, len(groups))
	for _, members := range groups {
		slices.SortFunc(members, func(a, b crossSeedSource) int { return strings.Compare(a.Hash, b.Hash) })
		main := members[0]
		if len(members) > 1 {
			main.TrackerHosts = slices.Clone(main.TrackerHosts)
			for i, member := range members {
				main.Copies = append(main.Copies, crossSeedCopy{member.Hash, member.TrackerHosts})
				if i == 0 {
					continue
				}
				main.RelatedHashes = append(main.RelatedHashes, member.Hash)
				main.TrackerHosts = append(main.TrackerHosts, member.TrackerHosts...)
				if main.Size == nil {
					main.Size = member.Size
				}
			}
			slices.Sort(main.TrackerHosts)
			main.TrackerHosts = slices.Compact(main.TrackerHosts)
		}
		result = append(result, main)
	}
	slices.SortFunc(result, func(a, b crossSeedSource) int {
		if order := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); order != 0 {
			return order
		}
		return strings.Compare(a.Hash, b.Hash)
	})
	return result
}

func trackerHost(raw string) string {
	address, err := url.Parse(raw)
	if err != nil || !slices.Contains([]string{"http", "https", "udp", "ws", "wss"}, address.Scheme) {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(address.Hostname()), ".")
}
