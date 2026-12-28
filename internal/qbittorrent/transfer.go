package qbittorrent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var transferHash = regexp.MustCompile(`^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$`)

type TorrentManifest struct {
	Hash    string
	Name    string
	Files   []string
	Members []TorrentMember
}

type TorrentPlacement struct {
	Hash, SavePath, State string
	Files                 []string
	Members               []TorrentMember
	AtomicMembers         bool
	Progress              *float64
	AmountLeft, Completed *int64
	AutoTMM               *bool
	DownloadPath          *string
	ContentPath           *string
	RootPath              *string
	ShareLimitAction      string
}

type TorrentMember struct {
	Path     string  `json:"path"`
	Size     int64   `json:"size"`
	Progress float64 `json:"-"`
	Priority int     `json:"-"`
}

func (torrent TorrentPlacement) Stopped() bool {
	switch torrent.State {
	case "stoppedDL", "stoppedUP", "pausedDL", "pausedUP":
		return true
	default:
		return false
	}
}

func ValidTorrentPath(path string, absolute bool) bool {
	if absolute {
		if !strings.HasPrefix(path, "/") {
			return false
		}
		path = path[1:]
		if path == "" {
			return true
		}
	}
	for _, part := range strings.Split(path, "/") {
		if strings.TrimSpace(part) == "" || part == "." || part == ".." ||
			strings.ContainsAny(part, "\\:<>|\"*?") || strings.IndexFunc(part, unicode.IsControl) >= 0 {
			return false
		}
	}
	return true
}

type metadataFile struct {
	Path     string   `json:"path"`
	Name     string   `json:"name"`
	Size     *int64   `json:"size"`
	Progress *float64 `json:"progress"`
	Priority *int     `json:"priority"`
}

func (client *Client) ParseTorrent(ctx context.Context, data []byte) (TorrentManifest, error) {
	payload, kind, err := torrentUpload(data, nil)
	if err != nil {
		return TorrentManifest{}, err
	}
	body, err := client.transfer(ctx, http.MethodPost, "/api/v2/torrents/parseMetadata", kind, payload)
	if err != nil {
		return TorrentManifest{}, err
	}
	var response []struct {
		Hash string `json:"hash"`
		Info struct {
			Name  string         `json:"name"`
			Files []metadataFile `json:"files"`
		} `json:"info"`
	}
	if err := json.Unmarshal(body, &response); err != nil || len(response) != 1 || !transferHash.MatchString(response[0].Hash) {
		return TorrentManifest{}, errors.New("qBittorrent did not return valid torrent metadata")
	}
	entry := response[0]
	manifest := TorrentManifest{Hash: strings.ToLower(entry.Hash), Name: entry.Info.Name, Files: make([]string, 0, len(entry.Info.Files))}
	if len(entry.Info.Files) == 0 {
		return TorrentManifest{}, errors.New("qBittorrent did not return the torrent file list")
	}
	for _, file := range entry.Info.Files {
		manifest.Files = append(manifest.Files, file.Path)
		if file.Size != nil && *file.Size > 0 {
			manifest.Members = append(manifest.Members, TorrentMember{Path: file.Path, Size: *file.Size})
		}
	}
	if !validTorrentFiles(manifest.Files) {
		return TorrentManifest{}, errors.New("the torrent contains an invalid or overlapping file path")
	}
	return manifest, nil
}

func validTorrentFiles(files []string) bool {
	type pathNode struct {
		path      string
		directory bool
	}
	seen := make(map[string]pathNode)
	for _, file := range files {
		if !ValidTorrentPath(file, false) || strings.HasSuffix(strings.ToLower(file), ".!qb") {
			return false
		}
		current := ""
		parts := strings.Split(file, "/")
		for i, part := range parts {
			current += part
			directory := i < len(parts)-1
			key := strings.ToLower(norm.NFC.String(current))
			if previous, exists := seen[key]; exists && (!directory || !previous.directory || previous.path != current) {
				return false
			}
			seen[key] = pathNode{path: current, directory: directory}
			current += "/"
		}
	}
	return true
}

// TorrentComment reads the stored comment for a single torrent from qBittorrent.
func (client *Client) TorrentComment(ctx context.Context, hash string) (string, error) {
	if !transferHash.MatchString(hash) || strings.Trim(hash, "0") == "" {
		return "", errors.New("invalid qBittorrent torrent ID")
	}
	form := url.Values{"hash": {strings.ToLower(hash)}}
	body, err := client.transfer(ctx, http.MethodPost, "/api/v2/torrents/properties", "application/x-www-form-urlencoded", []byte(form.Encode()))
	if err != nil {
		return "", err
	}
	var properties struct {
		Comment string `json:"comment"`
	}
	if err := json.Unmarshal(body, &properties); err != nil {
		return "", errors.New("qBittorrent returned invalid torrent properties")
	}
	return properties.Comment, nil
}

