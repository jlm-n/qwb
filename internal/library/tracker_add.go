package library

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

const trackerAddsPath = prefix + "/media/adds"

type TrackerDownloadRoots struct {
	Movies, TVShows string
	RecoveryContext context.Context
	ResumePending   bool
}

type trackerAddResult struct {
	ID       string `json:"id,omitempty"`
	Status   string `json:"status"`
	Hash     string `json:"hash"`
	SavePath string `json:"savePath"`
	Message  string `json:"message"`
}

type trackerAdder struct {
	search   *TrackerSearch
	client   *qbittorrent.Client
	roots    TrackerDownloadRoots
	gate     chan struct{}
	previews crossSeedPreviews
	manual   manualPreviews
	recovery *trackerAddRecovery
}

// AddHandler submits an authorized, previously selected release in stopped mode.
func (search *TrackerSearch) AddHandler(client *qbittorrent.Client, roots TrackerDownloadRoots) http.Handler {
	if roots.Movies == "" {
		roots.Movies = "/movies"
	}
	if roots.TVShows == "" {
		roots.TVShows = "/tvshows"
	}
	adder := &trackerAdder{search: search, client: client, roots: roots, gate: make(chan struct{}, 1)}
	if roots.RecoveryContext != nil && client != nil && search.jobs.writable {
		search.startAddRecovery(adder, roots.RecoveryContext, roots.ResumePending)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+trackerAddsPath, endpoint(adder.add))
	mux.HandleFunc("POST "+prefix+"/media/add-previews", endpoint(adder.previewCrossSeed))
	mux.HandleFunc("POST "+prefix+"/media/manual-add-preview", endpoint(adder.previewManual))
	mux.HandleFunc("GET "+trackerJobsPath, endpoint(adder.listJobs))
	mux.HandleFunc("GET "+trackerJobsPath+"/{id}", endpoint(adder.job))
	mux.HandleFunc("POST "+trackerJobsPath+"/{id}/{action}", endpoint(adder.recoverJob))
	return mux
}

