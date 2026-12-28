// Package trackers searches configured release indexers and validates their responses.
package trackers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/animez"
	"github.com/jlm-n/qwb/internal/c411"
)

type Unit3DConfig struct {
	Name  string `json:"name"`
	URL   string `json:"url"`
	Token string `json:"token"`
}

type Options struct {
	Unit3D           []Unit3DConfig
	C411             *c411.Client
	AnimeZ           *animez.Client
	Database         *sql.DB
	Logger           *slog.Logger
	FindSeriesTMDBID func(context.Context, int64) (int64, error)
}

type Target struct {
	Kind, Title          string
	Aliases              []string
	Year, TMDBID, TVDBID int64
	IMDBID               string
	Season, Episode      *int
	Seasons              []int
	AbsoluteEpisodes     []int
}

type Criteria struct {
	MediaType string `json:"mediaType,omitempty"`
	TMDBID    int64  `json:"tmdbId,omitempty"`
	TVDBID    int64  `json:"tvdbId,omitempty"`
	IMDBID    string `json:"imdbId,omitempty"`
	Season    *int   `json:"season,omitempty"`
	Episode   *int   `json:"episode,omitempty"`
}

type Request struct {
	Target               Target
	Query                string
	Trackers             []string
	Advanced             *Criteria
	SourceSize           *int64
	ExcludedHashes       []string
	ExistingTrackerHosts []string
}

type Candidate struct {
	ID                   string    `json:"id,omitempty"`
	Tracker              string    `json:"tracker"`
	Name                 string    `json:"name"`
	TMDBID               int64     `json:"tmdbId,omitempty"`
	ReleaseType          string    `json:"releaseType,omitempty"`
	Resolution           string    `json:"resolution,omitempty"`
	AudioTrackCount      *int      `json:"audioTrackCount,omitempty"`
	SubtitleLanguages    *[]string `json:"subtitleLanguages,omitempty"`
	MediaInfoAvailable   bool      `json:"mediaInfoAvailable,omitempty"`
	AlreadyInQbittorrent bool      `json:"alreadyInQbittorrent,omitempty"`
	Size                 *int64    `json:"size"`
	SizeDifference       *int64    `json:"sizeDifference,omitempty"`
	Seeders              *int64    `json:"seeders"`
	Completed            *int64    `json:"completed"`
	DetailsURL           *string   `json:"detailsUrl"`
	DownloadURL          string    `json:"-"`
	InfoHash             string    `json:"-"`
	unit3DID             int64
}

type ReleaseMediaInfo struct {
	Available         bool      `json:"available"`
	AudioTrackCount   *int      `json:"audioTrackCount,omitempty"`
	SubtitleLanguages *[]string `json:"subtitleLanguages,omitempty"`
}

type Continuation struct {
	Tracker string
	Next    func(context.Context) (Page, error)
}

type Page struct {
	Releases   []Candidate
	Next       func(context.Context) (Page, error)
	Incomplete bool
	Error      string
}

type TrackerError struct {
	Tracker string `json:"tracker"`
	Message string `json:"message"`
}

type TrackerCriteria struct {
	Tracker     string   `json:"tracker"`
	Criteria    Criteria `json:"criteria"`
	Unsupported []string `json:"unsupported,omitempty"`
}

type SearchOptions struct {
	Query           string            `json:"query"`
	Trackers        []string          `json:"trackers"`
	Criteria        Criteria          `json:"criteria"`
	TrackerCriteria []TrackerCriteria `json:"trackerCriteria"`
}

type Result struct {
	TraceID           string            `json:"traceId,omitempty"`
	AvailableTrackers []string          `json:"trackers"`
	Criteria          Criteria          `json:"criteria"`
	TrackerCriteria   []TrackerCriteria `json:"trackerCriteria"`
	Releases          []Candidate       `json:"releases"`
	Errors            []TrackerError    `json:"errors"`
	Pages             []Continuation    `json:"-"`
}

type MediaLink struct {
	Tracker    string `json:"tracker"`
	URL        string `json:"url"`
	TMDBID     int64  `json:"tmdbId"`
	CategoryID int64  `json:"categoryId,omitempty"`
}

