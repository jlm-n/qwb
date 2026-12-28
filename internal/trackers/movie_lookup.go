package trackers

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/url"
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
	torrentEvidencePages   = 2
	torrentEvidenceTimeout = 30 * time.Second
	torrentEvidenceLimit   = 32
)

var (
	movieGroupSuffix = regexp.MustCompile(`-\s*[[(]?\s*([\p{L}\p{N}_]+)\s*[\])]*\s*$`)
	movieTitleYear   = regexp.MustCompile(`^(.+) ((?:19|20)[0-9]{2})(?: |$)`)
	movieTitleAlias  = regexp.MustCompile(` (?:aka|a k a) `)
	movieRevision    = regexp.MustCompile(`^(?:proper|repack|rerip)[0-9]*$`)
)

// MovieSource describes a torrent whose complete payload belongs to one library title.
type MovieSource struct {
	Hash       string
	Name       string
	Tracker    string
	DetailsURL string
	Size       int64
	FileCount  int
}

// ErrTorrentMediaConflict indicates contradictory identification evidence for a torrent.
var ErrTorrentMediaConflict = errors.New("The tracker returned conflicting media IDs for this torrent.")

type movieIdentity struct {
	titles                            []string
	year, resolution, group, revision string
}

type movieFingerprint struct {
	name     string
	size     int64
	files    int64
	release  int64
	identity *movieIdentity
}

type movieEvidence struct {
	hash        string
	hasHash     bool
	tmdb, tvdb  int64
	movie, show bool
	conflict    bool
	fingerprint *movieFingerprint
}

type torrentMediaLookup struct {
	done chan struct{}
	id   int64
	err  error
}

type torrentMediaLookupKey struct {
	source    MovieSource
	releaseID int64
	show      bool
}

type torrentMediaLookups struct {
	mu     sync.Mutex
	active map[torrentMediaLookupKey]*torrentMediaLookup
}

func (service *Service) HasMovieLookup() bool {
	return service != nil && (len(service.sites) > 0 || service.c411 != nil)
}

func (service *Service) HasShowLookup() bool {
	return service != nil && len(service.sites) > 0
}

func (service *Service) LookupMovieTMDBID(ctx context.Context, source MovieSource) (int64, error) {
	if !service.HasMovieLookup() {
		return 0, nil
	}
	return service.lookupTorrentMedia(ctx, source, false)
}

func (service *Service) LookupShowTVDBID(ctx context.Context, source MovieSource) (int64, error) {
	if !service.HasShowLookup() {
		return 0, nil
	}
	return service.lookupTorrentMedia(ctx, source, true)
}

