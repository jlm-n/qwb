package youtube

import (
	"net/http"
	"path/filepath"
	"slices"
	"testing"
)

const testPlaylistA = "https://www.youtube.com/playlist?list=PLFirst"
const testPlaylistB = "https://www.youtube.com/playlist?list=PLSecond"

func TestChannelSyncConfiguration(t *testing.T) {
	s := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	h := s.Handler()
	channel := testSource(t, h, "https://youtube.com/@Example/playlists", true)
	if channel.URL != "https://www.youtube.com/@Example/videos" || channel.SyncMode != syncAll || channel.PlaylistURLs == nil || len(channel.PlaylistURLs) != 0 {
		t.Fatalf("new channel should sync all uploads by default: %+v", channel)
	}
	endpoint := sourcePath(channel.ID)
	want := []string{testPlaylistA, testPlaylistB}
	selected := request[Source](t, h, http.MethodPatch, endpoint, map[string]any{
		"syncMode": syncPlaylists, "playlistUrls": []string{"https://m.youtube.com/playlist?list=PLFirst&si=sharing", testPlaylistB, testPlaylistA},
	}, http.StatusOK)
	if selected.SyncMode != syncPlaylists || !slices.Equal(selected.PlaylistURLs, want) {
		t.Fatalf("expected a normalized, duplicate-free selection: %+v", selected)
	}
	for _, input := range []map[string]any{
		{"syncMode": "unrecognized"},
		{"syncMode": syncAll, "playlistUrls": want},
		{"playlistUrls": []string{}},
		{"playlistUrls": []string{"https://example.net/playlist?list=PLFirst"}},
		{"playlistUrls": []string{"https://www.youtube.com/@Example/videos"}},
		{"playlistUrls": slices.Repeat([]string{testPlaylistA}, maxSourcePlaylists+1)},
	} {
		request[map[string]string](t, h, http.MethodPatch, endpoint, input, http.StatusBadRequest)
	}
	stored := request[Source](t, h, http.MethodGet, endpoint, nil, http.StatusOK)
	if stored.SyncMode != syncPlaylists || !slices.Equal(stored.PlaylistURLs, want) {
		t.Fatalf("invalid writes changed the saved selection: %+v", stored)
	}
	all := request[Source](t, h, http.MethodPatch, endpoint, map[string]string{"syncMode": syncAll}, http.StatusOK)
	if all.SyncMode != syncAll || all.PlaylistURLs == nil || len(all.PlaylistURLs) != 0 {
		t.Fatalf("all uploads should have no playlist restrictions: %+v", all)
	}
}

func TestPlaylistConversionPreservesMediaAndResetsDiscovery(t *testing.T) {
	s := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	h := s.Handler()
	legacy := testSource(t, h, testPlaylistA, true)
	if legacy.SyncMode != syncPlaylists || !slices.Equal(legacy.PlaylistURLs, []string{testPlaylistA}) {
		t.Fatalf("playlist source compatibility changed: %+v", legacy)
	}
	if _, err := s.db.ExecContext(t.Context(), `UPDATE sources SET local_folder='Example', tvdb_id=42, tvdb_title='Existing TVDB match',
		automatic_baselined=1, automatic_checked_at=100, automatic_revision=7, folder_revision=3 WHERE id=?1;
		INSERT INTO source_videos (source_id,video_id,position,title,channel) VALUES(?1,'AbCdEfGhIj0',0,'Existing video','Example');
		INSERT INTO archive(video_id) VALUES('AbCdEfGhIj0');
		INSERT INTO source_files (source_id,path,video_id,size,title,air_date,season_year)
			VALUES(?1,'Example/Season.2024/existing.mkv','AbCdEfGhIj0',10,'Existing video','2024-01-01',2024);
		INSERT INTO source_episode_numbers(source_id,air_date,video_id,episode_index) VALUES(?1,'2024-01-01','AbCdEfGhIj0',1);
		INSERT INTO source_download_paths (source_id,path,video_id,title,air_date,season_year,size,identity,modified_at,crc32)
			VALUES(?1,'Example/Season.2024/existing.mkv','AbCdEfGhIj0','Existing video','2024-01-01',2024,10,'','',0);
		INSERT INTO automatic_pending(source_id,video_id) VALUES(?1,'AbCdEfGhIj0');`, legacy.ID); err != nil {
		t.Fatal(err)
	}
	endpoint := sourcePath(legacy.ID)
	const channel = "https://www.youtube.com/@Example/videos"
	request[map[string]string](t, h, http.MethodPatch, endpoint, map[string]string{"url": channel, "syncMode": syncAll}, http.StatusBadRequest)
	converted := request[Source](t, h, http.MethodPatch, endpoint, map[string]any{
		"url": channel, "syncMode": syncPlaylists, "playlistUrls": []string{testPlaylistA, testPlaylistB},
	}, http.StatusOK)
	if converted.ID != legacy.ID || converted.Kind != "channel" || converted.URL != channel || converted.LocalFolder != "Example" ||
		converted.TVDBMatch == nil || converted.TVDBMatch.ID != 42 || converted.VideoCount != 1 || converted.LocalFileCount != 1 {
		t.Fatalf("conversion discarded existing records: %+v", converted)
	}
	stored, err := readSource(t.Context(), s.db, legacy.ID)
	if err != nil || stored.automaticRevision != 8 || stored.automaticBaselined || stored.automaticCheckedAt != 0 || stored.folderRevision != 3 {
		t.Fatalf("sync cutover did not reset the automatic job revision or changed the folder revision: %+v, %v", stored, err)
	}
	var pending, paths, numbers int
	if err := s.db.QueryRowContext(t.Context(), `SELECT (SELECT count(*) FROM automatic_pending WHERE source_id=?1),
		(SELECT count(*) FROM source_download_paths WHERE source_id=?1), (SELECT count(*) FROM source_episode_numbers WHERE source_id=?1)`, legacy.ID).
		Scan(&pending, &paths, &numbers); err != nil || pending != 0 || paths != 1 || numbers != 1 {
		t.Fatalf("expected empty old queue and preserved download paths and numbers: %d %d %d, %v", pending, paths, numbers, err)
	}
	videos := request[struct{ Videos []Video }](t, h, http.MethodGet, endpoint+"/videos", nil, http.StatusOK).Videos
	if len(videos) != 1 || videos[0].ID != sampleID || !videos[0].Archived || len(videos[0].LocalFiles) != 1 {
		t.Fatalf("conversion discarded the archive or local file association: %+v", videos)
	}
}

func TestChangingSyncScopeRejectsAnActiveVerification(t *testing.T) {
	s := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	h := s.Handler()
	source := testSource(t, h, "https://youtube.com/@Example/videos", true)
	if _, err := s.db.ExecContext(t.Context(), "INSERT INTO jobs(source_id,status) VALUES (?, 'running')", source.ID); err != nil {
		t.Fatal(err)
	}
	endpoint := sourcePath(source.ID)
	request[map[string]string](t, h, http.MethodPatch, endpoint, map[string]any{
		"syncMode": syncPlaylists, "playlistUrls": []string{testPlaylistA},
	}, http.StatusConflict)
	stored := request[Source](t, h, http.MethodGet, endpoint, nil, http.StatusOK)
	if stored.SyncMode != syncAll || len(stored.PlaylistURLs) != 0 {
		t.Fatalf("a rejected scope change was persisted: %+v", stored)
	}
}
