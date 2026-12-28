package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path"
	"slices"
	"strings"
)

type TrackerTargetRef struct {
	Kind              string `json:"kind"`
	TMDBID            int64  `json:"tmdbId"`
	MovieKey          string `json:"movieKey"`
	ShowKey           string `json:"showKey"`
	EpisodeID         int64  `json:"episodeId"`
	Season            *int   `json:"season"`
	Root              string `json:"root"`
	Path              string `json:"path"`
	Hash              string `json:"hash"`
	NormalizeLocation bool   `json:"normalizeLocation,omitempty"`
}

type TrackerTarget struct {
	Kind, Title          string
	Aliases              []string
	Year, TMDBID, TVDBID int64
	IMDBID, Root, Folder string
	Season, Episode      *int
	Seasons              []int
	AbsoluteEpisodes     []int
	NormalizeLocation    bool
}

func (s *Service) ResolveTrackerTarget(ctx context.Context, ref TrackerTargetRef) (TrackerTarget, error) {
	switch ref.Kind {
	case "movie":
		return s.resolveTrackerMovie(ctx, ref)
	case "show", "episode", "season":
		return s.resolveTrackerShow(ctx, ref)
	case "folder", "file":
		return s.resolveTrackerInventory(ctx, ref)
	default:
		return TrackerTarget{}, bad("Select a movie, TV show, episode, season, or library file or folder.")
	}
}

func (s *Service) resolveTrackerMovie(ctx context.Context, ref TrackerTargetRef) (TrackerTarget, error) {
	data, err := s.readCatalog(ctx, "movie")
	if err != nil {
		return TrackerTarget{}, err
	}
	result := TrackerTarget{Kind: "movie", TMDBID: ref.TMDBID, Root: "movies"}
	key := ref.MovieKey
	if key == "" {
		key = mediaKey("movie", ref.TMDBID)
	}
	if _, group := data.resolve(key); group != nil && group.match.Metadata != nil && group.match.Metadata.ID == ref.TMDBID {
		setTrackerMetadata(&result, *group.match.Metadata)
		return result, nil
	}
	if ref.MovieKey == "" && s.tables["movie_watchlist"] {
		var encoded string
		err := s.db.QueryRowContext(ctx, "SELECT release FROM movie_watchlist WHERE tmdb_id=?", ref.TMDBID).Scan(&encoded)
		if err == nil {
			var row movieWatchlistRow
			if err := json.Unmarshal([]byte(encoded), &row.MovieRelease); err != nil {
				return TrackerTarget{}, err
			}
			meta := row.Metadata
			setTrackerMetadata(&result, candidate{
				ID: meta.ID, Title: meta.Title, Year: meta.Year, Aliases: meta.Aliases, IMDBID: meta.IMDbID,
			})
			return result, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return TrackerTarget{}, err
		}
	}
	return TrackerTarget{}, absent("Add this movie to the watchlist or match it in the library first.")
}

