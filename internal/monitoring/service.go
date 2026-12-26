package monitoring

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

type cachedHistory struct {
	last    int64
	buckets []sampledBucket
}

// Service owns the monitoring schema and consumes successful upstream qBittorrent polls.
type Service struct {
	database  *sql.DB
	inventory *inventoryReader
	mounts    *mountReader
	now       func() time.Time
	maxGap    int64

	mu            sync.Mutex
	closed        bool
	connection    Connection
	current       *Current
	baseline      trafficBaseline
	baselineDirty bool
	gauges        torrentGauges
	pending       *sampledBucket
	mountBatch    *mountBatch
	history       map[string]cachedHistory
	prunedBefore  map[string]int64
}

func Open(options Options) (*Service, error) {
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.MaxSampleGap <= 0 {
		options.MaxSampleGap = time.Minute
	}
	path := strings.TrimSpace(options.DatabasePath)
	if path == "" {
		path = ".qwb-library/monitoring.sqlite"
	}
	mounts, err := newMountReader(options)
	if err != nil {
		return nil, err
	}
	at := options.Now().UnixMilli()
	database, baseline, err := openHistory(path, at)
	if err != nil {
		return nil, err
	}
	inventory, err := openInventory(options)
	if err != nil {
		_ = database.Close()
		return nil, err
	}
	service := &Service{
		database: database, inventory: inventory, mounts: mounts, now: options.Now,
		maxGap: options.MaxSampleGap.Milliseconds(), baseline: baseline,
		history: make(map[string]cachedHistory), prunedBefore: make(map[string]int64),
	}
	if err := service.prune(at); err != nil {
		_ = service.Close()
		return nil, err
	}
	return service, nil
}

// Observe accepts each successful upstream sample, including unchanged polls.
func (service *Service) Observe(data qbittorrent.MainData, when time.Time) error {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.closed {
		return nil
	}
	at := when.UnixMilli()
	if at < 0 || (service.baseline.At != nil && at < *service.baseline.At) || (!data.FullUpdate && !service.gauges.baseline) {
		return nil
	}
	service.connection = Connection{Connected: true, LastSampleAt: &at}
	if err := service.openMinute(at); err != nil {
		return err
	}
	baseline := service.baseline
	if baseline.At == nil || at-*baseline.At > service.maxGap {
		baseline = trafficBaseline{}
	}
	fields := data.ServerState
	download, downloadBaseline := measureTraffic(baseline.Download, counterField(fields, "alltime_dl"), counterField(fields, "dl_info_data"), !data.FullUpdate)
	upload, uploadBaseline := measureTraffic(baseline.Upload, counterField(fields, "alltime_ul"), counterField(fields, "up_info_data"), !data.FullUpdate)
	service.baseline = trafficBaseline{At: &at, Download: downloadBaseline, Upload: uploadBaseline}
	service.baselineDirty = true

	current := Current{TorrentCounts: service.gauges.apply(data)}
	if service.current != nil {
		current.DownloadSpeed = service.current.DownloadSpeed
		current.UploadSpeed = service.current.UploadSpeed
	}
	current.DownloadSpeed = observedSpeed(fields, "dl_info_speed", current.DownloadSpeed, data.FullUpdate)
	current.UploadSpeed = observedSpeed(fields, "up_info_speed", current.UploadSpeed, data.FullUpdate)
	service.current = &current

	bucket := service.pending
	bucket.samples++
	bucket.downloadBytes = addBytes(bucket.downloadBytes, download)
	bucket.uploadBytes = addBytes(bucket.uploadBytes, upload)
	bucket.downloadSpeed = mergeSpeeds(bucket.downloadSpeed, speedReading(current.DownloadSpeed))
	bucket.uploadSpeed = mergeSpeeds(bucket.uploadSpeed, speedReading(current.UploadSpeed))
	bucket.TorrentCounts = current.TorrentCounts
	bucket.gaugeAt = at
	return nil
}

// MarkDisconnected severs traffic continuity while preserving the last good sample.
func (service *Service) MarkDisconnected(message string) error {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.closed {
		return nil
	}
	if message == "" {
		message = "Could not reach qBittorrent."
	}
	service.connection.Connected = false
	service.connection.Error = &message
	if service.baseline.At != nil {
		service.baseline = trafficBaseline{}
		service.baselineDirty = true
	}
	return service.flush()
}

// Maintain flushes completed minutes and enforces each granularity's retention window.
func (service *Service) Maintain() error {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.closed {
		return nil
	}
	return service.maintain(service.now().UnixMilli())
}

func (service *Service) maintain(at int64) error {
	if (service.pending != nil && service.pending.start < bucketStart(at, minute)) ||
		(service.pending == nil && service.baselineDirty) {
		if err := service.flush(); err != nil {
			return err
		}
	}
	return service.prune(at)
}

