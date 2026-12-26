package trackers

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var (
	brackets         = strings.NewReplacer("(", "", ")", "", "[", "", "]", "")
	extension        = regexp.MustCompile(`(?i)\.(?:mkv|mp4|avi|m2ts|torrent)$`)
	imdbID           = regexp.MustCompile(`(?i)^(?:tt)?([0-9]{1,15})$`)
	tvCategory       = regexp.MustCompile(`(?i)^(?:tv|television|tvshows?|series)(?:$|[\s/_-])`)
	movieCategory    = regexp.MustCompile(`(?i)^(?:movies?|films?|cin[eé]ma)(?:$|[\s/_-])`)
	episodeToken     = regexp.MustCompile(`(?i)\bs(?:eason[ ._-]+)?(\d{1,3})[ ._-]*e(?:pisode[ ._-]+)?(\d{1,4})(?:[ ._-]*e(\d{1,4}))?\b`)
	alternateEpisode = regexp.MustCompile(`(?i)\b(\d{1,3})x(\d{1,4})\b`)
	seasonToken      = regexp.MustCompile(`(?i)\bs(?:easons?|aisons?)?[ ._-]*(\d{1,3})\b`)
	seasonRange      = regexp.MustCompile(`(?i)\bs(?:easons?|aisons?)?[ ._-]*(\d{1,3})(?:[ ._]*[-–—][ ._]*|[ ._]+(?:to|à|a)[ ._]+)(?:s(?:easons?|aisons?)?[ ._-]*)?(\d{1,3})\b`)
	groupPrefix      = regexp.MustCompile(`^\[[^\]\r\n]{1,60}\]\s*`)
	titleYear        = regexp.MustCompile(`^((?:18|19|20)[0-9]{2})(?: |$)`)
	titleSuffix      = regexp.MustCompile(`^(?:s ?\d{1,3}(?:e\d{1,4})*|(?:saisons?|seasons?) \d{1,3}|\d{1,3}x\d{1,4}|(?:the )?complet(?:e|s|es)?|int[eé]grale?|all seasons?|full series|series (?:pack|complete)|480p|576p|720p|1080[pi]|2160p|4k|uhd|blu ?ray|web|dvd|remux|french|multi)(?: |$)`)
	completePack     = regexp.MustCompile(`\b(?:complet(?:e|s|es)?|int[eé]grale?|all seasons?|full series|series pack)\b`)
	singleSeasonPack = regexp.MustCompile(`\b(?:(?:the )?complete season|season complete|saison complete|int[eé]grale de la saison)\b`)
)

func NormalizeIMDBID(input string) string {
	match := imdbID.FindStringSubmatch(strings.TrimSpace(input))
	if match == nil {
		return ""
	}
	id, _ := strconv.ParseInt(match[1], 10, 64)
	if id <= 0 {
		return ""
	}
	return fmt.Sprintf("tt%07d", id)
}

func normalizeQuery(input string) string {
	words := strings.FieldsFunc(brackets.Replace(strings.ToLower(norm.NFKC.String(input))), func(c rune) bool {
		return unicode.IsSpace(c) || c == '.' || c == '_' || c == '-'
	})
	selected := words[:0]
	for _, word := range words {
		switch word {
		case "rarbg", "sdr", "limited", "hdr10plus", "proper":
		default:
			selected = append(selected, word)
		}
	}
	return strings.Join(selected, " ")
}

func normalizeTitle(input string) string {
	folded := strings.Map(func(character rune) rune {
		if unicode.IsMark(character) || character == '\'' || character == '’' {
			return -1
		}
		return character
	}, strings.ToLower(norm.NFKD.String(input)))
	return strings.Join(strings.FieldsFunc(strings.ReplaceAll(folded, "&", " and "), func(c rune) bool {
		return !unicode.IsLetter(c) && !unicode.IsDigit(c)
	}), " ")
}

