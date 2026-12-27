// Package providers retrieves media metadata from TMDB and TVDB.
package providers

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/discovery"
)

type Options struct {
	TMDBToken     string
	ReleaseRegion string
	TVDBKey       string
	TVDBPin       string
	TMDBBaseURL   string
	TVDBBaseURL   string
	HTTPClient    *http.Client
	TMDB          *discovery.TMDB
}

type Service struct {
	tmdb *discovery.TMDB
	tvdb *tvdb
}

type ShowMetadata struct {
	ID         int64    `json:"id"`
	Title      string   `json:"title"`
	Year       *int     `json:"year"`
	Slug       *string  `json:"slug"`
	Aliases    []string `json:"aliases"`
	PosterURL  *string  `json:"posterUrl"`
	ShowStatus string   `json:"showStatus,omitempty"`
	TMDBID     int64    `json:"tmdbId,omitempty"`
	IMDbID     string   `json:"imdbId,omitempty"`
}

type Episode struct {
	ID             int64    `json:"id"`
	Season         int      `json:"season"`
	Number         int      `json:"number"`
	AbsoluteNumber int      `json:"absoluteNumber,omitempty"`
	Title          string   `json:"title"`
	Aliases        []string `json:"aliases,omitempty"`
	AirDate        *string  `json:"airDate"`
}

type Header struct {
	PosterURL *string `json:"posterUrl"`
	StartYear *int    `json:"startYear"`
	EndYear   *int    `json:"endYear"`
	Status    string  `json:"status"`
}

type Language struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var noTMDB = errors.New("TMDB is not configured")
var noTVDB = errors.New("TVDB is not configured")

func New(options Options) (*Service, error) {
	return newService(options, time.Now)
}

func newService(options Options, now func() time.Time) (*Service, error) {
	service := &Service{tmdb: options.TMDB}
	if service.tmdb == nil && strings.TrimSpace(options.TMDBToken) != "" {
		var err error
		service.tmdb, err = discovery.NewTMDB(options.TMDBToken, options.TMDBBaseURL, options.ReleaseRegion, options.HTTPClient)
		if err != nil {
			return nil, err
		}
	}
	if key := strings.TrimSpace(options.TVDBKey); key != "" {
		var err error
		service.tvdb, err = newTVDB(key, strings.TrimSpace(options.TVDBPin), options.TVDBBaseURL, options.HTTPClient, now)
		if err != nil {
			return nil, err
		}
	}
	return service, nil
}

func (s *Service) HasTMDB() bool { return s != nil && s.tmdb != nil }
func (s *Service) HasTVDB() bool { return s != nil && s.tvdb != nil }

func (s *Service) TMDBClient() *discovery.TMDB {
	if s == nil {
		return nil
	}
	return s.tmdb
}

func (s *Service) SearchMovie(ctx context.Context, query string, year *int) ([]discovery.MovieMetadata, error) {
	if !s.HasTMDB() {
		return nil, noTMDB
	}
	return s.tmdb.SearchMovie(ctx, query, year)
}

func (s *Service) Movie(ctx context.Context, id int64) (discovery.MovieMetadata, error) {
	if !s.HasTMDB() {
		return discovery.MovieMetadata{}, noTMDB
	}
	return s.tmdb.Movie(ctx, id)
}

func (s *Service) MovieRelease(ctx context.Context, id int64) (discovery.MovieRelease, error) {
	if !s.HasTMDB() {
		return discovery.MovieRelease{}, noTMDB
	}
	return s.tmdb.MovieRelease(ctx, id)
}

func (s *Service) SearchShow(ctx context.Context, query string, year *int) ([]ShowMetadata, error) {
	if !s.HasTVDB() {
		return nil, noTVDB
	}
	return s.tvdb.search(ctx, query, year)
}

func (s *Service) Show(ctx context.Context, id int64, language string) (ShowMetadata, []Episode, error) {
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	metadata, err := s.ShowTitle(ctx, id, language)
	if err != nil {
		return ShowMetadata{}, nil, err
	}
	episodes, err := s.tvdb.episodes(ctx, id, language, nil)
	if err != nil {
		return ShowMetadata{}, nil, err
	}
	return metadata, episodes, nil
}

func (s *Service) ShowTitle(ctx context.Context, id int64, language string) (ShowMetadata, error) {
	if !s.HasTVDB() {
		return ShowMetadata{}, noTVDB
	}
	if !validProviderID(id) || (language != "" && languageID(language) == "") {
		return ShowMetadata{}, errors.New("invalid TVDB series ID or language")
	}
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	return s.tvdb.title(ctx, id, language)
}

func (s *Service) Episodes(ctx context.Context, id int64, language string, season *int) ([]Episode, error) {
	if !s.HasTVDB() {
		return nil, noTVDB
	}
	if !validProviderID(id) || (language != "" && languageID(language) == "") || (season != nil && (*season < 0 || int64(*season) > maxProviderID)) {
		return nil, errors.New("invalid TVDB series ID, language or season")
	}
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	return s.tvdb.episodes(ctx, id, language, season)
}

func (s *Service) ShowHeader(ctx context.Context, id int64) (Header, error) {
	if !s.HasTVDB() {
		return Header{}, noTVDB
	}
	return s.tvdb.showHeader(ctx, id)
}

func (s *Service) ShowTMDBID(ctx context.Context, id int64) (int64, error) {
	if !s.HasTVDB() {
		return 0, noTVDB
	}
	return s.tvdb.extendedTMDBID(ctx, id)
}

func (s *Service) Languages(ctx context.Context) ([]Language, error) {
	if !s.HasTVDB() {
		return nil, noTVDB
	}
	return s.tvdb.readLanguages(ctx)
}
