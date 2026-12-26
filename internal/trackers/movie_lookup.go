package trackers

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/c411"
	"golang.org/x/text/unicode/norm"
)

const (
	movieEvidencePages   = 2
	movieEvidenceTimeout = 30 * time.Second
	movieEvidenceLimit   = 32
)

var (
	movieGroupSuffix = regexp.MustCompile(`-\s*[[(]?\s*([\p{L}\p{N}_]+)\s*[\])]*\s*$`)
	movieTitleYear   = regexp.MustCompile(`^(.+) ((?:19|20)[0-9]{2})(?: |$)`)
	movieTitleAlias  = regexp.MustCompile(` (?:aka|a k a) `)
	movieRevision    = regexp.MustCompile(`^(?:proper|repack|rerip)[0-9]*$`)
)

// MovieSource describes a torrent whose complete payload was associated with one movie.
type MovieSource struct {
	Hash      string
	Name      string
	Tracker   string
	Size      int64
	FileCount int
}

type movieIdentity struct {
	titles                            []string
	year, resolution, group, revision string
}

type movieFingerprint struct {
	name     string
	size     int64
	files    int64
	release  int64
	hasHash  bool
	identity *movieIdentity
}

type movieEvidence struct {
	hash        string
	tmdb        int64
	movie       bool
	conflict    bool
	fingerprint *movieFingerprint
}

type movieLookup struct {
	done chan struct{}
	id   int64
	err  error
}

type movieLookups struct {
	mu     sync.Mutex
	active map[MovieSource]*movieLookup
}

func (service *Service) HasMovieLookup() bool {
	return service != nil && (len(service.sites) > 0 || service.c411 != nil)
}

func (service *Service) LookupMovieTMDBID(ctx context.Context, source MovieSource) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	source.Hash = canonicalHash(strings.TrimSpace(source.Hash))
	source.Name = strings.TrimSpace(source.Name)
	hosts := []string{source.Tracker}
	var unit3d *site
	for _, candidate := range service.sites {
		if usesTracker(candidate, hosts) {
			if unit3d != nil {
				return 0, nil
			}
			unit3d = candidate
		}
	}
	c411Tracker := service.c411 != nil && usesC411(hosts)
	if source.Hash == "" || source.Name == "" || (unit3d == nil && !c411Tracker) || (unit3d != nil && c411Tracker) {
		return 0, nil
	}
	if unit3d != nil {
		source.Tracker = unit3d.name
	} else {
		source.Tracker = c411Name
	}
	state := &service.movieLookups
	state.mu.Lock()
	call := state.active[source]
	if call == nil {
		if len(state.active) >= movieEvidenceLimit {
			state.mu.Unlock()
			return 0, errors.New("Tracker movie matching is busy. Try again shortly.")
		}
		call = &movieLookup{done: make(chan struct{})}
		if state.active == nil {
			state.active = make(map[MovieSource]*movieLookup)
		}
		state.active[source] = call
		go func() {
			operation, cancel := context.WithTimeout(context.WithoutCancel(ctx), movieEvidenceTimeout)
			defer cancel()
			operation = context.WithValue(operation, searchTraceKey{}, rand.Text())
			call.id, call.err = service.checkMovieTracker(operation, unit3d, source)
			state.mu.Lock()
			delete(state.active, source)
			close(call.done)
			state.mu.Unlock()
		}()
	}
	state.mu.Unlock()
	select {
	case <-call.done:
		return call.id, call.err
	case <-ctx.Done():
		return 0, ctx.Err()
	}
}

func (service *Service) checkMovieTracker(ctx context.Context, site *site, source MovieSource) (int64, error) {
	identity := movieReleaseIdentity(source.Name)
	name := normalizeQuery(extension.ReplaceAllString(source.Name, ""))
	if name == "" {
		return 0, nil
	}
	if site != nil && identity != nil {
		name = strings.Join([]string{identity.titles[0], identity.year, identity.resolution, identity.group}, " ")
	}
	service.logger.InfoContext(ctx, "Tracker movie lookup started", "search", traceID(ctx), "tracker", source.Tracker)
	var evidence []movieEvidence
	var complete bool
	var err error
	if site == nil {
		evidence, complete, err = service.c411MovieEvidence(ctx, name)
	} else {
		evidence, complete, err = service.unit3DMovieEvidence(ctx, site, name)
	}
	if err != nil {
		service.logger.WarnContext(ctx, "Tracker movie lookup failed", "search", traceID(ctx), "tracker", source.Tracker, "reason", err.Error())
		return 0, err
	}
	id, outcome := resolveMovieEvidence(evidence, source, identity, complete)
	service.logger.InfoContext(ctx, "Tracker movie lookup finished", "search", traceID(ctx), "tracker", source.Tracker,
		"candidates", len(evidence), "outcome", outcome)
	return id, nil
}