func (client *Client) TorrentByHash(ctx context.Context, hash string) (*TorrentPlacement, error) {
	if !transferHash.MatchString(hash) {
		return nil, errors.New("invalid qBittorrent torrent ID")
	}
	query := url.Values{"hashes": {hash}, "includeFiles": {"true"}}
	body, err := client.transfer(ctx, http.MethodGet, "/api/v2/torrents/info?"+query.Encode(), "", nil)
	if err != nil {
		return nil, err
	}
	var entries []struct {
		Hash             string         `json:"hash"`
		SavePath         string         `json:"save_path"`
		State            string         `json:"state"`
		Files            []metadataFile `json:"files"`
		HasMetadata      bool           `json:"has_metadata"`
		Progress         *float64       `json:"progress"`
		AmountLeft       *int64         `json:"amount_left"`
		Completed        *int64         `json:"completed"`
		AutoTMM          *bool          `json:"auto_tmm"`
		DownloadPath     *string        `json:"download_path"`
		ContentPath      *string        `json:"content_path"`
		RootPath         *string        `json:"root_path"`
		ShareLimitAction string         `json:"share_limit_action"`
	}
	if err := json.Unmarshal(body, &entries); err != nil || entries == nil {
		return nil, errors.New("qBittorrent returned an unreadable torrent list")
	}
	if len(entries) == 0 {
		return nil, nil
	}
	entry := entries[0]
	if len(entries) != 1 || !strings.EqualFold(entry.Hash, hash) {
		return nil, errors.New("qBittorrent did not return the requested torrent")
	}
	atomicMembers := len(entry.Files) > 0
	if !atomicMembers && entry.HasMetadata {
		body, err := client.transfer(ctx, http.MethodGet, "/api/v2/torrents/files?"+url.Values{"hash": {hash}}.Encode(), "", nil)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(body, &entry.Files); err != nil {
			return nil, errors.New("qBittorrent returned an unreadable file list")
		}
	}
	files := make([]string, 0, len(entry.Files))
	members := make([]TorrentMember, 0, len(entry.Files))
	for _, file := range entry.Files {
		name := file.Name
		if name == "" {
			name = file.Path
		}
		if !ValidTorrentPath(name, false) {
			return nil, errors.New("qBittorrent returned an invalid torrent file path")
		}
		files = append(files, name)
		if file.Size != nil && *file.Size > 0 && file.Progress != nil && file.Priority != nil {
			members = append(members, TorrentMember{Path: name, Size: *file.Size, Progress: *file.Progress, Priority: *file.Priority})
		}
	}
	return &TorrentPlacement{
		Hash: strings.ToLower(entry.Hash), SavePath: entry.SavePath, State: entry.State, Files: files,
		Members: members, AtomicMembers: atomicMembers && len(members) == len(files),
		Progress: entry.Progress, AmountLeft: entry.AmountLeft, Completed: entry.Completed, AutoTMM: entry.AutoTMM,
		DownloadPath: entry.DownloadPath, ContentPath: entry.ContentPath, RootPath: entry.RootPath, ShareLimitAction: entry.ShareLimitAction,
	}, nil
}

func (client *Client) AddStoppedTorrent(ctx context.Context, data []byte, hash, savePath string) error {
	return client.addStoppedTorrent(ctx, data, hash, savePath, "Original", false)
}

func (client *Client) AddStoppedCrossSeed(ctx context.Context, data []byte, hash, savePath, layout string) error {
	return client.addStoppedTorrent(ctx, data, hash, savePath, layout, true)
}

func (client *Client) AddStoppedWithLayout(ctx context.Context, data []byte, hash, savePath, layout string) error {
	return client.addStoppedTorrent(ctx, data, hash, savePath, layout, false)
}

