package trackers

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/text/language"
	"golang.org/x/text/language/display"
)

const maxStreamReportBytes = 512 << 10

var (
	mediaInfoSection   = regexp.MustCompile(`(?i)^(general|video|audio|text|subtitle|other|image|menu)(?:\s*#\s*\d+)?$`)
	bdInfoColumns      = regexp.MustCompile(`(?: {2,}|\t+)`)
	bdInfoTrackBitrate = regexp.MustCompile(`(?i)^\d+(?:[.,]\d+)?\s+kbps\b`)
	subtitleTag        = regexp.MustCompile(`(?i)^[a-z]{2,3}(?:[-_][a-z0-9]{2,8}){0,3}$`)
	subtitleNames      = englishSubtitleNames()
)

type releaseStreams struct {
	audio     *int
	subtitles *[]string
}

func readUnit3DStreams(attributes map[string]json.RawMessage) releaseStreams {
	var streams releaseStreams
	// Some UNIT3D trackers use the upload field names in their API responses.
	for _, key := range []string{"media_info", "mediainfo"} {
		report := attributes[key]
		if len(report) == 0 || len(report) > maxStreamReportBytes {
			continue
		}
		if text := readString(report); text != "" {
			streams.useMissing(readMediaInfo(text))
		} else {
			streams.useMissing(readMediaInfoJSON(report))
		}
		if streams.audio != nil && streams.subtitles != nil {
			return streams
		}
	}
	for _, key := range []string{"bd_info", "bdinfo"} {
		report := attributes[key]
		if len(report) != 0 && len(report) <= maxStreamReportBytes {
			streams.useMissing(readBDInfo(readString(report)))
		}
		if streams.audio != nil && streams.subtitles != nil {
			break
		}
	}
	return streams
}

func readMediaInfo(report string) releaseStreams {
	streams := readMediaInfoJSON([]byte(report))
	if streams.audio == nil && streams.subtitles == nil {
		return readMediaInfoText(report)
	}
	return streams
}

func (s *releaseStreams) useMissing(fallback releaseStreams) {
	if s.audio == nil {
		s.audio = fallback.audio
	}
	if s.subtitles == nil {
		s.subtitles = fallback.subtitles
	}
}

func (s *releaseStreams) addAudio() {
	if s.audio == nil {
		s.audio = new(int)
	}
	*s.audio++
}

func (s *releaseStreams) addSubtitle(languages string) {
	if s.subtitles == nil {
		s.subtitles = &[]string{}
	}
	for code := range strings.SplitSeq(languages, "/") {
		tag := subtitleLanguage(code)
		if !slices.Contains(*s.subtitles, tag) {
			*s.subtitles = append(*s.subtitles, tag)
		}
	}
}

func readMediaInfoJSON(report []byte) releaseStreams {
	var data struct {
		Media struct {
			Tracks []struct {
				Type           string `json:"@type"`
				Language       string `json:"Language"`
				LanguageString string `json:"Language_String"`
			} `json:"track"`
		} `json:"media"`
	}
	if len(report) == 0 || report[0] != '{' || json.Unmarshal(report, &data) != nil {
		return releaseStreams{}
	}
	var streams releaseStreams
	var hasMedia bool
	for _, track := range data.Media.Tracks {
		switch strings.ToLower(track.Type) {
		case "video":
			hasMedia = true
		case "audio":
			hasMedia = true
			streams.addAudio()
		case "text":
			hasMedia = true
			lang := track.Language
			if lang == "" {
				lang = track.LanguageString
			}
			streams.addSubtitle(lang)
		}
	}
	if hasMedia {
		streams.useMissing(releaseStreams{audio: new(int), subtitles: &[]string{}})
	}
	return streams
}

func readMediaInfoText(report string) releaseStreams {
	var streams releaseStreams
	var section, subtitle string
	var seenGeneral bool
	for raw := range strings.Lines(report) {
		line := strings.TrimSpace(strings.TrimPrefix(raw, "\ufeff"))
		if header := mediaInfoSection.FindStringSubmatch(line); header != nil {
			if section == "text" || section == "subtitle" {
				streams.addSubtitle(subtitle)
			}
			section, subtitle = strings.ToLower(header[1]), ""
			switch section {
			case "general":
				// A pack can list multiple files. Use the first report rather than adding their track counts.
				if seenGeneral {
					return streams
				}
				seenGeneral = true
			case "audio":
				streams.addAudio()
			}
			continue
		}
		if section == "text" || section == "subtitle" {
			if name, value, ok := strings.Cut(line, ":"); ok && strings.EqualFold(strings.TrimSpace(name), "language") {
				subtitle = strings.TrimSpace(value)
			}
		}
	}
	if section == "text" || section == "subtitle" {
		streams.addSubtitle(subtitle)
	}
	return streams
}

func readBDInfo(report string) releaseStreams {
	var summary, table releaseStreams
	var section string
	var seenPlaylist bool
	for raw := range strings.Lines(report) {
		line := strings.TrimSpace(raw)
		if section == "audio" || section == "subtitles" {
			columns := bdInfoColumns.Split(strings.TrimSpace(strings.TrimPrefix(line, "*")), 4)
			if len(columns) >= 3 && bdInfoTrackBitrate.MatchString(columns[2]) {
				if section == "audio" {
					table.addAudio()
				} else {
					table.addSubtitle(columns[1])
				}
				continue
			}
		}
		if name, value, ok := strings.Cut(line, ":"); ok {
			key := strings.ToLower(strings.TrimSpace(name))
			if strings.TrimSpace(value) == "" {
				section = key
				continue
			}
			lang, _, hasDetails := strings.Cut(value, "/")
			switch key {
			case "playlist", "disc title":
				if seenPlaylist && (summary.audio != nil || summary.subtitles != nil || table.audio != nil || table.subtitles != nil) {
					table.useMissing(summary)
					return table
				}
				seenPlaylist = key == "playlist"
			case "audio":
				if hasDetails && strings.TrimSpace(lang) != "" {
					summary.addAudio()
				}
			case "subtitle":
				if hasDetails {
					summary.addSubtitle(lang)
				}
			}
		}
	}
	table.useMissing(summary)
	return table
}

func englishSubtitleNames() map[string]string {
	names := map[string]string{
		"brazilian portuguese": "pt-BR", "portuguese (brazil)": "pt-BR",
		"chinese (simplified)": "zh-Hans", "chinese (traditional)": "zh-Hant",
		"castilian": "es-ES", "latin american spanish": "es-419",
	}
	for _, base := range language.Supported.BaseLanguages() {
		tag := language.Make(base.String())
		if name := display.English.Languages().Name(tag); name != "" {
			names[strings.ToLower(name)] = tag.String()
		}
	}
	return names
}

func subtitleLanguage(value string) string {
	name := strings.ToLower(strings.TrimSpace(value))
	if tag := subtitleNames[name]; tag != "" {
		return tag
	}
	name, _, _ = strings.Cut(name, " (")
	if tag := subtitleNames[name]; tag != "" {
		return tag
	}
	if subtitleTag.MatchString(name) {
		if tag, err := language.Parse(strings.ReplaceAll(name, "_", "-")); err == nil {
			return tag.String()
		}
	}
	return "und"
}