func (service *Service) unit3DMovieEvidence(ctx context.Context, site *site, name string) ([]movieEvidence, bool, error) {
	query := unit3DQuery{name: name, perPage: 100}
	position := &pagePosition{page: 1, count: 1}
	var evidence []movieEvidence
	for count := 0; count < movieEvidencePages; count++ {
		if err := site.paceMovieLookup(ctx); err != nil {
			return nil, false, err
		}
		result, err := service.filter(ctx, site, query, *position)
		if err != nil {
			return nil, false, err
		}
		for _, row := range result.items {
			evidence = append(evidence, unit3DTrackEvidence(row))
		}
		position = result.next
		if position == nil {
			return evidence, !result.incomplete, nil
		}
	}
	return evidence, false, nil
}

func (service *Service) c411MovieEvidence(ctx context.Context, name string) ([]movieEvidence, bool, error) {
	var evidence []movieEvidence
	offset := 0
	for range movieEvidencePages {
		result, err := service.c411.Search(ctx, c411.Query{Title: name, Kind: "movie"}, offset)
		if err != nil {
			return nil, false, err
		}
		for _, row := range result.Items {
			evidence = append(evidence, movieEvidence{hash: row.InfoHash, tmdb: row.TMDBID, movie: row.Category >= 2000 && row.Category < 3000})
		}
		if result.NextOffset == nil {
			return evidence, true, nil
		}
		offset = *result.NextOffset
	}
	return evidence, false, nil
}

