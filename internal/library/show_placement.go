package library

import (
	"regexp"
	"slices"
	"strings"
)

var (
	episodeRevision = regexp.MustCompile(`(?i)[ ._-]+(?:repack[0-9]*|proper)[ ._-]*$`)
	nonEpisode      = regexp.MustCompile(`(?i)(?:^|[^\pL\pN])(?:creditless|textless)(?:$|[^\pL\pN])`)
)

type matchedShow struct {
	group    *mediaGroup
	episodes map[coordinate]providerEpisode
}

func (c catalog) reassignShowFiles(explicit map[string]savedTorrentMatch, paths func(string) bool) {
	shows := make(map[string]matchedShow)
	byName := make(map[string]map[string]*int)
	for key, group := range c.groups {
		meta := group.match.Metadata
		if group.kind != "show" || meta == nil {
			continue
		}
		index := make(map[coordinate]providerEpisode, len(group.match.Episodes))
		for _, episode := range group.match.Episodes {
			index[coordinate{episode.Season, episode.Number}] = episode
		}
		shows[key] = matchedShow{group: group, episodes: index}
		for _, title := range append([]string{meta.Title}, meta.Aliases...) {
			name := normalized(title)
			if byName[name] == nil {
				byName[name] = make(map[string]*int)
			}
			byName[name][key] = meta.Year
		}
	}
	reassigned := make(map[string][]File)
	for key, source := range shows {
		source.group.files = slices.DeleteFunc(source.group.files, func(file File) bool {
			if paths != nil && !paths(file.Path) {
				return false
			}
			show, year, number, label := labeledEpisode(file.Path)
			if label == "" {
				return false
			}
			if _, found := source.episodes[number]; found {
				return false
			}
			targetKey, unique := uniqueTorrentName(byName[show], year, false)
			if !unique || targetKey == key {
				return false
			}
			target := shows[targetKey]
			episode, found := target.episodes[number]
			if !found || !slices.ContainsFunc(append([]string{episode.Title}, episode.Aliases...), func(name string) bool { return normalized(name) == label }) {
				return false
			}
			for _, link := range file.Torrents {
				if match, ok := explicit[strings.ToLower(link.Hash)]; ok &&
					(match.Kind != "episode" || match.TVDBID != target.group.match.Metadata.ID ||
						(match.Season != nil && *match.Season != number.season) || (match.Episode != nil && *match.Episode != number.number)) {
					return false
				}
			}
			reassigned[targetKey] = append(reassigned[targetKey], file)
			return true
		})
	}
	for key, files := range reassigned {
		shows[key].group.files = append(shows[key].group.files, files...)
	}
}

func labeledEpisode(file string) (string, *int, coordinate, string) {
	stem := videoStem(file)
	tags := explicitEpisode.FindAllStringIndex(stem, -1)
	if len(tags) != 1 || nonEpisode.MatchString(stem) {
		return "", nil, coordinate{}, ""
	}
	coordinates := uniqueCoordinates(episodeCoordinates(file))
	if len(coordinates) != 1 {
		return "", nil, coordinate{}, ""
	}
	parts := tags[0]
	name, year := titleOf("show", stem[:parts[0]])
	suffix := stem[parts[1]:]
	if tag := releaseMarker.FindStringIndex(suffix); tag != nil {
		suffix = suffix[:tag[0]]
	}
	label := normalized(episodeRevision.ReplaceAllString(suffix, ""))
	return normalized(name), year, coordinates[0], label
}

type preferredShowFolders map[string]*mediaGroup

func (c catalog) preferredShowFolders() preferredShowFolders {
	owners := make(preferredShowFolders)
	for _, group := range c.groups {
		if group.kind != "show" || group.match.Metadata == nil || group.preferred == nil || *group.preferred == "" || !validFolder(*group.preferred) {
			continue
		}
		if _, occupied := owners[*group.preferred]; occupied {
			owners[*group.preferred] = nil
		} else {
			owners[*group.preferred] = group
		}
	}
	return owners
}

func (owners preferredShowFolders) contains(filePath string) bool {
	for folder := directory(filePath); folder != ""; folder = directory(folder) {
		if owner, mapped := owners[folder]; mapped {
			return owner != nil
		}
	}
	return false
}

func (c catalog) applyPreferredShowFolders(owners preferredShowFolders) {
	if len(owners) == 0 {
		return
	}
	claimed := make(map[*mediaGroup][]File)
	for key, group := range c.groups {
		if group.kind != "show" || len(group.files) == 0 {
			continue
		}
		previous := len(group.files)
		group.files = slices.DeleteFunc(group.files, func(file File) bool {
			for folder := directory(file.Path); folder != ""; folder = directory(folder) {
				owner, mapped := owners[folder]
				if !mapped {
					continue
				}
				if owner == nil || (owner != group && (group.match.Metadata != nil || !preferredShowFile(owner, file.Path))) {
					return false
				}
				if !slices.Contains(owner.folders, folder) {
					owner.folders = append(owner.folders, folder)
				}
				if owner != group {
					claimed[owner] = append(claimed[owner], file)
					return true
				}
				return false
			}
			return false
		})
		if previous > 0 && len(group.files) == 0 && group.match.Metadata == nil {
			delete(c.groups, key)
		}
	}
	for group, files := range claimed {
		group.files = append(group.files, files...)
	}
}

func preferredShowFile(owner *mediaGroup, file string) bool {
	stem := videoStem(file)
	at := len(stem)
	for _, pattern := range []*regexp.Regexp{explicitEpisode, xEpisode, looseEpisode} {
		if atMatch := pattern.FindStringIndex(stem); atMatch != nil {
			at = min(at, atMatch[0])
		}
	}
	if at == len(stem) {
		return true
	}
	name, year := titleOf("show", stem[:at])
	if normalized(name) == "" {
		return true
	}
	meta := owner.match.Metadata
	return compatibleYears(meta.Year, year) && exactNames([]string{name}, *meta)
}
