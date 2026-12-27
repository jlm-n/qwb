package youtube

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jlm-n/qwb/internal/providers"
)

const maxTVDBID = 1<<53 - 1

var (
	errTVDBUnavailable = errors.New("TVDB is not configured on the server.")
	errTVDBQuery       = errors.New("Enter a TVDB search between 1 and 200 characters.")
	errTVDBID          = errors.New("Enter a valid TVDB series ID or null to unlink.")
	errTVDBNotFound    = errors.New("TVDB could not find this series.")
	errTVDBLookup      = errors.New("Could not look up series metadata on TVDB.")
	errTVDBRateLimited = errors.New("TVDB is temporarily limiting requests. Try again later.")
	errTVDBTimeout     = errors.New("The TVDB lookup timed out.")
	errSourceChanged   = errors.New("The YouTube source or its TVDB match changed. Reload it and try again.")
)

type TVDBProvider interface {
	HasTVDB() bool
	SearchShow(context.Context, string, *int) ([]providers.ShowMetadata, error)
	ShowTitle(context.Context, int64, string) (providers.ShowMetadata, error)
}

type TVDBMatch struct {
	ID        int64   `json:"id"`
	Title     string  `json:"title"`
	Year      *int    `json:"year"`
	Slug      *string `json:"slug"`
	PosterURL *string `json:"posterUrl"`
}

func (s *Service) hasTVDB() bool {
	return s.tvdb != nil && s.tvdb.HasTVDB()
}

func (s *Service) serveTVDBMatches(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if _, err := readSource(ctx, s.db, id); err != nil {
		writeError(w, err)
		return
	}
	if !s.hasTVDB() {
		writeError(w, errTVDBUnavailable)
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" || utf8.RuneCountInString(query) > 200 || strings.ContainsFunc(query, unicode.IsControl) {
		writeError(w, errTVDBQuery)
		return
	}
	lookup, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	candidates, err := s.tvdb.SearchShow(lookup, query, nil)
	if err != nil {
		writeError(w, tvdbLookupError(err))
		return
	}
	if candidates == nil {
		candidates = []providers.ShowMetadata{}
	}
	writeJSON(w, http.StatusOK, map[string][]providers.ShowMetadata{"candidates": candidates})
}

func (s *Service) serveTVDBMatch(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	var input struct {
		ID json.RawMessage `json:"id"`
	}
	if !decodeBody(w, r, &input, 1024) {
		return
	}
	var tvdbID *int64
	if err := json.Unmarshal(input.ID, &tvdbID); err != nil || (tvdbID != nil && (*tvdbID < 1 || *tvdbID > maxTVDBID)) {
		writeError(w, errTVDBID)
		return
	}
	source, err := s.matchSourceTVDB(r.Context(), id, tvdbID)
	respond(w, http.StatusOK, source, err)
}

func (s *Service) matchSourceTVDB(ctx context.Context, id int64, tvdbID *int64) (Source, error) {
	original, err := readSource(ctx, s.db, id)
	if err != nil {
		return Source{}, err
	}
	var match TVDBMatch
	if tvdbID != nil {
		if !s.hasTVDB() {
			return Source{}, errTVDBUnavailable
		}
		// Provider requests run outside the write transaction so verification and UI reads can continue.
		show, err := s.tvdb.ShowTitle(ctx, *tvdbID, "")
		if err != nil {
			return Source{}, tvdbLookupError(err)
		}
		title := boundedText(strings.TrimSpace(show.Title), 1000)
		if show.ID != *tvdbID || title == "" {
			return Source{}, errTVDBLookup
		}
		match = TVDBMatch{ID: show.ID, Title: title, Year: show.Year, Slug: show.Slug, PosterURL: show.PosterURL}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Source{}, err
	}
	defer tx.Rollback()
	current, err := readSource(ctx, tx, id)
	if err != nil {
		return Source{}, err
	}
	if current.matchRevision != original.matchRevision {
		return Source{}, errSourceChanged
	}
	if _, err := tx.ExecContext(ctx, `UPDATE sources SET tvdb_id=?, tvdb_title=?, tvdb_year=?, tvdb_slug=?, tvdb_poster_url=?,
		match_revision=match_revision+1 WHERE id=?`, tvdbID, match.Title, match.Year, match.Slug, match.PosterURL, id); err != nil {
		return Source{}, err
	}
	if err := tx.Commit(); err != nil {
		return Source{}, err
	}
	if tvdbID == nil {
		current.TVDBMatch = nil
	} else {
		current.TVDBMatch = &match
	}
	return current, nil
}

func tvdbLookupError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return errTVDBTimeout
	}
	var response interface{ HTTPStatus() int }
	if errors.As(err, &response) {
		switch response.HTTPStatus() {
		case http.StatusNotFound:
			return errTVDBNotFound
		case http.StatusTooManyRequests:
			return errTVDBRateLimited
		}
	}
	return errTVDBLookup
}
