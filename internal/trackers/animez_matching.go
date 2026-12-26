package trackers

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jlm-n/qwb/internal/animez"
)

var (
	animeExtension = regexp.MustCompile(`(?i)\.(?:mkv|mp4|m4v|avi|webm|m2ts|torrent)$`)
	animeTags      = regexp.MustCompile(`^(?:(?:480|540|576|720|1080|1440|2160|4320)[pi]|4k|blu ?ray|b[dr]rip|b[dr]|web(?: ?dl| ?rip)?|dvd|remux|[xh]26[45]|hevc|av1|10 ?bit|dual audio|multi audio|proper|repack)(?: |$)`)
	animeSeasons   = regexp.MustCompile(`(?i)\b(?:(?:season[ ._-]+|s)(\d{1,3})(?:e\d+|\b)|(\d{1,3})(?:st|nd|rd|th)[ ._-]+season\b|(\d{1,3})x\d+)`)
	animeSuffix    = regexp.MustCompile(` (?:season \d{1,3}|\d{1,3}(?:st|nd|rd|th) season|s\d{1,3})$`)
	animeEpisode   = regexp.MustCompile(`(?i)\b(?:episode|ep|e)[ ._-]*(\d{1,4})(?:v\d+)?\b`)
	animeTVPrefix  = regexp.MustCompile(`^(?:(?:season \d{1,3}|\d{1,3}(?:st|nd|rd|th) season|s\d{1,3}(?:e\d+)?|\d{1,3}x\d+)|(?:episode|ep|e) ?\d{1,4}(?:v\d+)?)(?: |$)`)
	animeNumber    = regexp.MustCompile(`^\d{1,4}(?: |$)`)
	animeBatch     = regexp.MustCompile(`^\d{1,4} \d{1,4}(?: |$)`)
	animeRange     = regexp.MustCompile(`(?i)[ ._]+-[ ._]+(\d{1,4})(?:v\d+)?(?:[ ._]*[-–][ ._]*(\d{1,4})(?:v\d+)?)?\b`)
)

func animeZFilter(query string, target Target, refinement string) func(animez.Item) bool {
	var titles []string
	terms := strings.Fields(normalizeTitle(query))
	if target.Title != "" {
		for _, name := range append([]string{target.Title}, target.Aliases...) {
			if title := normalizeTitle(name); title != "" && !slices.Contains(titles, title) {
				titles = append(titles, title)
			}
		}
		terms = strings.Fields(normalizeTitle(refinement))
	}
	return func(item animez.Item) bool {
		names := []string{animeExtension.ReplaceAllString(item.Name, "")}
		if item.ReleaseTitle != "" && item.ReleaseTitle != item.Name {
			names = append(names, animeExtension.ReplaceAllString(item.ReleaseTitle, ""))
		}
		if len(terms) > 0 && !animeTermsMatch(terms, append(append([]string{}, names...), item.AnimeTitles...)) {
			return false
		}
		if len(titles) > 0 && !animeTitleMatches(item, names, titles, target) {
			return false
		}
		if targetMediaKind(target) != "tv" {
			return true
		}
		return item.Format != "MOVIE" && item.Format != "MUSIC" && animeTVScope(item, names, target)
	}
}

func animeTermsMatch(terms, names []string) bool {
	for _, name := range names {
		words := strings.Fields(normalizeTitle(name))
		if !slices.ContainsFunc(terms, func(term string) bool { return !slices.Contains(words, term) }) {
			return true
		}
	}
	return false
}

func animeTitleMatches(item animez.Item, names, titles []string, target Target) bool {
	for _, title := range titles {
		for _, name := range names {
			if animeFileTitle(name, title, target) {
				return true
			}
		}
		for _, name := range item.AnimeTitles {
			linked := normalizeTitle(name)
			if (linked == title || target.Kind != "movie" && animeSuffix.ReplaceAllString(linked, "") == title) && animeLinkedYear(title, names, target) {
				return true
			}
		}
	}
	return false
}

func animeFileTitle(name, title string, target Target) bool {
	value := normalizeTitle(groupPrefix.ReplaceAllString(name, ""))
	if value == title {
		return true
	}
	tail, ok := strings.CutPrefix(value, title+" ")
	if !ok {
		return false
	}
	if year := titleYear.FindStringSubmatch(tail); year != nil {
		if target.Year > 0 && (target.Kind == "movie" || target.Kind == "show") {
			reported, _ := strconv.ParseInt(year[1], 10, 64)
			if reported != target.Year {
				return false
			}
		}
		tail = strings.TrimSpace(tail[len(year[0]):])
	}
	if tail == "" || animeTags.MatchString(tail) {
		return true
	}
	if target.Kind == "movie" {
		return false
	}
	if target.Kind == "show" {
		return titleSuffix.MatchString(tail) || animeBatch.MatchString(tail)
	}
	return animeTVPrefix.MatchString(tail) || titleSuffix.MatchString(tail) || animeNumber.MatchString(tail)
}