func (service *Service) openMinute(at int64) error {
	start := bucketStart(at, minute)
	if service.pending != nil && service.pending.start == start {
		return nil
	}
	if err := service.flush(); err != nil {
		return err
	}
	if err := service.prune(at); err != nil {
		return err
	}
	service.pending = &sampledBucket{start: start, gaugeAt: at}
	service.mountBatch = service.mounts.begin()
	return nil
}

func (service *Service) updateMounts(mounts []Mount) {
	bucket := service.pending
	if bucket == nil {
		return
	}
	latest := int64(-1)
	for _, mount := range mounts {
		if mount.SampledAt != nil {
			latest = max(latest, *mount.SampledAt)
		}
	}
	if latest >= bucket.start && bucketStart(latest, minute) == bucket.start && (bucket.mountAt == nil || latest >= *bucket.mountAt) {
		bucket.mounts = mounts
		bucket.mountAt = &latest
	}
}

func (service *Service) flush() error {
	if service.pending == nil && !service.baselineDirty {
		return nil
	}
	if service.mountBatch != nil {
		select {
		case <-service.mountBatch.done:
			service.updateMounts(service.mountBatch.mounts)
		default:
		}
	}
	if err := persist(service.database, service.pending, service.baseline); err != nil {
		return err
	}
	service.pending = nil
	service.mountBatch = nil
	service.baselineDirty = false
	clear(service.history)
	return nil
}

func (service *Service) prune(at int64) error {
	changed := false
	for _, window := range windows {
		if saved, exists := service.prunedBefore[window.period]; !exists || saved != window.first(at) {
			changed = true
		}
	}
	if !changed {
		return nil
	}
	tx, err := service.database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, window := range windows {
		first := window.first(at)
		if saved, exists := service.prunedBefore[window.period]; exists && saved == first {
			continue
		}
		if _, err := tx.Exec("DELETE FROM "+window.table+" WHERE start < ?", first); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	for _, window := range windows {
		first := window.first(at)
		if saved, exists := service.prunedBefore[window.period]; !exists || saved != first {
			delete(service.history, window.period)
			service.prunedBefore[window.period] = first
		}
	}
	return nil
}

func (service *Service) report(ctx context.Context, window window) (Report, error) {
	mounts, err := service.mounts.read(ctx)
	if err != nil {
		return Report{}, err
	}
	unassociated, err := service.inventory.report(ctx, service.now())
	if err != nil {
		return Report{}, err
	}
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.closed {
		return Report{}, errors.New("monitoring storage is closed")
	}
	service.updateMounts(mounts)
	at := service.now().UnixMilli()
	if err := service.maintain(at); err != nil {
		return Report{}, err
	}
	first, last := window.first(at), bucketStart(at, window.width)
	cached, exists := service.history[window.period]
	if !exists || cached.last != last {
		buckets, err := readBuckets(ctx, service.database, window, at)
		if err != nil {
			return Report{}, err
		}
		cached = cachedHistory{last: last, buckets: buckets}
		service.history[window.period] = cached
	}
	buckets := make([]Bucket, 0, len(cached.buckets)+1)
	for _, bucket := range cached.buckets {
		buckets = append(buckets, bucket.report())
	}
	if pending := service.pending; pending != nil && pending.start >= first && pending.start <= bucketStart(at, minute) {
		bucket := *pending
		bucket.start = bucketStart(bucket.start, window.width)
		index := len(buckets) - 1
		if index >= 0 && buckets[index].Start == bucket.start {
			buckets[index] = mergeBucket(cached.buckets[index], bucket).report()
		} else {
			buckets = append(buckets, bucket.report())
		}
	}
	return Report{
		Period: window.period, Connection: service.connection, Current: service.current,
		Buckets: buckets, Mounts: mounts, Unassociated: unassociated,
	}, nil
}

// Handler serves the authenticated monitoring endpoint when mounted by the application.
func (service *Service) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path != "/api/monitoring/v1" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
			return
		}
		query, err := url.ParseQuery(r.URL.RawQuery)
		period := query["period"]
		if err != nil || len(period) > 1 {
			writeError(w, http.StatusBadRequest, "Choose minute, hour, or day.")
			return
		}
		if len(period) == 0 {
			period = []string{"minute"}
		}
		for _, window := range windows {
			if window.period != period[0] {
				continue
			}
			report, err := service.report(r.Context(), window)
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "Could not load monitoring data. Check the QWB server logs.")
				return
			}
			_ = json.NewEncoder(w).Encode(report)
			return
		}
		writeError(w, http.StatusBadRequest, "Choose minute, hour, or day.")
	})
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
}

func (service *Service) Close() error {
	service.mu.Lock()
	defer service.mu.Unlock()
	if service.closed {
		return nil
	}
	service.closed = true
	err := service.flush()
	if service.inventory != nil {
		err = errors.Join(err, service.inventory.database.Close())
	}
	return errors.Join(err, service.database.Close())
}