func (site *site) paceMovieLookup(ctx context.Context) error {
	spacing := 1250 * time.Millisecond
	if strings.EqualFold(site.base.Hostname(), "aither.cc") {
		spacing = 2100 * time.Millisecond
	}
	for {
		site.mu.Lock()
		now := time.Now()
		waiting, cooldown := site.movieRequestAt.Sub(now), site.retryAt.Sub(now)
		if cooldown > 0 {
			site.mu.Unlock()
			return rateLimit(cooldown)
		}
		if waiting <= 0 {
			site.movieRequestAt = now.Add(spacing)
			site.mu.Unlock()
			return ctx.Err()
		}
		site.mu.Unlock()
		timer := time.NewTimer(waiting)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}

func unit3DTrackEvidence(row item) movieEvidence {
	attributes := row.Attributes
	movieID := positive(attributes["tmdb_movie_id"])
	tvID := positive(attributes["tmdb_tv_id"])
	tmdbID := positive(attributes["tmdb_id"])
	category := readString(attributes["category"])
	evidence := movieEvidence{tmdb: tmdbID, movie: tvID == 0 && !tvCategory.MatchString(category) && (movieID > 0 || movieCategory.MatchString(category)),
		conflict: movieID > 0 && tmdbID > 0 && movieID != tmdbID}
	if movieID > 0 {
		evidence.tmdb = movieID
	}
	var hasHash bool
	for _, raw := range []json.RawMessage{attributes["info_hash"], attributes["infoHash"], row.InfoHash, row.CamelInfoHash, attributes["magnet_link"]} {
		if len(raw) > 0 && string(raw) != "null" && (raw[0] != '"' || readString(raw) != "") {
			hasHash = true
		}
	}
	for _, raw := range []json.RawMessage{attributes["info_hash"], attributes["infoHash"], row.InfoHash, row.CamelInfoHash} {
		if hash := canonicalHash(readString(raw)); hash != "" {
			evidence.hash = hash
			break
		}
	}
	if evidence.hash == "" {
		evidence.hash = itemHash(attributes)
	}
	name := readString(attributes["name"])
	if normalized, size := normalizedReleaseName(name), positive(attributes["size"]); normalized != "" && size > 0 {
		evidence.fingerprint = &movieFingerprint{name: normalized, size: size, files: positive(attributes["num_file"]), release: positive(row.ID), hasHash: hasHash, identity: movieReleaseIdentity(name)}
	}
	return evidence
}

func normalizedReleaseName(value string) string {
	name := strings.ToLower(norm.NFC.String(extension.ReplaceAllString(strings.TrimSpace(value), "")))
	return strings.Join(strings.FieldsFunc(name, func(character rune) bool {
		return unicode.IsPunct(character) || unicode.IsSpace(character)
	}), " ")
}

func movieReleaseIdentity(value string) *movieIdentity {
	name := extension.ReplaceAllString(strings.TrimSpace(value), "")
	group := movieGroupSuffix.FindStringSubmatchIndex(name)
	if group == nil {
		return nil
	}
	words := strings.Fields(normalizedReleaseName(name[:group[0]]))
	resolutionIndex := slices.IndexFunc(words, resolution.MatchString)
	if resolutionIndex < 0 {
		return nil
	}
	label := words[resolutionIndex]
	if slices.ContainsFunc(words[resolutionIndex+1:], func(word string) bool { return resolution.MatchString(word) && word != label }) {
		return nil
	}
	header := movieTitleYear.FindStringSubmatch(strings.Join(words[:resolutionIndex], " "))
	if header == nil {
		return nil
	}
	var revisions []string
	for _, word := range words[len(strings.Fields(header[1]))+1:] {
		if movieRevision.MatchString(word) && !slices.Contains(revisions, word) {
			revisions = append(revisions, word)
		}
	}
	slices.Sort(revisions)
	return &movieIdentity{titles: movieTitleAlias.Split(header[1], -1), year: header[2], resolution: label,
		group: strings.ToLower(name[group[2]:group[3]]), revision: strings.Join(revisions, " ")}
}

func sameMovieIdentity(a, b *movieIdentity) bool {
	if a == nil || b == nil || a.year != b.year || a.resolution != b.resolution || a.group != b.group || a.revision != b.revision {
		return false
	}
	included := func(names, choices []string) bool {
		return !slices.ContainsFunc(names, func(name string) bool { return !slices.Contains(choices, name) })
	}
	return included(a.titles, b.titles) || included(b.titles, a.titles)
}

func resolveMovieEvidence(all []movieEvidence, source MovieSource, identity *movieIdentity, complete bool) (int64, string) {
	var matching []movieEvidence
	for _, evidence := range all {
		if evidence.hash == source.Hash {
			matching = append(matching, evidence)
		}
	}
	if len(matching) > 0 {
		return movieEvidenceID(matching, "matched")
	}
	if len(all) == 0 {
		return 0, "no-results"
	}
	if !complete || source.Size <= 0 {
		return 0, "unverified"
	}
	name := normalizedReleaseName(source.Name)
	for _, evidence := range all {
		fingerprint := evidence.fingerprint
		if fingerprint == nil || fingerprint.size != source.Size || (fingerprint.files > 0 && source.FileCount > 0 && fingerprint.files != int64(source.FileCount)) {
			continue
		}
		sameVariant := fingerprint.files > 0 && fingerprint.files == int64(source.FileCount) && sameMovieIdentity(fingerprint.identity, identity)
		if fingerprint.name == name || sameVariant {
			if fingerprint.hasHash {
				return 0, "unverified"
			}
			matching = append(matching, evidence)
		}
	}
	if len(matching) == 0 {
		return 0, "unverified"
	}
	first := matching[0].fingerprint.release
	if len(matching) > 1 && (first == 0 || slices.ContainsFunc(matching, func(row movieEvidence) bool { return row.fingerprint.release != first })) {
		return 0, "conflict"
	}
	outcome := "matched-release-variant"
	if slices.ContainsFunc(matching, func(row movieEvidence) bool { return row.fingerprint.name == name }) {
		outcome = "matched-release"
	}
	return movieEvidenceID(matching, outcome)
}

func movieEvidenceID(rows []movieEvidence, outcome string) (int64, string) {
	movieCount := 0
	for _, row := range rows {
		if row.movie {
			movieCount++
		}
	}
	if movieCount == 0 {
		return 0, "not-movie"
	}
	if movieCount != len(rows) {
		return 0, "conflict"
	}
	var id int64
	for _, row := range rows {
		if row.conflict || (row.tmdb > 0 && id > 0 && row.tmdb != id) {
			return 0, "conflict"
		}
		if row.tmdb > 0 {
			id = row.tmdb
		}
	}
	if id == 0 {
		return 0, "no-id"
	}
	return id, outcome
}
