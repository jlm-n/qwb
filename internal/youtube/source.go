package youtube

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const defaultLimit = 3
const maxLimit = 100
const maxSources = 1000

var (
	errInvalidSource = errors.New("Enter an HTTPS YouTube channel or playlist URL.")
	errUnsupported   = errors.New("This source is outside the YouTube import.")
	errInvalidLimit  = errors.New("The source limit must be between 1 and 100.")
	errInvalidLabel  = errors.New("The source label must be at most 200 bytes.")
	errInterval      = errors.New("The source interval must be between 0 and 31536000 seconds.")
	channelAlias     = regexp.MustCompile("^[\\pL\\pM\\pN._-]{1,120}$")
	channelID        = regexp.MustCompile("^[A-Za-z0-9_-]{3,100}$")
	playlistID       = regexp.MustCompile("^[A-Za-z0-9_-]{2,100}$")
	videoID          = regexp.MustCompile("^[A-Za-z0-9_-]{11}$")
)

type Source struct {
	ID                   int64      `json:"id"`
	URL                  string     `json:"url"`
	Kind                 string     `json:"kind"`
	Label                string     `json:"label"`
	Title                string     `json:"title,omitempty"`
	ThumbnailURL         string     `json:"thumbnailUrl,omitempty"`
	Paused               bool       `json:"paused"`
	Limit                int        `json:"limit"`
	IntervalSeconds      int        `json:"intervalSeconds"`
	LastCheckedAt        *string    `json:"lastCheckedAt"`
	LastSuccessfulAt     *string    `json:"lastSuccessfulAt"`
	LastError            *string    `json:"lastError"`
	VideoCount           int        `json:"videoCount"`
	TVDBMatch            *TVDBMatch `json:"tvdbMatch,omitempty"`
	LocalFolder          string     `json:"localFolder,omitempty"`
	LocalFileCount       int        `json:"localFileCount"`
	LastScanAt           *string    `json:"lastScanAt,omitempty"`
	ScanError            *string    `json:"scanError,omitempty"`
	LastAutomaticCheckAt *string    `json:"lastAutomaticCheckAt,omitempty"`
	NextAutomaticCheckAt *string    `json:"nextAutomaticCheckAt,omitempty"`
	AutomaticError       *string    `json:"automaticError,omitempty"`
	matchRevision        int64
	folderRevision       int64
	scanRevision         int64
	automaticCheckedAt   int64
	automaticBaselined   bool
	automaticRevision    int64
}

func (source Source) automaticEnabled() bool {
	return !source.Paused && source.IntervalSeconds > 0 && source.LocalFolder != ""
}

func (source *Source) setAutomaticDates() {
	source.LastAutomaticCheckAt, source.NextAutomaticCheckAt = nil, nil
	if source.automaticCheckedAt == 0 {
		return
	}
	last := time.Unix(source.automaticCheckedAt, 0).UTC().Format(time.RFC3339)
	source.LastAutomaticCheckAt = &last
	if source.automaticEnabled() {
		next := time.Unix(source.automaticCheckedAt+int64(source.IntervalSeconds), 0).UTC().Format(time.RFC3339)
		source.NextAutomaticCheckAt = &next
	}
}

type sourceInput struct {
	URL             *string `json:"url"`
	Label           *string `json:"label"`
	Paused          *bool   `json:"paused"`
	Limit           *int    `json:"limit"`
	IntervalSeconds *int    `json:"intervalSeconds"`
}

type Video struct {
	ID                 string      `json:"id"`
	Title              string      `json:"title"`
	Channel            string      `json:"channel,omitempty"`
	URL                string      `json:"url"`
	ThumbnailURL       string      `json:"thumbnailUrl,omitempty"`
	AirDate            string      `json:"airDate,omitempty"`
	Duration           int         `json:"duration,omitempty"`
	Archived           bool        `json:"archived"`
	DateApproximate    bool        `json:"dateApproximate,omitempty"`
	SeasonYear         int         `json:"seasonYear,omitempty"`
	LocalFiles         []LocalFile `json:"localFiles,omitempty"`
	YouTubeIndex       int         `json:"-"`
	PublishedTimestamp int64       `json:"-"`
}

