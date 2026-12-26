package library

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"

	"github.com/jlm-n/qwb/internal/search"
)

type SearchEntry = search.Entry

func searchFields(fields ...string) []string {
	filtered := make([]string, 0, len(fields))
	for _, field := range fields {
		if text := strings.TrimSpace(field); text != "" {
			filtered = append(filtered, text)
		}
	}
	return filtered
}

func searchYear(year *int) string {
	if year != nil {
		return strconv.Itoa(*year)
	}
	return ""
}

type searchEntriesCache struct {
	gate    chan struct{}
	reader  *sql.Conn
	version int64
	entries []SearchEntry
}

func (s *Service) SearchEntries(ctx context.Context) ([]SearchEntry, error) {
	cache := &s.searchIndex
	select {
	case cache.gate <- struct{}{}:
		defer func() { <-cache.gate }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if cache.reader == nil {
		conn, err := s.db.Conn(ctx)
		if err != nil {
			return nil, err
		}
		cache.reader = conn
	}
	var before int64
	if err := cache.reader.QueryRowContext(ctx, "PRAGMA data_version").Scan(&before); err != nil {
		return nil, err
	}
	if cache.entries != nil && cache.version == before {
		return cache.entries, nil
	}
	entries, err := s.buildSearchEntries(ctx)
	if err != nil {
		return nil, err
	}
	var after int64
	if cache.reader.QueryRowContext(ctx, "PRAGMA data_version").Scan(&after) == nil && before == after {
		cache.entries, cache.version = entries, after
	}
	return entries, nil
}

func (s *Service) closeSearchIndex() {
	cache := &s.searchIndex
	cache.gate <- struct{}{}
	defer func() { <-cache.gate }()
	if cache.reader != nil {
		_ = cache.reader.Close()
		cache.reader, cache.entries = nil, nil
	}
}

// buildSearchEntries uses only indexed files and cached title metadata.
func (s *Service) buildSearchEntries(ctx context.Context) ([]SearchEntry, error) {
	data, err := s.catalog(ctx, "", false)
	if err != nil {
		return nil, err
	}
	movies, err := s.watchedMovies(ctx)
	if err != nil {
		return nil, err
	}
	results := make([]SearchEntry, 0, len(data.groups)+len(movies))
	for key, group := range data.groups {
		title, year := group.title, group.year
		var poster *string
		fields := searchFields(group.title)
		if meta := group.match.Metadata; meta != nil {
			title, poster = meta.Title, meta.PosterURL
			if meta.Year != nil {
				year = meta.Year
			}
			fields = append(fields, meta.Aliases...)
		}
		fields = append(fields, searchFields(title, searchYear(year), title+" "+searchYear(year))...)
		fields = append(fields, group.folders...)
		results = append(results, search.NewEntry(
			map[string]any{"kind": group.kind, "key": key, "title": title, "year": year, "posterUrl": poster}, fields))
		for _, episode := range group.match.Episodes {
			code := fmt.Sprintf("S%02dE%02d", episode.Season, episode.Number)
			names := searchFields(episode.Title, title, code, title+" "+code, fmt.Sprintf("%dx%02d", episode.Season, episode.Number))
			names = append(names, fields...)
			names = append(names, episode.Aliases...)
			results = append(results, search.NewEntry(
				map[string]any{"kind": "episode", "showKey": key, "showTitle": title, "episodeId": episode.ID,
					"title": episode.Title, "season": episode.Season, "number": episode.Number, "airDate": episode.AirDate, "posterUrl": poster},
				names))
		}
	}
	for _, movie := range movies {
		meta := movie.Metadata
		if data.groups[mediaKey("movie", meta.ID)] != nil {
			continue
		}
		fields := searchFields(meta.Title, searchYear(meta.Year), meta.Title+" "+searchYear(meta.Year))
		fields = append(fields, meta.Aliases...)
		results = append(results, search.NewEntry(
			map[string]any{"kind": "movie", "watchlistId": meta.ID, "title": meta.Title, "year": meta.Year, "posterUrl": meta.PosterURL},
			fields))
	}
	return results, nil
}
