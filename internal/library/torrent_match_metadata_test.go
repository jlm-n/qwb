package library

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/jlm-n/qwb/internal/trackers"
)

func TestTorrentMatchCommentAcceptsExplicitProviderIDsAndOriginalTracker(t *testing.T) {
	comment := `Source: https://tracker.example/torrents/74?token=fixture#description
Read [the film](https://www.themoviedb.org/movie/123-the-film?language=fr) or https://themoviedb.org/movie/123.
Another ID: https://themoviedb.org/movie/987
Episode ID: https://www.themoviedb.org/tv/888
TVDB: https://www.thetvdb.com/dereferrer/series/087, https://www.thetvdb.com/dereferrer/series/546.`
	ids, link := parseTorrentMatchComment(comment, "announce.tracker.example", "movie")
	if !slices.Equal(ids, []int64{123, 987}) || link != "https://tracker.example/torrents/74" {
		t.Fatalf("expected both distinct movie IDs and the original release, got %v and %q", ids, link)
	}
	ids, _ = parseTorrentMatchComment(comment, "announce.tracker.example", "show")
	if !slices.Equal(ids, []int64{546}) {
		t.Fatalf("expected only the TVDB series ID, got %v", ids)
	}
}

func TestTorrentMatchCommentIgnoresUnverifiedOrAmbiguousLinks(t *testing.T) {
	comment := `https://themoviedb.org.evil.example/movie/123
https://evil.example/?next=https://themoviedb.org/movie/234
https://anonymous@themoviedb.org/movie/567
https://www.themoviedb.org:4000/movie/678
https://www.themoviedb.org/movie/9007199254740992
https://tracker.example/torrents/74 and https://tracker.example/torrents/75`
	if ids, link := parseTorrentMatchComment(comment, "tracker.example", "movie"); len(ids) != 0 || link != "" {
		t.Fatalf("expected no trusted match evidence, got %v and %q", ids, link)
	}
	if _, link := parseTorrentMatchComment("https://other.example/torrents/74", "tracker.example", "movie"); link != "" {
		t.Fatalf("unrelated tracker link was accepted: %q", link)
	}
	if ids, _ := parseTorrentMatchComment(strings.Repeat("x", maxTorrentMatchCommentBytes)+" https://www.themoviedb.org/movie/123", "", "movie"); len(ids) != 0 {
		t.Fatalf("expected oversized comments to be ignored, got %v", ids)
	}
}

func TestTorrentMatchMetadataFallsBackWhenUnavailable(t *testing.T) {
	ctx := context.Background()
	service := &Service{}
	source := trackers.MovieSource{Hash: strings.Repeat("1", 40), Tracker: "tracker.example"}
	if ids, details := service.torrentMatchMetadata(ctx, source, "movie"); len(ids) > 0 || details != "" {
		t.Fatal("an absent qBittorrent client supplied evidence")
	}
	service.opts.TorrentMatchComment = func(_ context.Context, hash string) (string, error) {
		if hash != source.Hash {
			t.Fatalf("read comment for %q instead of linked torrent %q", hash, source.Hash)
		}
		return "https://www.themoviedb.org/movie/123", errors.New("test request failed")
	}
	if ids, details := service.torrentMatchMetadata(ctx, source, "movie"); len(ids) > 0 || details != "" {
		t.Fatal("a failed qBittorrent request supplied evidence")
	}
}