func (s *Service) resolveTrackerShow(ctx context.Context, ref TrackerTargetRef) (TrackerTarget, error) {
	data, err := s.readCatalog(ctx, "show")
	if err != nil {
		return TrackerTarget{}, err
	}
	_, group := data.resolve(ref.ShowKey)
	if group == nil || group.match.Metadata == nil {
		return TrackerTarget{}, absent("This matched TV show is no longer available.")
	}
	meta := group.match.Metadata
	result := TrackerTarget{Kind: ref.Kind, TMDBID: meta.TMDBID, TVDBID: meta.ID, Root: "tvshows"}
	setTrackerMetadata(&result, *meta)
	if group.preferred != nil {
		result.Folder = *group.preferred
	} else if len(group.folders) == 1 {
		result.Folder = group.folders[0]
	}
	seasons := make(map[int]bool)
	for _, entry := range group.match.Episodes {
		seasons[entry.Season] = true
		if ref.Kind == "episode" && entry.ID == ref.EpisodeID {
			result.Season, result.Episode = &entry.Season, &entry.Number
		}
		if (ref.Kind == "episode" && entry.ID == ref.EpisodeID) ||
			(ref.Kind == "season" && ref.Season != nil && entry.Season == *ref.Season) ||
			(ref.Kind == "show" && entry.Season > 0) {
			if entry.AbsoluteNumber != nil && *entry.AbsoluteNumber > 0 {
				result.AbsoluteEpisodes = append(result.AbsoluteEpisodes, *entry.AbsoluteNumber)
			} else if entry.Season == 1 && entry.Number > 0 {
				result.AbsoluteEpisodes = append(result.AbsoluteEpisodes, entry.Number)
			}
		}
	}
	slices.Sort(result.AbsoluteEpisodes)
	result.AbsoluteEpisodes = slices.Compact(result.AbsoluteEpisodes)
	if ref.Kind == "season" {
		if ref.Season == nil || !seasons[*ref.Season] {
			return TrackerTarget{}, absent("This season is no longer available for the matched show.")
		}
		result.Season = ref.Season
	} else if ref.Kind == "episode" && result.Episode == nil {
		return TrackerTarget{}, absent("This episode is no longer available for the matched show.")
	} else if ref.Kind == "show" {
		for season := range seasons {
			if season > 0 {
				result.Seasons = append(result.Seasons, season)
			}
		}
		slices.Sort(result.Seasons)
	}
	return result, nil
}

func setTrackerMetadata(target *TrackerTarget, meta candidate) {
	target.Title, target.Aliases, target.IMDBID = meta.Title, slices.Clone(meta.Aliases), meta.IMDBID
	if meta.Year != nil {
		target.Year = int64(*meta.Year)
	}
}

func (s *Service) resolveTrackerInventory(ctx context.Context, ref TrackerTargetRef) (TrackerTarget, error) {
	if !slices.Contains(roots[:], ref.Root) || !validFolder(ref.Path) || (ref.Kind == "file" && ref.Path == "") {
		return TrackerTarget{}, bad("Select a valid library file or folder.")
	}
	folder := ref.Path
	if ref.Kind == "file" {
		folder = path.Dir(ref.Path)
		if folder == "." {
			folder = ""
		}
	}
	_, files, err := s.inventory(ctx, ref.Root, folder)
	if err != nil {
		return TrackerTarget{}, err
	}
	if len(files) == 0 || (ref.Kind == "file" && !slices.ContainsFunc(files, func(f File) bool { return f.Path == ref.Path })) {
		return TrackerTarget{}, absent("This file or folder is no longer in the inventory.")
	}
	title := ref.Root
	if ref.Path != "" {
		title = path.Base(ref.Path)
	}
	if ref.Kind == "file" {
		title = strings.TrimSuffix(title, ".!qb")
		title = strings.TrimSuffix(title, path.Ext(title))
	}
	return TrackerTarget{Kind: ref.Kind, Title: title, Root: ref.Root, Folder: folder, NormalizeLocation: ref.NormalizeLocation}, nil
}

// ResolveTorrentTrackerMatch reads tracker IDs previously recorded for a torrent.
// A missing match still allows a text search using the live torrent name.
func (s *Service) ResolveTorrentTrackerMatch(ctx context.Context, hash string) (TrackerTarget, error) {
	if !s.tables["media_torrent_matches"] {
		return TrackerTarget{}, nil
	}
	var encoded string
	err := s.db.QueryRowContext(ctx, "SELECT match_json FROM media_torrent_matches WHERE torrent_hash=?", strings.ToLower(hash)).Scan(&encoded)
	if errors.Is(err, sql.ErrNoRows) {
		return TrackerTarget{}, nil
	}
	if err != nil {
		return TrackerTarget{}, err
	}
	var result struct {
		Kind    string `json:"kind"`
		TMDBID  int64  `json:"tmdbId"`
		TVDBID  int64  `json:"tvdbId"`
		Season  *int   `json:"season"`
		Episode *int   `json:"episode"`
	}
	if err := json.Unmarshal([]byte(encoded), &result); err != nil {
		return TrackerTarget{}, err
	}
	return TrackerTarget{Kind: result.Kind, TMDBID: result.TMDBID, TVDBID: result.TVDBID, Season: result.Season, Episode: result.Episode}, nil
}
