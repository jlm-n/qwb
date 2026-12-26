package monitoring

import (
	"encoding/json"
	"maps"
	"math"
	"strconv"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type trafficCounter struct {
	Value    int64 `json:"value"`
	Position int64 `json:"position"`
}

type trafficDirection struct {
	Accounted int64           `json:"accounted"`
	Total     *trafficCounter `json:"total,omitempty"`
	Session   *trafficCounter `json:"session,omitempty"`
}

type trafficBaseline struct {
	At       *int64           `json:"at"`
	Download trafficDirection `json:"download"`
	Upload   trafficDirection `json:"upload"`
}

// Match the safe-integer constraint of the existing JavaScript sampler.
const maxCounter = 9_007_199_254_740_991

func counterField(fields qbittorrent.Fields, name string) *int64 {
	raw := fields[name]
	if len(raw) == 0 || (raw[0] != '-' && (raw[0] < '0' || raw[0] > '9')) {
		return nil
	}
	value, err := strconv.ParseFloat(string(raw), 64)
	if err != nil || value < 0 || value > maxCounter || value != math.Trunc(value) {
		return nil
	}
	integer := int64(value)
	return &integer
}

func counterPosition(previous *trafficCounter, value *int64) *int64 {
	if previous == nil || value == nil || *value < previous.Value {
		return nil
	}
	position := previous.Position + *value - previous.Value
	return &position
}

func measureTraffic(base trafficDirection, total, session *int64, sparse bool) (*int64, trafficDirection) {
	if total != nil && base.Total != nil && *total < base.Total.Value {
		base = trafficDirection{}
	}
	totalPosition := counterPosition(base.Total, total)
	sessionPosition := counterPosition(base.Session, session)
	measured := totalPosition
	if measured == nil {
		measured = sessionPosition
	}
	var delta *int64
	if measured != nil {
		value := max(0, *measured-base.Accounted)
		delta = &value
		base.Accounted += value
	} else if sparse && total == nil && session == nil && (base.Total != nil || base.Session != nil) {
		zero := int64(0)
		delta = &zero
	}
	if total != nil {
		base.Total = newCounter(*total, totalPosition, base.Accounted)
	}
	if session != nil {
		base.Session = newCounter(*session, sessionPosition, base.Accounted)
	}
	return delta, base
}

func newCounter(value int64, measured *int64, accounted int64) *trafficCounter {
	if measured != nil {
		accounted = *measured
	}
	return &trafficCounter{Value: value, Position: accounted}
}

type torrentStatus struct {
	state              string
	trackerError       bool
	otherAnnounceError bool
}

type torrentGauges struct {
	baseline bool
	status   map[string]torrentStatus
	states   map[string]int
	errors   int
}

func (gauges *torrentGauges) tally(status torrentStatus, change int) {
	state := status.state
	if state == "" {
		state = "unknown"
	}
	gauges.states[state] += change
	if gauges.states[state] == 0 {
		delete(gauges.states, state)
	}
	if status.state == "error" || status.state == "missingFiles" || status.trackerError || status.otherAnnounceError {
		gauges.errors += change
	}
}

func (gauges *torrentGauges) apply(data qbittorrent.MainData) TorrentCounts {
	if data.FullUpdate {
		gauges.baseline = true
		gauges.status = make(map[string]torrentStatus, len(data.Torrents))
		gauges.states = make(map[string]int)
		gauges.errors = 0
	}
	for hash, fields := range data.Torrents {
		status, exists := gauges.status[hash]
		if exists {
			gauges.tally(status, -1)
		}
		if field := fields["state"]; len(field) > 0 {
			_ = json.Unmarshal(field, &status.state)
		}
		if field := fields["has_tracker_error"]; len(field) > 0 {
			_ = json.Unmarshal(field, &status.trackerError)
		}
		if field := fields["has_other_announce_error"]; len(field) > 0 {
			_ = json.Unmarshal(field, &status.otherAnnounceError)
		}
		gauges.status[hash] = status
		gauges.tally(status, 1)
	}
	for _, hash := range data.TorrentsRemoved {
		if status, exists := gauges.status[hash]; exists {
			gauges.tally(status, -1)
			delete(gauges.status, hash)
		}
	}
	return TorrentCounts{TotalTorrents: len(gauges.status), ErrorTorrents: gauges.errors, States: maps.Clone(gauges.states)}
}

func observedSpeed(fields qbittorrent.Fields, key string, previous *int64, full bool) *int64 {
	value := counterField(fields, key)
	if value == nil && !full {
		return previous
	}
	return value
}