func animeLinkedYear(title string, names []string, target Target) bool {
	if target.Year <= 0 || target.Kind != "movie" && target.Kind != "show" {
		return true
	}
	foundDifferentYear := false
	for _, name := range names {
		if suffix, ok := strings.CutPrefix(normalizeTitle(groupPrefix.ReplaceAllString(name, "")), title+" "); ok {
			if year := titleYear.FindStringSubmatch(suffix); year != nil {
				value, _ := strconv.ParseInt(year[1], 10, 64)
				if value == target.Year {
					return true
				}
				foundDifferentYear = true
			}
		}
	}
	return !foundDifferentYear
}

func animeTVScope(item animez.Item, names []string, target Target) bool {
	if target.Kind == "show" {
		return animeShowPack(item, names, target)
	}
	if target.Season == nil {
		return true
	}
	season := *target.Season
	var seasons []int
	for _, name := range append(append([]string{}, names...), item.AnimeTitles...) {
		for _, fragments := range animeSeasons.FindAllStringSubmatch(strings.ReplaceAll(name, "_", "."), -1) {
			for _, value := range fragments[1:] {
				if number, err := strconv.Atoi(value); err == nil {
					seasons = append(seasons, number)
				}
			}
		}
	}
	taggedSeason := slices.Contains(seasons, season)
	if len(seasons) > 0 && !taggedSeason {
		return false
	}
	if target.Episode == nil && taggedSeason {
		return true
	}
	coords := []coordinates{}
	for _, name := range names {
		found := episodeCoordinates(strings.ReplaceAll(name, "/", " "))
		coords = append(coords, found...)
		if len(found) == 0 && season == 1 {
			bare := animeEpisode.FindStringSubmatch(strings.ReplaceAll(name, "_", "."))
			if bare != nil {
				number, _ := strconv.Atoi(bare[1])
				coords = append(coords, coordinates{season: 1, episode: number})
			}
		}
	}
	if len(coords) > 0 {
		return slices.ContainsFunc(coords, func(found coordinates) bool {
			return found.season == season && target.Episode != nil && found.episode == *target.Episode
		})
	}
	if season == 0 && len(seasons) == 0 && item.Format != "SPECIAL" && item.Format != "OVA" {
		return false
	}
	first, last, hasRange := animeEpisodeRange(item, names)
	if hasRange {
		absolute := target.AbsoluteEpisodes
		if len(absolute) == 0 && (season == 0 || season == 1) && target.Episode != nil {
			absolute = []int{*target.Episode}
		}
		if slices.ContainsFunc(absolute, func(number int) bool { return number >= first && number <= last }) {
			return true
		}
		return taggedSeason && target.Episode != nil && *target.Episode >= first && *target.Episode <= last
	}
	return item.Collection == "complete" && (taggedSeason || season == 1)
}

func animeShowPack(item animez.Item, names []string, target Target) bool {
	first, last, hasRange := animeEpisodeRange(item, names)
	if hasRange && first > 0 && first == last {
		return false
	}
	var matched bool
	for _, name := range names {
		source := strings.ReplaceAll(name, "_", ".")
		if len(episodeCoordinates(source)) > 0 || animeEpisode.MatchString(source) {
			return false
		}
		if seasonRange.MatchString(source) || seasonToken.MatchString(source) || completePack.MatchString(normalizeTitle(source)) {
			if !showPack(source, target) {
				return false
			}
			matched = true
		}
	}
	if matched {
		return true
	}
	if hasRange && last > 0 {
		return len(target.AbsoluteEpisodes) > 1 && !slices.ContainsFunc(target.AbsoluteEpisodes, func(number int) bool { return number < first || number > last })
	}
	return item.Collection == "complete" && len(target.Seasons) == 1
}

func animeEpisodeRange(item animez.Item, names []string) (int, int, bool) {
	if item.EpisodeStart != nil {
		first, end := int(*item.EpisodeStart), int(*item.EpisodeStart)
		if item.EpisodeEnd != nil {
			end = int(*item.EpisodeEnd)
		}
		return first, end, true
	}
	for _, name := range names {
		if values := animeRange.FindStringSubmatch(name); values != nil {
			first, _ := strconv.Atoi(values[1])
			last := first
			if value, err := strconv.Atoi(values[2]); err == nil {
				last = value
			}
			return first, last, true
		}
	}
	return 0, 0, false
}
