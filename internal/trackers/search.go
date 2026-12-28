package trackers

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type searchTraceKey struct{}

func traceID(ctx context.Context) string {
	trace, _ := ctx.Value(searchTraceKey{}).(string)
	return trace
}

func (criteria Criteria) hasID() bool {
	return criteria.TMDBID > 0 || criteria.TVDBID > 0 || criteria.IMDBID != ""
}

func (criteria Criteria) hasFilters() bool {
	return criteria.hasID() || criteria.Season != nil || criteria.Episode != nil
}

func (criteria Criteria) validate() bool {
	if criteria.TMDBID < 0 || criteria.TMDBID > 9_007_199_254_740_991 ||
		criteria.TVDBID < 0 || criteria.TVDBID > 9_007_199_254_740_991 ||
		criteria.IMDBID != "" && NormalizeIMDBID(criteria.IMDBID) == "" {
		return false
	}
	switch criteria.MediaType {
	case "", "tv":
	case "movie":
		if criteria.TVDBID > 0 || criteria.Season != nil || criteria.Episode != nil {
			return false
		}
	default:
		return false
	}
	for _, value := range []*int{criteria.Season, criteria.Episode} {
		if value != nil && (*value < 0 || *value > 9_999) {
			return false
		}
	}
	return true
}

// hasSearch requires text or a provider ID for an explicit lookup. A category or coordinate alone is too broad.
func (criteria Criteria) hasSearch(name string) bool {
	return strings.TrimSpace(name) != "" || criteria.hasID()
}

func (criteria Criteria) mediaKind() string {
	if criteria.TVDBID > 0 || criteria.Season != nil || criteria.Episode != nil {
		return "tv"
	}
	return criteria.MediaType
}

func (service *Service) SearchOptions(request Request) SearchOptions {
	target := request.Target
	criteria := Criteria{MediaType: targetMediaKind(target), TMDBID: target.TMDBID, TVDBID: target.TVDBID,
		IMDBID: NormalizeIMDBID(target.IMDBID), Season: target.Season, Episode: target.Episode}
	query := strings.TrimSpace(target.Title)
	if target.Kind == "cross-seed" {
		if traits := crossSeedTraits(query); traits.title != "" {
			parts := append([]string{traits.title, traits.year}, traits.tags...)
			query = strings.Join(append(parts, traits.group), " ")
		}
	}
	characters := []rune(query)
	result := SearchOptions{Query: string(characters[:min(200, len(characters))]), Criteria: criteria,
		Trackers: []string{}, TrackerCriteria: []TrackerCriteria{}}
	for _, tracker := range service.searchTrackers(request) {
		result.Trackers = append(result.Trackers, tracker.name)
		report := TrackerCriteria{Tracker: tracker.name, Criteria: criteria}
		switch {
		case tracker.site != nil:
		case tracker.name == c411Name:
			report = c411ExplicitCriteria(criteria)
		default:
			report, _ = animeZExplicitCriteria(criteria)
		}
		result.TrackerCriteria = append(result.TrackerCriteria, report)
	}
	return result
}

type searchTracker struct {
	name string
	site *site
}

func (service *Service) searchTrackers(request Request) []searchTracker {
	crossSeed := request.Target.Kind == "cross-seed"
	available := make([]searchTracker, 0, len(service.sites)+2)
	for _, site := range service.sites {
		if !crossSeed || !usesTracker(site, request.ExistingTrackerHosts) {
			available = append(available, searchTracker{site.name, site})
		}
	}
	if service.c411 != nil && (!crossSeed || !usesC411(request.ExistingTrackerHosts)) {
		available = append(available, searchTracker{name: c411Name})
	}
	if service.animez != nil && (!crossSeed || !usesAnimeZ(request.ExistingTrackerHosts)) {
		available = append(available, searchTracker{name: animeZName})
	}
	return available
}

type trackerResponse struct {
	page     Page
	criteria TrackerCriteria
	err      error
}

// SearchUpdate describes the search opening or a completed tracker response.
// An empty Tracker marks the opening update, which includes the selected trackers.
type SearchUpdate struct {
	Tracker          string
	SelectedTrackers []string
	Result           Result
}

func (service *Service) Search(ctx context.Context, request Request) (Result, error) {
	return service.SearchWithUpdates(ctx, request, nil)
}

