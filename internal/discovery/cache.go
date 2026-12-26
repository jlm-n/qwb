package discovery

import (
	"context"
	"errors"
	"sync"
	"time"
)

var errCacheBusy = errors.New("TMDB request cache is busy")

type cacheEntry[V any] struct {
	done    chan struct{}
	value   V
	err     error
	expires time.Time
	started uint64
}

type ttlCache[K comparable, V any] struct {
	mu      sync.Mutex
	entries map[K]*cacheEntry[V]
	limit   int
	now     func() time.Time
	count   uint64
}

func newCache[K comparable, V any](limit int, now func() time.Time) *ttlCache[K, V] {
	return &ttlCache[K, V]{entries: make(map[K]*cacheEntry[V]), limit: limit, now: now}
}

func (c *ttlCache[K, V]) get(ctx context.Context, key K, fetch func(context.Context) (V, time.Duration, error)) (V, error) {
	var zero V
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	c.mu.Lock()
	entry := c.entries[key]
	if entry != nil && !entry.expires.IsZero() && !c.now().Before(entry.expires) {
		delete(c.entries, key)
		entry = nil
	}
	if entry == nil {
		if !c.makeRoom() {
			c.mu.Unlock()
			return zero, errCacheBusy
		}
		c.count++
		entry = &cacheEntry[V]{done: make(chan struct{}), started: c.count}
		c.entries[key] = entry
		go c.fetch(context.WithoutCancel(ctx), key, entry, fetch)
	}
	c.mu.Unlock()
	select {
	case <-entry.done:
		return entry.value, entry.err
	case <-ctx.Done():
		return zero, ctx.Err()
	}
}

// makeRoom is called under the cache mutex. In-flight requests stay shared until they finish.
func (c *ttlCache[K, V]) makeRoom() bool {
	if len(c.entries) < c.limit {
		return true
	}
	var key K
	var oldest *cacheEntry[V]
	for candidateKey, candidate := range c.entries {
		if !candidate.expires.IsZero() && (oldest == nil || candidate.started < oldest.started) {
			key, oldest = candidateKey, candidate
		}
	}
	if oldest == nil {
		return false
	}
	delete(c.entries, key)
	return true
}

func (c *ttlCache[K, V]) fetch(ctx context.Context, key K, entry *cacheEntry[V], fetch func(context.Context) (V, time.Duration, error)) {
	value, lifetime, err := fetch(ctx)
	c.mu.Lock()
	entry.value, entry.err = value, err
	if err != nil {
		delete(c.entries, key)
	} else {
		entry.expires = c.now().Add(lifetime)
	}
	close(entry.done)
	c.mu.Unlock()
}
