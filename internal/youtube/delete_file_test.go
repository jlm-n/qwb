package youtube

import (
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDeleteYouTubeFileKeepsAlternatesEpisodeAndArchive(t *testing.T) {
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	target := sourcePath(source.ID)
	folder := "Chaîne & 100%"
	first := folder + "/Season.2024/2024-06-08 First-[" + sampleID + "].mkv"
	second := folder + "/Season.2024/2024-06-08 Alternate-[" + sampleID + "].mkv"
	fixtureLocalVideo(t, root, first)
	fixtureLocalVideo(t, root, second)
	request[Source](t, handler, http.MethodPut, target+"/folder", map[string]string{"folder": folder}, http.StatusOK)
	if _, err := service.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.ExecContext(t.Context(), "INSERT INTO archive(video_id) VALUES (?) ON CONFLICT(video_id) DO NOTHING", sampleID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.ExecContext(t.Context(), `INSERT INTO source_media_info
		(source_id,path,size,identity,modified_at,fingerprint,report) SELECT source_id,path,size,identity,modified_at,'tag','report'
		FROM source_files WHERE source_id=?`, source.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.db.ExecContext(t.Context(), `INSERT INTO source_download_paths
		(source_id,path,video_id,title,air_date,season_year,size,identity,modified_at,crc32)
		SELECT source_id,path,video_id,title,air_date,season_year,size,identity,modified_at,123
		FROM source_files WHERE source_id=?`, source.ID); err != nil {
		t.Fatal(err)
	}
	stale, err := service.startLocalScan(t.Context(), source.ID)
	if err != nil {
		t.Fatal(err)
	}
	observed, err := service.observeLocalFiles(t.Context(), stale)
	if err != nil {
		t.Fatal(err)
	}
	deletePath := func(path string) {
		t.Helper()
		query := url.Values{"path": {path}}
		request[any](t, handler, http.MethodDelete, target+"/files?"+query.Encode(), nil, http.StatusNoContent)
		if _, err := os.Stat(filepath.Join(root, path)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("file remains after deletion: %v", err)
		}
	}
	deletePath(first)
	if _, err := service.finishLocalScan(t.Context(), stale, observed, nil); !errors.Is(err, errLocalFolderChanged) {
		t.Fatalf("a stale scan committed after deletion: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, second)); err != nil {
		t.Fatalf("deleting one file touched its alternate: %v", err)
	}
	var files, reports, paths int
	if err := service.db.QueryRowContext(t.Context(), `SELECT (SELECT count(*) FROM source_files),
		(SELECT count(*) FROM source_media_info), (SELECT count(*) FROM source_download_paths)`).Scan(&files, &reports, &paths); err != nil {
		t.Fatal(err)
	}
	if files != 1 || reports != 1 || paths != 1 {
		t.Fatalf("unexpected inventory after deleting the first file: %d files, %d reports, %d paths", files, reports, paths)
	}
	deletePath(second)
	_, video, err := service.downloadDestination(t.Context(), source.ID, sampleID)
	if err != nil || video.ID != sampleID || video.AirDate != "2024-06-08" || !video.Archived || len(video.LocalFiles) != 0 {
		t.Fatalf("episode no longer available for redownload: %+v, %v", video, err)
	}
	if _, err := os.Stat(filepath.Join(root, folder, "Season.2024")); err != nil {
		t.Fatalf("deletion touched the containing directory: %v", err)
	}
}

func TestDeleteYouTubeFileRejectsUnindexedChangedAndActiveFiles(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	target := sourcePath(source.ID)
	local := "Example/Season.2024/Video-[" + sampleID + "].mkv"
	fullPath := filepath.Join(root, local)
	fixtureLocalVideo(t, root, local)
	request[Source](t, handler, http.MethodPut, target+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	if _, err := service.scanLocal(t.Context(), source.ID); err != nil {
		t.Fatal(err)
	}
	requestDelete := func(path string, status int) {
		t.Helper()
		query := url.Values{"path": {path}}
		request[any](t, handler, http.MethodDelete, target+"/files?"+query.Encode(), nil, status)
	}
	requestDelete("Example/../Video.mkv", http.StatusBadRequest)
	unindexed := "Example/Season.2024/Unindexed.mkv"
	fixtureLocalVideo(t, root, unindexed)
	requestDelete(unindexed, http.StatusNotFound)
	if _, err := os.Stat(filepath.Join(root, unindexed)); err != nil {
		t.Fatalf("unindexed file was changed: %v", err)
	}
	service.downloads = &downloadQueue{jobs: map[int64]DownloadJob{1: {SourceID: source.ID, VideoID: sampleID, Status: "running"}}}
	requestDelete(local, http.StatusConflict)
	service.downloads.finish(1, nil)
	modified := time.Now().Add(time.Hour)
	if err := os.Chtimes(fullPath, modified, modified); err != nil {
		t.Fatal(err)
	}
	requestDelete(local, http.StatusConflict)
	if err := os.Remove(fullPath); err != nil {
		t.Fatal(err)
	}
	fixtureLocalVideo(t, outside, "Keep.mkv")
	if err := os.Symlink(filepath.Join(outside, "Keep.mkv"), fullPath); err != nil {
		t.Fatal(err)
	}
	requestDelete(local, http.StatusConflict)
	if _, err := os.Lstat(fullPath); err != nil {
		t.Fatalf("replacement symlink was changed: %v", err)
	}
	if err := os.Remove(fullPath); err != nil {
		t.Fatal(err)
	}
	requestDelete(local, http.StatusNoContent)
	if _, err := os.Stat(filepath.Join(outside, "Keep.mkv")); err != nil {
		t.Fatalf("symlink target was changed: %v", err)
	}
}