func (client *Client) addStoppedTorrent(ctx context.Context, data []byte, hash, savePath, layout string, crossSeed bool) error {
	if !transferHash.MatchString(hash) || !ValidTorrentPath(savePath, true) || strings.TrimSpace(savePath) != savePath {
		return errors.New("invalid qBittorrent torrent ID or save path")
	}
	if layout != "Original" && layout != "Subfolder" && layout != "NoSubfolder" {
		return errors.New("invalid qBittorrent torrent content layout")
	}
	fields := map[string]string{
		"stopped": "true", "skip_checking": "false", "savepath": savePath, "autoTMM": "false",
		"useDownloadPath": "false", "contentLayout": layout,
	}
	if crossSeed {
		fields["shareLimitAction"] = "Stop"
	}
	payload, kind, err := torrentUpload(data, fields)
	if err != nil {
		return err
	}
	body, err := client.transfer(ctx, http.MethodPost, addTorrentPath, kind, payload)
	if err != nil {
		return err
	}
	var received struct {
		Success int      `json:"success_count"`
		Hashes  []string `json:"added_torrent_ids"`
	}
	if err := json.Unmarshal(body, &received); err != nil || received.Success != 1 || len(received.Hashes) != 1 ||
		!strings.EqualFold(received.Hashes[0], hash) {
		return errors.New("qBittorrent did not acknowledge the requested torrent")
	}
	return nil
}

func (client *Client) CrossSeedSettings(ctx context.Context) error {
	body, err := client.transfer(ctx, http.MethodGet, "/api/v2/app/preferences", "", nil)
	if err != nil {
		return errors.New("Could not verify the qBittorrent settings before cross-seeding.")
	}
	var settings struct {
		Preallocate *bool `json:"preallocate_all"`
		Unwanted    *bool `json:"use_unwanted_folder"`
		Excluded    *bool `json:"excluded_file_names_enabled"`
	}
	if err := json.Unmarshal(body, &settings); err != nil || settings.Preallocate == nil {
		return errors.New("Could not verify the qBittorrent settings before cross-seeding.")
	}
	if *settings.Preallocate {
		return errors.New("Disable qBittorrent disk preallocation before cross-seeding shared files.")
	}
	if settings.Unwanted != nil && *settings.Unwanted && (settings.Excluded == nil || *settings.Excluded) {
		return errors.New("Disable the qBittorrent unwanted folder or filename filter before cross-seeding shared files.")
	}
	return nil
}

func (client *Client) RecheckTorrent(ctx context.Context, hash string) error {
	return client.torrentAction(ctx, "/api/v2/torrents/recheck", hash)
}

func (client *Client) StartTorrent(ctx context.Context, hash string) error {
	return client.torrentAction(ctx, "/api/v2/torrents/start", hash)
}

func (client *Client) torrentAction(ctx context.Context, endpoint, hash string) error {
	if !transferHash.MatchString(hash) {
		return errors.New("invalid qBittorrent torrent ID")
	}
	payload := url.Values{"hashes": {hash}}.Encode()
	_, err := client.transfer(ctx, http.MethodPost, endpoint, "application/x-www-form-urlencoded", []byte(payload))
	return err
}

func (client *Client) SetTorrentLocation(ctx context.Context, hash, savePath string) error {
	if !transferHash.MatchString(hash) || !ValidTorrentPath(savePath, true) || strings.TrimSpace(savePath) != savePath {
		return errors.New("invalid qBittorrent torrent ID or save path")
	}
	payload := url.Values{"hashes": {hash}, "location": {savePath}}.Encode()
	_, err := client.transfer(ctx, http.MethodPost, "/api/v2/torrents/setLocation", "application/x-www-form-urlencoded", []byte(payload))
	return err
}

func torrentUpload(data []byte, fields map[string]string) ([]byte, string, error) {
	if len(data) == 0 || len(data) > 8<<20 {
		return nil, "", errors.New("torrent upload is empty or exceeds the size limit")
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("torrents", "release.torrent")
	if err != nil {
		return nil, "", err
	}
	if _, err := part.Write(data); err != nil {
		return nil, "", err
	}
	for key, value := range fields {
		if err := writer.WriteField(key, value); err != nil {
			return nil, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return body.Bytes(), writer.FormDataContentType(), nil
}

func (client *Client) transfer(ctx context.Context, method, endpoint, contentType string, payload []byte) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, method, client.baseURL+endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("could not create the qBittorrent request")
	}
	request.Header.Set("Authorization", "Bearer "+client.token)
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	response, err := client.httpClient.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("the qBittorrent request failed or timed out")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("qBittorrent rejected the request (HTTP %d)", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxProxyResponseSize+1))
	if err != nil || len(body) > maxProxyResponseSize {
		return nil, errors.New("qBittorrent returned an unreadable response")
	}
	return body, nil
}
