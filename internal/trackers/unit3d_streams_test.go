package trackers

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestUnit3DSearchStreamReports(t *testing.T) {
	for _, fixture := range []struct {
		name      string
		mediaInfo string
		bdInfo    string
		audio     int
		subtitles []string
	}{
		{name: "missing", audio: -1},
		{name: "abbreviated", mediaInfo: "General\nVideo\nAudio\nFormat : AAC", audio: 1},
		{
			name: "first MediaInfo report and untagged subtitle", audio: 2, subtitles: []string{"en", "fr", "und"},
			mediaInfo: "\ufeffGeneral\r\nText count: 6\r\nVideo\r\nLanguage : German\r\nAudio #1\r\nLanguage : English\r\n" +
				"Audio #2\r\nLanguage : English\r\nText #1\r\nLanguage : English (SDH)\r\nText #2\r\nLanguage : eng\r\n" +
				"Text #3\r\nLanguage : fra\r\nText #4\r\nTitle : Commentary only\r\nGeneral\r\nAudio\r\nText\r\nLanguage : Spanish\r\n",
		},
		{
			name: "MediaInfo JSON", audio: 1, subtitles: []string{"pt-BR", "zh-Hant"},
			mediaInfo: `{"media":{"track":[{"@type":"Video"},{"@type":"Audio"},` +
				`{"@type":"Text","Language":"pt_BR"},{"@type":"Text","Language_String":"Chinese (Traditional)"}]}}`,
		},
		{
			name: "unrecognized reports", audio: -1, mediaInfo: `{"tracks":[]}`, bdInfo: "N/A",
		},
		{
			name: "choose first BDInfo playlist", audio: 2, subtitles: []string{"en", "es"},
			bdInfo: "Disc Title: Sample\r\nPlaylist: 00020.MPLS\r\nAudio: English / Dolby TrueHD Audio / 7.1\r\n" +
				"Audio: English / Dolby Digital Audio / 2.0\r\nSubtitle: English / 45.329 kbps\r\n" +
				"Subtitle: Spanish / 41.000 kbps\r\nPlaylist: 00022.MPLS\r\nAudio: English / LPCM Audio / 2.0\r\n" +
				"Subtitle: German / 41.000 kbps\r\n",
		},
		{
			name: "BDInfo disc tables", audio: 2, subtitles: []string{"en", "ja"},
			bdInfo: "PLAYLIST: 00001.MPLS\n\nAUDIO:\n\nCodec                   Language    Bitrate       Description\n" +
				"DTS:X Master Audio      English     4000 kbps     7.1\n* LPCM Audio         Japanese     2100 kbps     2.0\n" +
				"\nSUBTITLES:\n\nCodec              Language     Bitrate      Description\n" +
				"Presentation Graphics  English     30.400 kbps\nPresentation Graphics  Japanese     0.000 kbps\n" +
				"\nFILES:\nPresentation Graphics  German     0.000 kbps\n",
		},
		{
			name: "use BDInfo for missing subtitle info", audio: 1, subtitles: []string{"en"},
			mediaInfo: "Audio\nFormat : AAC", bdInfo: "Audio: English / LPCM Audio\nAudio: Spanish / LPCM Audio\nSubtitle: English / 2 kbps",
		},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			mediaInfo, _ := json.Marshal(fixture.mediaInfo)
			bdInfo, _ := json.Marshal(fixture.bdInfo)
			streams := readUnit3DStreams(map[string]json.RawMessage{"media_info": mediaInfo, "bd_info": bdInfo})
			audio := -1
			if streams.audio != nil {
				audio = *streams.audio
			}
			if audio != fixture.audio {
				t.Errorf("audio count = %d, want %d (-1 = unknown)", audio, fixture.audio)
			}
			if fixture.subtitles == nil {
				if streams.subtitles != nil {
					t.Errorf("unexpected subtitle languages %v", *streams.subtitles)
				}
			} else if streams.subtitles == nil || !slices.Equal(*streams.subtitles, fixture.subtitles) {
				t.Errorf("subtitle languages = %+v, want %v", streams.subtitles, fixture.subtitles)
			}
		})
	}
}
