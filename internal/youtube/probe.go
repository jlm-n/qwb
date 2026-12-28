package youtube

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxProbeOutput = 4 << 20
const maxProbeError = 8 << 10

type ProbeResult struct {
	Title        string
	ThumbnailURL string
	Videos       []Video
	channelID    string
}

type probeThumbnail struct {
	URL        string  `json:"url"`
	ID         string  `json:"id"`
	Width      int     `json:"width"`
	Height     int     `json:"height"`
	Preference float64 `json:"preference"`
}

type probeImages struct {
	Thumbnail  string           `json:"thumbnail"`
	Thumbnails []probeThumbnail `json:"thumbnails"`
}

type limitedBuffer struct {
	buffer bytes.Buffer
	limit  int
	capped bool
}

func (b *limitedBuffer) Write(data []byte) (int, error) {
	toKeep := min(len(data), b.limit-b.buffer.Len())
	b.capped = b.capped || toKeep < len(data)
	_, _ = b.buffer.Write(data[:toKeep])
	return len(data), nil
}

func probeArgs(sourceURL string, limit int) []string {
	return []string{
		"--ignore-config",
		"--no-plugin-dirs",
		"--no-cache-dir",
		"--skip-download",
		"--simulate",
		"--flat-playlist",
		"--extractor-args", "youtubetab:approximate_date",
		"--dump-single-json",
		"--playlist-end", strconv.Itoa(limit),
		"--", sourceURL,
	}
}

func runProbe(ctx context.Context, binary, sourceURL string, limit int, client *http.Client) (ProbeResult, error) {
	canonical, kind, err := normalizeSource(sourceURL)
	if err != nil {
		return ProbeResult{}, err
	}
	if limit < 1 || limit > maxLimit {
		return ProbeResult{}, errInvalidLimit
	}
	data, err := probeJSON(ctx, binary, canonical, limit)
	if err != nil {
		return ProbeResult{}, err
	}
	result, err := parseProbeResult(data, kind)
	if err != nil {
		return ProbeResult{}, err
	}
	result.Videos = result.Videos[:min(len(result.Videos), limit)]
	loadOriginalTitles(ctx, client, canonical, kind, &result)
	return result, nil
}

func probeJSON(ctx context.Context, binary, canonical string, limit int) ([]byte, error) {
	cmd := exec.CommandContext(ctx, binary, probeArgs(canonical, limit)...)
	cmd.WaitDelay = 3 * time.Second
	stdout := limitedBuffer{limit: maxProbeOutput}
	stderr := limitedBuffer{limit: maxProbeError}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if len(bytes.TrimSpace(stderr.buffer.Bytes())) > 0 {
			return nil, fmt.Errorf("yt-dlp: %s", compactError(stderr.buffer.String()))
		}
		return nil, fmt.Errorf("yt-dlp verification failed: %w", err)
	}
	if stdout.capped {
		return nil, errors.New("YouTube verification returned too much data.")
	}
	return stdout.buffer.Bytes(), nil
}

