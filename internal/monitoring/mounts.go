package monitoring

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const mountTimeout = 800 * time.Millisecond

type mountSource struct {
	label, path string
	optional    bool
}

func mountSources(options Options) ([]mountSource, error) {
	var sources []mountSource
	index := make(map[string]int)
	save := func(source mountSource) {
		if previous, exists := index[source.path]; exists {
			sources[previous] = source
		} else {
			index[source.path] = len(sources)
			sources = append(sources, source)
		}
	}
	for _, root := range []struct{ label, path, fallback string }{
		{"Movies", options.MoviesDir, "/movies"}, {"TV Shows", options.TVShowsDir, "/tvshows"},
	} {
		configured := strings.TrimSpace(root.path)
		path := configured
		if path == "" {
			path = root.fallback
		}
		absolute, err := filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		save(mountSource{label: root.label, path: absolute, optional: configured == ""})
	}
	if configured := strings.TrimSpace(options.MountsJSON); configured != "" {
		var values []struct{ Label, Path string }
		if err := json.Unmarshal([]byte(configured), &values); err != nil || values == nil {
			return nil, errors.New("QWB_MONITORING_MOUNTS must be a JSON array of labeled absolute paths")
		}
		for _, entry := range values {
			label, path := strings.TrimSpace(entry.Label), strings.TrimSpace(entry.Path)
			if label == "" || !filepath.IsAbs(path) {
				return nil, errors.New("every QWB_MONITORING_MOUNTS entry must have a label and an absolute path")
			}
			save(mountSource{label: label, path: filepath.Clean(path)})
		}
	}
	return sources, nil
}

type mountBatch struct {
	done   chan struct{}
	minute int64
	mounts []Mount
}

type mountRead struct {
	done  chan struct{}
	mount *Mount
}

type mountReader struct {
	now     func() time.Time
	sources []mountSource

	mu      sync.Mutex
	batch   *mountBatch
	pending map[string]*mountRead
}

func newMountReader(options Options) (*mountReader, error) {
	sources, err := mountSources(options)
	if err != nil {
		return nil, err
	}
	return &mountReader{now: options.Now, sources: sources, pending: make(map[string]*mountRead)}, nil
}

func (reader *mountReader) begin() *mountBatch {
	reader.mu.Lock()
	defer reader.mu.Unlock()
	start := bucketStart(reader.now().UnixMilli(), minute)
	if reader.batch != nil && reader.batch.minute == start {
		return reader.batch
	}
	batch := &mountBatch{done: make(chan struct{}), minute: start}
	reader.batch = batch
	go reader.collect(batch)
	return batch
}

func (reader *mountReader) sample(source mountSource) *mountRead {
	reader.mu.Lock()
	defer reader.mu.Unlock()
	if pending := reader.pending[source.path]; pending != nil {
		return pending
	}
	pending := &mountRead{done: make(chan struct{})}
	reader.pending[source.path] = pending
	go func() {
		total, used, available, err := mountBytes(source.path)
		at := reader.now().UnixMilli()
		if err == nil {
			pending.mount = &Mount{Label: source.label, Path: source.path, SampledAt: &at,
				TotalBytes: &total, UsedBytes: &used, AvailableBytes: &available}
		} else if !source.optional {
			pending.mount = &Mount{Label: source.label, Path: source.path, SampledAt: &at}
		}
		reader.mu.Lock()
		delete(reader.pending, source.path)
		close(pending.done)
		reader.mu.Unlock()
	}()
	return pending
}

func (reader *mountReader) collect(batch *mountBatch) {
	pending := make([]*mountRead, 0, len(reader.sources))
	for _, source := range reader.sources {
		pending = append(pending, reader.sample(source))
	}
	ctx, cancel := context.WithTimeout(context.Background(), mountTimeout)
	defer cancel()
	mounts := make([]Mount, 0, len(pending))
	for index, call := range pending {
		select {
		case <-call.done:
		case <-ctx.Done():
		}
		select {
		case <-call.done:
			if call.mount != nil {
				mounts = append(mounts, *call.mount)
			}
		default:
			if source := reader.sources[index]; !source.optional {
				at := reader.now().UnixMilli()
				mounts = append(mounts, Mount{Label: source.label, Path: source.path, SampledAt: &at})
			}
		}
	}
	batch.mounts = mounts
	close(batch.done)
}

func (reader *mountReader) read(ctx context.Context) ([]Mount, error) {
	batch := reader.begin()
	select {
	case <-batch.done:
		return batch.mounts, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
