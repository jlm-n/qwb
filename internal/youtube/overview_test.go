package youtube

import (
	"net/http"
	"testing"
)

func TestOverviewReturnsIndexedVideosAndProgress(t *testing.T) {
	service := testService(t, Options{})
	handler := service.Handler()
	channel := testSource(t, handler, "https://www.youtube.com/@OverviewFixture/videos", true)
	playlist := testSource(t, handler, "https://www.youtube.com/playlist?list=PLabcdefghijk", true)
	_, err := service.db.Exec(`INSERT INTO source_videos(source_id,video_id,position,title,channel,air_date) VALUES
		(?, ?, 1, 'Current episode', '', '2026-03-01'), (?, ?, 2, 'Future episode', '', '2026-03-05'),
		(?, ?, 1, 'Duplicate episode', '', '2026-03-01')`, channel.ID, sampleID, channel.ID, secondID, playlist.ID, sampleID)
	if err != nil {
		t.Fatal(err)
	}
	progress := 64.0
	service.downloads = &downloadQueue{jobs: map[int64]DownloadJob{1: {
		ID: 1, SourceID: channel.ID, VideoID: sampleID, Status: "running", Progress: &progress,
	}}}
	response := request[overview](t, handler, http.MethodGet, "/overview?today=2026-03-02", nil, http.StatusOK)
	if response.Sources != 2 || len(response.Recent) != 1 {
		t.Fatalf("Unexpected overview: %+v", response)
	}
	item := response.Recent[0]
	if item.ID != sampleID || item.SourceID != channel.ID || item.Title != "Current episode" || item.DownloadState != "running" ||
		item.Progress == nil || *item.Progress != progress {
		t.Fatalf("Unexpected recent video: %+v", item)
	}
}
