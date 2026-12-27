package youtube

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/providers"
)

type testTVDB struct {
	available bool
	search    func(context.Context, string, *int) ([]providers.ShowMetadata, error)
	title     func(context.Context, int64, string) (providers.ShowMetadata, error)
}

func (t *testTVDB) HasTVDB() bool { return t.available }

func (t *testTVDB) SearchShow(ctx context.Context, query string, year *int) ([]providers.ShowMetadata, error) {
	return t.search(ctx, query, year)
}

func (t *testTVDB) ShowTitle(ctx context.Context, id int64, language string) (providers.ShowMetadata, error) {
	return t.title(ctx, id, language)
}

func TestTVDBMatchOnV2DatabasePreservesSourceAndArchive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "youtube.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(schemaV1 + addPreviewMetadata + `
		INSERT INTO sources (id,url,kind,label,paused,entry_limit,interval_seconds,title,thumbnail_url)
		VALUES (1,'https://www.youtube.com/@QWBDemo/videos','channel','My label',1,5,3600,'YouTube title','https://yt3.ggpht.com/demo');
		INSERT INTO source_videos (source_id,video_id,position,title,channel,thumbnail_url)
		VALUES (1,'AbCdEfGhIj0',0,'YouTube episode','','https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg');
		INSERT INTO archive (video_id) VALUES ('AbCdEfGhIj0');
		INSERT INTO jobs (id,source_id,status) VALUES (1,1,'succeeded');
	`)
	if closeErr := db.Close(); err != nil || closeErr != nil {
		t.Fatal(errors.Join(err, closeErr))
	}
	const seriesID = int64(12345)
	year, slug, posterURL := 2024, "demo-series", "https://artworks.thetvdb.com/banners/series/12345/posters/demo.jpg"
	show := providers.ShowMetadata{ID: seriesID, Title: "TVDB demo", Year: &year, Slug: &slug, PosterURL: &posterURL, Aliases: []string{"Other title"}}
	provider := &testTVDB{available: true,
		search: func(_ context.Context, query string, year *int) ([]providers.ShowMetadata, error) {
			if query != "TVDB demo" || year != nil {
				t.Fatalf("unexpected TVDB search: %q, %v", query, year)
			}
			return []providers.ShowMetadata{show}, nil
		},
		title: func(_ context.Context, id int64, language string) (providers.ShowMetadata, error) {
			if id != seriesID || language != "" {
				t.Fatalf("unexpected TVDB title request: %d, %q", id, language)
			}
			return show, nil
		},
	}
	opts := Options{Binary: filepath.Join(t.TempDir(), "missing-yt-dlp"), TVDB: provider}
	service, err := Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	handler := service.Handler()
	if status := request[map[string]bool](t, handler, http.MethodGet, "/status", nil, http.StatusOK); !status["tvdbAvailable"] {
		t.Fatalf("TVDB reported unavailable: %+v", status)
	}
	const endpoint = "/sources/1"
	const matchEndpoint = endpoint + "/tvdb-match"
	base := request[Source](t, handler, http.MethodGet, endpoint, nil, http.StatusOK)
	if !base.Paused || base.Limit != 5 || base.IntervalSeconds != 3600 || base.TVDBMatch != nil || base.ThumbnailURL == "" {
		t.Fatalf("source data changed during migration: %+v", base)
	}
	search := request[struct{ Candidates []providers.ShowMetadata }](t, handler, http.MethodGet, endpoint+"/tvdb-matches?q=TVDB+demo", nil, http.StatusOK)
	if !reflect.DeepEqual(search.Candidates, []providers.ShowMetadata{show}) {
		t.Fatalf("unexpected TVDB matches: %+v", search.Candidates)
	}
	request[any](t, handler, http.MethodPut, matchEndpoint, map[string]any{}, http.StatusBadRequest)
	linked := request[Source](t, handler, http.MethodPut, matchEndpoint, map[string]int64{"id": seriesID}, http.StatusOK)
	stored := request[Source](t, handler, http.MethodGet, endpoint, nil, http.StatusOK)
	if !reflect.DeepEqual(linked, stored) || linked.TVDBMatch == nil || linked.TVDBMatch.ID != seriesID || linked.TVDBMatch.Title != show.Title ||
		linked.Label != base.Label || linked.Title != base.Title || linked.ThumbnailURL != base.ThumbnailURL {
		t.Fatalf("link did not preserve the source: %+v / %+v", linked, stored)
	}
	videos := request[struct{ Videos []Video }](t, handler, http.MethodGet, endpoint+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || !videos.Videos[0].Archived || videos.Videos[0].Title != "YouTube episode" || videos.Videos[0].Duration != 0 || videos.Videos[0].AirDate != "" {
		t.Fatalf("unexpected videos after linking: %+v", videos)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	provider.available = false
	reopened, err := Open(path, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	handler = reopened.Handler()
	if current := request[Source](t, handler, http.MethodGet, endpoint, nil, http.StatusOK); !reflect.DeepEqual(current.TVDBMatch, linked.TVDBMatch) {
		t.Fatalf("link was not persisted: %+v", current)
	}
	request[any](t, handler, http.MethodGet, endpoint+"/tvdb-matches?q=TVDB+demo", nil, http.StatusServiceUnavailable)
	cleared := request[Source](t, handler, http.MethodPut, matchEndpoint, map[string]any{"id": nil}, http.StatusOK)
	if cleared.TVDBMatch != nil || cleared.Label != base.Label || cleared.VideoCount != 1 {
		t.Fatalf("unlink did not preserve the source: %+v", cleared)
	}
}

func TestTVDBMatchDoesNotBlockSourceEditsOrRestoreAnOldAssociation(t *testing.T) {
	started := make(chan struct{})
	finish := make(chan struct{})
	provider := &testTVDB{available: true, title: func(ctx context.Context, id int64, _ string) (providers.ShowMetadata, error) {
		close(started)
		select {
		case <-finish:
			return providers.ShowMetadata{ID: id, Title: "Fixture series"}, nil
		case <-ctx.Done():
			return providers.ShowMetadata{}, ctx.Err()
		}
	}}
	service := testService(t, Options{TVDB: provider})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	handler := service.Handler()
	source := testSource(t, handler, "https://www.youtube.com/@Demo", true)
	matched := make(chan error, 1)
	go func() {
		tvdbID := int64(12345)
		_, err := service.matchSourceTVDB(ctx, source.ID, &tvdbID)
		matched <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("TVDB request did not start")
	}
	newURL := "https://www.youtube.com/@AnotherDemo/videos"
	if _, err := service.editSource(ctx, source.ID, sourceInput{URL: &newURL}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.editSource(ctx, source.ID, sourceInput{URL: &source.URL}); err != nil {
		t.Fatal(err)
	}
	close(finish)
	if err := <-matched; !errors.Is(err, errSourceChanged) {
		t.Fatalf("late match was not rejected: %v", err)
	}
	updated := request[Source](t, handler, http.MethodGet, sourcePath(source.ID), nil, http.StatusOK)
	if updated.TVDBMatch != nil {
		t.Fatalf("stale TVDB match applied: %+v", updated)
	}
}
