package library

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

type candidate struct {
	ID         int64    `json:"id"`
	Title      string   `json:"title"`
	Year       *int     `json:"year"`
	Slug       *string  `json:"slug"`
	Aliases    []string `json:"aliases"`
	PosterURL  *string  `json:"posterUrl"`
	ShowStatus string   `json:"showStatus,omitempty"`
	TMDBID     int64    `json:"tmdbId,omitempty"`
	IMDBID     string   `json:"imdbId,omitempty"`
}

type providerEpisode struct {
	ID             int64    `json:"id"`
	Season         int      `json:"season"`
	Number         int      `json:"number"`
	AbsoluteNumber *int     `json:"absoluteNumber,omitempty"`
	Title          string   `json:"title"`
	Aliases        []string `json:"aliases,omitempty"`
	AirDate        *string  `json:"airDate"`
}

type mediaMatch struct {
	Metadata     *candidate        `json:"metadata"`
	Candidates   []candidate       `json:"candidates"`
	Episodes     []providerEpisode `json:"episodes"`
	CheckedAt    int64             `json:"checkedAt"`
	Review       json.RawMessage   `json:"matchReview,omitempty"`
	TVDBLanguage *string           `json:"tvdbLanguage,omitempty"`
}

type identity struct {
	mediaMatch
	Folder *string
}

type observation struct {
	Key    string
	Kind   string
	Folder string
	Name   string
	Year   *int
}

type evidence struct {
	LocalStatus          string `json:"localStatus"`
	LocalEvidenceStale   bool   `json:"localEvidenceStale,omitempty"`
	TorrentStatus        string `json:"torrentStatus"`
	TorrentEvidenceStale bool   `json:"torrentEvidenceStale,omitempty"`
}

type mediaTitle struct {
	evidence
	Key                 string          `json:"key"`
	Kind                string          `json:"kind"`
	Title               string          `json:"title"`
	Year                *int            `json:"year"`
	Folder              string          `json:"folder"`
	ObservedFolders     []string        `json:"observedFolders"`
	PreferredFolder     *string         `json:"preferredFolder"`
	MatchStatus         string          `json:"matchStatus"`
	MatchReview         json.RawMessage `json:"matchReview,omitempty"`
	Metadata            *candidate      `json:"metadata"`
	FileCount           int             `json:"fileCount"`
	TotalFileSize       int64           `json:"totalFileSize"`
	EpisodeCount        *int            `json:"episodeCount,omitempty"`
	MissingEpisodeCount *int            `json:"missingEpisodeCount,omitempty"`
	ShowStatus          string          `json:"showStatus,omitempty"`
	ShowStatusStale     bool            `json:"showStatusStale,omitempty"`
	NextAirDate         *string         `json:"nextAirDate"`
}

type mediaEpisode struct {
	providerEpisode
	evidence
	Files    []File        `json:"files"`
	Torrents []TorrentLink `json:"torrents"`
}

type mediaDetail struct {
	Title     mediaTitle      `json:"title"`
	Files     []File          `json:"files"`
	Episodes  []mediaEpisode  `json:"episodes"`
	Providers map[string]bool `json:"providers"`
}

type mediaGroup struct {
	kind, title     string
	year            *int
	folders         []string
	keys            []string
	files           []File
	match           mediaMatch
	preferred       *string
	torrents        []TorrentLink
	episodeTorrents map[coordinate][]TorrentLink
	episodeFiles    episodeFileAssignments
}

type catalog struct {
	groups               map[string]*mediaGroup
	aliases              map[string]string
	state                inventoryState
	showStatusMaximumAge time.Duration
}