func mediaQuery(target Target) string {
	parts := []string{extension.ReplaceAllString(target.Title, "")}
	switch {
	case target.Kind == "movie" && target.Year > 0:
		parts = append(parts, strconv.FormatInt(target.Year, 10))
	case target.Season != nil && (target.Kind == "season" || target.Kind == "episode"):
		marker := fmt.Sprintf("S%02d", *target.Season)
		if target.Kind == "episode" && target.Episode != nil {
			marker += fmt.Sprintf("E%02d", *target.Episode)
		}
		parts = append(parts, marker)
	}
	return normalizeQuery(strings.Join(parts, " "))
}

func titleMatches(name string, target Target) bool {
	normalized := normalizeTitle(groupPrefix.ReplaceAllString(name, ""))
	for _, candidate := range append([]string{target.Title}, target.Aliases...) {
		title := normalizeTitle(candidate)
		remainder, found := strings.CutPrefix(normalized, title)
		if !found || title == "" {
			continue
		}
		if remainder == "" {
			return true
		}
		if remainder[0] != ' ' {
			continue
		}
		remainder = remainder[1:]
		if year := titleYear.FindStringSubmatch(remainder); year != nil {
			value, _ := strconv.ParseInt(year[1], 10, 64)
			if target.Year > 0 && value != target.Year {
				continue
			}
			remainder = remainder[len(year[0]):]
		}
		if remainder == "" || titleSuffix.MatchString(remainder) {
			return true
		}
	}
	return false
}

type coordinates struct{ season, episode int }

func episodeCoordinates(name string) []coordinates {
	name = strings.ReplaceAll(name, "_", ".")
	var found []coordinates
	for _, pattern := range []*regexp.Regexp{episodeToken, alternateEpisode} {
		for _, match := range pattern.FindAllStringSubmatch(name, -1) {
			season, _ := strconv.Atoi(match[1])
			for _, text := range match[2:] {
				if episode, err := strconv.Atoi(text); err == nil {
					found = append(found, coordinates{season, episode})
				}
			}
		}
	}
	return found
}

func releasePaths(attributes map[string]json.RawMessage) []string {
	paths := []string{readString(attributes["name"])}
	var files []struct{ Name string }
	if json.Unmarshal(attributes["files"], &files) == nil {
		for _, file := range files {
			paths = append(paths, file.Name)
		}
	}
	return paths
}

func includesSeason(attributes map[string]json.RawMessage, expected int) bool {
	reported := int(positive(attributes["season_number"]))
	if reported > 0 && reported != expected {
		return false
	}
	hasEvidence := false
	for _, name := range releasePaths(attributes) {
		for _, coordinate := range episodeCoordinates(name) {
			if coordinate.season == expected {
				return true
			}
			hasEvidence = true
		}
		for _, label := range seasonToken.FindAllStringSubmatch(strings.ReplaceAll(name, "_", "."), -1) {
			season, _ := strconv.Atoi(label[1])
			if season == expected {
				return true
			}
			hasEvidence = true
		}
	}
	return !hasEvidence && reported > 0
}

func matchesEpisode(attributes map[string]json.RawMessage, season, episode *int, requireEvidence bool) bool {
	if season == nil && episode == nil {
		return true
	}
	reportedSeason := readInteger(attributes["season_number"])
	reportedEpisode := readInteger(attributes["episode_number"])
	conflicts := func(reported *int64, expected *int) bool {
		return reported != nil && *reported != 0 && expected != nil && *reported != int64(*expected)
	}
	if conflicts(reportedSeason, season) || conflicts(reportedEpisode, episode) {
		return false
	}
	paths := releasePaths(attributes)
	hasEvidence := false
	for _, name := range paths {
		for _, actual := range episodeCoordinates(name) {
			if (season == nil || actual.season == *season) && (episode == nil || actual.episode == *episode) {
				return true
			}
			hasEvidence = true
		}
	}
	if hasEvidence {
		return false
	}
	if requireEvidence {
		return (season == nil || reportedSeason != nil && *reportedSeason == int64(*season)) &&
			(episode == nil || reportedEpisode != nil && *reportedEpisode == int64(*episode))
	}
	pack := seasonToken.FindStringSubmatch(strings.ReplaceAll(paths[0], "_", "."))
	if season != nil && pack != nil {
		value, _ := strconv.Atoi(pack[1])
		return value == *season
	}
	return true
}

