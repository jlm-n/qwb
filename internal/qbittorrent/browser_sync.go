package qbittorrent

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync/atomic"
	"time"
)

const (
	firstBrowserRID       = 1_000_001
	maxBrowserRID         = 1<<31 - 1
	maxBrowserHistory     = 30
	maxBrowserHistorySize = 16 << 20
)

type browserUpdate struct {
	from int64
	data MainData
}

type browserSync struct {
	ctx             context.Context
	syncer          *Syncer
	interval        time.Duration
	gate            chan struct{}
	activityChanged chan struct{}
	activity        atomic.Int64
	observe         func(MainData, time.Time, error)

	lastPollAt  time.Time
	pollError   error
	rid         int64
	history     []browserUpdate
	historySize int
	full        []byte
}

func newBrowserSync(ctx context.Context, client *Client, interval time.Duration) *browserSync {
	if interval <= 0 {
		interval = time.Second
	}
	return &browserSync{
		ctx: ctx, syncer: NewSyncer(client), interval: interval,
		gate: make(chan struct{}, 1), activityChanged: make(chan struct{}, 1), rid: initialBrowserRID(),
	}
}

func initialBrowserRID() int64 {
	return firstBrowserRID + rand.Int64N(maxBrowserRID-firstBrowserRID-65_536)
}