var (
	titleSeparators     = strings.NewReplacer(".", " ", "_", " ")
	releaseMarker       = regexp.MustCompile(`(?i)(?:^|[^\pL\pN])(?:480p|576p|720p|1080[pi]|2160p|4320p|web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|bd[ ._-]?rip|dvd[ ._-]?rip|x26[45]|h[ ._-]?26[45]|hevc|remux|hdr10)(?:$|[^\pL\pN])`)
	trailingYear        = regexp.MustCompile(`(?:[ ._-]+|[ ._]*[[(])((?:18|19|20)[0-9]{2})(?:\]|\))?$`)
	seriesMarker        = regexp.MustCompile(`(?i)(?:^|[ ._([])(?:s[0-9]{1,4}(?:[ ._-]*e[0-9]+)?|e[0-9]{1,4}|[0-9]{1,3}x[0-9]{1,4})(?:$|[^[:alnum:]])`)
	bareSeasonDirectory = regexp.MustCompile(`(?i)^(?:season|s)[ ._-]*(?:[0-9]{1,4}|[[(] *[0-9]{1,4} *[])])$`)
	seasonDirectory     = regexp.MustCompile(`(?i)(?:^|[^[:alnum:]])(?:season[ ._-]*|s)([0-9]{1,4})(?:$|[^[:alnum:]])`)
	showContainer       = regexp.MustCompile(`(?i)^(?:tv(?:[ ._-]*shows?)?|series|shows|television|downloads|collections?)$`)
	extraDirectory      = regexp.MustCompile(`(?i)^(?:extras?|samples?|trailers?|featurettes?|bonus(?:[ ._-]features)?|deleted[ ._-]scenes)$`)
	sampleName          = regexp.MustCompile(`(?i)(?:^sample(?:[._-]|$)|[ ._-]sample$|^(?:trailer|featurette)(?:[._-]\d+)?$)`)
	explicitEpisode     = regexp.MustCompile(`(?i)(?:^|[^[:alnum:]])s([0-9]{1,4})[ ._-]*e([0-9]{1,4})((?:[ ._-]*e[0-9]{1,4})*)(?:[ ._]*-[ ._]*e?([0-9]{1,4}))?`)
	xEpisode            = regexp.MustCompile(`(?i)(?:^|[^[:alnum:]])([0-9]{1,3})x([0-9]{1,4})(?:$|[^[:alnum:]])`)
	looseEpisode        = regexp.MustCompile(`(?i)(?:^|[^[:alnum:]])e([0-9]{1,4})(?:$|[^[:alnum:]])`)
	groupEpisode        = regexp.MustCompile(`^\[[^]]+\].*?[ ._-]([0-9]{1,3})(?:v[0-9]+)?(?:[ ._-]*[[(]|$)`)
	episodeNumber       = regexp.MustCompile(`(?i)e([0-9]{1,4})`)
	bareEpisode         = regexp.MustCompile(`(?:^|[ ._-])([0-9]{1,3})$`)
)

func normalized(value string) string {
	var out strings.Builder
	separator := false
	for _, current := range strings.ToLower(norm.NFKD.String(value)) {
		switch {
		case unicode.IsMark(current) || current == '\'' || current == '’':
			continue
		case current == '&':
			out.WriteString(" and ")
			separator = false
		case unicode.IsLetter(current) || unicode.IsNumber(current):
			if separator {
				out.WriteByte(' ')
			}
			out.WriteRune(current)
			separator = false
		default:
			separator = out.Len() != 0
		}
	}
	return strings.Join(strings.Fields(out.String()), " ")
}

func titleOf(kind, value string) (string, *int) {
	cutoff := len(value)
	if position := releaseMarker.FindStringIndex(value); position != nil && position[0] > 0 {
		cutoff = position[0]
	}
	if kind == "show" {
		if position := seriesMarker.FindStringIndex(value); position != nil {
			cutoff = min(cutoff, position[0])
		}
	}
	value = strings.Trim(strings.TrimSpace(value[:cutoff]), "._- ")
	var year *int
	if position := trailingYear.FindStringSubmatchIndex(value); position != nil && position[0] > 0 {
		parsed, _ := strconv.Atoi(value[position[2]:position[3]])
		year = &parsed
		value = value[:position[0]]
	}
	return strings.Trim(titleSeparators.Replace(value), " -\t"), year
}

