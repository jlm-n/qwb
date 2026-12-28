package library

import (
	"context"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/jlm-n/qwb/internal/trackers"
)

const maxTorrentMatchCommentBytes = 32 << 10

var (
	torrentCommentURL = regexp.MustCompile(`(?i)\bhttps?://[^\s<>"'()\[\]{}|]+`)
	torrentMovieID    = regexp.MustCompile(`^/movie/([1-9][0-9]*)(?:-[^/]+)?/?$`)
	torrentShowID     = regexp.MustCompile(`^/(?:dereferrer/)?series/([1-9][0-9]*)/?$`)
	torrentReleaseURL = regexp.MustCompile(`/torrents/[1-9][0-9]*/?$`)
)

func (s *Service) torrentMatchMetadata(ctx context.Context, source trackers.MovieSource, kind string) (ids []int64, detailsURL string) {
	if s.opts.TorrentMatchComment == nil {
		return nil, ""
	}
	comment, err := s.opts.TorrentMatchComment(ctx, source.Hash)
	if err != nil {
		return nil, ""
	}
	return parseTorrentMatchComment(comment, movieTrackerHost(source.Tracker), kind)
}

func parseTorrentMatchComment(comment, tracker, kind string) (ids []int64, detailsURL string) {
	if len(comment) > maxTorrentMatchCommentBytes {
		return nil, ""
	}
	var detailsConflict bool
	for _, value := range torrentCommentURL.FindAllString(comment, -1) {
		address, err := url.Parse(strings.TrimRight(value, ".,;!:"))
		if err != nil || address.Hostname() == "" || address.User != nil {
			continue
		}
		if id := torrentCommentProviderID(address, kind); id > 0 && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
		if link := torrentCommentTrackerLink(address, tracker); link != "" {
			detailsConflict = detailsConflict || (detailsURL != "" && detailsURL != link)
			detailsURL = link
		}
	}
	if detailsConflict {
		detailsURL = ""
	}
	return ids, detailsURL
}

func torrentCommentProviderID(address *url.URL, kind string) int64 {
	if address.Port() != "" && !(address.Scheme == "https" && address.Port() == "443") && !(address.Scheme == "http" && address.Port() == "80") {
		return 0
	}
	host := strings.TrimPrefix(strings.ToLower(address.Hostname()), "www.")
	var match []string
	switch {
	case kind == "movie" && host == "themoviedb.org":
		match = torrentMovieID.FindStringSubmatch(address.EscapedPath())
	case kind == "show" && host == "thetvdb.com":
		match = torrentShowID.FindStringSubmatch(address.EscapedPath())
	}
	if match == nil {
		return 0
	}
	id, err := strconv.ParseInt(match[1], 10, 64)
	if err != nil || id > 1<<53-1 {
		return 0
	}
	return id
}

func torrentCommentTrackerLink(address *url.URL, tracker string) string {
	host := movieTrackerHost(address.String())
	if tracker == "" || (host != tracker && !strings.HasSuffix(host, "."+tracker) && !strings.HasSuffix(tracker, "."+host)) ||
		!torrentReleaseURL.MatchString(address.EscapedPath()) {
		return ""
	}
	// This URL is an identifier only. The tracker adapter verifies its configured origin before using the release ID.
	return (&url.URL{Scheme: address.Scheme, Host: address.Host, Path: strings.TrimSuffix(address.Path, "/")}).String()
}
