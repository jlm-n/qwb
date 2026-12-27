package library

import (
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

var (
	leadingEpisodeGroup = regexp.MustCompile(`(?i)^\[[a-z][a-z0-9 ._-]{1,39}\][ ._]*`)
	bracketSeason       = regexp.MustCompile(`(?i)^(?:season|s)[ ._-]*[[(] *([0-9]+) *(?:\]|\))$`)
	titleCountry        = regexp.MustCompile(` \([A-Z]{2}\)$`)
	titlePlural         = regexp.MustCompile(`(?i)\(s\)$`)
	releaseTranslation  = regexp.MustCompile(`^(.+?) \(([^()]+)\)$`)
	releaseRegion       = regexp.MustCompile(` (?:us|uk|au|ca|fr)$`)
	taggedNumber        = regexp.MustCompile(`(?i)(?:^|[^\pL\pN])(?:episode|ep)[ ._-]*([0-9]{1,3})(?:$|[^\pL\pN])`)
	dashNumber          = regexp.MustCompile(`(?i)[ ._]+-[ ._]+([0-9]{1,3})(?:v[0-9]+)?(?:$|[^\pL\pN])`)
)

func episodeParentSeason(file string) (int, bool) {
	segments := strings.Split(file, "/")
	for i := len(segments) - 2; i >= 0; i-- {
		folder := segments[i]
		if strings.EqualFold(folder, "specials") {
			return 0, true
		}
		if match := seasonDirectory.FindStringSubmatch(folder); match != nil {
			return numberOf(match[1]), true
		}
		if match := bracketSeason.FindStringSubmatch(folder); match != nil {
			return numberOf(match[1]), true
		}
		if match := explicitEpisode.FindStringSubmatch(folder); match != nil {
			return numberOf(match[1]), true
		}
	}
	return 0, false
}

func episodeNamedPrefix(file string) (string, *int, string) {
	stem := videoStem(file)
	at := len(stem)
	end := len(stem)
	for _, marker := range []*regexp.Regexp{explicitEpisode, xEpisode, looseEpisode, taggedNumber, dashNumber} {
		if index := marker.FindStringIndex(stem); index != nil && index[0] < at {
			at, end = index[0], index[1]
		}
	}
	if at == len(stem) {
		if lead := leadingEpisodeGroup.FindStringIndex(stem); lead != nil {
			if marker := groupEpisode.FindStringSubmatchIndex(stem); marker != nil && marker[2] > lead[1] {
				at, end = marker[2], marker[3]
			}
		}
	}
	if at == len(stem) {
		return "", nil, ""
	}
	prefix := strings.TrimRight(strings.TrimSpace(stem[:at]), "-._ ")
	if without := leadingEpisodeGroup.ReplaceAllString(prefix, ""); normalized(without) != "" {
		prefix = without
	}
	name, year := titleOf("show", prefix)
	return name, year, stem[end:]
}

func knownShowEpisodeNames(group *mediaGroup) (map[string]bool, map[string]bool, map[string]bool) {
	meta := group.match.Metadata
	names := make(map[string]bool)
	regional := make(map[string]bool)
	dated := make(map[string]bool)
	for _, title := range append([]string{meta.Title}, meta.Aliases...) {
		regional[normalized(titleCountry.ReplaceAllString(title, ""))] = true
		dated[normalized(title)] = true
	}
	all := append([]string{group.title, meta.Title}, meta.Aliases...)
	for _, folder := range group.folders {
		top := path.Base(folder)
		if !bareSeasonDirectory.MatchString(top) {
			name, _ := titleOf("show", top)
			if name != "" {
				all = append(all, name)
			}
		}
	}
	for _, title := range all {
		names[normalized(title)] = true
		names[normalized(strings.NewReplacer("'", " ", "’", " ").Replace(title))] = true
		names[normalized(titlePlural.ReplaceAllString(title, "s"))] = true
		if parts := akaMarker.Split(title, -1); len(parts) > 1 {
			for _, part := range parts {
				name, _ := titleOf("show", part)
				names[normalized(name)] = true
			}
		}
	}
	return names, regional, dated
}

type episodeFileAssignments struct {
	once     sync.Once
	files    map[coordinate][]File
	resolved bool
}

func (c catalog) assignedEpisodeFiles(group *mediaGroup) (map[coordinate][]File, bool) {
	// File and metadata assignments are fixed for the lifetime of a catalogue
	// snapshot. Reuse them while deriving date- and time-dependent summaries.
	result := &group.episodeFiles
	result.once.Do(func() {
		result.files = make(map[coordinate][]File, len(group.match.Episodes))
		result.resolved = true
		for _, episode := range group.match.Episodes {
			result.files[coordinate{episode.Season, episode.Number}] = nil
		}
		accept := c.episodeTitleMatcher(group)
		for _, file := range group.files {
			coordinates := uniqueCoordinates(episodeCoordinates(file.Path))
			if len(coordinates) == 0 || !accept(file.Path, coordinates) {
				result.resolved = false
				continue
			}
			for _, episode := range coordinates {
				if _, exists := result.files[episode]; exists {
					result.files[episode] = append(result.files[episode], file)
				} else {
					result.resolved = false
				}
			}
		}
	})
	return result.files, result.resolved
}

func (c catalog) episodeTitleMatcher(group *mediaGroup) func(string, []coordinate) bool {
	meta := group.match.Metadata
	names, regional, dated := knownShowEpisodeNames(group)
	titles := make(map[coordinate][]string, len(group.match.Episodes))
	for _, episode := range group.match.Episodes {
		titles[coordinate{episode.Season, episode.Number}] = append([]string{episode.Title}, episode.Aliases...)
	}
	year := meta.Year
	if year == nil {
		year = group.year
	}
	return func(file string, coords []coordinate) bool {
		title, namedYear, suffix := episodeNamedPrefix(file)
		name := normalized(title)
		if name == "" {
			return true
		}
		translated := releaseTranslation.FindStringSubmatch(title)
		isTranslated := translated != nil && names[normalized(translated[1])] && names[normalized(translated[2])]
		apostrophes := normalized(strings.NewReplacer("'", " ", "’", " ").Replace(title))
		if namedYear != nil && (dated[name+" "+strconv.Itoa(*namedYear)] || (year != nil && *namedYear == *year && regional[name])) {
			return true
		}
		if compatibleYears(namedYear, year) && (names[name] || names[apostrophes] || isTranslated) {
			return true
		}
		if len(coords) != 1 || !compatibleYears(namedYear, year) || c.ambiguousShowEpisodeName(name, namedYear, meta.ID) {
			return false
		}
		season, explicit := episodeParentSeason(file)
		if !explicit || season != coords[0].season {
			return false
		}
		releaseFolder := ""
		for _, folder := range group.folders {
			if strings.HasPrefix(file, folder+"/") {
				releaseFolder = folder
				break
			}
		}
		if releaseFolder == "" || len(titles[coords[0]]) == 0 {
			return false
		}
		episodeText := " " + normalized(suffix) + " "
		if slices.ContainsFunc(titles[coords[0]], func(title string) bool {
			label := normalized(title)
			return len(strings.Fields(label)) >= 3 && strings.Contains(episodeText, " "+label+" ")
		}) {
			return true
		}
		if base := releaseRegion.ReplaceAllString(name, ""); base != name && names[base] && !c.ambiguousShowEpisodeName(base, year, meta.ID) {
			return true
		}
		folderName, folderYear := titleOf("show", path.Base(releaseFolder))
		return namedYear != nil && folderYear != nil && *namedYear == *folderYear && oneLabelEdit(name, normalized(folderName))
	}
}

func (c catalog) ambiguousShowEpisodeName(name string, year *int, id int64) bool {
	for _, group := range c.groups {
		meta := group.match.Metadata
		if group.kind == "show" && meta != nil && meta.ID != id && compatibleYears(meta.Year, year) &&
			slices.ContainsFunc(append([]string{meta.Title}, meta.Aliases...), func(label string) bool { return normalized(label) == name }) {
			return true
		}
	}
	return false
}

func oneLabelEdit(first, second string) bool {
	shorter, longer := []rune(first), []rune(second)
	if len(shorter) > len(longer) {
		shorter, longer = longer, shorter
	}
	if len(shorter) < 8 || len(longer)-len(shorter) > 1 {
		return false
	}
	for i, value := range shorter {
		if value != longer[i] {
			if len(shorter) == len(longer) {
				i++
				return slices.Equal(shorter[i:], longer[i:])
			}
			return slices.Equal(shorter[i:], longer[i+1:])
		}
	}
	return len(shorter) != len(longer)
}