func mediaKey(kind string, id int64) string {
	provider := "tmdb_"
	if kind == "show" {
		provider = "tvdb_"
	}
	return provider + strconv.FormatInt(id, 10)
}

func observationKey(kind, folder, title string, year *int) string {
	if kind == "show" {
		folder = ""
	}
	var value bytes.Buffer
	encoder := json.NewEncoder(&value)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode([]any{kind, folder, normalized(title), year})
	return base64.RawURLEncoding.EncodeToString(bytes.TrimSuffix(value.Bytes(), []byte{'\n'}))
}

func decodeObservation(key string) observation {
	result := observation{Key: key}
	data, err := base64.RawURLEncoding.DecodeString(key)
	if err != nil {
		return result
	}
	var fields []json.RawMessage
	if json.Unmarshal(data, &fields) != nil || len(fields) == 0 {
		return result
	}
	_ = json.Unmarshal(fields[0], &result.Kind)
	if len(fields) != 4 {
		return result
	}
	_ = json.Unmarshal(fields[1], &result.Folder)
	_ = json.Unmarshal(fields[2], &result.Name)
	_ = json.Unmarshal(fields[3], &result.Year)
	return result
}

func compatibleYears(first, second *int) bool {
	return first == nil || second == nil || *first == *second
}

func readJSONRows[T any](ctx context.Context, db reader, query string) (map[string]T, error) {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]T)
	for rows.Next() {
		var key, encoded string
		if err := rows.Scan(&key, &encoded); err != nil {
			return nil, err
		}
		var value T
		if err := json.Unmarshal([]byte(encoded), &value); err != nil {
			return nil, err
		}
		result[key] = value
	}
	return result, rows.Err()
}

func (s *Service) observations(ctx context.Context, db reader) (map[string]mediaMatch, error) {
	if !s.tables["media_matches"] {
		return map[string]mediaMatch{}, nil
	}
	return readJSONRows[mediaMatch](ctx, db, "SELECT entry_key,match_json FROM media_matches")
}

func (s *Service) identities(ctx context.Context, db reader) (map[string]identity, error) {
	entries := make(map[string]identity)
	if !s.tables["media_identities"] {
		return entries, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT identity_key,identity_json,preferred_folder FROM media_identities")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key, body string
		var item identity
		if err := rows.Scan(&key, &body, &item.Folder); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(body), &item.mediaMatch); err != nil {
			return nil, err
		}
		entries[key] = item
	}
	return entries, rows.Err()
}

func (s *Service) removed(ctx context.Context, db reader) (map[string]bool, error) {
	keys := make(map[string]bool)
	if !s.tables["media_removed_shows"] {
		return keys, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT entry_key FROM media_removed_shows")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys[key] = true
	}
	return keys, rows.Err()
}

func mediaGroupForFile(file File) (kind, folder, name string) {
	if !videoFile(file.Path) {
		return
	}
	parts := strings.Split(file.Path, "/")
	directories := parts[:len(parts)-1]
	if slices.ContainsFunc(directories, extraDirectory.MatchString) {
		return
	}
	name = strings.TrimSuffix(parts[len(parts)-1], ".!qb")
	stem := strings.TrimSuffix(name, filepathExt(name))
	if sampleName.MatchString(stem) {
		return
	}
	if file.Root == "movies" {
		if len(directories) == 0 {
			return
		}
		return "movie", directories[0], directories[0]
	}
	index := -1
	if len(directories) > 0 {
		first := directories[0]
		if !showContainer.MatchString(first) && !bareSeasonDirectory.MatchString(first) && !strings.EqualFold(first, "specials") {
			index = 0
		} else if showContainer.MatchString(first) && len(directories) > 1 {
			index = 1
		}
	}
	if index >= 0 {
		return "show", strings.Join(directories[:index+1], "/"), directories[index]
	}
	return "show", "", stem
}

func filepathExt(value string) string {
	index := strings.LastIndexByte(value, '.')
	if index < 0 {
		return ""
	}
	return value[index:]
}