func showPack(name string, target Target) bool {
	name = strings.ReplaceAll(name, "_", ".")
	available := make(map[int]bool)
	withoutRanges := seasonRange.ReplaceAllStringFunc(name, func(text string) string {
		match := seasonRange.FindStringSubmatch(text)
		first, _ := strconv.Atoi(match[1])
		last, _ := strconv.Atoi(match[2])
		if first >= last {
			return text
		}
		for season := max(first, 1); season <= last; season++ {
			available[season] = true
		}
		return " "
	})
	if len(episodeCoordinates(withoutRanges)) > 0 {
		return false
	}
	labels := seasonToken.FindAllStringSubmatch(withoutRanges, -1)
	for _, label := range labels {
		season, _ := strconv.Atoi(label[1])
		if season > 0 {
			available[season] = true
		}
	}
	if len(available) > 0 || len(labels) > 0 {
		if len(target.Seasons) > 0 {
			for _, season := range target.Seasons {
				if season > 0 && !available[season] {
					return false
				}
			}
			return len(available) > 0
		}
		for i := 1; i <= len(available); i++ {
			if !available[i] {
				return false
			}
		}
		return len(available) > 1
	}
	normalized := normalizeTitle(withoutRanges)
	return completePack.MatchString(normalized) && (!singleSeasonPack.MatchString(normalized) || len(target.Seasons) == 1)
}

func matchesTarget(attributes map[string]json.RawMessage, target Target, reference *reference, textFallback bool) bool {
	category := readString(attributes["category"])
	movie := target.Kind == "movie" || (target.TMDBID > 0 && target.TVDBID == 0 && (target.Kind == "torrent" || target.Kind == "cross-seed"))
	if movie {
		if raw := attributes["tmdb_id"]; target.TMDBID > 0 && len(raw) > 0 && positive(raw) != target.TMDBID {
			return false
		}
		return !tvCategory.MatchString(category)
	}
	television := target.TVDBID > 0 || target.Kind == "show" || target.Kind == "season" || target.Kind == "episode"
	if !television {
		return true
	}
	if movieCategory.MatchString(category) {
		return false
	}
	tvID := attributes["tvdb_id"]
	reported := positive(tvID)
	if reference != nil && !textFallback && positive(attributes["tmdb_id"]) != reference.tmdbID {
		return false
	}
	if target.TVDBID > 0 && len(tvID) > 0 && reported != target.TVDBID && !(reported == 0 && (textFallback || reference != nil)) {
		return false
	}
	if textFallback && !titleMatches(readString(attributes["name"]), target) {
		return false
	}
	if target.Kind == "show" {
		name := readString(attributes["name"])
		return positive(attributes["episode_number"]) == 0 &&
			(target.TVDBID > 0 && reported == target.TVDBID || titleMatches(name, target)) && showPack(name, target)
	}
	if target.Kind == "season" && target.Season != nil {
		return includesSeason(attributes, *target.Season)
	}
	return matchesEpisode(attributes, target.Season, target.Episode, textFallback)
}

func matchesAdvanced(attributes map[string]json.RawMessage, criteria Criteria, kind string) bool {
	category := readString(attributes["category"])
	if kind == "movie" && tvCategory.MatchString(category) ||
		(kind == "tv" || criteria.TVDBID > 0 || criteria.Season != nil || criteria.Episode != nil) && movieCategory.MatchString(category) {
		return false
	}
	for _, pair := range [][2]int64{{positive(attributes["tmdb_id"]), criteria.TMDBID}, {positive(attributes["tvdb_id"]), criteria.TVDBID}} {
		if pair[0] != 0 && pair[1] != 0 && pair[0] != pair[1] {
			return false
		}
	}
	imdb := readString(attributes["imdb_id"])
	if value := positive(attributes["imdb_id"]); imdb == "" && value > 0 {
		imdb = strconv.FormatInt(value, 10)
	}
	if reported := NormalizeIMDBID(imdb); reported != "" && criteria.IMDBID != "" && reported != criteria.IMDBID {
		return false
	}
	if criteria.Season != nil && criteria.Episode == nil {
		return includesSeason(attributes, *criteria.Season)
	}
	return matchesEpisode(attributes, criteria.Season, criteria.Episode, true)
}
