// Package discovery serves QWB's TMDB Discover feeds and watchlist actions.
package discovery

import "context"

type Membership struct {
	LibraryKey  *string `json:"libraryKey"`
	Watchlisted bool    `json:"watchlisted"`
}

// KnownShow describes a TVDB-backed show in the current inventory or watchlist.
type KnownShow struct {
	TVDBID      int64
	TMDBID      int64
	LibraryKey  *string
	Watchlisted bool
}

type MovieMetadata struct {
	ID        int64    `json:"id"`
	Title     string   `json:"title"`
	Year      *int     `json:"year"`
	Slug      *string  `json:"slug"`
	Aliases   []string `json:"aliases"`
	PosterURL *string  `json:"posterUrl"`
	IMDbID    string   `json:"imdbId,omitempty"`
}

// MovieRelease retains the same JSON structure used in the existing watchlist database.
type MovieRelease struct {
	Metadata      MovieMetadata `json:"metadata"`
	ReleaseDate   *string       `json:"releaseDate"`
	ReleaseType   string        `json:"releaseType,omitempty"`
	ReleaseRegion string        `json:"releaseRegion,omitempty"`
}

type Catalog interface {
	DiscoverMovieMembership(context.Context, []int64) (map[int64]Membership, error)
	DiscoverShows(context.Context) ([]KnownShow, error)
	DiscoverShowWatchlistAvailable() bool
	AddDiscoverMovie(context.Context, MovieRelease) (Membership, error)
	AddDiscoverShow(ctx context.Context, tvdbID, tmdbID int64) (Membership, error)
}

type query struct {
	Feed   string `json:"feed"`
	Kind   string `json:"kind"`
	Period string `json:"period"`
	Page   int    `json:"page"`
	Region string `json:"-"`
}

type item struct {
	ID        int64   `json:"id"`
	Kind      string  `json:"kind"`
	Title     string  `json:"title"`
	Year      *int    `json:"year"`
	PosterURL *string `json:"posterUrl"`
	TMDBURL   string  `json:"tmdbUrl"`
}

type catalogItem struct {
	item
	Membership *Membership `json:"membership"`
}

type providerPage struct {
	Region     *string
	TotalPages int
	Items      []item
}

type page struct {
	query
	Status             string        `json:"status"`
	Region             *string       `json:"region"`
	TotalPages         int           `json:"totalPages"`
	WatchlistAvailable bool          `json:"watchlistAvailable"`
	Items              []catalogItem `json:"items"`
}

type region struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

type regionsResponse struct {
	DefaultRegion string   `json:"defaultRegion"`
	Regions       []region `json:"regions"`
}