func (s *Service) catalog(ctx context.Context, kind string, evidence ...bool) (catalog, error) {
	projection := completeCatalog
	if len(evidence) > 0 && !evidence[0] {
		projection = catalogWithoutTorrentEvidence
	}
	return s.loadCatalog(ctx, kind, projection)
}

type catalogProjection int

const (
	completeCatalog catalogProjection = iota
	catalogWithoutTorrentEvidence
	searchCatalog
)

func (s *Service) loadCatalog(ctx context.Context, kind string, projection catalogProjection) (catalog, error) {
	var empty catalog
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	state, files, err := s.catalogFiles(ctx, tx, kind, projection)
	if err != nil {
		return empty, err
	}
	matches, err := s.observations(ctx, tx)
	if err != nil {
		return empty, err
	}
	identities, err := s.identities(ctx, tx)
	if err != nil {
		return empty, err
	}
	removed, err := s.removed(ctx, tx)
	if err != nil {
		return empty, err
	}
	var torrentFiles []savedTorrentFile
	var torrentMatches map[string]savedTorrentMatch
	if projection == completeCatalog {
		torrentFiles, torrentMatches, err = s.savedTorrentEvidence(ctx, tx)
		if err != nil {
			return empty, err
		}
	}
	if err := tx.Commit(); err != nil {
		return empty, err
	}
	result := catalog{
		state: state, groups: make(map[string]*mediaGroup), aliases: make(map[string]string),
		showStatusMaximumAge: s.providerWarningAge("tvdb"),
	}
	result.build(kind, files, matches, identities, removed)
	owners := result.preferredShowFolders()
	if projection == searchCatalog {
		if len(owners) > 0 {
			// Only reassignment into a preferred folder can affect searchable paths.
			result.reassignShowFiles(nil, owners.contains)
		}
	} else {
		result.reassignShowFiles(torrentMatches, nil)
	}
	result.applyPreferredShowFolders(owners)
	if projection == completeCatalog {
		result.applyTorrentEvidence(kind, torrentFiles, torrentMatches)
	}
	return result, nil
}

func (s *Service) catalogFiles(ctx context.Context, db reader, kind string, projection catalogProjection) (inventoryState, []File, error) {
	if projection == searchCatalog {
		// Global search indexes title names and paths, with no file or torrent status.
		files, err := s.readSearchFiles(ctx, db)
		return inventoryState{}, files, err
	}
	state, err := s.readState(ctx, db)
	if err != nil {
		return state, nil, err
	}
	root := "all"
	if kind == "movie" {
		root = "movies"
	} else if kind == "show" {
		root = "tvshows"
	}
	files, err := s.readFiles(ctx, db, state, root, "", true)
	return state, files, err
}

func (c catalog) build(kind string, files []File, matches map[string]mediaMatch, identities map[string]identity, removed map[string]bool) {
	byObservation := make(map[string][]observation)
	for key := range matches {
		entry := decodeObservation(key)
		index := "show\x00" + entry.Name
		if entry.Kind == "movie" {
			// Old movie keys can contain nested release paths.
			folder, _, _ := strings.Cut(entry.Folder, "/")
			index = "movie\x00" + folder
		}
		byObservation[index] = append(byObservation[index], entry)
	}
	for _, entries := range byObservation {
		slices.SortFunc(entries, func(a, b observation) int {
			return strings.Compare(a.Key, b.Key)
		})
	}
	observedMovies := movieFeatureFolders(files)
	parsedTitles := make(map[[3]string]parsedCatalogTitle)
	for _, file := range files {
		fileKind, folder, name := mediaGroupForFile(file)
		if fileKind == "movie" && movieBonusFile(file, observedMovies) {
			continue
		}
		if fileKind == "" {
			continue
		}
		id := [3]string{fileKind, folder, name}
		parsed, ok := parsedTitles[id]
		if !ok {
			parsed = c.resolveFileTitle(fileKind, folder, name, matches, byObservation)
			parsedTitles[id] = parsed
		}
		if parsed.key == "" {
			continue
		}
		group := c.group(parsed.key, fileKind, parsed.title, parsed.year, matches[parsed.key], identities, removed)
		if group == nil {
			continue
		}
		if folder != "" && !slices.Contains(group.folders, folder) {
			group.folders = append(group.folders, folder)
		}
		group.files = append(group.files, file)
	}
	for key, match := range matches {
		observed := decodeObservation(key)
		if match.Metadata == nil || (kind != "" && kind != observed.Kind) {
			continue
		}
		if observed.Kind == "show" || (observed.Kind == "movie" && primaryMovieObservation(observed)) {
			c.group(key, observed.Kind, match.Metadata.Title, match.Metadata.Year, match, identities, removed)
		}
	}
}

