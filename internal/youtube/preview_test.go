package youtube

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"testing"
)

func TestProbeSelectsPreviewImages(t *testing.T) {
	data := []byte(`{
		"id":"UCFixtureSource", "title":"Fixture channel",
		"thumbnail":"https://yt3.ggpht.com/banner=s768",
		"thumbnails":[
			{"url":"https://yt3.ggpht.com/banner=s768","width":768,"height":128,"preference":-10},
			{"url":"https://yt3.googleusercontent.com/avatar=s88","width":88,"height":88},
			{"url":"https://yt3.ggpht.com/avatar=s0","id":"avatar_uncropped","preference":1}
		],
		"entries":[{
			"id":"AbCdEfGhIj0", "title":"Fixture video", "duration":432.4,
			"upload_date":"20231201", "release_date":"20240104",
			"thumbnails":[
				{"url":"https://i.ytimg.com/vi/AbCdEfGhIj0/default.jpg","width":120,"height":90},
				{"url":"https://i.ytimg.com/vi/AbCdEfGhIj0/mqdefault.jpg","width":320,"height":180},
				{"url":"https://i.ytimg.com.evil.example/unsafe","width":320,"height":180}
			]
		}]
	}`)
	result, err := parseProbeResult(data, "channel")
	if err != nil {
		t.Fatal(err)
	}
	if result.ThumbnailURL != "https://yt3.googleusercontent.com/avatar=s88" || result.Title != "" {
		t.Fatalf("expected the avatar without the flat playlist title: %+v", result)
	}
	if len(result.Videos) != 1 || result.Videos[0].ThumbnailURL != "https://i.ytimg.com/vi/AbCdEfGhIj0/mqdefault.jpg" {
		t.Fatalf("expected a video preview of an appropriate size: %+v", result.Videos)
	}
	if result.Videos[0].AirDate != "2024-01-04" || result.Videos[0].Duration != 432 {
		t.Fatalf("expected the explicit release date and duration: %+v", result.Videos)
	}
	playlist, err := parseProbeResult([]byte(`{
		"id":"PLFixture", "title":"PLFixture", "entries":[],
		"thumbnails":[
			{"url":"https://yt3.ggpht.com/owner-avatar=s88","width":88,"height":88},
			{"url":"https://i.ytimg.com/vi/AbCdEfGhIj0/mqdefault.jpg?sqp=abc&rs=def","width":320,"height":180}
		]
	}`), "playlist")
	if err != nil || playlist.Title != "" || playlist.ThumbnailURL != "https://i.ytimg.com/vi/AbCdEfGhIj0/mqdefault.jpg?sqp=abc&rs=def" {
		t.Fatalf("expected playlist art and no fallback ID as its title: %+v, %v", playlist, err)
	}
	if day := videoDate("", 1704326400); day != "2024-01-04" {
		t.Fatalf("unexpected release timestamp date %q", day)
	}
	if day := videoDate("20240230", 0); day != "" {
		t.Fatalf("invalid date accepted: %q", day)
	}
	for _, candidate := range []string{
		"http://i.ytimg.com/image", "//i.ytimg.com/image", "https://i.ytimg.com:3879/image",
		"https://anything@i.ytimg.com/image", "https://127.0.0.1/image", "http://[::1]/image", "data:image/svg+xml,test",
	} {
		if got := safeThumbnailURL(candidate); got != "" {
			t.Errorf("unexpectedly kept thumbnail URL %q", got)
		}
	}
}

func TestFlatProbeReadsSourcePlaylistIndices(t *testing.T) {
	partial := []byte(`{"playlist_count":10,"requested_entries":[4,8],"entries":[{"id":"AbCdEfGhIj0"},{"id":"ZyXwVuTsRq1","playlist_index":9}]}`)
	complete := []byte(`{"playlist_count":2,"entries":[{"id":"AbCdEfGhIj0"},{"id":"ZyXwVuTsRq1"}]}`)
	for _, test := range []struct {
		kind  string
		data  []byte
		first int
		last  int
	}{
		{"playlist", partial, 4, 9},
		{"playlist", complete, 1, 2},
		{"channel", partial, 0, 9},
	} {
		result, err := parseProbeResult(test.data, test.kind)
		if err != nil || len(result.Videos) != 2 || result.Videos[0].YouTubeIndex != test.first || result.Videos[1].YouTubeIndex != test.last {
			t.Errorf("unexpected naming indices for %s data %s: %+v, %v", test.kind, test.data, result.Videos, err)
		}
	}
}

func TestV1UpgradePreservesSourcesArchiveAndSnapshots(t *testing.T) {
	path := filepath.Join(t.TempDir(), "youtube.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(schemaV1); err != nil {
		db.Close()
		t.Fatal(err)
	}
	_, err = db.Exec(`
		INSERT INTO sources (id,url,kind,label,paused,entry_limit,interval_seconds,last_successful_at)
		VALUES (1,'https://www.youtube.com/playlist?list=PLFixture','playlist','My list',1,3,0,'2026-01-02T03:04:05Z');
		INSERT INTO source_videos (source_id,video_id,position,title,channel) VALUES (1,'AbCdEfGhIj0',0,'Fixture','');
		INSERT INTO archive (video_id) VALUES ('AbCdEfGhIj0');
		INSERT INTO jobs (id,source_id,status) VALUES (1,1,'succeeded');
	`)
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	service, err := Open(path, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	var version int
	if err := service.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 9 {
		t.Fatalf("unexpected database version %d: %v", version, err)
	}
	handler := service.Handler()
	thumbnail := "https://i.ytimg.com/vi/AbCdEfGhIj0/mqdefault.jpg"
	sources := request[struct{ Sources []Source }](t, handler, http.MethodGet, "/sources", nil, http.StatusOK).Sources
	if len(sources) != 1 || !sources[0].Paused || sources[0].Label != "My list" || sources[0].Title != "" ||
		sources[0].ThumbnailURL != thumbnail || sources[0].LastSuccessfulAt == nil || sources[0].VideoCount != 1 ||
		sources[0].SyncMode != syncPlaylists || len(sources[0].PlaylistURLs) != 1 || sources[0].PlaylistURLs[0] != sources[0].URL {
		t.Fatalf("source metadata changed during migration: %+v", sources)
	}
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, "/sources/1/videos", nil, http.StatusOK).Videos
	if len(videos) != 1 || videos[0].Title != "Fixture" || !videos[0].Archived || videos[0].ThumbnailURL != thumbnail {
		t.Fatalf("video/archive metadata changed during migration: %+v", videos)
	}
	job := request[Job](t, handler, http.MethodGet, "/jobs/1", nil, http.StatusOK)
	if job.Status != "succeeded" {
		t.Fatalf("job history changed during migration: %+v", job)
	}
}
