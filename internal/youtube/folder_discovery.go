package youtube

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

type folderDiscovery struct {
	ScannedFolders int                    `json:"scannedFolders"`
	SkippedFolders int                    `json:"skippedFolders,omitempty"`
	Matches        []folderMatch          `json:"matches"`
	FolderInfos    map[string]fs.FileInfo `json:"-"`
}

type folderMatch struct {
	SourceID       int64             `json:"sourceId"`
	SourceName     string            `json:"sourceName"`
	SourceURL      string            `json:"sourceUrl"`
	Kind           string            `json:"kind"`
	Status         string            `json:"status"`
	CurrentFolder  string            `json:"currentFolder,omitempty"`
	Candidates     []folderCandidate `json:"candidates"`
	folderRevision int64
}

type folderCandidate struct {
	Folder       string `json:"folder"`
	MatchedBy    string `json:"matchedBy"`
	VideoMatches int    `json:"videoMatches,omitempty"`
}

type discoveryFolderIndex struct {
	infos   map[string]fs.FileInfo
	byName  map[string][]string
	byVideo map[string][]string
	skipped int
}

var sourceVideosSuffix = regexp.MustCompile(`(?i)\s+[-–—]\s+vid[eé]os\s*$`)

func (s *Service) discoverFolderMatches(ctx context.Context) (folderDiscovery, error) {
	sources, err := s.listSources(ctx)
	if err != nil {
		return folderDiscovery{}, err
	}
	// An existing assignment to a nested path also reserves its top-level folder.
	reserved := make(map[string]bool, len(sources))
	for _, source := range sources {
		if source.LocalFolder != "" {
			top, _, _ := strings.Cut(source.LocalFolder, "/")
			reserved[localFolderKey(top)] = true
		}
	}
	index, err := s.discoverLocalFolders(ctx, reserved)
	if err != nil {
		return folderDiscovery{}, err
	}
	counts, err := s.discoveryVideoMatches(ctx, index.byVideo)
	if err != nil {
		return folderDiscovery{}, err
	}
	result := folderDiscovery{
		ScannedFolders: len(index.infos), SkippedFolders: index.skipped,
		Matches: make([]folderMatch, 0, len(sources)), FolderInfos: make(map[string]fs.FileInfo),
	}
	claims := make(map[string]int)
	pairs := 0
	for _, source := range sources {
		match := discoveryMatch(source, index, counts[source.ID])
		pairs += len(match.Candidates)
		if pairs > maxScanVideos {
			return folderDiscovery{}, errLocalScanLimit
		}
		for _, candidate := range match.Candidates {
			claims[localFolderKey(candidate.Folder)]++
			result.FolderInfos[candidate.Folder] = index.infos[candidate.Folder]
		}
		result.Matches = append(result.Matches, match)
	}
	for i, match := range result.Matches {
		if match.Status == "suggested" && claims[localFolderKey(match.Candidates[0].Folder)] > 1 {
			result.Matches[i].Status = "ambiguous"
		}
	}
	return result, nil
}

func (s *Service) discoverLocalFolders(ctx context.Context, reserved map[string]bool) (discoveryFolderIndex, error) {
	root, err := s.openMediaRoot()
	if err != nil {
		return discoveryFolderIndex{}, err
	}
	defer root.Close()
	directory, err := root.Open(".")
	if err != nil {
		return discoveryFolderIndex{}, errStorageUnavailable
	}
	defer directory.Close()
	entries, err := directory.ReadDir(maxFolderChoices + 1)
	if err != nil && !errors.Is(err, io.EOF) {
		return discoveryFolderIndex{}, errStorageUnavailable
	}
	if len(entries) > maxFolderChoices {
		return discoveryFolderIndex{}, errLocalScanLimit
	}
	index := discoveryFolderIndex{
		infos: make(map[string]fs.FileInfo), byName: make(map[string][]string), byVideo: make(map[string][]string),
	}
	var visited, videoLocations int
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return discoveryFolderIndex{}, err
		}
		name := entry.Name()
		if !entry.IsDir() || validateLocalFolder(name) != nil || reserved[localFolderKey(name)] {
			continue
		}
		info, ids, err := discoverDirectory(ctx, root, name, &visited)
		if err != nil {
			if errors.Is(err, errLocalScanLimit) || ctx.Err() != nil {
				return discoveryFolderIndex{}, err
			}
			index.skipped++
			continue
		}
		videoLocations += len(ids)
		if videoLocations > maxScanVideos {
			return discoveryFolderIndex{}, errLocalScanLimit
		}
		index.infos[name] = info
		if key := normalizeFolderName(name); key != "" {
			index.byName[key] = append(index.byName[key], name)
		}
		for id := range ids {
			index.byVideo[id] = append(index.byVideo[id], name)
		}
	}
	return index, nil
}

func discoverDirectory(ctx context.Context, root *os.Root, name string, visited *int) (fs.FileInfo, map[string]bool, error) {
	info, err := root.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil, nil, errLocalFolderUnavailable
	}
	opened, err := root.OpenRoot(name)
	if err != nil {
		return nil, nil, errLocalFolderUnavailable
	}
	defer opened.Close()
	actual, err := opened.Stat(".")
	if err != nil || !os.SameFile(info, actual) {
		return nil, nil, errLocalFolderChanged
	}
	ids, err := discoveryVideoIDs(ctx, opened, visited)
	if err != nil {
		return nil, nil, err
	}
	current, err := root.Lstat(name)
	if err != nil || !os.SameFile(info, current) {
		return nil, nil, errLocalFolderChanged
	}
	return info, ids, nil
}

