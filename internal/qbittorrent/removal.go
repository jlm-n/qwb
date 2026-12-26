package qbittorrent

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
)

type TorrentEntry struct {
	Hash    string `json:"hash"`
	Name    string `json:"name"`
	Tracker string `json:"tracker,omitempty"`
}

func (client *Client) ListEntries(ctx context.Context, hashes []string) ([]TorrentEntry, error) {
	out := make([]TorrentEntry, 0)
	for start := 0; start < len(hashes); start += 100 {
		batch := hashes[start:min(start+100, len(hashes))]
		if err := validateRemovalHashes(batch); err != nil {
			return nil, err
		}
		var entries []TorrentEntry
		if err := client.readTorrentJSON(ctx, "info", url.Values{"hashes": {strings.Join(batch, "|")}}, &entries); err != nil {
			return nil, err
		}
		if entries == nil {
			return nil, errors.New("qBittorrent returned an invalid torrent list")
		}
		requested := make(map[string]bool, len(batch))
		for _, hash := range batch {
			requested[strings.ToLower(hash)] = true
		}
		for _, entry := range entries {
			entry.Hash = strings.ToLower(entry.Hash)
			if !requested[entry.Hash] {
				return nil, errors.New("qBittorrent returned an unexpected torrent")
			}
			if tracker, err := url.Parse(entry.Tracker); err == nil {
				entry.Tracker = strings.ToLower(tracker.Hostname())
			} else {
				entry.Tracker = ""
			}
			out = append(out, entry)
		}
	}
	return out, nil
}

func (client *Client) RemoveEntries(ctx context.Context, hashes []string) error {
	if err := validateRemovalHashes(hashes); err != nil {
		return err
	}
	form := url.Values{"hashes": {strings.Join(hashes, "|")}, "deleteFiles": {"false"}}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, client.baseURL+"/api/v2/torrents/delete", strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+client.token)
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := client.httpClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return errors.New("qBittorrent rejected torrent removal")
	}
	return nil
}

func validateRemovalHashes(hashes []string) error {
	if len(hashes) == 0 || len(hashes) > 500 {
		return errors.New("invalid number of torrent hashes")
	}
	for _, hash := range hashes {
		if !memberHash.MatchString(hash) {
			return errors.New("invalid torrent hash")
		}
	}
	return nil
}