func normalizeSource(raw string) (canonical, kind string, err error) {
	if len(raw) > 2048 {
		return "", "", errInvalidSource
	}
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Port() != "" ||
		parsed.Opaque != "" || strings.ContainsAny(parsed.Path, "\\\x00") || strings.Contains(strings.ToLower(parsed.EscapedPath()), "%2f") {
		return "", "", errInvalidSource
	}
	switch strings.ToLower(parsed.Host) {
	case "www.youtube.com", "youtube.com", "m.youtube.com":
	default:
		return "", "", errUnsupported
	}

	result := url.URL{Scheme: "https", Host: "www.youtube.com"}
	path := strings.Trim(strings.TrimPrefix(parsed.Path, "/"), "/")
	if path == "playlist" {
		list := parsed.Query()["list"]
		if len(list) != 1 || !playlistID.MatchString(list[0]) {
			return "", "", errInvalidSource
		}
		result.Path = "/playlist"
		result.RawQuery = url.Values{"list": list}.Encode()
		return result.String(), "playlist", nil
	}

	parts := strings.Split(strings.TrimSuffix(path, "/videos"), "/")
	switch {
	case len(parts) == 1 && strings.HasPrefix(parts[0], "@"):
		if !validAlias(parts[0][1:]) {
			return "", "", errInvalidSource
		}
	case len(parts) == 1:
		if !validAlias(parts[0]) || !validLegacyPath(parts[0]) {
			return "", "", errInvalidSource
		}
	case len(parts) == 2 && parts[0] == "channel":
		if !channelID.MatchString(parts[1]) || !strings.HasPrefix(parts[1], "UC") {
			return "", "", errInvalidSource
		}
	case len(parts) == 2 && (parts[0] == "c" || parts[0] == "user"):
		if !validAlias(parts[1]) {
			return "", "", errInvalidSource
		}
	default:
		return "", "", errInvalidSource
	}
	result.Path = "/" + strings.Join(parts, "/") + "/videos"
	return result.String(), "channel", nil
}

func validAlias(value string) bool {
	return value != "." && value != ".." && channelAlias.MatchString(value)
}

func validLegacyPath(value string) bool {
	switch strings.ToLower(value) {
	case "account", "channel", "c", "user", "playlist", "watch", "shorts", "live", "feed", "results", "redirect", "embed", "oembed", "attribution_link":
		return false
	default:
		return true
	}
}

func updatedSource(source Source, input sourceInput) (Source, error) {
	if input.URL != nil {
		var err error
		source.URL, source.Kind, err = normalizeSource(*input.URL)
		if err != nil {
			return source, err
		}
	}
	if source.URL == "" {
		return source, errInvalidSource
	}
	if input.Label != nil {
		source.Label = strings.TrimSpace(*input.Label)
		if len(source.Label) > 200 {
			return source, errInvalidLabel
		}
	}
	if input.Paused != nil {
		source.Paused = *input.Paused
	}
	if input.Limit != nil {
		source.Limit = *input.Limit
	}
	if source.Limit < 1 || source.Limit > maxLimit {
		return source, errInvalidLimit
	}
	if input.IntervalSeconds != nil {
		source.IntervalSeconds = *input.IntervalSeconds
		if source.IntervalSeconds < 0 || source.IntervalSeconds > 31536000 {
			return source, errInterval
		}
	}
	return source, nil
}

func watchURL(id string) string {
	return "https://www.youtube.com/watch?v=" + id
}

func videoThumbnailURL(id string) string {
	if !videoID.MatchString(id) {
		return ""
	}
	return "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"
}
