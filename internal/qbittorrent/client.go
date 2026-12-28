package qbittorrent

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	snapshotTimeout  = 5 * time.Second
	maxSnapshotBytes = 64 << 20
)

// Client reads qBittorrent's WebUI API with a server-side bearer token.
type Client struct {
	baseURL    string
	token      string
	httpClient *http.Client
}

// Fields holds the original JSON values of an object returned by qBittorrent.
type Fields map[string]json.RawMessage

// Snapshot contains qBittorrent state and its upstream response ID.
type Snapshot struct {
	RID         int64               `json:"rid"`
	Torrents    map[string]Fields   `json:"torrents"`
	Categories  map[string]Fields   `json:"categories"`
	Trackers    map[string][]string `json:"trackers"`
	Tags        []string            `json:"tags"`
	ServerState Fields              `json:"server_state"`
}

// TorrentHashes returns exact torrent identifiers from the snapshot's keys and cached info hashes.
func (snapshot Snapshot) TorrentHashes() map[string]struct{} {
	hashes := make(map[string]struct{}, len(snapshot.Torrents))
	add := func(value string) {
		if (len(value) != 40 && len(value) != 64) || strings.Trim(value, "0") == "" {
			return
		}
		var decoded [32]byte
		if _, err := hex.Decode(decoded[:], []byte(value)); err == nil {
			hashes[strings.ToLower(value)] = struct{}{}
		}
	}
	for key, fields := range snapshot.Torrents {
		add(key)
		for _, field := range []string{"infohash_v1", "infohash_v2"} {
			var value string
			if raw, found := fields[field]; found && json.Unmarshal(raw, &value) == nil {
				add(value)
			}
		}
	}
	return hashes
}

// MainData is either a full snapshot or a sparse update after a previous RID.
type MainData struct {
	Snapshot
	FullUpdate        bool     `json:"full_update,omitempty"`
	TorrentsRemoved   []string `json:"torrents_removed,omitempty"`
	CategoriesRemoved []string `json:"categories_removed,omitempty"`
	TrackersRemoved   []string `json:"trackers_removed,omitempty"`
	TagsRemoved       []string `json:"tags_removed,omitempty"`
	wireSize          int
}

var errInvalidMainData = errors.New("qBittorrent returned invalid sync data")

// NewClient creates a client for an HTTP or HTTPS qBittorrent WebUI base URL.
func NewClient(baseURL, token string) (*Client, error) {
	return NewClientWithTimeout(baseURL, token, snapshotTimeout)
}

