package trackers

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/animez"
)

const animeZName = "AnimeZ"

func usesAnimeZ(hosts []string) bool {
	return includesTrackerHost(hosts, "animez.to") || includesTrackerHost(hosts, "animetorrents.me") || includesTrackerHost(hosts, "animetorrents.com")
}

func animeZExplicitCriteria(criteria Criteria) (TrackerCriteria, []string) {
	report := TrackerCriteria{Tracker: animeZName, Criteria: criteria}
	var unsupported []string
	for _, field := range []struct {
		present   bool
		key, name string
	}{
		{criteria.TMDBID != 0, "tmdbId", "TMDB ID"}, {criteria.TVDBID != 0, "tvdbId", "TVDB ID"},
		{criteria.IMDBID != "", "imdbId", "IMDb ID"}, {criteria.Season != nil, "season", "season"},
		{criteria.Episode != nil, "episode", "episode"},
	} {
		if field.present {
			report.Unsupported = append(report.Unsupported, field.key)
			unsupported = append(unsupported, field.name)
		}
	}
	if len(unsupported) > 0 {
		report.Criteria = Criteria{}
	}
	return report, unsupported
}

func (service *Service) searchAnimeZ(ctx context.Context, request Request, criteria Criteria) (Page, TrackerCriteria, error) {
	if request.Advanced != nil {
		report, unsupported := animeZExplicitCriteria(criteria)
		if len(unsupported) > 0 {
			return Page{Error: fmt.Sprintf("This tracker does not support the selected search criteria (%s).", strings.Join(unsupported, ", "))}, report, nil
		}
		name := strings.TrimSpace(request.Query)
		page, err := service.animeZPage(ctx, name, criteria.MediaType, 1, animeZFilter(name, Target{}, ""), releaseProjection(request))
		return page, report, err
	}
	report := TrackerCriteria{Tracker: animeZName}
	target := request.Target
	query := normalizeQuery(animeExtension.ReplaceAllString(request.Query, ""))
	kind := targetMediaKind(target)
	name := query
	if name == "" {
		name = normalizeQuery(animeExtension.ReplaceAllString(target.Title, ""))
	}
	strictMedia := target.Kind == "movie" || target.Kind == "show" || target.Kind == "season" || target.Kind == "episode"
	filterTarget := target
	if !strictMedia {
		filterTarget.Title = ""
	}
	project := releaseProjection(request)
	var traits releaseTraits
	if target.Kind == "cross-seed" && query == "" {
		traits = crossSeedTraits(target.Title)
		if traits.title != "" {
			name = strings.Join([]string{traits.title, traits.year, strings.Join(traits.tags, " "), traits.group}, " ")
		}
	}
	load := func(name string) (Page, error) {
		filter := animeZFilter(name, filterTarget, query)
		return service.animeZPage(ctx, name, kind, 1, func(item animez.Item) bool {
			return filter(item) && traits.matches(item.Name)
		}, project)
	}
	page, err := load(name)
	if err == nil && len(page.Releases) == 0 && page.Next == nil && traits.title != "" {
		broader := strings.Join([]string{traits.title, traits.year, traits.group}, " ")
		if broader != name {
			page, err = load(broader)
		}
	}
	return page, report, err
}

func (service *Service) animeZPage(ctx context.Context, name, kind string, pageNumber int,
	match func(animez.Item) bool, project func(Candidate) (Candidate, bool)) (Page, error) {
	if name == "" {
		return Page{}, nil
	}
	started, trace := time.Now(), traceID(ctx)
	service.logger.InfoContext(ctx, "Tracker request", "search", trace, "tracker", animeZName, "kind", kind, "page", pageNumber)
	results, err := service.animez.Search(ctx, name, kind, pageNumber)
	if err != nil {
		service.logger.WarnContext(ctx, "Tracker request failed", "search", trace, "tracker", animeZName, "reason", err.Error())
		return Page{}, err
	}
	page := Page{Releases: make([]Candidate, 0, len(results.Items))}
	for _, item := range results.Items {
		if !match(item) {
			continue
		}
		details := service.animez.DetailsURL(item.ID)
		candidate := Candidate{
			Tracker: animeZName, Name: item.Name, Size: item.Size, Seeders: item.Seeders, Completed: item.Completed,
			InfoHash: canonicalHash(item.InfoHash), DetailsURL: &details, DownloadURL: service.animez.DownloadURL(item.ID),
		}
		if release, ok := project(candidate); ok {
			page.Releases = append(page.Releases, release)
		}
	}
	page.Releases = OrderReleases(page.Releases)
	if next := results.NextPage; next != 0 {
		if next <= maxPages {
			page.Next = func(ctx context.Context) (Page, error) {
				return service.animeZPage(context.WithValue(ctx, searchTraceKey{}, trace), name, kind, next, match, project)
			}
		} else {
			page.Incomplete = true
		}
	}
	service.logger.InfoContext(ctx, "Tracker response", "search", trace, "tracker", animeZName,
		"received", len(results.Items), "results", len(page.Releases), "hasMore", page.Next != nil, "duration", time.Since(started))
	return page, nil
}
