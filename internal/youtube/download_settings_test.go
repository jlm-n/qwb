package youtube

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"path/filepath"
	"reflect"
	"testing"
)

func TestDownloadSettingsInheritanceAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "youtube.sqlite")
	opts := Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")}
	open := func() *Service {
		t.Helper()
		service, err := Open(path, opts)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = service.Close() })
		return service
	}
	s := open()
	h := s.Handler()
	first := testSource(t, h, "https://youtube.com/@DownloadFixture", true)
	second := testSource(t, h, "https://youtube.com/@OtherDownloadFixture", true)
	globalPath := "/download-settings"
	firstPath := sourcePath(first.ID) + globalPath
	secondPath := sourcePath(second.ID) + globalPath
	read := func(path string) downloadSettingsView {
		return request[downloadSettingsView](t, h, http.MethodGet, path, nil, http.StatusOK)
	}
	update := func(path string, value *DownloadSettings) downloadSettingsView {
		return request[downloadSettingsView](t, h, http.MethodPut, path, map[string]*DownloadSettings{"settings": value}, http.StatusOK)
	}
	assertSettings := func(view downloadSettingsView, expected DownloadSettings, inherited bool) {
		t.Helper()
		if !reflect.DeepEqual(view.Settings, expected) || view.Inherited != inherited {
			t.Fatalf("got settings %+v, want %+v with inherited=%t", view, expected, inherited)
		}
	}

	assertSettings(read(globalPath), defaultDownloadSettings(), false)
	assertSettings(read(firstPath), defaultDownloadSettings(), true)
	global := DownloadSettings{MaxHeight: 720, Container: "mkv", Subtitles: "manual", SubtitleLanguages: []string{"en", "fr-CA"}, EmbedMetadata: true}
	assertSettings(update(globalPath, &global), global, false)
	assertSettings(read(firstPath), global, true)
	override := DownloadSettings{MaxHeight: 1080, Container: "mp4", Subtitles: "auto", SubtitleLanguages: []string{"ja"}, EmbedThumbnail: true}
	assertSettings(update(firstPath, &override), override, false)
	assertSettings(read(secondPath), global, true)
	global.MaxHeight = 1440
	assertSettings(update(globalPath, &global), global, false)
	assertSettings(read(firstPath), override, false)
	assertSettings(read(secondPath), global, true)

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	h = s.Handler()
	assertSettings(read(globalPath), global, false)
	assertSettings(read(firstPath), override, false)
	effective, err := s.effectiveDownloadSettings(t.Context(), first.ID)
	if err != nil || !reflect.DeepEqual(effective, override) {
		t.Fatalf("the download worker would apply %+v, error %v", effective, err)
	}
	assertSettings(update(firstPath, nil), global, true)
	assertSettings(update(firstPath, &override), override, false)
	request[any](t, h, http.MethodDelete, sourcePath(first.ID), nil, http.StatusNoContent)
	request[any](t, h, http.MethodGet, firstPath, nil, http.StatusNotFound)
	request[any](t, h, http.MethodPut, firstPath, map[string]*DownloadSettings{"settings": &override}, http.StatusNotFound)
	request[any](t, h, http.MethodPut, firstPath, map[string]*DownloadSettings{"settings": nil}, http.StatusNotFound)
	var overrides int
	if err := s.db.QueryRow("SELECT count(*) FROM youtube_source_download_settings").Scan(&overrides); err != nil || overrides != 0 {
		t.Fatalf("deleted source retained %d overrides, error %v", overrides, err)
	}
}

func TestRejectsInvalidDownloadSettings(t *testing.T) {
	s := testService(t, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	h := s.Handler()
	settingsURL := "/download-settings"
	for _, raw := range []string{
		`{}`,
		`{"settings":null}`,
		`{"settings":{"maxHeight":999,"container":"auto","subtitles":"off","subtitleLanguages":[],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"../../../tmp","subtitles":"off","subtitleLanguages":[],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"command","subtitleLanguages":[],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"manual","subtitleLanguages":["en.*"],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"manual","subtitleLanguages":["all"],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"manual","subtitleLanguages":["pt-BR","pt-br"],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"manual","subtitleLanguages":["en","fr","es","uk","de","hi","nl","it","sv","pt","ar","ja","ko"],"embedMetadata":false,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"off","subtitleLanguages":[],"embedMetadata":null,"embedThumbnail":false}}`,
		`{"settings":{"maxHeight":0,"container":"auto","subtitles":"off","subtitleLanguages":[],"embedMetadata":false,"embedThumbnail":false,"output":"/etc"}}`,
	} {
		request[map[string]string](t, h, http.MethodPut, settingsURL, json.RawMessage(raw), http.StatusBadRequest)
	}
	got := request[downloadSettingsView](t, h, http.MethodGet, settingsURL, nil, http.StatusOK)
	if !reflect.DeepEqual(got.Settings, defaultDownloadSettings()) || got.Inherited {
		t.Fatalf("invalid writes changed settings: %+v", got)
	}
}

func TestV5MigrationAddsDownloadSettingsWithoutChangingSource(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "youtube.sqlite")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(schemaV1 + addPreviewMetadata + addSeriesMetadata + addLocalStorage + addAutomaticDownloads + `
		INSERT INTO sources(id,url,kind,label,paused,entry_limit,interval_seconds,local_folder)
		VALUES(1,'https://www.youtube.com/@DownloadFixture/videos','channel','Fixture',1,12,900,'Fixture');
		INSERT INTO source_videos(source_id,video_id,position,title,channel) VALUES(1,'Fixture0001',0,'Fixture video','');
		INSERT INTO archive(video_id) VALUES('Fixture0001');
		INSERT INTO automatic_pending(source_id,video_id) VALUES(1,'Fixture0001');`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(dbPath, Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var version, pending int
	if err := s.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 9 {
		t.Fatalf("expected version 9, got %d: %v", version, err)
	}
	if err := s.db.QueryRow("SELECT count(*) FROM automatic_pending").Scan(&pending); err != nil || pending != 1 {
		t.Fatalf("expected pending download to survive migration, got %d: %v", pending, err)
	}
	source := request[Source](t, s.Handler(), http.MethodGet, "/sources/1", nil, http.StatusOK)
	if !source.Paused || source.LocalFolder != "Fixture" || source.Limit != 12 || source.IntervalSeconds != 900 || source.VideoCount != 1 ||
		source.SyncMode != syncAll || source.PlaylistURLs == nil || len(source.PlaylistURLs) != 0 {
		t.Fatalf("source changed during migration: %+v", source)
	}
	view := request[downloadSettingsView](t, s.Handler(), http.MethodGet, "/sources/1/download-settings", nil, http.StatusOK)
	if !reflect.DeepEqual(view.Settings, defaultDownloadSettings()) || !view.Inherited {
		t.Fatalf("existing source did not inherit built-in default download settings: %+v", view)
	}
}
