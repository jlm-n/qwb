package library

import (
	"net/http"
	"strings"
)

// Supports reports which routes this service can handle without retrying an
// operation against a second backend. A parent router can use it to route
// the remaining library operations to a compatibility service.
func (s *Service) Supports(r *http.Request) bool {
	path, ok := strings.CutPrefix(r.URL.Path, prefix)
	if !ok {
		return false
	}
	switch r.Method {
	case http.MethodGet:
		switch path {
		case "/status", "/files", "/folders", "/folders/children", "/media/titles", "/media/calendar", "/media/watchlist", "/media/watchlist/shows", "/mediainfo/refresh":
			return true
		}
	case http.MethodPost:
		switch path {
		case "/folders/delete-preview", "/folders/delete", "/folders/batch-delete-preview", "/folders/batch-delete":
			return s.inventoryJobs != nil && s.opts.Deletion.Owner != nil
		case "/scans", "/refresh/filesystem", "/refresh/filesystem/movies", "/refresh/filesystem/tvshows", "/refresh/torrents":
			return s.inventoryJobs != nil
		case "/media/refresh", "/refresh/metadata":
			return s.metadataJobs != nil
		case "/refresh/metadata/tmdb":
			return s.metadataJobs != nil && s.canUseProvider("movie")
		case "/refresh/metadata/tvdb":
			return s.metadataJobs != nil && s.canUseProvider("show")
		case "/mediainfo", "/mediainfo/plot", "/refresh/mediainfo":
			return s.analysis != nil
		}
	}
	if tail, ok := strings.CutPrefix(path, "/media/titles/"); ok {
		key, action, _ := strings.Cut(tail, "/")
		if key != "" {
			switch r.Method {
			case http.MethodGet:
				if action == "" || action == "show-header" || action == "tracker-links" || action == "preferred-folder" {
					return true
				}
			case http.MethodPut:
				if action == "preferred-folder" {
					return s.opts.Writable && s.relocation != nil
				}
			case http.MethodPost:
				switch action {
				case "refresh-filesystem", "rescan-match":
					return s.inventoryJobs != nil
				case "delete-preview", "delete-files":
					return s.inventoryJobs != nil && s.opts.Deletion.Owner != nil
				case "preferred-folder-preview":
					return s.relocation != nil
				}
			case http.MethodDelete:
				if action == "" {
					return s.opts.Writable
				}
			}
		}
	}
	return s.supportsMetadata(r)
}
