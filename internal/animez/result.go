package animez

import (
	"encoding/json"
	"strconv"
	"strings"
)

func item(raw json.RawMessage, movie bool) (Item, bool) {
	var result map[string]json.RawMessage
	if json.Unmarshal(raw, &result) != nil {
		return Item{}, false
	}
	id := number(result["id"])
	title := text(result["release_title"])
	name := text(result["file_name"])
	if name == "" {
		name = title
	}
	format := strings.ToUpper(text(result["format"]))
	if id == nil || *id == 0 || name == "" || strings.EqualFold(text(result["type"]), "manga") || (movie && format != "" && format != "MOVIE") {
		return Item{}, false
	}
	var media map[string]json.RawMessage
	_ = json.Unmarshal(result["anime"], &media)
	titles := []string{}
	for _, key := range []string{"title", "title_romaji"} {
		if title := text(media[key]); title != "" {
			titles = append(titles, title)
		}
	}
	return Item{
		ID: *id, Name: name, ReleaseTitle: title, AnimeTitles: titles, Format: format,
		Size: number(result["file_size"]), Seeders: number(result["seed"]), Completed: number(result["completed"]),
		InfoHash: text(result["info_hash"]), Collection: strings.ToLower(text(result["collection_type"])),
		EpisodeStart: number(result["episode_start"]), EpisodeEnd: number(result["episode_end"]),
	}, true
}

func text(raw json.RawMessage) string {
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	return strings.TrimSpace(value)
}

func number(raw json.RawMessage) *int64 {
	value := string(raw)
	if len(raw) > 0 && raw[0] == '"' {
		if json.Unmarshal(raw, &value) != nil {
			return nil
		}
	}
	if result, err := strconv.ParseInt(value, 10, 64); err == nil && result <= maxID && digits.MatchString(value) {
		return &result
	}
	return nil
}
