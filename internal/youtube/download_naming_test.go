package youtube

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestEpisodeIndexesUseProviderThenPublicationTime(t *testing.T) {
	service := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	source := testSource(t, service.Handler(), "https://youtube.com/@Example", true)
	const day = "2026-06-07"
	published := time.Date(2026, 6, 7, 4, 32, 10, 0, time.FixedZone("Test", 2*60*60)).Unix()
	providerIndex := Video{ID: "provider001", Title: "Provider index", AirDate: day, YouTubeIndex: 42, PublishedTimestamp: published}
	publicationTime := Video{ID: "release0001", Title: "First release", AirDate: day, PublishedTimestamp: published}
	simultaneous := Video{ID: "release0002", Title: "Second release", AirDate: day, PublishedTimestamp: published}
	observation := Video{ID: "release0003", Title: "Wrong day timestamp", AirDate: day, PublishedTimestamp: published + 24*60*60}
	storeNamingVideos(t, service.db, source.ID, providerIndex, publicationTime, simultaneous, observation)

	collision := reserveNamingIndex(t, service.db, source.ID, simultaneous, day)
	if got := reserveNamingIndex(t, service.db, source.ID, publicationTime, day); got != 23210 {
		t.Fatalf("expected UTC HHMMSS index 023210 for the first release, got %06d", got)
	}
	if got := reserveNamingIndex(t, service.db, source.ID, providerIndex, day); got != 42 {
		t.Fatalf("expected YouTube index to take precedence over timestamp, got %06d", got)
	}
	fallback := reserveNamingIndex(t, service.db, source.ID, observation, day)
	if collision == 23210 || collision == 0 || fallback == 23210 || fallback == collision {
		t.Fatalf("expected separate fallback indices for a collision and time on a different day, got %06d and %06d", collision, fallback)
	}
}

func TestEpisodeIndexesAreAlphabeticalAndSurviveRestart(t *testing.T) {
	folder := t.TempDir()
	options := Options{Binary: filepath.Join(folder, "missing-yt-dlp")}
	database := filepath.Join(folder, "youtube.sqlite")
	open := func() *Service {
		t.Helper()
		service, err := Open(database, options)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := service.Close(); err != nil {
				t.Errorf("close YouTube service: %v", err)
			}
		})
		return service
	}
	service := open()
	source := testSource(t, service.Handler(), "https://youtube.com/@Example", true)
	const day = "2026-06-07"
	first := Video{ID: "aaaaaaaaaaa", Title: "alpha", AirDate: day}
	second := Video{ID: "bbbbbbbbbbb", Title: "Alpha", AirDate: day}
	third := Video{ID: "ccccccccccc", Title: "Zulu", AirDate: day}
	storeNamingVideos(t, service.db, source.ID, first, second, third)

	// Complete in reverse order. The known catalog determines the first assignment.
	for _, item := range []struct {
		video Video
		index int
	}{{third, 3}, {second, 2}, {first, 1}} {
		if got := reserveNamingIndex(t, service.db, source.ID, item.video, day); got != item.index {
			t.Fatalf("expected index %d for %q, got %d", item.index, item.video.ID, got)
		}
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	service = open()
	late := Video{ID: "ddddddddddd", Title: "AAA", AirDate: day}
	third.YouTubeIndex, third.Title = 98, "First alphabetically now"
	storeNamingVideos(t, service.db, source.ID, third, late)
	if got := reserveNamingIndex(t, service.db, source.ID, third, day); got != 3 {
		t.Fatalf("changed metadata or restart renumbered an assigned episode: got %d, want 3", got)
	}
	if got := reserveNamingIndex(t, service.db, source.ID, late, day); got != 4 {
		t.Fatalf("late discovery reused an old index: got %d, want 4", got)
	}
	other := testSource(t, service.Handler(), "https://youtube.com/@Other", true)
	if got := reserveNamingIndex(t, service.db, other.ID, late, day); got != 1 {
		t.Fatalf("another channel inherited a slot: got %d, want 1", got)
	}
	if got := reserveNamingIndex(t, service.db, source.ID, late, "2026-06-08"); got != 1 {
		t.Fatalf("another day inherited a slot: got %d, want 1", got)
	}
}

func TestEpisodeIndexesKeepNewReservationsWithinSixDigits(t *testing.T) {
	service := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	source := testSource(t, service.Handler(), "https://youtube.com/@Example", true)
	const day = "2024-02-29"
	midnight := time.Date(2024, 2, 29, 0, 0, 0, 0, time.UTC).Unix()
	latest := Video{ID: "provider001", Title: "Provider maximum", AirDate: day, YouTubeIndex: 999999}
	first := Video{ID: "provider002", Title: "At midnight", AirDate: day, YouTubeIndex: 1000000, PublishedTimestamp: midnight}
	second := Video{ID: "provider003", Title: "Without a time", AirDate: day, YouTubeIndex: 1000000}
	legacy := Video{ID: "provider004", Title: "Already reserved", AirDate: day, YouTubeIndex: 1000000}
	storeNamingVideos(t, service.db, source.ID, first, second, latest, legacy)
	if _, err := service.db.Exec(`INSERT INTO source_episode_numbers(source_id, air_date, video_id, episode_index)
		VALUES (?,?,?,?)`, source.ID, day, legacy.ID, legacy.YouTubeIndex); err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		video Video
		index int
	}{{second, 1}, {latest, 999999}, {first, 0}, {legacy, 1000000}} {
		if got := reserveNamingIndex(t, service.db, source.ID, item.video, day); got != item.index {
			t.Errorf("unexpected index for %q: got %d, want %d", item.video.ID, got, item.index)
		}
	}
}

func TestDownloadFilenameFormatsDateIndexAndChecksum(t *testing.T) {
	source := Source{Title: "Fixture Playlist"}
	video := Video{ID: sampleID, Channel: "../Évo / En news", Title: `Épisode: One\Two?`}
	if got := downloadFilename(source, video, "2026-01-02", ".mkv", 42, 0x1234AB); got != "Évo.En.news.S2026E20260102000042.Épisode.One.Two.001234AB.mkv" {
		t.Errorf("unexpected MKV filename: %q", got)
	}
	if got := downloadFilename(source, Video{ID: sampleID, Title: sampleID}, "", ".mp4", 0, 0); got != "Fixture.Playlist.Undated.Video.00000000.mp4" {
		t.Errorf("unexpected undated filename: %q", got)
	}
	video.Channel, video.Title = strings.Repeat("界", 120), strings.Repeat("文", 120)
	if got := downloadFilename(source, video, "2026-01-02", ".mkv", 42, 0xAB); !utf8.ValidString(got) || len(got) > 255 || !strings.HasSuffix(got, ".000000AB.mkv") {
		t.Errorf("filename does not fit a filesystem component: %q (%d bytes)", got, len(got))
	}
}

func storeNamingVideos(t *testing.T, db *sql.DB, sourceID int64, videos ...Video) {
	t.Helper()
	tx, err := db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := saveObservedVideos(t.Context(), tx, sourceID, videos); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func reserveNamingIndex(t *testing.T, db *sql.DB, sourceID int64, video Video, day string) int {
	t.Helper()
	tx, err := db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	index, err := reserveEpisodeIndex(t.Context(), tx, sourceID, video, day)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return index
}