func (browser *browserSync) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	browser.noteActivity()
	select {
	case browser.gate <- struct{}{}:
	case <-r.Context().Done():
		return
	case <-browser.ctx.Done():
		writeAPIError(w, http.StatusServiceUnavailable, "qBittorrent synchronization has stopped.")
		return
	}
	if r.Context().Err() != nil {
		<-browser.gate
		return
	}
	data, err := browser.reply(requestedRID(r))
	<-browser.gate
	if r.Context().Err() != nil {
		return
	}
	if browser.ctx.Err() != nil {
		writeAPIError(w, http.StatusServiceUnavailable, "qBittorrent synchronization has stopped.")
		return
	}
	if errors.Is(err, context.DeadlineExceeded) {
		writeAPIError(w, http.StatusGatewayTimeout, "qBittorrent took too long to respond.")
		return
	}
	if err != nil {
		writeAPIError(w, http.StatusBadGateway, "Could not load qBittorrent synchronization data.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

func requestedRID(r *http.Request) int64 {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["rid"]) != 1 {
		return 0
	}
	rid, err := strconv.ParseInt(query["rid"][0], 10, 32)
	if err != nil || rid < firstBrowserRID {
		return 0
	}
	return rid
}

func (browser *browserSync) reply(rid int64) ([]byte, error) {
	browser.refresh(browser.interval)
	if browser.pollError != nil {
		return nil, browser.pollError
	}
	if rid == browser.rid {
		return json.Marshal(struct {
			RID int64 `json:"rid"`
		}{browser.rid})
	}
	for index, update := range browser.history {
		if update.from == rid {
			if delta, ok := mergeBrowserUpdates(browser.rid, browser.history[index:]); ok {
				return json.Marshal(delta)
			}
			break
		}
	}
	if browser.full != nil {
		return browser.full, nil
	}

	browser.syncer.stateMu.RLock()
	snapshot := browser.syncer.state
	snapshot.RID = browser.rid
	contents, err := json.Marshal(MainData{Snapshot: snapshot, FullUpdate: true})
	browser.syncer.stateMu.RUnlock()
	if err == nil {
		browser.full = contents
	}
	return contents, err
}

// refresh runs under the browser gate, so browsers, search, and monitoring share one upstream RID.
func (browser *browserSync) refresh(interval time.Duration) {
	if time.Since(browser.lastPollAt) < interval {
		return
	}
	_, data, err := browser.syncer.poll(browser.ctx)
	at := time.Now()
	browser.lastPollAt = at
	browser.pollError = err
	if err == nil && (data.FullUpdate || hasChanges(data)) {
		browser.publish(data)
	}
	if browser.ctx.Err() == nil && browser.observe != nil {
		browser.observe(data, at, err)
	}
}

func hasChanges(data MainData) bool {
	return len(data.Torrents)+len(data.TorrentsRemoved)+len(data.Categories)+len(data.CategoriesRemoved)+
		len(data.Trackers)+len(data.TrackersRemoved)+len(data.Tags)+len(data.TagsRemoved)+len(data.ServerState) > 0
}

func (browser *browserSync) publish(data MainData) {
	previous := browser.rid
	if browser.rid >= maxBrowserRID {
		browser.rid = initialBrowserRID()
	} else {
		browser.rid++
	}
	browser.full = nil
	if data.FullUpdate || previous >= maxBrowserRID || data.wireSize > maxBrowserHistorySize {
		browser.history = nil
		browser.historySize = 0
		return
	}

	browser.history = append(browser.history, browserUpdate{from: previous, data: data})
	browser.historySize += data.wireSize
	for len(browser.history) > maxBrowserHistory || browser.historySize > maxBrowserHistorySize {
		browser.historySize -= browser.history[0].data.wireSize
		browser.history[0] = browserUpdate{}
		browser.history = browser.history[1:]
	}
}

type browserDelta struct {
	RID               int64               `json:"rid"`
	Torrents          map[string]Fields   `json:"torrents,omitempty"`
	TorrentsRemoved   []string            `json:"torrents_removed,omitempty"`
	Categories        map[string]Fields   `json:"categories,omitempty"`
	CategoriesRemoved []string            `json:"categories_removed,omitempty"`
	Trackers          map[string][]string `json:"trackers,omitempty"`
	TrackersRemoved   []string            `json:"trackers_removed,omitempty"`
	Tags              []string            `json:"tags,omitempty"`
	TagsRemoved       []string            `json:"tags_removed,omitempty"`
	ServerState       Fields              `json:"server_state,omitempty"`
}

func mergeBrowserUpdates(rid int64, history []browserUpdate) (browserDelta, bool) {
	state := Snapshot{
		Torrents:    make(map[string]Fields),
		Categories:  make(map[string]Fields),
		Trackers:    make(map[string][]string),
		ServerState: make(Fields),
	}
	torrentsRemoved := make(map[string]struct{})
	categoriesRemoved := make(map[string]struct{})
	trackersRemoved := make(map[string]struct{})
	tagsRemoved := make(map[string]struct{})
	for _, update := range history {
		data := update.data
		// A sparse field patch cannot describe replacing a record removed after this RID.
		if updateRemovals(torrentsRemoved, maps.Keys(data.Torrents), data.TorrentsRemoved) ||
			updateRemovals(categoriesRemoved, maps.Keys(data.Categories), data.CategoriesRemoved) {
			return browserDelta{}, false
		}
		updateRemovals(trackersRemoved, maps.Keys(data.Trackers), data.TrackersRemoved)
		updateRemovals(tagsRemoved, slices.Values(data.Tags), data.TagsRemoved)
		applyMainData(&state, data)
	}
	return browserDelta{
		RID:               rid,
		Torrents:          state.Torrents,
		TorrentsRemoved:   slices.Sorted(maps.Keys(torrentsRemoved)),
		Categories:        state.Categories,
		CategoriesRemoved: slices.Sorted(maps.Keys(categoriesRemoved)),
		Trackers:          state.Trackers,
		TrackersRemoved:   slices.Sorted(maps.Keys(trackersRemoved)),
		Tags:              state.Tags,
		TagsRemoved:       slices.Sorted(maps.Keys(tagsRemoved)),
		ServerState:       state.ServerState,
	}, true
}

func updateRemovals(removed map[string]struct{}, added func(func(string) bool), deleted []string) bool {
	restored := false
	for key := range added {
		if _, exists := removed[key]; exists {
			delete(removed, key)
			restored = true
		}
	}
	for _, key := range deleted {
		removed[key] = struct{}{}
	}
	return restored
}