type Service struct {
	sites          []*site
	c411           *c411.Client
	animez         *animez.Client
	client         *http.Client
	logger         *slog.Logger
	matches        *mediaMatches
	torrentLookups torrentMediaLookups
}

type site struct {
	name, token      string
	base             *url.URL
	mu               sync.Mutex
	retryAt          time.Time
	torrentRequestAt time.Time
}

func ReadUnit3D(get func(string) string) ([]Unit3DConfig, error) {
	defaults := []Unit3DConfig{
		{Name: "Aither", URL: "https://aither.cc", Token: get("QWB_AITHER_TOKEN")},
		{Name: "Blutopia", URL: "https://blutopia.cc", Token: get("QWB_BLUTOPIA_TOKEN")},
		{Name: "Hawke Uno", URL: "https://hawke.uno", Token: get("QWB_HAWK_UNO_TOKEN")},
	}
	configs := make([]Unit3DConfig, 0, len(defaults))
	for _, config := range defaults {
		if strings.TrimSpace(config.Token) != "" {
			configs = append(configs, config)
		}
	}
	if raw := strings.TrimSpace(get("QWB_UNIT3D_TRACKERS")); raw != "" {
		var extras []Unit3DConfig
		if err := json.Unmarshal([]byte(raw), &extras); err != nil || extras == nil {
			return nil, errors.New("QWB_UNIT3D_TRACKERS must be a JSON array")
		}
		configs = append(configs, extras...)
	}
	return configs, nil
}

func New(options Options) (*Service, error) {
	logger := options.Logger
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	service := &Service{
		logger: logger,
		c411:   options.C411,
		animez: options.AnimeZ,
		client: &http.Client{
			Timeout: requestTimeout,
			Transport: &http.Transport{
				ForceAttemptHTTP2: true, TLSHandshakeTimeout: 5 * time.Second,
				IdleConnTimeout: 90 * time.Second, MaxIdleConnsPerHost: 4,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	names := make(map[string]bool)
	for index, config := range options.Unit3D {
		site, err := newSite(config)
		if err != nil {
			return nil, fmt.Errorf("invalid UNIT3D tracker configuration at entry %d", index+1)
		}
		name := strings.ToLower(site.name)
		if names[name] {
			return nil, errors.New("UNIT3D tracker names must be unique")
		}
		names[name] = true
		service.sites = append(service.sites, site)
	}
	if service.c411 != nil && names[strings.ToLower(c411Name)] {
		return nil, errors.New("C411 is reserved for the C411 tracker configuration")
	}
	if service.animez != nil && names[strings.ToLower(animeZName)] {
		return nil, errors.New("AnimeZ is reserved for the AnimeZ tracker configuration")
	}
	if len(service.sites) > 0 {
		matches, err := newMediaMatches(service, options.Database, options.FindSeriesTMDBID)
		if err != nil {
			return nil, err
		}
		service.matches = matches
	}
	return service, nil
}

func newSite(config Unit3DConfig) (*site, error) {
	name, token := strings.TrimSpace(config.Name), strings.TrimSpace(config.Token)
	base, err := url.Parse(strings.TrimSpace(config.URL))
	if err != nil || base.Hostname() == "" || base.User != nil || base.Opaque != "" || base.RawQuery != "" ||
		base.ForceQuery || base.Fragment != "" || invalidPath(base) ||
		(base.Scheme != "https" && !(base.Scheme == "http" && loopback(base.Hostname()))) ||
		name == "" || strings.IndexFunc(name, unicode.IsControl) >= 0 ||
		token == "" || strings.IndexFunc(token, unicode.IsControl) >= 0 {
		return nil, errors.New("invalid UNIT3D configuration")
	}
	base.Path = strings.TrimRight(base.Path, "/") + "/"
	base.RawPath = ""
	return &site{name: name, token: token, base: base}, nil
}

func loopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	address, err := netip.ParseAddr(host)
	return err == nil && address.Zone() == "" && address.IsLoopback()
}

func (service *Service) Names() []string {
	names := make([]string, 0, len(service.sites))
	for _, site := range service.sites {
		names = append(names, site.name)
	}
	if service.c411 != nil {
		names = append(names, c411Name)
	}
	if service.animez != nil {
		names = append(names, animeZName)
	}
	return names
}
