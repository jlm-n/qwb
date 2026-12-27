package qbittorrent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
)

var (
	ErrMemberMissing  = errors.New("qBittorrent file is missing")
	ErrMemberLocation = errors.New("qBittorrent could not verify the current location of this file")
)

type Member struct {
	Index    int     `json:"index"`
	Name     string  `json:"name"`
	Size     int64   `json:"size"`
	Progress float64 `json:"progress"`
	Priority int     `json:"priority"`
	Path     string  `json:"-"`
}

type MemberTorrent struct {
	Hash         string   `json:"hash"`
	Name         string   `json:"name"`
	State        string   `json:"state"`
	Tracker      string   `json:"tracker"`
	HasMetadata  *bool    `json:"has_metadata"`
	Files        []Member `json:"files,omitempty"`
	ContentPath  string   `json:"content_path"`
	RootPath     *string  `json:"root_path"`
	SavePath     string   `json:"save_path"`
	DownloadPath string   `json:"download_path"`
}

func (client *Client) Member(ctx context.Context, hash string, index int) (Member, error) {
	var torrents []MemberTorrent
	if err := client.readTorrentJSON(ctx, "info", url.Values{"hashes": {hash}}, &torrents); err != nil {
		return Member{}, err
	}
	selected := slices.IndexFunc(torrents, func(t MemberTorrent) bool { return strings.EqualFold(t.Hash, hash) })
	if selected < 0 {
		return Member{}, ErrMemberMissing
	}
	var files []Member
	if err := client.readTorrentJSON(ctx, "files", url.Values{"hash": {hash}}, &files); err != nil {
		return Member{}, err
	}
	base, err := memberStorage(torrents[selected], files)
	if err != nil {
		return Member{}, err
	}
	selected = slices.IndexFunc(files, func(f Member) bool { return f.Index == index })
	if selected < 0 {
		return Member{}, ErrMemberMissing
	}
	file := files[selected]
	file.Path = path.Join(base, file.Name)
	return file, nil
}

func (client *Client) readTorrentJSON(ctx context.Context, operation string, query url.Values, destination any) error {
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, client.baseURL+"/api/v2/torrents/"+operation+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	r.Header.Set("Authorization", "Bearer "+client.token)
	response, err := client.httpClient.Do(r)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ErrMemberLocation
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, maxProxyResponseSize))
	if err = decoder.Decode(destination); err != nil {
		return err
	}
	if err = decoder.Decode(new(any)); err != io.EOF {
		return ErrMemberLocation
	}
	return nil
}

func cleanTorrentPath(value string, absolute bool) bool {
	return value != "" && value != "." && value != ".." && !strings.HasPrefix(value, "../") &&
		!strings.ContainsAny(value, "\\\x00") && path.IsAbs(value) == absolute && path.Clean(value) == value
}

func memberStorage(torrent MemberTorrent, files []Member) (string, error) {
	if len(files) == 0 || !cleanTorrentPath(torrent.ContentPath, true) {
		return "", ErrMemberLocation
	}
	shared, _, multipart := strings.Cut(files[0].Name, "/")
	seen := make(map[int]bool, len(files))
	for _, file := range files {
		if !cleanTorrentPath(file.Name, false) || file.Index < 0 || file.Size < 0 || file.Progress < 0 || file.Progress > 1 || seen[file.Index] {
			return "", ErrMemberLocation
		}
		seen[file.Index] = true
		if !strings.HasPrefix(file.Name, shared+"/") {
			multipart = false
		}
	}
	suffix := ""
	if len(files) == 1 {
		suffix = files[0].Name
	} else if multipart {
		suffix = shared
	}
	base := torrent.ContentPath
	if suffix != "" {
		if !strings.HasSuffix(base, "/"+suffix) {
			return "", ErrMemberLocation
		}
		base = strings.TrimSuffix(base, "/"+suffix)
		if base == "" {
			base = "/"
		}
	}
	if torrent.RootPath != nil {
		want := ""
		if multipart {
			want = path.Join(base, shared)
		}
		if *torrent.RootPath != want {
			return "", ErrMemberLocation
		}
	}
	if cleanTorrentPath(torrent.SavePath, true) || cleanTorrentPath(torrent.DownloadPath, true) {
		if base != torrent.SavePath && base != torrent.DownloadPath {
			return "", ErrMemberLocation
		}
	}
	return base, nil
}

