package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

type savedTorrentMatch struct {
	Kind    string `json:"kind"`
	TMDBID  int64  `json:"tmdbId"`
	TVDBID  int64  `json:"tvdbId"`
	Season  *int   `json:"season"`
	Episode *int   `json:"episode"`
}

type savedTorrentFile struct {
	Root    string      `json:"root"`
	Path    string      `json:"path"`
	Size    *int64      `json:"size,omitempty"`
	Torrent TorrentLink `json:"torrent"`
}

func (s *Service) savedTorrentEvidence(ctx context.Context, db reader) ([]savedTorrentFile, map[string]savedTorrentMatch, error) {
	if !s.tables["media_torrent_evidence"] {
		return nil, nil, nil
	}
	var encoded string
	err := db.QueryRowContext(ctx, "SELECT members_json FROM media_torrent_evidence WHERE id=1").Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	var entries []savedTorrentFile
	if err := json.Unmarshal([]byte(encoded), &entries); err != nil {
		return nil, nil, err
	}
	var matches map[string]savedTorrentMatch
	if s.tables["media_torrent_matches"] {
		matches, err = readJSONRows[savedTorrentMatch](ctx, db, "SELECT torrent_hash,match_json FROM media_torrent_matches")
	}
	return entries, matches, err
}

func (c catalog) applyTorrentEvidence(kind string, members []savedTorrentFile, matches map[string]savedTorrentMatch) {
	if len(members) == 0 {
		return
	}
	folders := make(map[[2]string]string)
	byName := make(map[[2]string]map[string]*int)
	for key, group := range c.groups {
		root := "movies"
		if group.kind == "show" {
			root = "tvshows"
		}
		if meta := group.match.Metadata; meta != nil {
			for _, name := range append([]string{meta.Title}, meta.Aliases...) {
				index := [2]string{root, normalized(name)}
				if byName[index] == nil {
					byName[index] = make(map[string]*int)
				}
				byName[index][key] = meta.Year
			}
		}
		for _, folder := range group.folders {
			index := [2]string{root, folder}
			if previous, found := folders[index]; found && previous != key {
				folders[index] = ""
			} else {
				folders[index] = key
			}
		}
	}
	for _, member := range members {
		if !videoFile(member.Path) || member.Torrent.Hash == "" {
			continue
		}
		var key string
		match := matches[strings.ToLower(member.Torrent.Hash)]
		switch {
		case match.Kind == "movie" && match.TMDBID > 0:
			key = mediaKey("movie", match.TMDBID)
		case match.Kind == "episode" && match.TVDBID > 0:
			key = mediaKey("show", match.TVDBID)
		}
		if key == "" {
			for folder := directory(member.Path); folder != ""; folder = directory(folder) {
				if found, ok := folders[[2]string{member.Root, folder}]; ok {
					key = found
					break
				}
			}
		}
		if key == "" && kind != "show" && member.Root != "tvshows" {
			key = movieTorrentNameMatch(member, byName)
		}
		if key == "" && kind != "movie" && member.Root != "movies" {
			for _, label := range []string{videoStem(member.Path), member.Torrent.Name} {
				name, year := titleOf("show", label)
				if matched, unique := uniqueTorrentName(byName[[2]string{"tvshows", normalized(name)}], year, false); unique {
					key = matched
					break
				}
			}
		}
		group := c.groups[key]
		if group == nil {
			continue
		}
		if group.kind == "movie" {
			group.torrents = append(group.torrents, member.Torrent)
			continue
		}
		coordinates := uniqueCoordinates(episodeCoordinates(member.Path))
		if len(coordinates) == 0 && match.Season != nil && match.Episode != nil {
			coordinates = []coordinate{{*match.Season, *match.Episode}}
		}
		if len(coordinates) == 0 {
			continue
		}
		group.torrents = append(group.torrents, member.Torrent)
		if group.episodeTorrents == nil {
			group.episodeTorrents = make(map[coordinate][]TorrentLink)
		}
		for _, number := range coordinates {
			group.episodeTorrents[number] = append(group.episodeTorrents[number], member.Torrent)
		}
	}
}

func directory(value string) string {
	before, _, found := strings.Cut(value, "/")
	if !found {
		return ""
	}
	last := strings.LastIndexByte(value, '/')
	if last == 0 {
		return ""
	}
	if before == "" {
		return ""
	}
	return value[:last]
}

func mergeTorrentLinks(first, second []TorrentLink) []TorrentLink {
	result := make([]TorrentLink, 0, len(first)+len(second))
	seen := make(map[string]map[int]bool)
	for _, link := range slices.Concat(first, second) {
		hash := strings.ToLower(link.Hash)
		indexes := seen[hash]
		if indexes == nil {
			indexes = make(map[int]bool)
			seen[hash] = indexes
		}
		if !indexes[link.Index] {
			indexes[link.Index] = true
			result = append(result, link)
		}
	}
	return result
}

func movieTorrentNameMatch(member savedTorrentFile, byName map[[2]string]map[string]*int) string {
	labels := []string{videoStem(member.Path)}
	for folder := directory(member.Path); folder != ""; folder = directory(folder) {
		name := folder[strings.LastIndexByte(folder, '/')+1:]
		labels = append(labels, name)
	}
	labels = append(labels, member.Torrent.Name)
	for _, label := range labels {
		names, years := movieNames(label)
		for i, name := range names {
			if found, unique := uniqueTorrentName(byName[[2]string{"movies", normalized(name)}], years[i], true); unique {
				return found
			}
		}
	}
	return ""
}

func uniqueTorrentName(candidates map[string]*int, year *int, requireYear bool) (string, bool) {
	var found string
	var candidateYear *int
	for key, expected := range candidates {
		if !compatibleYears(expected, year) {
			continue
		}
		if found != "" {
			return "", false
		}
		found, candidateYear = key, expected
	}
	return found, found != "" && (!requireYear || year != nil || candidateYear == nil)
}
