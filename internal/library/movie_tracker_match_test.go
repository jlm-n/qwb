package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jlm-n/qwb/internal/c411"
	"github.com/jlm-n/qwb/internal/trackers"
)

type movieTrackerTransport func(*http.Request) (*http.Response, error)

func (f movieTrackerTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestMovieTrackerMatchFromSavedInventoryManualAndAutomatic(t *testing.T) {
	for _, action := range []string{"match-from-trackers", "auto-match"} {
		t.Run(action, func(t *testing.T) {
			hash := strings.Repeat("a", 40)
			var calls atomic.Int32
			service, key := trackerMovieFixture(t, "", movieTrackerTransport(func(r *http.Request) (*http.Response, error) {
				calls.Add(1)
				if r.URL.Host != "c411.test" || r.URL.Query().Get("q") != "local film 2023 1080p group" {
					t.Error("tracker request did not use linked torrent name")
				}
				return movieTrackerRSS(hash, 67), nil
			}))
			path := "/media/titles/" + key + "/" + action
			handler := service.Handler()
			if !service.Supports(httptest.NewRequest(http.MethodPost, prefix+path, nil)) {
				t.Fatalf("native Library does not claim %s", action)
			}
			var result struct {
				Status string
				Title  mediaTitle
			}
			callLibrary(t, handler, http.MethodPost, path, "", http.StatusOK, &result)
			if result.Title.Key != "tmdb_67" || result.Title.Metadata == nil || result.Title.Metadata.Title != "Confirmed Movie" || result.Title.FileCount != 1 || calls.Load() != 1 || (action == "match-from-trackers" && result.Status != "matched") {
				t.Fatalf("unexpected tracker-based movie result: %+v", result)
			}
			var detail mediaDetail
			callLibrary(t, handler, http.MethodGet, "/media/titles/"+key, "", http.StatusOK, &detail)
			if detail.Title.Key != "tmdb_67" || len(detail.Files) != 1 || detail.Files[0].Size != 40 {
				t.Fatalf("updated metadata was not saved with the existing file: %+v", detail)
			}
			callLibrary(t, handler, http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &result)
			if result.Status != "already-matched" || calls.Load() != 1 {
				t.Fatalf("repeat tracker matching changed an existing identity: %+v", result)
			}
		})
	}
}

func TestMovieTrackerMatchSkipsSharedAndIncompleteTorrents(t *testing.T) {
	for _, condition := range []string{"partial", "shared", "uncovered"} {
		t.Run(condition, func(t *testing.T) {
			service, key := trackerMovieFixture(t, condition, movieTrackerTransport(func(*http.Request) (*http.Response, error) {
				t.Error("movie with ambiguous or incomplete ownership queried a tracker")
				return &http.Response{StatusCode: http.StatusBadGateway, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
			}))
			var response struct{ Status string }
			callLibrary(t, service.Handler(), http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &response)
			if response.Status != "no-eligible-torrents" {
				t.Fatalf("unsafe torrent evidence was treated as eligible: %+v", response)
			}
		})
	}
}

func TestMovieTrackerMatchPersistsConflictingIDsForReview(t *testing.T) {
	first, second := strings.Repeat("a", 40), strings.Repeat("b", 40)
	service, key := trackerMovieFixture(t, "copies", movieTrackerTransport(func(r *http.Request) (*http.Response, error) {
		if strings.Contains(r.URL.Query().Get("q"), "group2") {
			return movieTrackerRSS(second, 99), nil
		}
		return movieTrackerRSS(first, 67), nil
	}))
	var response struct {
		Status string
		Title  mediaTitle
	}
	handler := service.Handler()
	callLibrary(t, handler, http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &response)
	if response.Status != "needs-review" || response.Title.Metadata != nil || !trackerConflict(response.Title.MatchReview) {
		t.Fatalf("conflicting providers did not leave an actionable review: %+v", response)
	}
	var matches struct{ Candidates []candidate }
	callLibrary(t, handler, http.MethodGet, "/media/titles/"+key+"/matches", "", http.StatusOK, &matches)
	if len(matches.Candidates) != 2 || matches.Candidates[0].ID != 67 || matches.Candidates[1].ID != 99 {
		t.Fatalf("tracker matches for review were not persisted: %+v", matches)
	}
}

func trackerMovieFixture(t *testing.T, shape string, transport movieTrackerTransport) (*Service, string) {
	t.Helper()
	name := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, name)
	key := observationKey("movie", "Local.Film.2023", "Local Film", intPointer(2023))
	db, err := sql.Open("sqlite", name)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	link := TorrentLink{Hash: strings.Repeat("a", 40), Name: "Local.Film.2023.1080p-GROUP", Tracker: "announce.c411.tw", Progress: 1, Priority: 1, Evidence: "hardlink"}
	if shape == "partial" {
		link.Progress = 0.9
	}
	links := []TorrentLink{link}
	members := []savedTorrentFile{{Root: "", Path: "/downloads/film.mkv", Size: new(int64(40)), Torrent: link}}
	if shape == "uncovered" {
		other := link
		other.Index = 1
		members = append(members, savedTorrentFile{Root: "movies", Path: "Other Film/other.mkv", Size: new(int64(40)), Torrent: other})
	}
	if shape == "copies" {
		other := link
		other.Hash, other.Name = strings.Repeat("b", 40), "Local.Film.2023.1080p-GROUP2"
		links = append(links, other)
		members = append(members, savedTorrentFile{Root: "", Path: "/downloads/film2.mkv", Size: new(int64(40)), Torrent: other})
	}
	linked, _ := json.Marshal(links)
	manifest, _ := json.Marshal(members)
	for _, statement := range []struct {
		query string
		args  []any
	}{
		{"DELETE FROM media_matches WHERE entry_key=?", []any{key}},
		{"DELETE FROM media_identities WHERE identity_key='tmdb_22'", nil},
		{"UPDATE files SET association='linked',torrents=? WHERE root='movies'", []any{string(linked)}},
		{"CREATE TABLE media_torrent_evidence(id INTEGER PRIMARY KEY,members_json TEXT NOT NULL)", nil},
		{"INSERT INTO media_torrent_evidence VALUES(1,?)", []any{string(manifest)}},
	} {
		if _, err := db.Exec(statement.query, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	if shape == "shared" {
		if _, err := db.Exec("INSERT INTO inventory_files VALUES('tvshows','rev2','Local.Show.2023/Torrent.Shared.S01E01.mkv',40,'2025-01-02','stub','linked',?,1,0)", string(linked)); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	service, err := Open(name, Options{Writable: true, Providers: fakeMetadataProviders{}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	client, err := c411.New(c411.Options{Token: "fixture-token", BaseURL: "http://c411.test/", HTTPClient: &http.Client{Transport: transport}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.NewTrackerSearch(trackers.Options{C411: client}, func(*http.Request) string { return "owner" }, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := service.lookupTitleDetail(context.Background(), "movie", key); err != nil {
		t.Fatal(err)
	}
	return service, key
}

func movieTrackerRSS(hash string, id int64) *http.Response {
	body := fmt.Sprintf(`<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><item>
	<title>Fixture tracker result</title><torznab:attr name="infohash" value="%s"/><torznab:attr name="tmdbid" value="%d"/>
	<torznab:attr name="category" value="2000"/></item></channel></rss>`, hash, id)
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}
}

func TestMovieMatchUsesTorrentCommentWithoutTrackerLookup(t *testing.T) {
	service, key := trackerMovieFixture(t, "", movieTrackerTransport(func(*http.Request) (*http.Response, error) {
		t.Error("an explicit TMDB link without a release reference should not require a tracker search")
		return movieTrackerRSS(strings.Repeat("a", 40), 99), nil
	}))
	service.opts.TorrentMatchComment = func(_ context.Context, hash string) (string, error) {
		if hash != strings.Repeat("a", 40) {
			t.Errorf("unexpected torrent hash %q", hash)
		}
		return "https://www.themoviedb.org/movie/67-fixture-movie", nil
	}
	var result matchFromTrackersResponse
	callLibrary(t, service.Handler(), http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &result)
	if result.Status != "matched" || result.Title == nil || result.Title.Key != "tmdb_67" || result.Title.FileCount != 1 {
		t.Fatalf("expected the explicit TMDB match with existing files, got %+v", result)
	}
}

func TestCommentAndTrackerIDConflictRemainsForReview(t *testing.T) {
	hash := strings.Repeat("a", 40)
	service, key := trackerMovieFixture(t, "", movieTrackerTransport(func(*http.Request) (*http.Response, error) {
		return movieTrackerRSS(hash, 99), nil
	}))
	service.opts.TorrentMatchComment = func(_ context.Context, _ string) (string, error) {
		return "https://www.themoviedb.org/movie/67 https://c411.tw/torrents/99", nil
	}
	var result matchFromTrackersResponse
	callLibrary(t, service.Handler(), http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &result)
	if result.Status != "needs-review" || result.Title == nil || result.Title.Metadata != nil || !trackerConflict(result.Title.MatchReview) {
		t.Fatalf("disagreement between comment and tracker must remain for review: %+v", result)
	}
	var matches struct{ Candidates []candidate }
	callLibrary(t, service.Handler(), http.MethodGet, "/media/titles/"+key+"/matches", "", http.StatusOK, &matches)
	if len(matches.Candidates) != 2 || matches.Candidates[0].ID != 67 || matches.Candidates[1].ID != 99 {
		t.Fatalf("expected both provider entries for review, got %+v", matches)
	}
}

func TestShowMatchUsesTorrentCommentForSeasonPack(t *testing.T) {
	name := filepath.Join(t.TempDir(), "inventory.sqlite")
	seedLibrary(t, name)
	key := observationKey("show", "", "Local Show", intPointer(2023))
	db, err := sql.Open("sqlite", name)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	hash := strings.Repeat("a", 40)
	link := TorrentLink{Hash: hash, Name: "Local.Show.S01", Progress: 1, Priority: 1, Evidence: "path"}
	second := link
	second.Index = 1
	firstPath := "Local.Show.2023/Season 1/Local.Show.S01.E01.mkv"
	secondPath := "Local.Show.2023/Season 1/Local.Show.S01.E02.mkv"
	firstLinks, err := json.Marshal([]TorrentLink{link})
	if err != nil {
		t.Fatal(err)
	}
	secondLinks, err := json.Marshal([]TorrentLink{second})
	if err != nil {
		t.Fatal(err)
	}
	members, err := json.Marshal([]savedTorrentFile{
		{Root: "tvshows", Path: firstPath, Size: new(int64(10)), Torrent: link},
		{Root: "tvshows", Path: secondPath, Size: new(int64(10)), Torrent: second},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, statement := range []struct {
		query string
		args  []any
	}{
		{"DELETE FROM media_matches WHERE entry_key=?", []any{key}},
		{"DELETE FROM media_identities WHERE identity_key='tvdb_15'", nil},
		{"UPDATE inventory_files SET torrents=? WHERE path=? AND generation='rev2'", []any{string(firstLinks), firstPath}},
		{"INSERT INTO inventory_files VALUES('tvshows','rev2',?,10,'2025-01-02','stub','linked',?,0,0)", []any{secondPath, string(secondLinks)}},
		{"CREATE TABLE media_torrent_evidence(id INTEGER PRIMARY KEY,members_json TEXT NOT NULL)", nil},
		{"INSERT INTO media_torrent_evidence VALUES(1,?)", []any{string(members)}},
	} {
		if _, err := db.Exec(statement.query, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	var calls int
	service, err := Open(name, Options{Writable: true, Providers: fakeMetadataProviders{}, TorrentMatchComment: func(_ context.Context, actual string) (string, error) {
		calls++
		if actual != hash {
			t.Errorf("unexpected torrent hash %q", actual)
		}
		return "https://thetvdb.com/dereferrer/series/42", nil
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	var result matchFromTrackersResponse
	callLibrary(t, service.Handler(), http.MethodPost, "/media/titles/"+key+"/match-from-trackers", "", http.StatusOK, &result)
	if result.Status != "matched" || result.Title == nil || result.Title.Key != "tvdb_42" || result.Title.EpisodeCount == nil || *result.Title.EpisodeCount != 2 || calls != 1 {
		t.Fatalf("expected one lookup for the complete season pack and a saved show match: %+v (%d lookups)", result, calls)
	}
}

func TestAutomaticMovieMatchUsesExactTMDBWhenTrackersDisagree(t *testing.T) {
	first, second := strings.Repeat("a", 40), strings.Repeat("b", 40)
	var calls atomic.Int32
	service, key := trackerMovieFixture(t, "copies", movieTrackerTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if strings.Contains(r.URL.Query().Get("q"), "group2") {
			return movieTrackerRSS(second, 99), nil
		}
		return movieTrackerRSS(first, 67), nil
	}))
	var result struct{ Title mediaTitle }
	callLibrary(t, service.Handler(), http.MethodPost, "/media/titles/"+key+"/auto-match", "", http.StatusOK, &result)
	if result.Title.MatchStatus != "matched" || result.Title.Metadata == nil || result.Title.Metadata.ID != 55 || calls.Load() != 2 {
		t.Fatalf("expected the unique exact TMDB result after checking both trackers: %+v (%d tracker calls)", result, calls.Load())
	}
}
