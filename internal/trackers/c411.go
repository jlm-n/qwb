package trackers

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/c411"
)

const c411Name = "C411"

func (service *Service) ReleaseMediaInfo(ctx context.Context, release Candidate) (ReleaseMediaInfo, error) {
	if service.c411 == nil || release.Tracker != c411Name || !release.MediaInfoAvailable {
		return ReleaseMediaInfo{}, nil
	}
	report, err := service.c411.MediaInfo(ctx, release.InfoHash)
	if err != nil || report == "" {
		return ReleaseMediaInfo{}, err
	}
	streams := readMediaInfo(report)
	if streams.audio == nil || streams.subtitles == nil {
		streams.useMissing(readBDInfo(report))
	}
	return ReleaseMediaInfo{
		Available:       streams.audio != nil || streams.subtitles != nil,
		AudioTrackCount: streams.audio, SubtitleLanguages: streams.subtitles,
	}, nil
}

func usesC411(hosts []string) bool {
	return includesTrackerHost(hosts, "c411.org") || includesTrackerHost(hosts, "c411.tw")
}

func targetMediaKind(target Target) string {
	switch {
	case target.TVDBID > 0 || target.Kind == "show" || target.Kind == "season" || target.Kind == "episode":
		return "tv"
	case target.TMDBID > 0 || target.Kind == "movie":
		return "movie"
	default:
		return ""
	}
}

func c411AutomaticCriteria(target Target) Criteria {
	criteria := Criteria{Season: target.Season, Episode: target.Episode}
	if targetMediaKind(target) == "movie" {
		criteria.TMDBID = target.TMDBID
	}
	return criteria
}

func (service *Service) searchC411(ctx context.Context, request Request, criteria Criteria) (Page, TrackerCriteria, error) {
	target := request.Target
	kind := targetMediaKind(target)
	name := normalizeQuery(extension.ReplaceAllString(request.Query, ""))
	base := mediaQuery(target)
	project := releaseProjection(request)
	if request.Advanced != nil {
		report := TrackerCriteria{Tracker: c411Name, Criteria: criteria}
		if criteria.TVDBID > 0 {
			report.Criteria = Criteria{}
			report.Unsupported = []string{"tvdbId"}
			return Page{Error: "This tracker does not support the selected search criteria (TVDB ID)."}, report, nil
		}
		if name == "" && !criteria.hasID() {
			name = base
		}
		if criteria.Season != nil || criteria.Episode != nil {
			kind = "tv"
		}
		return service.searchAdvancedC411(ctx, report, name, kind, project)
	}
	criteria = c411AutomaticCriteria(target)
	report := TrackerCriteria{Tracker: c411Name, Criteria: criteria}
	if name == "" && (!criteria.hasID() || target.Kind == "cross-seed") {
		name = base
		if target.Kind == "episode" {
			name = normalizeQuery(target.Title)
		}
	}
	if name == "" && !criteria.hasFilters() {
		return Page{}, report, nil
	}
	query := c411Query(name, kind, criteria)
	var traits releaseTraits
	if target.Kind == "cross-seed" && strings.TrimSpace(request.Query) == "" {
		traits = crossSeedTraits(target.Title)
		if traits.title != "" {
			query.Title = strings.Join([]string{traits.title, traits.year, strings.Join(traits.tags, " "), traits.group}, " ")
		}
	}
	match := func(row c411.Item) bool {
		return matchesTarget(c411Attributes(row), target, nil, false) && traits.matches(row.Title)
	}
	page, err := service.c411Page(ctx, query, 0, 1, match, project)
	if target.Kind == "cross-seed" && err == nil && len(page.Releases) == 0 && page.Next == nil && traits.title != "" {
		broader := strings.Join([]string{traits.title, traits.year, traits.group}, " ")
		if broader != query.Title {
			query.Title = broader
			page, err = service.c411Page(ctx, query, 0, 1, match, project)
		}
	}
	return page, report, err
}

