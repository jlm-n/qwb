package providers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

const artworkOrigin = "https://artworks.thetvdb.com"

var (
	languagePattern = regexp.MustCompile(`^[a-z]{2,8}(?:-[a-z0-9]{2,8})*$`)
	artworkPattern  = regexp.MustCompile(`(?i)^/banners/(?:[A-Z0-9_.-]+/)*[A-Z0-9_.-]+\.(?:jpe?g|png|webp)$`)
	imdbPattern     = regexp.MustCompile(`(?i)^(?:tt)?([0-9]{1,15})$`)
	imdbSource      = regexp.MustCompile(`(?i)^(?:www\.)?imdb(?:\.com)?$`)
	integerPattern  = regexp.MustCompile(`^[0-9]+$`)
)

type record map[string]json.RawMessage

func object(raw json.RawMessage) record {
	var value record
	if json.Unmarshal(raw, &value) != nil {
		return nil
	}
	return value
}

func array(raw json.RawMessage) []json.RawMessage {
	var value []json.RawMessage
	if json.Unmarshal(raw, &value) != nil {
		return nil
	}
	return value
}

func text(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	return strings.TrimSpace(value)
}

func (r record) text(key string) string { return text(r[key]) }

func (r record) firstText(keys ...string) string {
	for _, key := range keys {
		if value := r.text(key); value != "" {
			return value
		}
	}
	return ""
}

func (r record) firstRaw(keys ...string) json.RawMessage {
	for _, key := range keys {
		if raw := r[key]; len(raw) != 0 && string(raw) != "null" {
			return raw
		}
	}
	return nil
}

func numeric(raw json.RawMessage, allowText bool) (int64, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, false
	}
	numbers := string(raw)
	if allowText && raw[0] == '"' {
		var value string
		if json.Unmarshal(raw, &value) != nil {
			return 0, false
		}
		numbers = value
	}
	if !integerPattern.MatchString(numbers) {
		return 0, false
	}
	value, err := strconv.ParseInt(numbers, 10, 64)
	return value, err == nil && value <= maxProviderID
}

func languageID(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if len(value) <= 64 && languagePattern.MatchString(value) {
		return value
	}
	return ""
}

func date(value string) *string {
	if len(value) != len(time.DateOnly) {
		return nil
	}
	if parsed, err := time.Parse(time.DateOnly, value); err != nil || parsed.Format(time.DateOnly) != value {
		return nil
	}
	return &value
}

func numericYear(raw json.RawMessage) *int {
	if year, ok := numeric(raw, true); ok && year >= 1000 && year < 10000 {
		value := int(year)
		return &value
	}
	return nil
}

func dateYear(day string) *int {
	if date(day) == nil {
		return nil
	}
	return numericYear(json.RawMessage(day[:4]))
}

