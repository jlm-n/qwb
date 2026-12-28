package monitoring

import (
	"time"

	"github.com/jlm-n/qwb/internal/library"
)

// Options controls the monitoring database and its read-only inventory and mount sources.
type Options struct {
	DatabasePath  string
	InventoryPath string
	MoviesDir     string
	TVShowsDir    string
	MountsJSON    string
	MaxSampleGap  time.Duration
	Now           func() time.Time

	// InventoryRefresh controls the age at which saved inventory counts become stale.
	InventoryRefresh library.InventoryRefreshIntervals

	// QBittorrentURL is the WebUI base used to validate saved torrent associations.
	QBittorrentURL string
}

type Connection struct {
	Connected    bool    `json:"connected"`
	LastSampleAt *int64  `json:"lastSampleAt"`
	Error        *string `json:"error"`
}

type TorrentCounts struct {
	TotalTorrents int            `json:"totalTorrents"`
	ErrorTorrents int            `json:"errorTorrents"`
	States        map[string]int `json:"states"`
}

type Current struct {
	TorrentCounts
	DownloadSpeed *int64 `json:"downloadSpeed"`
	UploadSpeed   *int64 `json:"uploadSpeed"`
}

type SpeedStats struct {
	Minimum int64   `json:"minimum"`
	Average float64 `json:"average"`
	Maximum int64   `json:"maximum"`
}

type Bucket struct {
	TorrentCounts
	Start         int64       `json:"start"`
	Samples       int64       `json:"samples"`
	DownloadBytes *int64      `json:"downloadBytes"`
	UploadBytes   *int64      `json:"uploadBytes"`
	DownloadSpeed *SpeedStats `json:"downloadSpeed"`
	UploadSpeed   *SpeedStats `json:"uploadSpeed"`
	Mounts        []Mount     `json:"mounts,omitempty"`
}

type Mount struct {
	Label          string `json:"label"`
	Path           string `json:"path"`
	SampledAt      *int64 `json:"sampledAt"`
	TotalBytes     *int64 `json:"totalBytes"`
	UsedBytes      *int64 `json:"usedBytes"`
	AvailableBytes *int64 `json:"availableBytes"`
}

type Unassociated struct {
	Bytes     int64  `json:"bytes"`
	FileCount int64  `json:"fileCount"`
	AsOf      *int64 `json:"asOf"`
	Stale     bool   `json:"stale"`
}

type Report struct {
	Period       string        `json:"period"`
	Connection   Connection    `json:"connection"`
	Current      *Current      `json:"current"`
	Buckets      []Bucket      `json:"buckets"`
	Mounts       []Mount       `json:"mounts"`
	Unassociated *Unassociated `json:"unassociated"`
}

type window struct {
	period string
	table  string
	width  int64
	length int64
}

const minute = int64(time.Minute / time.Millisecond)

var windows = [...]window{
	{period: "minute", table: "monitoring_minutes", width: minute, length: 1_440},
	{period: "hour", table: "monitoring_hours", width: minute * 60, length: 168},
	{period: "day", table: "monitoring_days", width: minute * 60 * 24, length: 60},
}

func bucketStart(at, width int64) int64 {
	return at - at%width
}

func (window window) first(at int64) int64 {
	return bucketStart(at, window.width) - (window.length-1)*window.width
}

type speedSample struct {
	minimum, maximum int64
	sum              float64
	count            int64
}

func (sample *speedSample) stats() *SpeedStats {
	if sample == nil || sample.count == 0 {
		return nil
	}
	return &SpeedStats{Minimum: sample.minimum, Maximum: sample.maximum, Average: sample.sum / float64(sample.count)}
}

type sampledBucket struct {
	TorrentCounts
	start, samples             int64
	downloadBytes, uploadBytes *int64
	downloadSpeed, uploadSpeed *speedSample
	mounts                     []Mount
	gaugeAt                    int64
	mountAt                    *int64
}

func (sample sampledBucket) report() Bucket {
	return Bucket{
		TorrentCounts: sample.TorrentCounts, Start: sample.start, Samples: sample.samples,
		DownloadBytes: sample.downloadBytes, UploadBytes: sample.uploadBytes,
		DownloadSpeed: sample.downloadSpeed.stats(), UploadSpeed: sample.uploadSpeed.stats(), Mounts: sample.mounts,
	}
}

func mergeBucket(previous, sample sampledBucket) sampledBucket {
	merged := previous
	merged.samples += sample.samples
	merged.downloadBytes = addBytes(previous.downloadBytes, sample.downloadBytes)
	merged.uploadBytes = addBytes(previous.uploadBytes, sample.uploadBytes)
	merged.downloadSpeed = mergeSpeeds(previous.downloadSpeed, sample.downloadSpeed)
	merged.uploadSpeed = mergeSpeeds(previous.uploadSpeed, sample.uploadSpeed)
	if sample.gaugeAt >= previous.gaugeAt {
		merged.TorrentCounts = sample.TorrentCounts
		merged.gaugeAt = sample.gaugeAt
	}
	if sample.mountAt != nil && (previous.mountAt == nil || *sample.mountAt >= *previous.mountAt) {
		merged.mountAt = sample.mountAt
		merged.mounts = sample.mounts
	}
	return merged
}

func addBytes(left, right *int64) *int64 {
	switch {
	case left == nil:
		return right
	case right == nil:
		return left
	default:
		sum := *left + *right
		return &sum
	}
}

func speedReading(value *int64) *speedSample {
	if value == nil {
		return nil
	}
	return &speedSample{minimum: *value, maximum: *value, sum: float64(*value), count: 1}
}

func mergeSpeeds(left, right *speedSample) *speedSample {
	switch {
	case left == nil:
		return right
	case right == nil:
		return left
	default:
		return &speedSample{
			minimum: min(left.minimum, right.minimum), maximum: max(left.maximum, right.maximum),
			sum: left.sum + right.sum, count: left.count + right.count,
		}
	}
}
