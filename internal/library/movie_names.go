package library

import (
	"path"
	"regexp"
	"strings"
)

var (
	movieYear              = regexp.MustCompile(`(?:[ ._-]+|[ ._]*[[(])((?:18|19|20)[0-9]{2})(?:[])])?(?:$|[^\pL\pN])`)
	knownReleaseQualifiers = regexp.MustCompile(`^(?:(?:uhd|4k|hybrid|imax(?: enhanced)?|hdr|dv|dovi|internal|(?:repack|proper)(?: [0-9]{1,3})?|dc|(?:the )?(?:(?:directors?|extended|theatrical|international|unrated|uncut)(?: cut| edition| version)?|(?:final|bootleg|ultimate) cut|(?:special|collectors?|deluxe|ultimate|anniversary) edition|(?:limited|remastered|restored)(?: edition)?|criterion(?: collection)?)|multi|dual(?: audio)?|french|true ?french|vff|vfq|vof|vostfr|english|german|spanish|italian|japanese|chinese|mandarin|cantonese|korean|macedonian|russian|norwegian|portuguese|dubbed|subbed)(?: |$))+$`)
)

func parseMovieTitle(value string) (string, *int) {
	titles, years := movieNames(value)
	if len(titles) == 0 {
		return "", nil
	}
	var year *int
	for _, value := range years {
		if value != nil {
			year = value
			break
		}
	}
	return titles[0], year
}

func movieNames(value string) ([]string, []*int) {
	value = strings.TrimSpace(value)
	if videoFile(value) {
		value = videoStem(value)
	}
	if marker := releaseMarker.FindStringIndex(value); marker != nil && marker[0] > 0 {
		value = value[:marker[0]]
	}
	parts := akaMarker.Split(value, -1)
	titles := make([]string, 0, len(parts))
	years := make([]*int, 0, len(parts))
	for _, name := range parts {
		name = strings.TrimRight(strings.TrimSpace(name), "._- ")
		if strings.HasSuffix(name, ")") && strings.Count(name, ")") > strings.Count(name, "(") {
			name = strings.TrimSuffix(name, ")")
		}
		if strings.HasSuffix(name, "]") && strings.Count(name, "]") > strings.Count(name, "[") {
			name = strings.TrimSuffix(name, "]")
		}
		for _, match := range movieYear.FindAllStringSubmatchIndex(name, -1) {
			if match[0] > 0 && knownReleaseQualifiers.MatchString(normalized(name[match[3]:])) {
				name = name[:match[3]]
				break
			}
		}
		title, year := titleOf("movie", name)
		if title != "" {
			titles = append(titles, title)
			years = append(years, year)
		}
	}
	return titles, years
}

func primaryMovieObservation(key observation) bool {
	if key.Folder == "" || strings.Contains(key.Folder, "/") {
		return false
	}
	title, year := titleOf("movie", key.Folder)
	return observationKey("movie", key.Folder, title, year) == key.Key
}

func videoStem(file string) string {
	name := path.Base(file)
	if strings.HasSuffix(strings.ToLower(name), ".!qb") {
		name = name[:len(name)-4]
	}
	return strings.TrimSuffix(name, path.Ext(name))
}

func movieFeatureFolders(files []File) map[string]string {
	maybe := make(map[string]string)
	for _, file := range files {
		if file.Root != "movies" || !videoFile(file.Path) || !strings.HasSuffix(strings.ToLower(videoStem(file.Path)), "-other") {
			continue
		}
		folder := path.Dir(file.Path)
		if folder != "." {
			name, _ := parseMovieTitle(path.Base(folder))
			maybe[folder] = normalized(name)
		}
	}
	main := make(map[string]string)
	for _, file := range files {
		if file.Root != "movies" || !videoFile(file.Path) || strings.HasSuffix(strings.ToLower(videoStem(file.Path)), "-other") {
			continue
		}
		folder := path.Dir(file.Path)
		if expected := maybe[folder]; expected != "" {
			name, _ := parseMovieTitle(videoStem(file.Path))
			if normalized(name) == expected {
				main[folder] = expected
			}
		}
	}
	return main
}

func movieBonusFile(file File, folders map[string]string) bool {
	expected := folders[path.Dir(file.Path)]
	if expected == "" || !strings.HasSuffix(strings.ToLower(videoStem(file.Path)), "-other") {
		return false
	}
	name, _ := parseMovieTitle(videoStem(file.Path))
	return normalized(name) != expected
}
