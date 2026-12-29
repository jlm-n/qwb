package trackers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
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

func TestUnit3DMediaReportAliases(t *testing.T) {
	for _, fixture := range []struct {
		name       string
		attributes string
		audio      int
		subtitles  []string
	}{
		{
			name: "MediaInfo and BDInfo aliases complement each other",
			attributes: `{"mediainfo":"Audio\nFormat : AAC",` +
				`"bdinfo":"Subtitle: English / 2 kbps"}`,
			audio: 1, subtitles: []string{"en"},
		},
		{
			name: "an unrecognized canonical report falls back to JSON MediaInfo alias",
			attributes: `{"media_info":{"tracks":[]},` +
				`"mediainfo":{"media":{"track":[{"@type":"Audio"},{"@type":"Text","Language":"fr"}]}}}`,
			audio: 1, subtitles: []string{"fr"},
		},
		{
			name: "an empty canonical BDInfo falls back to its alias",
			attributes: `{"mediainfo":"",` +
				`"bd_info":null,"bdinfo":"Audio: French / LPCM Audio\nSubtitle: French / 2 kbps"}`,
			audio: 1, subtitles: []string{"fr"},
		},
		{
			name: "canonical MediaInfo report takes precedence",
			attributes: `{"media_info":"Audio #1\nAudio #2\nText\nLanguage : French",` +
				`"mediainfo":{"media":{"track":[{"@type":"Audio"},{"@type":"Text","Language":"en"}]}}}`,
			audio: 2, subtitles: []string{"fr"},
		},
		{
			name:       "oversized MediaInfo alias is ignored",
			attributes: `{"mediainfo":"Audio\nText\nLanguage: English\n` + strings.Repeat("a", maxStreamReportBytes) + `"}`,
			audio:      -1,
		},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			var attributes map[string]json.RawMessage
			if err := json.Unmarshal([]byte(fixture.attributes), &attributes); err != nil {
				t.Fatal(err)
			}
			streams := readUnit3DStreams(attributes)
			audio := -1
			if streams.audio != nil {
				audio = *streams.audio
			}
			var subtitles []string
			if streams.subtitles != nil {
				subtitles = *streams.subtitles
			}
			if audio != fixture.audio || !slices.Equal(subtitles, fixture.subtitles) {
				t.Fatalf("got audio %d and subtitles %v, want audio %d and subtitles %v", audio, subtitles, fixture.audio, fixture.subtitles)
			}
		})
	}
}

func TestHawkeUnoMediaInfoInSearchAndReleaseDetails(t *testing.T) {
	const report = "General\nComplete name : private-filename\nAudio\nLanguage : English\nText #1\nLanguage : English\nText #2\nLanguage : French"
	var detailCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Error("tracker request is missing fixture authentication")
		}
		switch r.URL.Path {
		case "/api/torrents/filter":
			writeTrackerPage(w, nil,
				releaseRow(1, "Inline report", "download/1", strings.Repeat("a", 40), map[string]any{"mediainfo": report}),
				releaseRow(2, "Detail report", "download/2", strings.Repeat("b", 40), nil))
		case "/api/torrents/2":
			detailCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{
				"id": 2, "attributes": map[string]any{"mediainfo": report},
			}})
		default:
			t.Errorf("unexpected tracker endpoint %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	service, err := New(Options{Unit3D: []Unit3DConfig{{Name: "Hawke Uno", Token: "fixture-token", URL: upstream.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	result, err := service.Search(ctx, Request{Target: Target{Kind: "movie"}, Query: "Fixture", Advanced: &Criteria{}})
	if err != nil || len(result.Errors) != 0 || len(result.Releases) != 2 || detailCalls.Load() != 0 {
		t.Fatalf("unexpected search response: %+v, error %v, detail requests %d", result, err, detailCalls.Load())
	}
	byName := make(map[string]Candidate, len(result.Releases))
	for _, release := range result.Releases {
		byName[release.Name] = release
	}
	first := byName["Inline report"]
	if first.MediaInfoAvailable || first.AudioTrackCount == nil || *first.AudioTrackCount != 1 ||
		first.SubtitleLanguages == nil || !slices.Equal(*first.SubtitleLanguages, []string{"en", "fr"}) {
		t.Fatalf("expected the inline Uno summary: %+v", first)
	}
	second := byName["Detail report"]
	if !second.MediaInfoAvailable {
		t.Fatalf("expected a MediaInfo lookup to be available: %+v", second)
	}
	detail, err := service.ReleaseMediaInfo(ctx, second)
	if err != nil || !detail.Available || detail.AudioTrackCount == nil || *detail.AudioTrackCount != 1 ||
		detail.SubtitleLanguages == nil || !slices.Equal(*detail.SubtitleLanguages, []string{"en", "fr"}) || detailCalls.Load() != 1 {
		t.Fatalf("unexpected detail summary: %+v, error %v, details requested %d", detail, err, detailCalls.Load())
	}
}