// NewClientWithTimeout sets the deadline for qBittorrent requests.
func NewClientWithTimeout(baseURL, token string, timeout time.Duration) (*Client, error) {
	if timeout <= 0 {
		timeout = snapshotTimeout
	}
	base, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Hostname() == "" ||
		base.User != nil || base.ForceQuery || base.RawQuery != "" || base.Fragment != "" {
		return nil, errors.New("qBittorrent base URL must be an HTTP or HTTPS URL without credentials, a query, or a fragment")
	}

	token = strings.TrimSpace(token)
	if token == "" || strings.IndexFunc(token, func(r rune) bool { return r <= ' ' || r >= 127 }) >= 0 {
		return nil, errors.New("qBittorrent API token must contain printable ASCII characters without spaces")
	}

	return &Client{
		baseURL: strings.TrimRight(base.String(), "/"),
		token:   token,
		httpClient: &http.Client{
			Timeout: timeout,
			// Use a direct transport so ambient proxy settings cannot redirect requests with the token.
			Transport: &http.Transport{
				ForceAttemptHTTP2:   true,
				IdleConnTimeout:     90 * time.Second,
				TLSHandshakeTimeout: snapshotTimeout,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

// Snapshot requests the full qBittorrent state with initialized collections.
func (client *Client) Snapshot(ctx context.Context) (Snapshot, error) {
	data, err := client.MainData(ctx, 0)
	if err != nil {
		return Snapshot{}, err
	}
	snapshot := data.Snapshot
	if snapshot.Torrents == nil {
		snapshot.Torrents = make(map[string]Fields)
	}
	if snapshot.Categories == nil {
		snapshot.Categories = make(map[string]Fields)
	}
	if snapshot.Trackers == nil {
		snapshot.Trackers = make(map[string][]string)
	}
	if snapshot.Tags == nil {
		snapshot.Tags = []string{}
	}
	if snapshot.ServerState == nil {
		snapshot.ServerState = make(Fields)
	}
	return snapshot, nil
}

// MainData requests updates since rid, or a full baseline when rid is zero.
func (client *Client) MainData(ctx context.Context, rid int64) (MainData, error) {
	if rid < 0 {
		return MainData{}, errors.New("qBittorrent request RID must be nonnegative")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, client.baseURL+mainDataPath+"?rid="+strconv.FormatInt(rid, 10), nil)
	if err != nil {
		return MainData{}, errors.New("could not create qBittorrent sync request")
	}
	request.Header.Set("Authorization", "Bearer "+client.token)

	response, err := client.httpClient.Do(request)
	if err != nil {
		return MainData{}, syncRequestError(ctx, err)
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return MainData{}, fmt.Errorf("qBittorrent sync returned HTTP %d", response.StatusCode)
	}

	if response.ContentLength > maxSnapshotBytes {
		return MainData{}, errors.New("qBittorrent sync exceeds the response size limit")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxSnapshotBytes+1))
	if err != nil {
		return MainData{}, syncRequestError(ctx, err)
	}
	if len(body) > maxSnapshotBytes {
		return MainData{}, errors.New("qBittorrent sync exceeds the response size limit")
	}
	return decodeMainData(body, rid)
}

func decodeMainData(body []byte, rid int64) (MainData, error) {
	var data struct {
		RID               int64                              `json:"rid"`
		FullUpdate        nonNullJSON[bool]                  `json:"full_update"`
		Torrents          nonNullJSON[map[string]Fields]     `json:"torrents"`
		Categories        nonNullJSON[map[string]Fields]     `json:"categories"`
		Trackers          nonNullJSON[map[string]stringList] `json:"trackers"`
		Tags              stringList                         `json:"tags"`
		ServerState       nonNullJSON[Fields]                `json:"server_state"`
		TorrentsRemoved   stringList                         `json:"torrents_removed"`
		CategoriesRemoved stringList                         `json:"categories_removed"`
		TrackersRemoved   stringList                         `json:"trackers_removed"`
		TagsRemoved       stringList                         `json:"tags_removed"`
	}
	if err := json.Unmarshal(body, &data); err != nil || data.RID <= 0 || (rid == 0 && !data.FullUpdate.value) {
		return MainData{}, errInvalidMainData
	}
	for _, entries := range []map[string]Fields{data.Torrents.value, data.Categories.value} {
		for _, fields := range entries {
			if fields == nil {
				return MainData{}, errInvalidMainData
			}
		}
	}
	var trackers map[string][]string
	if data.Trackers.value != nil {
		trackers = make(map[string][]string, len(data.Trackers.value))
		for tracker, hashes := range data.Trackers.value {
			trackers[tracker] = hashes
		}
	}
	return MainData{
		Snapshot: Snapshot{
			RID:         data.RID,
			Torrents:    data.Torrents.value,
			Categories:  data.Categories.value,
			Trackers:    trackers,
			Tags:        data.Tags,
			ServerState: data.ServerState.value,
		},
		FullUpdate:        data.FullUpdate.value,
		TorrentsRemoved:   data.TorrentsRemoved,
		CategoriesRemoved: data.CategoriesRemoved,
		TrackersRemoved:   data.TrackersRemoved,
		TagsRemoved:       data.TagsRemoved,
		wireSize:          len(body),
	}, nil
}

// Optional wire sections may be omitted, but an explicitly null section is invalid.
type nonNullJSON[T any] struct {
	value T
}

func (section *nonNullJSON[T]) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return errInvalidMainData
	}
	return json.Unmarshal(data, &section.value)
}

type stringList []string

func (list *stringList) UnmarshalJSON(data []byte) error {
	var entries nonNullJSON[[]*string]
	if err := entries.UnmarshalJSON(data); err != nil {
		return err
	}
	values := make([]string, len(entries.value))
	for index, entry := range entries.value {
		if entry == nil {
			return errInvalidMainData
		}
		values[index] = *entry
	}
	*list = values
	return nil
}

func syncRequestError(ctx context.Context, err error) error {
	// Transport errors can contain the complete configured URL. Only expose known context errors.
	if ctx.Err() != nil {
		return fmt.Errorf("qBittorrent sync request: %w", ctx.Err())
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("qBittorrent sync request: %w", context.DeadlineExceeded)
	}
	return errors.New("qBittorrent sync request failed")
}