type parsedCatalogTitle struct {
	key, title string
	year       *int
}

func (c catalog) resolveFileTitle(kind, folder, name string, matches map[string]mediaMatch, byObservation map[string][]observation) parsedCatalogTitle {
	title, year := titleOf(kind, name)
	cleanTitle := normalized(title)
	if cleanTitle == "" {
		return parsedCatalogTitle{}
	}
	key := observationKey(kind, folder, title, year)
	index := "show\x00" + cleanTitle
	if kind == "movie" {
		title, year = parseMovieTitle(folder)
		index = "movie\x00" + folder
	}
	if _, exists := matches[key]; !exists {
		if resolved := compatibleObservation(byObservation[index], matches, title, year); resolved != "" {
			c.aliases[key] = resolved
			key = resolved
		}
	}
	return parsedCatalogTitle{key, title, year}
}

func compatibleObservation(observations []observation, matches map[string]mediaMatch, title string, year *int) string {
	var chosen string
	var id int64
	for _, entry := range observations {
		match := matches[entry.Key]
		if !compatibleYears(entry.Year, year) || match.Metadata == nil {
			continue
		}
		if entry.Kind == "movie" {
			names, _ := movieNames(entry.Folder)
			names = append(names, title)
			if !compatibleYears(match.Metadata.Year, year) || !exactNames(names, *match.Metadata) {
				continue
			}
		}
		if id != 0 && id != match.Metadata.ID {
			return ""
		}
		id = match.Metadata.ID
		chosen = entry.Key
	}
	return chosen
}

func (c catalog) group(observed, kind, title string, year *int, match mediaMatch, identities map[string]identity, removed map[string]bool) *mediaGroup {
	key := observed
	if match.Metadata != nil && match.Metadata.ID > 0 {
		key = mediaKey(kind, match.Metadata.ID)
	}
	if removed[observed] || removed[key] {
		return nil
	}
	c.aliases[observed] = key
	if existing := c.groups[key]; existing != nil {
		if !slices.Contains(existing.keys, observed) {
			existing.keys = append(existing.keys, observed)
		}
		return existing
	}
	identity := identities[key]
	if identity.Metadata != nil {
		match.Metadata, match.Episodes, match.CheckedAt, match.TVDBLanguage = identity.Metadata, identity.Episodes, identity.CheckedAt, identity.TVDBLanguage
	}
	group := &mediaGroup{kind: kind, title: title, year: year, folders: []string{}, keys: []string{observed},
		files: []File{}, match: match, preferred: identity.Folder}
	c.groups[key] = group
	return group
}

func (c catalog) resolve(key string) (string, *mediaGroup) {
	// Legacy observations can be aliases of newer observations which
	// themselves point to canonical provider identifiers.
	for i := 0; i < 2; i++ {
		if resolved := c.aliases[key]; resolved != "" {
			key = resolved
		}
	}
	return key, c.groups[key]
}

func joinedTorrents(files []File) []TorrentLink {
	type member struct {
		hash  string
		index int
	}
	seen := make(map[member]bool)
	links := make([]TorrentLink, 0)
	for _, file := range files {
		for _, link := range file.Torrents {
			id := member{strings.ToLower(link.Hash), link.Index}
			if !seen[id] {
				links = append(links, link)
				seen[id] = true
			}
		}
	}
	return links
}

