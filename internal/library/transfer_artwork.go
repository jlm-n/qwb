package library

import (
	"context"
	"database/sql"
)

// TorrentPoster reads artwork for an exact, previously saved torrent match.
func (s *Service) TorrentPoster(ctx context.Context, hash string) string {
	if !s.tables["media_identities"] {
		return ""
	}
	match, err := s.ResolveTorrentTrackerMatch(ctx, hash)
	if err != nil {
		return ""
	}
	var key string
	switch {
	case match.TVDBID > 0:
		key = mediaKey("show", match.TVDBID)
	case match.Kind == "movie" && match.TMDBID > 0:
		key = mediaKey("movie", match.TMDBID)
	default:
		return ""
	}
	var poster sql.NullString
	if err := s.db.QueryRowContext(ctx, `
		SELECT json_extract(identity_json, '$.metadata.posterUrl')
		FROM media_identities WHERE identity_key=?
	`, key).Scan(&poster); err != nil {
		return ""
	}
	return poster.String
}
