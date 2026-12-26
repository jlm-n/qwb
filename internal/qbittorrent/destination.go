package qbittorrent

import (
	"context"
	"errors"
	"net/url"
	"path"
	"strings"

	"golang.org/x/text/unicode/norm"
)

var errUnverifiedDestination = errors.New("qBittorrent did not return enough file information to verify this destination")

// DestinationOccupied verifies the planned paths against current and eventual torrent locations.
func (client *Client) DestinationOccupied(ctx context.Context, exclude string, paths []string) (bool, error) {
	if !transferHash.MatchString(exclude) || len(paths) == 0 {
		return false, errUnverifiedDestination
	}
	planned := make([]string, len(paths))
	for i, filename := range paths {
		if !ValidTorrentPath(filename, true) {
			return false, errUnverifiedDestination
		}
		planned[i] = foldedTorrentPath(filename)
	}
	overlaps := func(filename string) bool {
		filename = foldedTorrentPath(filename)
		for _, expected := range planned {
			if filename == "/" || filename == expected || strings.HasPrefix(filename, expected+"/") || strings.HasPrefix(expected, filename+"/") {
				return true
			}
		}
		return false
	}
	var torrents []MemberTorrent
	if err := client.readTorrentJSON(ctx, "info", nil, &torrents); err != nil || torrents == nil {
		return false, errUnverifiedDestination
	}
	uncertain := false
	for _, torrent := range torrents {
		if strings.EqualFold(torrent.Hash, exclude) {
			continue
		}
		if !transferHash.MatchString(torrent.Hash) {
			uncertain = true
			continue
		}
		bases := destinationBases(torrent)
		if len(bases) == 0 || torrent.State == "moving" {
			uncertain = true
			continue
		}
		if !scopesOverlap(torrent, bases, overlaps) {
			continue
		}
		if torrent.HasMetadata != nil && !*torrent.HasMetadata {
			uncertain = true
			continue
		}
		files := torrent.Files
		if files == nil {
			if err := client.readTorrentJSON(ctx, "files", url.Values{"hash": {torrent.Hash}}, &files); err != nil {
				uncertain = true
				continue
			}
		}
		if _, err := memberStorage(torrent, files); err != nil {
			uncertain = true
			continue
		}
		for _, file := range files {
			for _, base := range bases {
				potential := path.Join(base, file.Name)
				if overlaps(potential) || overlaps(potential+".!qB") {
					return true, nil
				}
			}
		}
	}
	if uncertain {
		return false, errUnverifiedDestination
	}
	return false, nil
}

func destinationBases(torrent MemberTorrent) []string {
	if !cleanTorrentPath(torrent.SavePath, true) ||
		torrent.DownloadPath != "" && !cleanTorrentPath(torrent.DownloadPath, true) {
		return nil
	}
	bases := []string{torrent.SavePath}
	if torrent.DownloadPath != "" && torrent.DownloadPath != torrent.SavePath {
		bases = append(bases, torrent.DownloadPath)
	}
	return bases
}

func scopesOverlap(torrent MemberTorrent, bases []string, overlaps func(string) bool) bool {
	if cleanTorrentPath(torrent.ContentPath, true) &&
		(torrent.HasMetadata == nil || *torrent.HasMetadata) &&
		(torrent.RootPath == nil || *torrent.RootPath == "" ||
			cleanTorrentPath(*torrent.RootPath, true) && relativeTorrentPath(*torrent.RootPath, torrent.ContentPath) != nil) {
		var relative []string
		for _, base := range bases {
			if suffix := relativeTorrentPath(base, torrent.ContentPath); suffix != nil {
				relative = append(relative, *suffix)
			}
		}
		if len(relative) > 0 {
			for _, base := range bases {
				for _, suffix := range relative {
					scope := path.Join(base, suffix)
					if overlaps(scope) || overlaps(scope+".!qB") {
						return true
					}
				}
			}
			return false
		}
	}
	for _, base := range bases {
		if overlaps(base) {
			return true
		}
	}
	return false
}

func relativeTorrentPath(base, value string) *string {
	if base == value {
		suffix := ""
		return &suffix
	}
	if suffix, exists := strings.CutPrefix(value, strings.TrimRight(base, "/")+"/"); exists {
		return &suffix
	}
	return nil
}

func foldedTorrentPath(filename string) string {
	return strings.ToLower(norm.NFC.String(filename))
}
