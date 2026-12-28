package qbittorrent

import (
	"context"
	"errors"
	"net/http"
	"time"
)

// LiveOptions configures the shared browser cursor and optional idle samples.
type LiveOptions struct {
	Interval, IdleInterval, ActiveWindow time.Duration
	Observe                              func(MainData, time.Time, error)
}

type Live struct {
	browser            *browserSync
	handler            http.Handler
	cancel             context.CancelFunc
	done               chan struct{}
	idle, activeWindow time.Duration
}

var errSnapshotUnavailable = errors.New("qBittorrent snapshot is unavailable")

func (client *Client) Live(ctx context.Context, options LiveOptions) *Live {
	ctx, cancel := context.WithCancel(ctx)
	browser := newBrowserSync(ctx, client, options.Interval)
	browser.observe = options.Observe
	live := &Live{browser: browser, handler: client.liveHandler(browser), cancel: cancel, done: make(chan struct{}),
		idle: options.IdleInterval, activeWindow: options.ActiveWindow}
	if options.IdleInterval > 0 {
		go live.poll()
	} else {
		close(live.done)
	}
	return live
}

func (live *Live) Handler() http.Handler { return live.handler }

func (live *Live) Close() {
	live.cancel()
	<-live.done
}

func (browser *browserSync) noteActivity() {
	browser.activity.Store(time.Now().UnixNano())
	select {
	case browser.activityChanged <- struct{}{}:
	default:
	}
}

func (live *Live) interval() time.Duration {
	browser := live.browser
	if live.idle <= 0 || time.Since(time.Unix(0, browser.activity.Load())) < live.activeWindow {
		return browser.interval
	}
	return live.idle
}

func (live *Live) poll() {
	defer close(live.done)
	browser := live.browser
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-timer.C:
		case <-browser.activityChanged:
		case <-browser.ctx.Done():
			return
		}
		select {
		case browser.gate <- struct{}{}:
			browser.refresh(live.interval())
			delay := max(time.Millisecond, live.interval()-time.Since(browser.lastPollAt))
			<-browser.gate
			timer.Reset(delay)
		case <-browser.ctx.Done():
			return
		}
	}
}

// Snapshot reuses current state and seeds it on demand when needed.
func (live *Live) Snapshot(ctx context.Context) (Snapshot, error) {
	release, err := live.acquireSnapshot(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	defer release()
	snapshot, ok := live.browser.syncer.Current()
	if !ok {
		return Snapshot{}, errSnapshotUnavailable
	}
	return snapshot, nil
}

// CachedTorrentHashes copies only torrent identifiers and never triggers an upstream poll.
func (live *Live) CachedTorrentHashes() map[string]struct{} {
	syncer := live.browser.syncer
	syncer.stateMu.RLock()
	defer syncer.stateMu.RUnlock()
	if live.browser.ctx.Err() != nil || !syncer.stateAvailable {
		return nil
	}
	return syncer.state.TorrentHashes()
}

// Torrent reads one torrent from the same refreshed state used by Snapshot.
func (live *Live) Torrent(ctx context.Context, hash string) (Fields, bool, error) {
	release, err := live.acquireSnapshot(ctx)
	if err != nil {
		return nil, false, err
	}
	defer release()
	syncer := live.browser.syncer
	syncer.stateMu.RLock()
	defer syncer.stateMu.RUnlock()
	if syncer.state.RID == 0 {
		return nil, false, errSnapshotUnavailable
	}
	fields, exists := syncer.state.Torrents[hash]
	if !exists {
		return nil, false, nil
	}
	return cloneFields(fields), true, nil
}

func (live *Live) acquireSnapshot(ctx context.Context) (func(), error) {
	browser := live.browser
	select {
	case browser.gate <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-browser.ctx.Done():
		return nil, browser.ctx.Err()
	}
	browser.refresh(live.interval())
	if err := browser.pollError; err != nil {
		<-browser.gate
		return nil, err
	}
	return func() { <-browser.gate }, nil
}