func optionalText(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func artwork(raw string) *string {
	if strings.HasPrefix(raw, "/banners/") {
		raw = artworkOrigin + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || !strings.EqualFold(parsed.Hostname(), "artworks.thetvdb.com") ||
		(parsed.Port() != "" && parsed.Port() != "443") || parsed.User != nil || strings.ContainsAny(raw, "?#") || parsed.RawPath != "" {
		return nil
	}
	cleaned := path.Clean(parsed.Path)
	if !artworkPattern.MatchString(cleaned) {
		return nil
	}
	return optionalText(artworkOrigin + cleaned)
}

func remoteID[T comparable](entry record, read func(json.RawMessage) T, matches func(string) bool) T {
	var own T
	for _, field := range []string{"remoteIds", "remote_ids"} {
		for _, row := range array(entry[field]) {
			remote := object(row)
			if !matches(remote.text("sourceName")) {
				continue
			}
			var zero T
			if id := read(remote["id"]); id != zero {
				if own != zero && own != id {
					return zero
				}
				own = id
			}
		}
	}
	return own
}

func tmdbID(entry record) int64 {
	return remoteID(entry, func(raw json.RawMessage) int64 {
		id, _ := numeric(raw, true)
		if validProviderID(id) {
			return id
		}
		return 0
	}, func(source string) bool { return strings.EqualFold(source, "themoviedb.com") })
}

func imdbID(entry record) string {
	return remoteID(entry, func(raw json.RawMessage) string {
		id := text(raw)
		if id == "" {
			if number, ok := numeric(raw, false); ok {
				id = strconv.FormatInt(number, 10)
			}
		}
		if pieces := imdbPattern.FindStringSubmatch(id); pieces != nil {
			if number, _ := strconv.ParseInt(pieces[1], 10, 64); number > 0 {
				return fmt.Sprintf("tt%07d", number)
			}
		}
		return ""
	}, imdbSource.MatchString)
}

func aliasNames(raw json.RawMessage) []string {
	var aliases []string
	for _, value := range array(raw) {
		name := object(value).text("name")
		if name == "" {
			name = text(value)
		}
		aliases = append(aliases, name)
	}
	return aliases
}

func uniqueAliases(title string, names []string) []string {
	aliases := []string{}
	seen := map[string]bool{"": true, title: true}
	for _, name := range names {
		if !seen[name] {
			aliases = append(aliases, name)
			seen[name] = true
		}
	}
	return aliases
}

func showID(entry record) int64 {
	id, ok := numeric(entry.firstRaw("tvdb_id", "id"), true)
	if !ok || !validProviderID(id) {
		return 0
	}
	return id
}

func showCandidate(entry record, title string, extraAliases []string) (ShowMetadata, bool) {
	id := showID(entry)
	if title == "" || id == 0 {
		return ShowMetadata{}, false
	}
	year := numericYear(entry["year"])
	if year == nil {
		year = dateYear(entry.firstText("firstAired", "first_air_time"))
	}
	aliases := append(aliasNames(entry["aliases"]), entry.text("title"))
	translations := object(entry["translations"])
	languages := make([]string, 0, len(translations))
	for key := range translations {
		languages = append(languages, key)
	}
	sort.Strings(languages)
	for _, key := range languages {
		aliases = append(aliases, text(translations[key]))
	}
	var poster *string
	for _, key := range []string{"thumbnail", "image", "image_url"} {
		if poster = artwork(entry.text(key)); poster != nil {
			break
		}
	}
	return ShowMetadata{ID: id, Title: title, Year: year, Slug: optionalText(entry.text("slug")), Aliases: uniqueAliases(title, append(aliases, extraAliases...)), PosterURL: poster, TMDBID: tmdbID(entry), IMDbID: imdbID(entry)}, true
}

func (t *tvdb) search(ctx context.Context, query string, year *int) ([]ShowMetadata, error) {
	params := url.Values{"type": {"series"}, "query": {query}}
	if year != nil {
		params.Set("year", strconv.Itoa(*year))
	}
	result, err := t.get(ctx, "search", params)
	if err != nil {
		return nil, err
	}
	rows := array(result["data"])
	if rows == nil {
		return nil, errors.New("TVDB returned an invalid series search result")
	}
	shows := make([]ShowMetadata, 0, len(rows))
	for _, row := range rows {
		entry := object(row)
		if show, ok := showCandidate(entry, entry.firstText("name", "title"), nil); ok {
			shows = append(shows, show)
		}
	}
	return shows, nil
}

func (t *tvdb) series(ctx context.Context, id int64) (record, error) {
	if !validProviderID(id) {
		return nil, errors.New("invalid TVDB series ID")
	}
	result, err := t.get(ctx, seriesPath(id), nil)
	if err != nil {
		return nil, err
	}
	entry := object(result["data"])
	if showID(entry) != id {
		return nil, errors.New("TVDB returned an invalid series record")
	}
	return entry, nil
}

func (t *tvdb) title(ctx context.Context, id int64, language string) (ShowMetadata, error) {
	entry, err := t.series(ctx, id)
	if err != nil {
		return ShowMetadata{}, err
	}
	original := languageID(entry.text("originalLanguage"))
	target := languageID(language)
	if target == "" {
		target = original
	}
	baseLanguage := languageID(entry.text("language"))
	if baseLanguage == "" {
		baseLanguage = original
	}
	base := entry.firstText("name", "title")
	title := base
	aliases := []string{base}
	if target != "" && (base == "" || baseLanguage != target) {
		translation, err := t.getOptional(ctx, seriesPath(id)+"/translations/"+target)
		if err != nil {
			return ShowMetadata{}, err
		}
		localized := object(translation["data"])
		if name := localized.text("name"); name != "" {
			title = name
		}
		aliases = append(aliases, aliasNames(localized["aliases"])...)
	}
	show, ok := showCandidate(entry, title, aliases)
	if !ok {
		return ShowMetadata{}, errors.New("TVDB returned an invalid series record")
	}
	if entry["status"] != nil {
		show.ShowStatus = showStatus(entry["status"])
	}
	return show, nil
}

func (t *tvdb) showHeader(ctx context.Context, id int64) (Header, error) {
	entry, err := t.series(ctx, id)
	if err != nil {
		return Header{}, err
	}
	status := showStatus(entry["status"])
	start := dateYear(entry.text("firstAired"))
	if start == nil {
		start = numericYear(entry["year"])
	}
	var end *int
	if status == "ended" {
		end = dateYear(entry.text("lastAired"))
		if start != nil && end != nil && *end < *start {
			end = nil
		}
	}
	return Header{PosterURL: artwork(entry.text("image")), StartYear: start, EndYear: end, Status: status}, nil
}

func (t *tvdb) extendedTMDBID(ctx context.Context, id int64) (int64, error) {
	if !validProviderID(id) {
		return 0, errors.New("invalid TVDB series ID")
	}
	result, err := t.get(ctx, seriesPath(id)+"/extended", url.Values{"short": {"true"}})
	if err != nil {
		return 0, err
	}
	entry := object(result["data"])
	if showID(entry) != id {
		return 0, errors.New("TVDB returned an invalid series record")
	}
	return tmdbID(entry), nil
}

func (t *tvdb) readLanguages(ctx context.Context) ([]Language, error) {
	t.mu.Lock()
	if t.now().Before(t.languageListTill) {
		list := append([]Language(nil), t.languageList...)
		t.mu.Unlock()
		return list, nil
	}
	t.mu.Unlock()
	result, err := t.get(ctx, "languages", nil)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	list := []Language{}
	for _, row := range array(result["data"]) {
		entry := object(row)
		id, name := languageID(entry.text("id")), entry.firstText("name", "nativeName")
		if id != "" && name != "" && !seen[id] {
			list = append(list, Language{ID: id, Name: name})
			seen[id] = true
		}
	}
	if len(list) == 0 {
		return nil, errors.New("TVDB returned no valid languages")
	}
	sorter := collate.New(language.Und)
	sort.Slice(list, func(i, j int) bool {
		order := sorter.CompareString(list[i].Name, list[j].Name)
		return order < 0 || (order == 0 && list[i].ID < list[j].ID)
	})
	t.mu.Lock()
	t.languageList = append([]Language(nil), list...)
	t.languageListTill = t.now().Add(7 * 24 * time.Hour)
	t.mu.Unlock()
	return list, nil
}

func seriesPath(id int64) string { return "series/" + strconv.FormatInt(id, 10) }

func showStatus(raw json.RawMessage) string {
	status := strings.ToLower(object(raw).text("name"))
	switch status {
	case "continuing", "ended", "upcoming":
		return status
	default:
		return "unknown"
	}
}