func (service *Service) lookupTorrentMedia(ctx context.Context, source MovieSource, show bool) (int64, error) {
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
	c411Tracker := !show && service.c411 != nil && usesC411(hosts)
	if source.Hash == "" || (unit3d == nil && !c411Tracker) || (unit3d != nil && c411Tracker) {
		return 0, nil
	}
	var releaseID int64
	if unit3d != nil {
		source.Tracker = unit3d.name
		releaseID = unit3DDetailsID(unit3d, source.DetailsURL)
	} else {
		source.Tracker = c411Name
	}
	if source.Name == "" && releaseID == 0 {
		return 0, nil
	}
	source.DetailsURL = ""
	key := torrentMediaLookupKey{source, releaseID, show}
	state := &service.torrentLookups
	state.mu.Lock()
	call := state.active[key]
	if call == nil {
		if len(state.active) >= torrentEvidenceLimit {
			state.mu.Unlock()
			return 0, errors.New("Tracker matching is busy. Try again shortly.")
		}
		call = &torrentMediaLookup{done: make(chan struct{})}
		if state.active == nil {
			state.active = make(map[torrentMediaLookupKey]*torrentMediaLookup)
		}
		state.active[key] = call
		go func() {
			operation, cancel := context.WithTimeout(context.WithoutCancel(ctx), torrentEvidenceTimeout)
			defer cancel()
			operation = context.WithValue(operation, searchTraceKey{}, rand.Text())
			call.id, call.err = service.checkTorrentMediaTracker(operation, unit3d, key)
			state.mu.Lock()
			delete(state.active, key)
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

func (service *Service) checkTorrentMediaTracker(ctx context.Context, site *site, key torrentMediaLookupKey) (int64, error) {
	source := key.source
	var directErr error
	if key.releaseID > 0 {
		var id int64
		id, directErr = service.unit3DLinkedReleaseID(ctx, site, key)
		switch {
		case id > 0:
			service.logger.InfoContext(ctx, "Tracker media lookup matched the linked release", "search", traceID(ctx), "tracker", source.Tracker)
			return id, nil
		case errors.Is(directErr, ErrTorrentMediaConflict):
			service.logger.WarnContext(ctx, "Tracker media lookup found conflicting release metadata", "search", traceID(ctx), "tracker", source.Tracker)
			return 0, directErr
		}
	}
	identity := movieReleaseIdentity(source.Name)
	name := normalizeQuery(extension.ReplaceAllString(source.Name, ""))
	if name == "" {
		return 0, directErr
	}
	if !key.show && site != nil && identity != nil {
		name = strings.Join([]string{identity.titles[0], identity.year, identity.resolution, identity.group}, " ")
	}
	service.logger.InfoContext(ctx, "Tracker media lookup started", "search", traceID(ctx), "tracker", source.Tracker)
	var evidence []movieEvidence
	var complete bool
	var err error
	if site == nil {
		evidence, complete, err = service.c411MovieEvidence(ctx, name)
	} else {
		evidence, complete, err = service.unit3DTorrentEvidence(ctx, site, name)
	}
	if err != nil {
		service.logger.WarnContext(ctx, "Tracker media lookup failed", "search", traceID(ctx), "tracker", source.Tracker, "reason", err.Error())
		return 0, err
	}
	var id int64
	var outcome string
	if key.show {
		id, outcome = resolveShowEvidence(evidence, source.Hash)
	} else {
		id, outcome = resolveMovieEvidence(evidence, source, identity, complete)
	}
	service.logger.InfoContext(ctx, "Tracker media lookup finished", "search", traceID(ctx), "tracker", source.Tracker,
		"candidates", len(evidence), "outcome", outcome)
	if outcome == "conflict" {
		return 0, ErrTorrentMediaConflict
	}
	if id == 0 {
		return 0, directErr
	}
	return id, nil
}

func unit3DDetailsID(site *site, value string) int64 {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil || !parsed.IsAbs() {
		return 0
	}
	address := resolveTrackerURL(site, site.base, value)
	if address == nil {
		return 0
	}
	relative := strings.TrimPrefix(address.Path, site.base.Path)
	if !torrentDetails.MatchString(relative) {
		return 0
	}
	_, rawID, _ := strings.Cut(strings.TrimSuffix(relative, "/"), "/")
	return positive(json.RawMessage(rawID))
}

func (service *Service) unit3DLinkedReleaseID(ctx context.Context, site *site, key torrentMediaLookupKey) (int64, error) {
	if err := site.paceTorrentLookup(ctx); err != nil {
		return 0, err
	}
	row, err := service.unit3DRelease(ctx, site, key.releaseID)
	if err != nil || row.Attributes == nil {
		return 0, err
	}
	// Verify the resource ID as well as a hash if the tracker exposes one.
	actualID := positive(row.ID)
	if actualID == 0 {
		return 0, nil
	}
	evidence := unit3DTrackEvidence(row)
	if actualID != key.releaseID || (evidence.hasHash && evidence.hash != key.source.Hash) {
		return 0, ErrTorrentMediaConflict
	}
	if !evidence.hasHash {
		size, files := positive(row.Attributes["size"]), positive(row.Attributes["num_file"])
		if (size > 0 && key.source.Size > 0 && size != key.source.Size) ||
			(files > 0 && key.source.FileCount > 0 && files != int64(key.source.FileCount)) {
			return 0, ErrTorrentMediaConflict
		}
	}
	if evidence.conflict || (key.show && evidence.movie) || (!key.show && evidence.show) {
		return 0, ErrTorrentMediaConflict
	}
	if key.show && evidence.show {
		return evidence.tvdb, nil
	}
	if !key.show && evidence.movie {
		return evidence.tmdb, nil
	}
	return 0, nil
}

func (service *Service) unit3DTorrentEvidence(ctx context.Context, site *site, name string) ([]movieEvidence, bool, error) {
	query := unit3DQuery{name: name, perPage: 100}
	position := &pagePosition{page: 1, count: 1}
	var evidence []movieEvidence
	for count := 0; count < torrentEvidencePages; count++ {
		if err := site.paceTorrentLookup(ctx); err != nil {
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
	for range torrentEvidencePages {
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

func (site *site) paceTorrentLookup(ctx context.Context) error {
	spacing := 1250 * time.Millisecond
	if strings.EqualFold(site.base.Hostname(), "aither.cc") {
		spacing = 2100 * time.Millisecond
	}
	for {
		site.mu.Lock()
		now := time.Now()
		waiting, cooldown := site.torrentRequestAt.Sub(now), site.retryAt.Sub(now)
		if cooldown > 0 {
			site.mu.Unlock()
			return rateLimit(cooldown)
		}
		if waiting <= 0 {
			site.torrentRequestAt = now.Add(spacing)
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
	tvdbID := positive(attributes["tvdb_id"])
	category := readString(attributes["category"])
	isMovie, isShow := movieCategory.MatchString(category), tvCategory.MatchString(category)
	evidence := movieEvidence{tmdb: tmdbID, tvdb: tvdbID,
		movie: tvID == 0 && tvdbID == 0 && !isShow && (movieID > 0 || isMovie),
		show:  movieID == 0 && !isMovie && (tvID > 0 || tvdbID > 0 || isShow),
		conflict: (movieID > 0 || isMovie) && (tvID > 0 || tvdbID > 0 || isShow) ||
			movieID > 0 && tmdbID > 0 && movieID != tmdbID}
	if movieID > 0 {
		evidence.tmdb = movieID
	}
	for _, raw := range []json.RawMessage{attributes["info_hash"], attributes["infoHash"], row.InfoHash, row.CamelInfoHash, attributes["magnet_link"]} {
		if len(raw) > 0 && string(raw) != "null" && (raw[0] != '"' || readString(raw) != "") {
			evidence.hasHash = true
		}
	}
	evidence.hash = itemHash(row)
	name := readString(attributes["name"])
	if normalized, size := normalizedReleaseName(name), positive(attributes["size"]); normalized != "" && size > 0 {
		evidence.fingerprint = &movieFingerprint{name: normalized, size: size, files: positive(attributes["num_file"]), release: positive(row.ID), identity: movieReleaseIdentity(name)}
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
			if evidence.hasHash {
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
		if row.conflict {
			return 0, "conflict"
		}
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
		if row.tmdb > 0 && id > 0 && row.tmdb != id {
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

// For shows, only an exact infohash can identify a result from a name search.
func resolveShowEvidence(rows []movieEvidence, hash string) (int64, string) {
	var id int64
	for _, row := range rows {
		if row.hash != hash {
			continue
		}
		if row.conflict || row.movie || (id > 0 && row.tvdb > 0 && row.tvdb != id) {
			return 0, "conflict"
		}
		if row.show && row.tvdb > 0 {
			id = row.tvdb
		}
	}
	if id == 0 {
		return 0, "no-id"
	}
	return id, "matched"
}