func (adder *trackerAdder) add(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	if adder.client == nil || !adder.search.jobs.writable {
		return nil, apiError{http.StatusServiceUnavailable, "qBittorrent is unavailable."}
	}
	var body struct {
		ResultID  string `json:"resultId"`
		PreviewID string `json:"previewId"`
	}
	if err := decodeBody(r, &body); err != nil {
		return nil, err
	}
	if body.PreviewID != "" && body.ResultID == "" {
		return adder.confirmPreview(r.Context(), owner, body.PreviewID)
	}
	if body.PreviewID != "" || !trackerResultID.MatchString(body.ResultID) {
		return nil, bad("Select a tracker result to add stopped.")
	}
	if job, err := adder.search.jobs.find(r.Context(), body.ResultID); err == nil {
		if job.record.NativeOwner != owner {
			return nil, expiredTrackerSearch()
		}
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	selection, err := adder.search.Selection(owner, body.ResultID)
	if err != nil {
		return nil, err
	}
	if selection.Source.Kind == "cross-seed" {
		return nil, apiError{http.StatusConflict, "Cross-seeds require verifying their existing files before adding."}
	}
	_, data, err := adder.search.Download(r.Context(), owner, body.ResultID)
	if err != nil {
		return nil, err
	}
	manifest, err := adder.client.ParseTorrent(r.Context(), data)
	if err != nil {
		return nil, apiError{http.StatusBadGateway, "qBittorrent could not verify the torrent metadata."}
	}
	select {
	case adder.gate <- struct{}{}:
		defer func() { <-adder.gate }()
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
	if job, err := adder.search.jobs.find(r.Context(), body.ResultID); err == nil {
		if job.record.NativeOwner != owner {
			return nil, expiredTrackerSearch()
		}
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	resolved, err := adder.search.resolve(r.Context(), selection.Source)
	if err != nil {
		return nil, err
	}
	target := resolved.target.Target
	if !sameTrackerTarget(selection.Target, target) {
		return nil, apiError{http.StatusConflict, "The library match changed. Search for this title again."}
	}
	savePath, err := adder.savePath(target, manifest)
	if err != nil {
		return nil, bad("The selected download folder is invalid.")
	}
	return adder.submit(r.Context(), body.ResultID, owner, selection.Release.Name, manifest, savePath, data)
}

func sameTrackerTarget(previous, current TrackerTarget) bool {
	return previous.Kind == current.Kind && previous.TMDBID == current.TMDBID && previous.TVDBID == current.TVDBID &&
		sameCoordinate(previous.Season, current.Season) && sameCoordinate(previous.Episode, current.Episode)
}

func sameCoordinate(previous, current *int) bool {
	if previous == nil || current == nil {
		return previous == current
	}
	return *previous == *current
}

var (
	fileNameSeparators = regexp.MustCompile(`[\s\[\]()+.*^$|{}]+`)
	repeatedDot        = regexp.MustCompile(`\.+`)
	newTVRelease       = regexp.MustCompile(`(?i)^(.+?)[. ]+S(\d{1,4})(?:[. ]*E(\d{1,4}))?(?:[. ]+|$)`)
)

func normalizeReleaseFolder(value string) string {
	value = fileNameSeparators.ReplaceAllString(value, ".")
	value = repeatedDot.ReplaceAllString(value, ".")
	return strings.ReplaceAll(value, ".-.", "-")
}

func safeFolderName(title string) string {
	value := strings.Map(func(character rune) rune {
		if unicode.IsControl(character) || strings.ContainsRune("/\\:<>|\"*?", character) {
			return ' '
		}
		return character
	}, title)
	return strings.Trim(strings.Join(strings.Fields(value), " "), ". ")
}

func movieSaveFolder(name, firstFile string) string {
	if strings.Contains(firstFile, "/") {
		return ""
	}
	normalized := normalizeReleaseFolder(name)
	return safeFolderName(strings.TrimSuffix(normalized, path.Ext(normalized)))
}

func (adder *trackerAdder) savePath(target TrackerTarget, manifest qbittorrent.TorrentManifest) (string, error) {
	if len(manifest.Files) == 0 {
		return "", errors.New("torrent has no files")
	}
	name := manifest.Name
	if name == "" {
		name = manifest.Files[0]
	}
	root, folder := adder.roots.Movies, target.Folder
	switch target.Kind {
	case "show", "season", "episode":
		root = adder.roots.TVShows
		if folder == "" {
			folder = safeFolderName(target.Title)
			if folder == "" {
				return "", errors.New("invalid show folder")
			}
		}
	case "file", "folder":
		if !target.NormalizeLocation {
			if target.Root == "tvshows" {
				root = adder.roots.TVShows
			}
			break
		}
		fallthrough
	case "torrent":
		technical := newTVRelease.FindStringSubmatch(normalizeReleaseFolder(name))
		if technical == nil {
			folder = movieSaveFolder(name, manifest.Files[0])
		} else {
			root, folder = adder.roots.TVShows, safeFolderName(technical[1])
			if folder == "" {
				return "", errors.New("invalid show folder")
			}
			if technical[3] != "" {
				season, _ := strconv.Atoi(technical[2])
				seasonFolder := fmt.Sprintf("Season.%02d", season)
				if season == 0 {
					seasonFolder = "Specials"
				}
				folder = path.Join(folder, seasonFolder)
			}
		}
	case "movie":
		folder = movieSaveFolder(name, manifest.Files[0])
	default:
		return "", errors.New("no download location for this target")
	}
	if !strings.HasPrefix(root, "/") || strings.HasPrefix(root, "//") {
		return "", errors.New("invalid torrent root")
	}
	root = strings.TrimRight(root, "/")
	if root == "" {
		root = "/"
	}
	if !qbittorrent.ValidTorrentPath(root, true) || strings.TrimSpace(root) != root ||
		(folder != "" && (!qbittorrent.ValidTorrentPath(folder, false) || strings.TrimSpace(folder) != folder)) {
		return "", errors.New("invalid torrent folder")
	}
	return path.Join(root, folder), nil
}

func (adder *trackerAdder) submit(ctx context.Context, id, owner, name string, manifest qbittorrent.TorrentManifest, savePath string, data []byte) (trackerAddResult, error) {
	result := trackerAddResult{Hash: manifest.Hash, SavePath: savePath}
	if existing, err := adder.client.TorrentByHash(ctx, manifest.Hash); err != nil {
		return result, apiError{http.StatusBadGateway, "Could not check whether the torrent already exists."}
	} else if existing != nil {
		result.Status, result.SavePath, result.Message = "existing", existing.SavePath, "This torrent already exists in qBittorrent."
		return result, nil
	}
	if active, err := adder.search.jobs.activeHash(ctx, manifest.Hash); err != nil {
		return result, err
	} else if active {
		return result, apiError{http.StatusConflict, "An earlier confirmation already uses this torrent. Check Add history."}
	}
	job, err := adder.reserveJob(ctx, id, owner, name, savePath, manifest)
	if err != nil {
		return result, err
	}
	defer func() { adder.scheduleJob(job) }()
	if err := adder.client.AddStoppedTorrent(ctx, data, manifest.Hash, savePath); err != nil {
		if existing, _ := adder.client.TorrentByHash(ctx, manifest.Hash); existing != nil {
			return adder.complete(ctx, &job, "needs-review", "qBittorrent lists this torrent but did not confirm the stopped upload.", existing.SavePath)
		}
		return job.outcome(), nil
	}
	job.record.Acknowledged = true
	if err := adder.saveJob(ctx, &job); err != nil {
		return result, err
	}

	placement := adder.waitForPlacement(ctx, manifest.Hash)
	if placement == nil {
		return job.outcome(), nil
	}
	if !placementMatches(placement, manifest, savePath) {
		return adder.complete(ctx, &job, "needs-review", "qBittorrent reports a different destination, file list, or stopped state.", placement.SavePath)
	}
	if err := adder.client.SetTorrentLocation(ctx, manifest.Hash, savePath); err != nil {
		return adder.complete(ctx, &job, "needs-review", "qBittorrent could not confirm the download location.", "")
	}
	job.record.LocationSet = true
	if err := adder.saveJob(ctx, &job); err != nil {
		return result, err
	}
	placement = adder.waitForPlacement(ctx, manifest.Hash)
	if placement == nil {
		return job.outcome(), nil
	} else if !placementMatches(placement, manifest, savePath) {
		return adder.complete(ctx, &job, "needs-review", "qBittorrent reports a different destination, file list, or stopped state.", placement.SavePath)
	}
	return adder.complete(ctx, &job, "added", "Torrent added to qBittorrent and left stopped.", savePath)
}

func (adder *trackerAdder) complete(ctx context.Context, job *storedTrackerJob, status, message, savePath string) (trackerAddResult, error) {
	err := adder.finishJob(ctx, job, status, message, savePath)
	return job.outcome(), err
}

func (adder *trackerAdder) waitForPlacement(ctx context.Context, hash string) *qbittorrent.TorrentPlacement {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	for {
		placement, err := adder.client.TorrentByHash(ctx, hash)
		if err == nil && placement != nil && len(placement.Files) > 0 && !placementChanging(placement.State) {
			return placement
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(150 * time.Millisecond):
		}
	}
}

func placementChanging(state string) bool {
	switch state {
	case "", "checkingResumeData", "checkingDL", "checkingUP", "moving":
		return true
	default:
		return false
	}
}

func placementMatches(placement *qbittorrent.TorrentPlacement, manifest qbittorrent.TorrentManifest, savePath string) bool {
	actualPath := strings.TrimRight(placement.SavePath, "/")
	if actualPath == "" {
		actualPath = "/"
	}
	if !placement.Stopped() || actualPath != savePath {
		return false
	}
	actual, expected := slices.Clone(placement.Files), slices.Clone(manifest.Files)
	slices.Sort(actual)
	slices.Sort(expected)
	return slices.Equal(actual, expected)
}