func parseProbeResult(data []byte, kind string) (ProbeResult, error) {
	var result struct {
		probeImages
		ChannelID        string `json:"channel_id"`
		PlaylistCount    int    `json:"playlist_count"`
		RequestedEntries []int  `json:"requested_entries"`
		Entries          *[]struct {
			probeImages
			ID               string  `json:"id"`
			PlaylistIndex    int     `json:"playlist_index"`
			UploadDate       string  `json:"upload_date"`
			ReleaseDate      string  `json:"release_date"`
			Timestamp        float64 `json:"timestamp"`
			ReleaseTimestamp float64 `json:"release_timestamp"`
			Duration         float64 `json:"duration"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(data, &result); err != nil || result.Entries == nil {
		return ProbeResult{}, errors.New("YouTube verification returned an invalid source list.")
	}
	output := ProbeResult{ThumbnailURL: result.probeImages.forKind(kind), channelID: result.ChannelID}
	for i, entry := range *result.Entries {
		index := entry.PlaylistIndex
		// In flat JSON, yt-dlp can emit playlist indices beside the entries
		// rather than on each entry. A complete playlist omits that array.
		if index == 0 && kind == "playlist" {
			if len(result.RequestedEntries) == len(*result.Entries) {
				index = result.RequestedEntries[i]
			} else if len(result.RequestedEntries) == 0 && result.PlaylistCount == len(*result.Entries) {
				index = i + 1
			}
		}
		video := Video{ID: entry.ID, ThumbnailURL: entry.probeImages.forKind("video"), YouTubeIndex: max(0, index)}
		// The flat extractor estimates timestamp from relative text. Only use
		// release_timestamp as a precise time for ordering same-day episodes.
		if entry.ReleaseTimestamp > 0 && entry.ReleaseTimestamp < maxPublicationTimestamp {
			video.PublishedTimestamp = int64(entry.ReleaseTimestamp)
		}
		video.AirDate = videoDate(entry.ReleaseDate, entry.ReleaseTimestamp)
		if video.AirDate == "" {
			video.AirDate = videoDate(entry.UploadDate, 0)
		}
		if video.AirDate == "" {
			video.AirDate = videoDate("", entry.Timestamp)
			video.DateApproximate = video.AirDate != ""
		}
		if entry.Duration > 0 && entry.Duration <= maxVideoDuration {
			video.Duration = int(math.Round(entry.Duration))
		}
		output.Videos = append(output.Videos, video)
	}
	return output, nil
}

const (
	maxVideoDuration        = 365 * 24 * 60 * 60
	maxPublicationTimestamp = 253402300800
)

func videoDate(date string, timestamp float64) string {
	if day, err := time.Parse("20060102", date); err == nil && day.Year() > 0 {
		return day.Format(time.DateOnly)
	}
	if timestamp > 0 && timestamp < maxPublicationTimestamp {
		return time.Unix(int64(timestamp), 0).UTC().Format(time.DateOnly)
	}
	return ""
}

func safeThumbnailURL(raw string) string {
	if len(raw) > 2048 {
		return ""
	}
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Opaque != "" ||
		parsed.Path == "" || strings.ContainsAny(parsed.Path, "\\\x00") {
		return ""
	}
	switch strings.ToLower(parsed.Host) {
	case "i.ytimg.com", "i1.ytimg.com", "i2.ytimg.com", "i3.ytimg.com", "i4.ytimg.com", "i9.ytimg.com",
		"img.youtube.com", "yt3.ggpht.com", "yt3.googleusercontent.com":
		parsed.Fragment = ""
		return parsed.String()
	default:
		return ""
	}
}

func (images probeImages) forKind(kind string) string {
	targetWidth := 320
	if kind == "channel" {
		targetWidth = 96
	}
	var best string
	bestShape, bestDistance := 3, 0
	for _, item := range images.Thumbnails {
		candidate := safeThumbnailURL(item.URL)
		if candidate == "" {
			continue
		}
		shape := item.shapeRank(kind)
		distance := 4096
		if item.Width > 0 {
			distance = max(targetWidth-item.Width, item.Width-targetWidth)
		}
		if shape < bestShape || shape == bestShape && distance < bestDistance {
			best, bestShape, bestDistance = candidate, shape, distance
		}
	}
	if best == "" {
		return safeThumbnailURL(images.Thumbnail)
	}
	return best
}

func (item probeThumbnail) shapeRank(kind string) int {
	id := strings.ToLower(item.ID)
	aspect := 0.0
	if item.Width > 0 && item.Height > 0 {
		aspect = float64(item.Width) / float64(item.Height)
	}
	if kind == "channel" {
		// yt-dlp returns channel avatars and wide banners in one list.
		if strings.Contains(id, "banner") || item.Preference < 0 || aspect > 1.25 {
			return 2
		}
		if strings.Contains(id, "avatar") || aspect >= 0.8 {
			return 0
		}
	} else {
		if strings.Contains(id, "avatar") || (aspect > 0 && aspect < 1.25) {
			return 2
		}
		if aspect >= 1.25 {
			return 0
		}
	}
	return 1
}

func boundedText(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	for limit > 0 && !utf8.RuneStart(value[limit]) {
		limit--
	}
	return value[:limit]
}

func normalizedVideos(videos []Video, limit int) []Video {
	result := make([]Video, 0, min(len(videos), limit))
	seen := map[string]bool{}
	for _, video := range videos[:min(len(videos), limit)] {
		if !videoID.MatchString(video.ID) || seen[video.ID] {
			continue
		}
		seen[video.ID] = true
		video.Title = boundedText(strings.TrimSpace(video.Title), 1000)
		if video.Title == "" {
			video.Title = video.ID
		}
		video.Channel = boundedText(strings.TrimSpace(video.Channel), 200)
		video.URL = watchURL(video.ID)
		video.ThumbnailURL = safeThumbnailURL(video.ThumbnailURL)
		if day, err := time.Parse(time.DateOnly, video.AirDate); err != nil || day.Year() <= 0 {
			video.AirDate = ""
			video.DateApproximate = false
		}
		if video.Duration < 0 || video.Duration > maxVideoDuration {
			video.Duration = 0
		}
		result = append(result, video)
	}
	return result
}