func discoveryVideoIDs(ctx context.Context, root *os.Root, visited *int) (map[string]bool, error) {
	ids := make(map[string]bool)
	pending := []string{"."}
	for len(pending) > 0 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if *visited >= maxScanEntries {
			return nil, errLocalScanLimit
		}
		name := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		children, err := readDiscoveryDirectory(ctx, root, name, ids, visited)
		if err != nil {
			return nil, err
		}
		pending = append(pending, children...)
	}
	return ids, nil
}

func readDiscoveryDirectory(ctx context.Context, root *os.Root, name string, ids map[string]bool, visited *int) ([]string, error) {
	info, err := root.Lstat(name)
	if err != nil || !info.IsDir() {
		return nil, errLocalScanRead
	}
	directory, err := root.Open(name)
	if err != nil {
		return nil, errLocalScanRead
	}
	defer directory.Close()
	opened, err := directory.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errLocalScanRead
	}
	var children []string
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entries, err := directory.ReadDir(256)
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, errLocalScanRead
		}
		*visited += len(entries)
		if *visited > maxScanEntries {
			return nil, errLocalScanLimit
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") {
				continue
			}
			if entry.IsDir() {
				children = append(children, path.Join(name, entry.Name()))
				continue
			}
			if err := collectDiscoveryVideoID(entry, ids); err != nil {
				return nil, err
			}
		}
		if errors.Is(err, io.EOF) {
			return children, nil
		}
	}
}

func collectDiscoveryVideoID(entry fs.DirEntry, ids map[string]bool) error {
	extension := path.Ext(entry.Name())
	if !entry.Type().IsRegular() || !isLocalVideoExtension(extension) {
		return nil
	}
	match := localVideoSuffix.FindStringSubmatch(strings.TrimSuffix(entry.Name(), extension))
	if len(match) == 0 || ids[match[1]] {
		return nil
	}
	info, err := entry.Info()
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errLocalScanRead
	}
	if info.Mode().IsRegular() && info.Size() > 0 {
		if len(ids) == maxScanVideos {
			return errLocalScanLimit
		}
		ids[match[1]] = true
	}
	return nil
}

func (s *Service) discoveryVideoMatches(ctx context.Context, foldersByVideo map[string][]string) (map[int64]map[string]int, error) {
	counts := make(map[int64]map[string]int)
	if len(foldersByVideo) == 0 {
		return counts, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT video.source_id, video.video_id
		FROM source_videos AS video JOIN sources AS source ON source.id=video.source_id WHERE source.local_folder=''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pairs := 0
	for rows.Next() {
		var sourceID int64
		var id string
		if err := rows.Scan(&sourceID, &id); err != nil {
			return nil, err
		}
		folders := foldersByVideo[id]
		if len(folders) == 0 {
			continue
		}
		if counts[sourceID] == nil {
			counts[sourceID] = make(map[string]int)
		}
		for _, folder := range folders {
			if counts[sourceID][folder] == 0 {
				pairs++
				if pairs > maxScanVideos {
					return nil, errLocalScanLimit
				}
			}
			counts[sourceID][folder]++
		}
	}
	return counts, rows.Err()
}

func discoveryMatch(source Source, index discoveryFolderIndex, videoCounts map[string]int) folderMatch {
	match := folderMatch{
		SourceID: source.ID, SourceName: refreshSourceName(source), SourceURL: source.URL, Kind: source.Kind,
		CurrentFolder: source.LocalFolder, Candidates: []folderCandidate{}, folderRevision: source.folderRevision,
	}
	if source.LocalFolder != "" {
		match.Status = "assigned"
		return match
	}
	candidates := make(map[string]folderCandidate, len(videoCounts))
	for folder, count := range videoCounts {
		candidates[folder] = folderCandidate{Folder: folder, MatchedBy: "video-id", VideoMatches: count}
	}
	for _, alias := range discoveryAliases(source) {
		for _, folder := range index.byName[normalizeFolderName(alias)] {
			if _, present := candidates[folder]; !present {
				candidates[folder] = folderCandidate{Folder: folder, MatchedBy: "name"}
			}
		}
	}
	for _, candidate := range candidates {
		match.Candidates = append(match.Candidates, candidate)
	}
	slices.SortFunc(match.Candidates, func(first, second folderCandidate) int {
		if first.VideoMatches != second.VideoMatches {
			return second.VideoMatches - first.VideoMatches
		}
		return strings.Compare(first.Folder, second.Folder)
	})
	switch len(match.Candidates) {
	case 0:
		match.Status = "unmatched"
	case 1:
		match.Status = "suggested"
	default:
		match.Status = "ambiguous"
	}
	return match
}

func discoveryAliases(source Source) []string {
	aliases := []string{source.Label, source.Title}
	if title := sourceVideosSuffix.ReplaceAllString(source.Title, ""); title != source.Title {
		aliases = append(aliases, title)
	}
	if source.TVDBMatch != nil {
		aliases = append(aliases, source.TVDBMatch.Title)
	}
	parsed, err := url.Parse(source.URL)
	if err != nil {
		return aliases
	}
	if source.Kind == "playlist" {
		return append(aliases, parsed.Query().Get("list"))
	}
	return append(aliases, path.Base(strings.TrimSuffix(parsed.Path, "/videos")))
}

func normalizeFolderName(name string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, norm.NFKD.String(name))
}