var memberHash = regexp.MustCompile(`(?i)^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

type InventoryMember struct {
	Member
	Hash        string `json:"hash"`
	TorrentName string `json:"name"`
	Tracker     string `json:"tracker,omitempty"`
}

type Inventory struct {
	Complete   bool              `json:"complete"`
	Members    []InventoryMember `json:"members"`
	Unresolved []struct {
		Hash string `json:"hash,omitempty"`
	} `json:"unresolved,omitempty"`
}

// Inventory reports completed attempts, including torrents whose files could not be resolved.
func (client *Client) Inventory(ctx context.Context, reportProgress func(read, total int)) (Inventory, error) {
	var torrents []MemberTorrent
	if err := client.readTorrentJSON(ctx, "info", url.Values{"includeFiles": {"true"}}, &torrents); err != nil {
		if ctx.Err() != nil {
			return Inventory{}, ctx.Err()
		}
		if err = client.readTorrentJSON(ctx, "info", nil, &torrents); err != nil {
			return Inventory{}, err
		}
	}
	if torrents == nil {
		return Inventory{}, errors.New("qBittorrent returned an invalid torrent list")
	}
	total := len(torrents)
	if reportProgress != nil {
		reportProgress(0, total)
	}
	results := make([][]InventoryMember, total)
	var pool sync.WaitGroup
	var progressMu sync.Mutex
	read := 0
	queue := make(chan int)
	for range min(8, total) {
		pool.Go(func() {
			for i := range queue {
				results[i] = client.inventoryTorrent(ctx, torrents[i])
				if reportProgress != nil {
					progressMu.Lock()
					read++
					reportProgress(read, total)
					progressMu.Unlock()
				}
			}
		})
	}
enqueue:
	for i := range torrents {
		select {
		case queue <- i:
		case <-ctx.Done():
			break enqueue
		}
	}
	close(queue)
	pool.Wait()
	if err := ctx.Err(); err != nil {
		return Inventory{}, err
	}
	inventory := Inventory{Complete: true, Members: []InventoryMember{}}
	for i, files := range results {
		if files == nil {
			inventory.Complete = false
			inventory.Unresolved = append(inventory.Unresolved, struct {
				Hash string `json:"hash,omitempty"`
			}{Hash: strings.ToLower(torrents[i].Hash)})
			continue
		}
		inventory.Members = append(inventory.Members, files...)
	}
	return inventory, nil
}

func (client *Client) inventoryTorrent(ctx context.Context, torrent MemberTorrent) []InventoryMember {
	if !memberHash.MatchString(torrent.Hash) || torrent.Name == "" || torrent.State == "moving" ||
		(torrent.HasMetadata != nil && !*torrent.HasMetadata) {
		return nil
	}
	files := torrent.Files
	if files == nil {
		if err := client.readTorrentJSON(ctx, "files", url.Values{"hash": {torrent.Hash}}, &files); err != nil {
			return nil
		}
	}
	base, err := memberStorage(torrent, files)
	if err != nil {
		return nil
	}
	var tracker string
	if location, err := url.Parse(torrent.Tracker); err == nil {
		tracker = strings.ToLower(location.Hostname())
	}
	results := make([]InventoryMember, 0, len(files))
	for _, file := range files {
		file.Path = path.Join(base, file.Name)
		results = append(results, InventoryMember{file, strings.ToLower(torrent.Hash), torrent.Name, tracker})
	}
	return results
}

func (m InventoryMember) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Hash     string  `json:"hash"`
		Name     string  `json:"name"`
		Path     string  `json:"path"`
		Index    int     `json:"index"`
		Size     int64   `json:"size"`
		Progress float64 `json:"progress"`
		Priority int     `json:"priority"`
		Tracker  string  `json:"tracker,omitempty"`
	}{m.Hash, m.TorrentName, m.Path, m.Index, m.Size, m.Progress, m.Priority, m.Tracker})
}

func (m *InventoryMember) UnmarshalJSON(raw []byte) error {
	var input struct {
		Member
		Path    string `json:"path"`
		Hash    string `json:"hash"`
		Tracker string `json:"tracker"`
	}
	if err := json.Unmarshal(raw, &input); err != nil {
		return err
	}
	*m = InventoryMember{input.Member, input.Hash, input.Name, input.Tracker}
	m.Path = input.Path
	return nil
}
