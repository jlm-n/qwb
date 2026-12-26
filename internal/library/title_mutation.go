package library

import (
	"net/http"
	"slices"
)

func (s *Service) hideTitle(r *http.Request) (any, error) {
	if !s.opts.Writable {
		return nil, unavailable()
	}
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	exit, err := s.metadataOps.acquire(key)
	if err != nil {
		return nil, err
	}
	defer exit()
	if job := s.currentRelocation(key); job != nil && job.State == "running" {
		return nil, apiError{http.StatusConflict, "Wait for the current torrent relocation to finish."}
	}
	keys := slices.Clone(group.keys)
	if group.kind == "show" && !slices.Contains(keys, key) {
		keys = append(keys, key)
	}
	tx, rollback, err := s.beginWrite(ctx)
	if err != nil {
		return nil, err
	}
	defer rollback()
	for _, entry := range keys {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO media_removed_shows(entry_key,show_key) VALUES(?,?)
			ON CONFLICT(entry_key) DO UPDATE SET show_key=excluded.show_key
		`, entry, key); err != nil {
			return nil, err
		}
	}
	if group.kind == "show" && group.match.Metadata != nil {
		if _, err := tx.ExecContext(ctx, "DELETE FROM show_watchlist WHERE tvdb_id=?", group.match.Metadata.ID); err != nil {
			return nil, err
		}
	}
	if err := commitWrite(ctx, tx); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": true}, nil
}
