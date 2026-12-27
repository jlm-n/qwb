package qbittorrent

import (
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"time"
)

const activityListLimit = 12

type activityDownload struct {
	Hash          string  `json:"hash"`
	Name          string  `json:"name"`
	Progress      float64 `json:"progress"`
	DownloadSpeed int64   `json:"downloadSpeed"`
}

type activityEvent struct {
	Hash string `json:"hash"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	At   int64  `json:"at"`
}

type activitySummary struct {
	Connected     bool               `json:"connected"`
	SampledAt     *time.Time         `json:"sampledAt"`
	DownloadSpeed int64              `json:"downloadSpeed"`
	UploadSpeed   int64              `json:"uploadSpeed"`
	DownloadCount int                `json:"downloadCount"`
	Downloads     []activityDownload `json:"downloads"`
	Recent        []activityEvent    `json:"recent"`
}

func activityCounter(fields Fields, key string) int64 {
	value, err := strconv.ParseInt(string(fields[key]), 10, 64)
	if err != nil || value < 0 {
		return 0
	}
	return value
}

func activeDownload(fields Fields) bool {
	switch string(fields["state"]) {
	case `"downloading"`, `"forcedDL"`:
		return true
	default:
		return false
	}
}

// ActivityHandler reads the shared sample without polling the client or marking
// the browser proxy active. Library tabs can display transfer status on the idle cadence.
func (live *Live) ActivityHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeAPIError(w, http.StatusMethodNotAllowed, "Method not allowed.")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(live.browser.syncer.readActivity())
	})
}

func (syncer *Syncer) readActivity() activitySummary {
	syncer.stateMu.RLock()
	sampledAt := syncer.lastSampleAt
	report := activitySummary{
		Connected: syncer.connected,
		Downloads: make([]activityDownload, 0),
		Recent:    make([]activityEvent, 0),
	}
	if sampledAt.IsZero() {
		syncer.stateMu.RUnlock()
		return report
	}
	report.SampledAt = &sampledAt
	if report.Connected {
		report.DownloadSpeed = activityCounter(syncer.state.ServerState, "dl_info_speed")
		report.UploadSpeed = activityCounter(syncer.state.ServerState, "up_info_speed")
	}
	cutoff := sampledAt.AddDate(0, 0, -7).Unix()
	lastEventTime := sampledAt.Add(24 * time.Hour).Unix()
	for hash, fields := range syncer.state.Torrents {
		downloading := report.Connected && activeDownload(fields)
		added, completed := activityCounter(fields, "added_on"), activityCounter(fields, "completion_on")
		if !downloading && added < cutoff && completed < cutoff {
			continue
		}
		var name string
		if json.Unmarshal(fields["name"], &name) != nil || name == "" {
			continue
		}
		if downloading {
			progress, err := strconv.ParseFloat(string(fields["progress"]), 64)
			if err == nil && progress >= 0 && progress < 1 {
				report.Downloads = append(report.Downloads, activityDownload{hash, name, progress, activityCounter(fields, "dlspeed")})
			}
		}
		if added >= cutoff && added <= lastEventTime {
			report.Recent = append(report.Recent, activityEvent{hash, name, "added", added})
		}
		if completed >= cutoff && completed <= lastEventTime {
			report.Recent = append(report.Recent, activityEvent{hash, name, "completed", completed})
		}
	}
	syncer.stateMu.RUnlock()
	report.DownloadCount = len(report.Downloads)
	sort.Slice(report.Downloads, func(i, j int) bool {
		a, b := report.Downloads[i], report.Downloads[j]
		if a.DownloadSpeed != b.DownloadSpeed {
			return a.DownloadSpeed > b.DownloadSpeed
		}
		return a.Hash < b.Hash
	})
	sort.Slice(report.Recent, func(i, j int) bool {
		a, b := report.Recent[i], report.Recent[j]
		if a.At != b.At {
			return a.At > b.At
		}
		if a.Hash != b.Hash {
			return a.Hash < b.Hash
		}
		return a.Kind > b.Kind
	})
	report.Downloads = report.Downloads[:min(len(report.Downloads), activityListLimit)]
	report.Recent = report.Recent[:min(len(report.Recent), activityListLimit)]
	return report
}