func (service *Service) searchAdvancedC411(ctx context.Context, report TrackerCriteria, name, kind string, project func(Candidate) (Candidate, bool)) (Page, TrackerCriteria, error) {
	criteria := report.Criteria
	if name == "" && !criteria.hasFilters() {
		return Page{}, report, nil
	}
	load := func(kind string) (Page, error) {
		match := func(row c411.Item) bool { return matchesAdvanced(c411Attributes(row), criteria, kind) }
		return service.c411Page(ctx, c411Query(name, kind, criteria), 0, 1, match, project)
	}
	if kind == "" && criteria.hasID() {
		movies, movieErr := load("movie")
		shows, showErr := load("tv")
		combined, err := combinePages([]pageResult{{movies, movieErr}, {shows, showErr}})
		return combined, report, err
	}
	page, err := load(kind)
	return page, report, err
}

func c411Query(name, kind string, criteria Criteria) c411.Query {
	if criteria.Season != nil && criteria.Episode == nil {
		name = nameWithRefinement(name, fmt.Sprintf("s%02d", *criteria.Season))
	}
	return c411.Query{Title: name, Kind: kind, TMDBID: criteria.TMDBID, IMDbID: criteria.IMDBID, Season: criteria.Season, Episode: criteria.Episode}
}

func c411Attributes(row c411.Item) map[string]json.RawMessage {
	title, _ := json.Marshal(row.Title)
	attributes := map[string]json.RawMessage{"name": title}
	if row.TMDBID > 0 {
		attributes["tmdb_id"] = json.RawMessage(strconv.FormatInt(row.TMDBID, 10))
	}
	if row.IMDbID != "" {
		attributes["imdb_id"], _ = json.Marshal(row.IMDbID)
	}
	switch {
	case row.Category >= 2000 && row.Category < 3000:
		attributes["category"] = json.RawMessage(`"Movie"`)
	case row.Category >= 5000 && row.Category < 6000:
		attributes["category"] = json.RawMessage(`"TV"`)
	}
	return attributes
}

func (service *Service) c411Page(ctx context.Context, query c411.Query, offset, count int,
	match func(c411.Item) bool, project func(Candidate) (Candidate, bool)) (Page, error) {
	started := time.Now()
	trace := traceID(ctx)
	service.logger.InfoContext(ctx, "Tracker request", "search", trace, "tracker", c411Name, "kind", query.Kind,
		"offset", offset, "tmdbId", query.TMDBID, "imdbId", query.IMDbID, "season", query.Season, "episode", query.Episode)
	received, err := service.c411.Search(ctx, query, offset)
	if err != nil {
		service.logger.WarnContext(ctx, "Tracker request failed", "search", trace, "tracker", c411Name, "reason", err.Error())
		return Page{}, err
	}
	result := Page{Releases: make([]Candidate, 0, len(received.Items))}
	for _, row := range received.Items {
		if row.Title == "" || row.DownloadURL == "" || !match(row) {
			continue
		}
		entry := Candidate{
			Tracker: c411Name, Name: row.Title, Size: row.Size, Seeders: row.Seeders, Completed: row.Completed,
			DetailsURL: row.DetailsURL, DownloadURL: row.DownloadURL, InfoHash: row.InfoHash,
			MediaInfoAvailable: len(row.InfoHash) == 40,
		}
		if release, ok := project(entry); ok {
			result.Releases = append(result.Releases, release)
		}
	}
	result.Releases = OrderReleases(result.Releases)
	if next := received.NextOffset; next != nil {
		if count < maxPages {
			result.Next = func(ctx context.Context) (Page, error) {
				return service.c411Page(context.WithValue(ctx, searchTraceKey{}, trace), query, *next, count+1, match, project)
			}
		} else {
			result.Incomplete = true
		}
	}
	service.logger.InfoContext(ctx, "Tracker response", "search", trace, "tracker", c411Name,
		"received", len(received.Items), "results", len(result.Releases), "hasMore", result.Next != nil, "duration", time.Since(started))
	return result, nil
}
