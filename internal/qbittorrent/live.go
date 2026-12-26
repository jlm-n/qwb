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
	browser := live.browser
	select {
	case browser.gate <- struct{}{}:
		defer func() { <-browser.gate }()
	case <-ctx.Done():
		return Snapshot{}, ctx.Err()
	case <-browser.ctx.Done():
		return Snapshot{}, browser.ctx.Err()
	}
	browser.refresh(live.interval())
	if browser.pollError != nil {
		return Snapshot{}, browser.pollError
	}
	snapshot, ok := browser.syncer.Current()
	if !ok {
		return Snapshot{}, errors.New("qBittorrent snapshot is unavailable")
	}
	return snapshot, nil
}