// SearchWithUpdates delivers updates serially as each selected tracker responds.
// Returning an error from notify cancels the outstanding tracker requests.
func (service *Service) SearchWithUpdates(ctx context.Context, request Request, notify func(SearchUpdate) error) (Result, error) {
	if utf8.RuneCountInString(request.Query) > 200 {
		return Result{}, errors.New("Enter a search query of up to 200 characters.")
	}
	target := request.Target
	criteria := Criteria{TMDBID: target.TMDBID, TVDBID: target.TVDBID,
		IMDBID: NormalizeIMDBID(target.IMDBID), Season: target.Season, Episode: target.Episode}
	if request.Advanced != nil {
		criteria = *request.Advanced
	}
	if !criteria.validate() {
		return Result{}, errors.New("Enter valid tracker search criteria.")
	}
	if request.Advanced != nil && !criteria.hasSearch(request.Query) {
		return Result{}, errors.New("Enter a search query or a metadata ID.")
	}
	criteria.IMDBID = NormalizeIMDBID(criteria.IMDBID)
	ctx, cancel := context.WithCancel(context.WithValue(ctx, searchTraceKey{}, rand.Text()))
	defer cancel()
	result := Result{
		TraceID: traceID(ctx), Criteria: criteria, Releases: make([]Candidate, 0), Errors: make([]TrackerError, 0),
		TrackerCriteria: make([]TrackerCriteria, 0), AvailableTrackers: make([]string, 0),
	}
	available := service.searchTrackers(request)
	selected := make([]searchTracker, 0, len(available))
	for _, tracker := range available {
		result.AvailableTrackers = append(result.AvailableTrackers, tracker.name)
		if request.Trackers == nil || slices.Contains(request.Trackers, tracker.name) {
			selected = append(selected, tracker)
		}
	}
	if notify != nil {
		names := make([]string, 0, len(selected))
		for _, tracker := range selected {
			names = append(names, tracker.name)
		}
		if err := notify(SearchUpdate{SelectedTrackers: names, Result: result}); err != nil {
			return Result{}, err
		}
	}

	service.logger.InfoContext(ctx, "Tracker search started", "search", result.TraceID,
		"kind", target.Kind, "trackers", len(selected), "criteria", criteria)
	started := time.Now()
	type completedSearch struct {
		index int
		trackerResponse
	}
	responses := make([]trackerResponse, len(selected))
	completed := make(chan completedSearch, len(selected))
	var group sync.WaitGroup
	defer func() {
		cancel()
		group.Wait()
	}()
	for index, tracker := range selected {
		group.Go(func() {
			completed <- completedSearch{index, service.queryTracker(ctx, request, criteria, tracker)}
		})
	}
	for range selected {
		select {
		case <-ctx.Done():
			return Result{}, ctx.Err()
		case response := <-completed:
			responses[response.index] = response.trackerResponse
			if notify == nil {
				continue
			}
			name := selected[response.index].name
			batch := Result{Releases: []Candidate{}, Errors: []TrackerError{}}
			batch.appendTrackerResponse(name, response.trackerResponse)
			if err := notify(SearchUpdate{Tracker: name, Result: batch}); err != nil {
				return Result{}, err
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	for index, response := range responses {
		result.appendTrackerResponse(selected[index].name, response)
	}
	result.Releases = OrderReleases(result.Releases)
	service.logger.InfoContext(ctx, "Tracker search finished", "search", result.TraceID, "results", len(result.Releases),
		"failures", len(result.Errors), "duration", time.Since(started))
	return result, nil
}

func (service *Service) queryTracker(ctx context.Context, request Request, criteria Criteria, tracker searchTracker) trackerResponse {
	switch {
	case tracker.site != nil:
		page, used, err := service.searchSite(ctx, tracker.site, request, criteria)
		return trackerResponse{page, TrackerCriteria{Tracker: tracker.name, Criteria: used}, err}
	case tracker.name == c411Name:
		page, used, err := service.searchC411(ctx, request, criteria)
		return trackerResponse{page, used, err}
	default:
		page, used, err := service.searchAnimeZ(ctx, request, criteria)
		return trackerResponse{page, used, err}
	}
}

func (result *Result) appendTrackerResponse(name string, response trackerResponse) {
	result.TrackerCriteria = append(result.TrackerCriteria, response.criteria)
	if response.err != nil {
		result.Errors = append(result.Errors, TrackerError{Tracker: name, Message: response.err.Error()})
		return
	}
	if response.page.Error != "" {
		result.Errors = append(result.Errors, TrackerError{Tracker: name, Message: response.page.Error})
	}
	result.Releases = append(result.Releases, response.page.Releases...)
	if response.page.Next != nil {
		result.Pages = append(result.Pages, Continuation{Tracker: name, Next: response.page.Next})
	}
}

func (service *Service) searchSite(ctx context.Context, site *site, request Request, criteria Criteria) (Page, Criteria, error) {
	projection := releaseProjection(request)
	if request.Advanced != nil {
		kind := criteria.mediaKind()
		matches := func(attributes map[string]json.RawMessage) bool { return matchesAdvanced(attributes, criteria, kind) }
		page, err := service.searchPage(ctx, site, unit3DQuery{criteria: criteria, name: strings.TrimSpace(request.Query)}, matches, projection)
		return page, criteria, err
	}
	target := request.Target
	override := normalizeQuery(extension.ReplaceAllString(request.Query, ""))
	return service.searchAutomatic(ctx, site, target, override, mediaQuery(target), request, projection)
}

func (service *Service) searchAutomatic(ctx context.Context, site *site, target Target, override, baseName string, request Request, project func(Candidate) (Candidate, bool)) (Page, Criteria, error) {
	criteria := Criteria{Season: target.Season, Episode: target.Episode}
	var ref *reference
	key := keyFor(site, target)
	switch key.kind {
	case "show":
		criteria.TVDBID = target.TVDBID
		ref = service.matches.resolve(ctx, site, target)
	case "movie":
		criteria.TMDBID = target.TMDBID
		ref = service.matches.cachedReference(ctx, key).value
	}
	query := unit3DQuery{criteria: criteria, name: override}
	if ref != nil {
		query.criteria.TMDBID = ref.tmdbID
		query.criteria.TVDBID = 0
		query.categoryID = ref.categoryID
	}
	if !query.criteria.hasID() && query.name == "" {
		query.name = baseName
	}
	trackedTraits := releaseTraits{}
	if target.Kind == "cross-seed" {
		if traits := crossSeedTraits(target.Title); override == "" && traits.title != "" {
			trackedTraits = traits
			query.name = strings.Join([]string{traits.title, traits.year, strings.Join(traits.tags, " "), traits.group}, " ")
		} else if query.name == "" {
			query.name = baseName
		}
	}
	if query.name == "" && !query.criteria.hasFilters() {
		return Page{}, query.criteria, nil
	}

	match := func(attributes map[string]json.RawMessage) bool {
		return matchesTarget(attributes, target, ref, false) && trackedTraits.matches(readString(attributes["name"]))
	}
	fallback := override
	if fallback == "" {
		fallback = baseName
	}
	usingID := func(ctx context.Context) (Page, error) {
		result, err := service.searchCoordinates(ctx, site, query, fallback, key.kind == "show", match, project)
		if target.Kind == "cross-seed" && err == nil && len(result.Releases) == 0 && result.Next == nil && trackedTraits.title != "" {
			broader := query
			broader.name = strings.Join([]string{trackedTraits.title, trackedTraits.year, trackedTraits.group}, " ")
			return service.searchCoordinates(ctx, site, broader, broader.name, key.kind == "show", match, project)
		}
		return result, err
	}

	if key.kind == "show" && baseName != "" && (target.Kind == "show" || target.Kind == "season" || target.Kind == "episode") {
		name := nameWithRefinement(baseName, override)
		textMatch := func(attributes map[string]json.RawMessage) bool { return matchesTarget(attributes, target, nil, true) }
		var id, text pageResult
		var group sync.WaitGroup
		group.Go(func() { id.page, id.err = usingID(ctx) })
		group.Go(func() {
			text.page, text.err = service.searchPage(ctx, site, unit3DQuery{name: name}, textMatch, project)
		})
		group.Wait()
		result, err := combinePages([]pageResult{id, text})
		return result, query.criteria, err
	}
	result, err := usingID(ctx)
	return result, query.criteria, err
}

func nameWithRefinement(title, extra string) string {
	if extra == "" {
		return title
	}
	words := strings.Fields(title + " " + extra)
	seen := make(map[string]bool)
	selected := words[:0]
	for _, word := range words {
		if !seen[word] {
			selected = append(selected, word)
			seen[word] = true
		}
	}
	return strings.Join(selected, " ")
}

func (service *Service) searchCoordinates(ctx context.Context, site *site, query unit3DQuery, fallback string, television bool,
	match func(map[string]json.RawMessage) bool, project func(Candidate) (Candidate, bool)) (Page, error) {
	result, err := service.searchPage(ctx, site, query, match, project)
	if !television || (query.criteria.Season == nil && query.criteria.Episode == nil) || fallback == "" ||
		(err == nil && (len(result.Releases) > 0 || result.Next != nil)) {
		return result, err
	}
	if err != nil {
		var httpErr *requestError
		if !errors.As(err, &httpErr) || (httpErr.status != http.StatusBadRequest && httpErr.status != http.StatusNotFound && httpErr.status != http.StatusUnprocessableEntity) {
			return Page{}, err
		}
	}
	query.criteria.Season, query.criteria.Episode = nil, nil
	query.name = fallback
	return service.searchPage(ctx, site, query, match, project)
}

func (service *Service) searchPage(ctx context.Context, site *site, query unit3DQuery,
	match func(map[string]json.RawMessage) bool, project func(Candidate) (Candidate, bool)) (Page, error) {
	first := pagePosition{page: 1, count: 1}
	if query.perPage != 0 || !query.criteria.hasID() {
		return service.page(ctx, site, query, first, match, project)
	}
	query.perPage = providerSearchPageSize
	result, err := service.page(ctx, site, query, first, match, project)
	// Retrying the first page at a smaller size keeps its continuations consistent.
	for _, size := range []int{providerFallbackPageSize, defaultSearchPageSize} {
		if !errors.Is(err, errResponseSizeLimit) {
			break
		}
		query.perPage = size
		service.logger.WarnContext(ctx, "Retrying oversized tracker response with a smaller page",
			"search", traceID(ctx), "tracker", site.name, "perPage", size)
		result, err = service.page(ctx, site, query, first, match, project)
	}
	return result, err
}

func (service *Service) page(ctx context.Context, site *site, query unit3DQuery, position pagePosition,
	match func(map[string]json.RawMessage) bool, project func(Candidate) (Candidate, bool)) (Page, error) {
	received, err := service.filter(ctx, site, query, position)
	if err != nil {
		return Page{}, err
	}
	result := Page{Releases: make([]Candidate, 0, len(received.items)), Incomplete: received.incomplete}
	for _, entry := range received.items {
		if !match(entry.Attributes) {
			continue
		}
		release, ok := candidate(site, entry)
		if !ok {
			continue
		}
		if release, ok := project(release); ok {
			result.Releases = append(result.Releases, release)
		}
	}
	result.Releases = OrderReleases(result.Releases)
	if next := received.next; next != nil {
		trace := traceID(ctx)
		result.Next = func(ctx context.Context) (Page, error) {
			return service.page(context.WithValue(ctx, searchTraceKey{}, trace), site, query, *next, match, project)
		}
	}
	return result, nil
}

type pageResult struct {
	page Page
	err  error
}

func combinePages(results []pageResult) (Page, error) {
	combined := Page{Releases: make([]Candidate, 0)}
	var next []func(context.Context) (Page, error)
	var failure error
	successes := 0
	for _, result := range results {
		if result.err != nil {
			if failure == nil {
				failure = result.err
			}
			continue
		}
		successes++
		combined.Releases = append(combined.Releases, result.page.Releases...)
		combined.Incomplete = combined.Incomplete || result.page.Incomplete
		if combined.Error == "" {
			combined.Error = result.page.Error
		}
		if result.page.Next != nil {
			next = append(next, result.page.Next)
		}
	}
	if failure != nil {
		if successes == 0 {
			return Page{}, failure
		}
		combined.Error = failure.Error()
	}
	combined.Releases = OrderReleases(combined.Releases)
	if len(next) > 0 {
		combined.Next = func(ctx context.Context) (Page, error) {
			results := make([]pageResult, len(next))
			var group sync.WaitGroup
			for index, load := range next {
				group.Go(func() { results[index].page, results[index].err = load(ctx) })
			}
			group.Wait()
			return combinePages(results)
		}
	}
	return combined, nil
}

func usesTracker(site *site, hosts []string) bool {
	return includesTrackerHost(hosts, trackerHostname(site.base.Hostname()))
}

func trackerHostname(host string) string {
	return strings.TrimPrefix(strings.TrimSuffix(strings.ToLower(host), "."), "www.")
}

func includesTrackerHost(hosts []string, configured string) bool {
	for _, value := range hosts {
		if !strings.Contains(value, "://") {
			value = "https://" + value
		}
		address, err := url.Parse(value)
		if err != nil {
			continue
		}
		host := trackerHostname(address.Hostname())
		if host == configured || strings.HasSuffix(host, "."+configured) {
			return true
		}
	}
	return false
}

func releaseProjection(request Request) func(Candidate) (Candidate, bool) {
	excluded := make(map[string]bool)
	for _, hash := range request.ExcludedHashes {
		if value := canonicalHash(hash); value != "" {
			excluded[value] = true
		}
	}
	return func(candidate Candidate) (Candidate, bool) {
		if excluded[candidate.InfoHash] {
			return Candidate{}, false
		}
		if request.SourceSize != nil && *request.SourceSize >= 0 && candidate.Size != nil {
			difference := *candidate.Size - *request.SourceSize
			candidate.SizeDifference = &difference
		}
		return candidate, true
	}
}

func CandidateKey(candidate Candidate) string {
	if candidate.InfoHash != "" {
		return candidate.Tracker + "\x00" + candidate.InfoHash
	}
	return candidate.Tracker + "\x00" + candidate.DownloadURL
}

func OrderReleases(releases []Candidate) []Candidate {
	slices.SortStableFunc(releases, func(left, right Candidate) int {
		for _, difference := range []int64{
			distance(left.SizeDifference) - distance(right.SizeDifference),
			counter(right.Completed) - counter(left.Completed), counter(right.Seeders) - counter(left.Seeders),
		} {
			if difference < 0 {
				return -1
			}
			if difference > 0 {
				return 1
			}
		}
		return strings.Compare(strings.ToLower(left.Name), strings.ToLower(right.Name))
	})
	unique := releases[:0]
	seen := make(map[string]bool)
	for _, release := range releases {
		key := CandidateKey(release)
		if !seen[key] {
			unique = append(unique, release)
			seen[key] = true
		}
	}
	return unique
}

func counter(value *int64) int64 {
	if value == nil {
		return -1
	}
	return *value
}

func distance(value *int64) int64 {
	if value == nil {
		return 1<<63 - 1
	}
	return max(*value, -*value)
}

var (
	movieRelease = regexp.MustCompile(`^(.+?)[\s._(-]+((?:19|20)[0-9]{2})[\s._)-]+(.+)-([\p{L}\p{N}_]+)$`)
	resolution   = regexp.MustCompile(`^(?:480|576|720|1080|1440|2160|4320)[pi]$`)
)

type releaseTraits struct {
	title, year, group string
	tags               []string
}

func crossSeedTraits(name string) releaseTraits {
	parts := movieRelease.FindStringSubmatch(extension.ReplaceAllString(name, ""))
	if len(parts) != 5 {
		return releaseTraits{}
	}
	var tags []string
	for _, word := range strings.Fields(normalizeQuery(parts[3])) {
		switch {
		case strings.HasPrefix(word, "hdr"):
			word = "hdr"
		case word == "dovi":
			word = "dv"
		}
		if (word == "remux" || word == "dv" || word == "hdr" || resolution.MatchString(word)) && !slices.Contains(tags, word) {
			tags = append(tags, word)
		}
	}
	return releaseTraits{title: normalizeQuery(parts[1]), year: parts[2], group: normalizeQuery(parts[4]), tags: tags}
}

func (source releaseTraits) matches(name string) bool {
	if source.title == "" {
		return true
	}
	candidate := crossSeedTraits(name)
	if source.title != candidate.title || source.year != candidate.year || source.group != candidate.group {
		return false
	}
	for _, tag := range source.tags {
		if !slices.Contains(candidate.tags, tag) {
			return false
		}
	}
	return true
}