func completeFile(file File) bool {
	if file.Size <= 0 || file.Incomplete || strings.HasSuffix(strings.ToLower(file.Path), ".!qb") {
		return false
	}
	return len(file.Torrents) == 0 || slices.ContainsFunc(file.Torrents, func(t TorrentLink) bool { return t.Progress == 1 })
}

func fileEvidence(files []File, links []TorrentLink, rootHealthy bool, state inventoryState) evidence {
	result := evidence{LocalStatus: "unknown", TorrentStatus: "unknown"}
	var observed, retained bool
	for _, file := range files {
		if file.Stale {
			retained = retained || completeFile(file)
		} else {
			observed = true
			if completeFile(file) {
				result.LocalStatus = "present"
			}
		}
	}
	if result.LocalStatus != "present" {
		switch {
		case retained:
			result.LocalStatus, result.LocalEvidenceStale = "present", true
		case observed:
			result.LocalStatus = "partial"
		case len(files) > 0:
			result.LocalStatus, result.LocalEvidenceStale = "partial", true
		case rootHealthy:
			result.LocalStatus = "absent"
		}
	}
	switch {
	case slices.ContainsFunc(links, func(link TorrentLink) bool { return link.Priority > 0 && link.Progress == 1 }):
		result.TorrentStatus = "complete"
	case slices.ContainsFunc(links, func(link TorrentLink) bool { return link.Priority > 0 && link.Progress > 0 }):
		result.TorrentStatus = "downloading"
	case slices.ContainsFunc(links, func(link TorrentLink) bool { return link.Priority > 0 }):
		result.TorrentStatus = "queued"
	case len(links) > 0:
		result.TorrentStatus = "skipped"
	case state.TorrentInventory == "ready" && !slices.ContainsFunc(files, func(f File) bool { return f.Association == "unknown" }):
		result.TorrentStatus = "none"
	}
	if result.TorrentStatus != "unknown" {
		result.TorrentEvidenceStale = refresh(state.TorrentRefreshed, state.TorrentError, state.TorrentMaximumAge).Stale
	}
	return result
}

type coordinate struct{ season, number int }

func numberOf(value string) int {
	number, _ := strconv.Atoi(value)
	return number
}

func episodeCoordinates(path string) []coordinate {
	name := videoStem(path)
	if matches := explicitEpisode.FindAllStringSubmatch(name, -1); len(matches) > 0 {
		var result []coordinate
		for _, match := range matches {
			season, number := numberOf(match[1]), numberOf(match[2])
			if end := numberOf(match[4]); end > number && end-number <= 50 {
				for n := number; n <= end; n++ {
					result = append(result, coordinate{season, n})
				}
			} else {
				result = append(result, coordinate{season, number})
			}
			for _, extra := range episodeNumber.FindAllStringSubmatch(match[3], -1) {
				result = append(result, coordinate{season, numberOf(extra[1])})
			}
		}
		return result
	}
	if matches := xEpisode.FindStringSubmatch(name); matches != nil {
		return []coordinate{{numberOf(matches[1]), numberOf(matches[2])}}
	}
	season, known := 1, false
	if match := seasonDirectory.FindStringSubmatch(name); match != nil {
		season, known = numberOf(match[1]), true
	}
	if !known {
		if value, found := episodeParentSeason(path); found {
			season, known = value, true
		}
	}
	if match := looseEpisode.FindStringSubmatch(name); match != nil {
		return []coordinate{{season, numberOf(match[1])}}
	}
	if known {
		for _, marker := range []*regexp.Regexp{taggedNumber, dashNumber} {
			if match := marker.FindStringSubmatch(name); match != nil {
				return []coordinate{{season, numberOf(match[1])}}
			}
		}
	}
	if match := groupEpisode.FindStringSubmatch(name); match != nil {
		return []coordinate{{season, numberOf(match[1])}}
	}
	if known {
		stem := name
		if cutoff := releaseMarker.FindStringIndex(stem); cutoff != nil && cutoff[0] > 0 {
			stem = strings.Trim(stem[:cutoff[0]], " ._-")
		}
		if match := bareEpisode.FindStringSubmatch(stem); match != nil {
			return []coordinate{{season, numberOf(match[1])}}
		}
	}
	return nil
}

