package mediaanalysis

import (
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/text/language"
)

type Tags struct {
	VideoCodecs []string `json:"videoCodecs"`
	HDR         []string `json:"hdr"`
	Audio       []string `json:"audio"`
	Subtitles   []string `json:"subtitles"`
}

var (
	codecs       = map[string]string{"AVC": "H264", "HEVC": "H265", "VVC": "H266", "AV1": "AV1", "MPEG VIDEO": "MPEG-2", "MPEG-4 VISUAL": "MPEG-4"}
	displayCodec = regexp.MustCompile(`^[\pL\pN][\pL\pN.+ -]{0,24}$`)
	dolbyVision  = regexp.MustCompile(`(?i)dolby vision|\b(?:dvhe|dvh1|dvav|dva1|dav1)\.`)
	dolbyProfile = regexp.MustCompile(`(?i)\b(?:dvhe|dvh1|dvav|dva1|dav1)\.0?([0-9]{1,2})\b|\bprofile\s*0?([0-9]{1,2})\b`)
	languageCode = regexp.MustCompile(`(?i)^[a-z]{2,3}(?:[-_][a-z0-9]{2,8}){0,3}$`)
	hdrFormats   = []struct {
		tag     string
		pattern *regexp.Regexp
	}{
		{"HDR10+", regexp.MustCompile(`(?i)hdr10\+|hdr10p(?:lus)?\b|smpte st 2094(?:[- ]40| app 4)`)},
		{"HDR10", regexp.MustCompile(`(?i)\bhdr10(?:$|[^\w+])|smpte st 2086`)},
		{"HLG", regexp.MustCompile(`(?i)\bhlg\b|hybrid log.gamma|arib std.b67`)},
		{"HDR Vivid", regexp.MustCompile(`(?i)hdr vivid|cuva`)},
	}
	pq = regexp.MustCompile(`(?i)\bpq\b|smpte st 2084`)
)

func parseTags(raw string) (Tags, error) {
	var data struct {
		Media struct {
			Tracks []map[string]any `json:"track"`
		} `json:"media"`
	}
	if json.Unmarshal([]byte(raw), &data) != nil {
		return Tags{}, Error{http.StatusUnprocessableEntity, "MediaInfo could not identify a video stream in this file."}
	}
	tags := Tags{[]string{}, []string{}, []string{}, []string{}}
	video := false
	for _, track := range data.Media.Tracks {
		switch track["@type"] {
		case "Video":
			video = true
			codec := tagText(track["Format"])
			switch {
			case strings.EqualFold(codec, "MPEG VIDEO") && track["Format_Version"] == "Version 1":
				codec = "MPEG-1"
			case codecs[strings.ToUpper(codec)] != "":
				codec = codecs[strings.ToUpper(codec)]
			case !displayCodec.MatchString(codec):
				codec = ""
			}
			tags.VideoCodecs = appendUnique(tags.VideoCodecs, codec)
			for _, tag := range hdrTags(track) {
				tags.HDR = appendUnique(tags.HDR, tag)
			}
		case "Audio":
			tags.Audio = addLanguages(tags.Audio, tagText(track["Language"]))
		case "Text":
			tags.Subtitles = addLanguages(tags.Subtitles, tagText(track["Language"]))
		}
	}
	if !video {
		return Tags{}, Error{http.StatusUnprocessableEntity, "MediaInfo could not identify a video stream in this file."}
	}
	return tags, nil
}

func tagText(value any) string {
	s, _ := value.(string)
	return strings.TrimSpace(s)
}

func hdrTags(track map[string]any) []string {
	var evidence []string
	for _, key := range []string{"HDR_Format", "HDR_Format_String", "HDR_Format_Profile", "HDR_Format_Commercial",
		"HDR_Format_Compatibility", "transfer_characteristics"} {
		evidence = append(evidence, tagText(track[key]))
	}
	text := strings.Join(evidence, " ")
	var tags []string
	if dolbyVision.MatchString(text) {
		tag := "DV"
		if match := dolbyProfile.FindStringSubmatch(text); len(match) > 0 {
			profile, _ := strconv.Atoi(match[1] + match[2])
			switch {
			case profile == 8:
				tag = "DVP8"
			case profile > 0:
				tag = "DV" + strconv.Itoa(profile)
			}
		}
		tags = append(tags, tag)
	}
	for _, format := range hdrFormats {
		if format.pattern.MatchString(text) {
			tags = append(tags, format.tag)
		}
	}
	if len(tags) == 0 && pq.MatchString(text) {
		tags = append(tags, "HDR")
	}
	return tags
}

func addLanguages(list []string, values string) []string {
	for _, raw := range strings.Split(values, "/") {
		code := strings.TrimSpace(raw)
		tag := "und"
		if languageCode.MatchString(code) {
			if parsed, err := language.Raw.Parse(strings.ReplaceAll(code, "_", "-")); err == nil {
				tag = parsed.String()
			}
		}
		list = appendUnique(list, tag)
	}
	return list
}

func appendUnique(list []string, value string) []string {
	if value != "" && !slices.Contains(list, value) {
		return append(list, value)
	}
	return list
}