func (c catalog) detail(key string, group *mediaGroup, day string, providers map[string]bool) mediaDetail {
	root := "movies"
	if group.kind == "show" {
		root = "tvshows"
	}
	rootEntry := c.state.Roots[root]
	healthy := rootEntry.LastScanAt != nil && !slices.ContainsFunc(group.files, func(file File) bool { return file.Stale })
	for _, unreadable := range rootEntry.UnreadablePaths {
		if len(group.folders) == 0 {
			healthy = false
		}
		for _, folder := range group.folders {
			if unreadable == folder || strings.HasPrefix(unreadable, folder+"/") || strings.HasPrefix(folder, unreadable+"/") {
				healthy = false
			}
		}
	}
	folders := slices.Clone(group.folders)
	slices.Sort(folders)
	title := mediaTitle{
		Key: key, Kind: group.kind, Title: group.title, Year: group.year, ObservedFolders: folders, PreferredFolder: group.preferred,
		MatchStatus: "unmatched", Metadata: group.match.Metadata, MatchReview: group.match.Review,
		FileCount: len(group.files), evidence: fileEvidence(group.files, mergeTorrentLinks(joinedTorrents(group.files), group.torrents), healthy, c.state),
	}
	if len(folders) > 0 {
		title.Folder = folders[0]
	}
	for _, file := range group.files {
		title.TotalFileSize += file.Size
	}
	if meta := group.match.Metadata; meta != nil {
		title.Title, title.MatchStatus = meta.Title, "matched"
		if meta.Year != nil {
			title.Year = meta.Year
		}
		title.ShowStatus = meta.ShowStatus
		if group.kind == "show" && meta.ShowStatus != "" && meta.ShowStatus != "unknown" {
			title.ShowStatusStale = group.match.CheckedAt <= 0 || refreshExpired(time.Now(), time.UnixMilli(group.match.CheckedAt), c.showStatusMaximumAge)
		}
	} else if len(group.match.Candidates) > 0 || (len(group.match.Review) > 0 && string(group.match.Review) != "null") {
		title.MatchStatus = "needs-review"
	}
	episodes := make([]mediaEpisode, 0)
	if group.kind == "show" && group.match.Metadata != nil {
		byEpisode, resolved := c.assignedEpisodeFiles(group)
		missing := 0
		for _, episode := range group.match.Episodes {
			files := byEpisode[coordinate{episode.Season, episode.Number}]
			if files == nil {
				files = []File{}
			}
			links := mergeTorrentLinks(joinedTorrents(files), group.episodeTorrents[coordinate{episode.Season, episode.Number}])
			evidence := fileEvidence(files, links, healthy && resolved, c.state)
			episodes = append(episodes, mediaEpisode{providerEpisode: episode, evidence: evidence, Files: files, Torrents: links})
			if episode.Season < 1 || episode.AirDate == nil {
				continue
			}
			if *episode.AirDate < day && evidence.LocalStatus == "absent" {
				missing++
			} else if *episode.AirDate >= day && (title.NextAirDate == nil || *episode.AirDate < *title.NextAirDate) {
				title.NextAirDate = episode.AirDate
			}
		}
		count := len(episodes)
		title.EpisodeCount, title.MissingEpisodeCount = &count, &missing
	}
	return mediaDetail{Title: title, Files: group.files, Episodes: episodes, Providers: providers}
}

func uniqueCoordinates(values []coordinate) []coordinate {
	seen := make(map[coordinate]bool)
	result := values[:0]
	for _, value := range values {
		if !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	return result
}
