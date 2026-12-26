package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
	"golang.org/x/text/unicode/norm"
)

const (
	maxManualFile  = 8 << 20
	maxManualCache = 40 << 20
)

type manualPreview struct {
	id, owner, root string
	start, existing bool
	name            string
	expires         time.Time
	plan            trackerAddPlan
	data            []byte
}

type manualPreviews struct {
	mu      sync.Mutex
	entries map[string]manualPreview
}

func (adder *trackerAdder) previewManual(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	if adder.client == nil || !adder.search.jobs.writable {
		return nil, apiError{http.StatusServiceUnavailable, "Verified torrent uploads are unavailable."}
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(query["name"]) != 1 || len(query["savePath"]) != 1 || len(query["layout"]) != 1 || len(query["start"]) != 1 {
		return nil, bad("Enter a destination and layout for the .torrent file.")
	}
	name, savePath, layout, start := query.Get("name"), query.Get("savePath"), query.Get("layout"), query.Get("start")
	if name == "" || utf8.RuneCountInString(name) > 255 || strings.IndexFunc(name, unicode.IsControl) >= 0 ||
		len(savePath) > 4096 || (layout != "Original" && layout != "NoSubfolder" && layout != "Subfolder") ||
		(start != "0" && start != "1") {
		return nil, bad("Enter a destination and layout for the .torrent file.")
	}
	root, absolute, relative, err := adder.manualRoot(savePath)
	if err != nil {
		return nil, err
	}
	if r.ContentLength > maxManualFile {
		return nil, apiError{http.StatusRequestEntityTooLarge, "The .torrent file exceeds the upload limit."}
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxManualFile+1))
	if err != nil || len(data) == 0 {
		return nil, bad("Select a readable .torrent file.")
	}
	if len(data) > maxManualFile {
		return nil, apiError{http.StatusRequestEntityTooLarge, "The .torrent file exceeds the upload limit."}
	}
	manifest, err := adder.client.ParseTorrent(r.Context(), data)
	if err != nil {
		return nil, bad("qBittorrent could not verify the uploaded torrent and its file paths.")
	}
	release := trackers.Candidate{ID: opaqueTrackerID(), Tracker: "Manual upload", Name: name}
	id := opaqueTrackerID()
	now := adder.search.now()
	preview := manualPreview{id: id, owner: owner, root: root, start: start == "1", name: name,
		expires: now.Add(crossSeedPreviewTTL), data: data}
	existing, err := adder.client.TorrentByHash(r.Context(), manifest.Hash)
	if err != nil {
		return nil, apiError{http.StatusBadGateway, "Could not check whether the torrent already exists."}
	}
	if existing != nil {
		preview.plan = trackerAddPlan{Hash: manifest.Hash, SavePath: existing.SavePath}
		preview.existing, preview.data = true, nil
		adder.manual.put(preview, now)
		return crossSeedPreviewView{ID: id, Release: release, SavePath: existing.SavePath,
			Paths: []string{}, Warnings: []string{}, Existing: true}, nil
	}
	files, err := manualLayout(layout, manifest.Files)
	if err != nil {
		return nil, err
	}
	plan := trackerAddPlan{Hash: manifest.Hash, SavePath: absolute, RelativeDirectory: relative,
		ContentLayout: layout, Files: files, Paths: make([]string, len(files)), Warnings: []string{}}
	for i, file := range files {
		plan.Paths[i] = path.Join(absolute, file)
	}
	preview.plan = plan
	if err := adder.verifyManualDestination(r.Context(), root, &preview.plan, "", true); err != nil {
		return nil, err
	}
	adder.manual.put(preview, now)
	return crossSeedPreviewView{ID: id, Release: release, SavePath: absolute, Paths: plan.Paths, Warnings: plan.Warnings}, nil
}

func (previews *manualPreviews) put(preview manualPreview, now time.Time) {
	previews.mu.Lock()
	defer previews.mu.Unlock()
	if previews.entries == nil {
		previews.entries = make(map[string]manualPreview)
	}
	size := len(preview.data)
	for id, entry := range previews.entries {
		if !entry.expires.After(now) {
			delete(previews.entries, id)
		} else {
			size += len(entry.data)
		}
	}
	for len(previews.entries) >= maxCrossSeedPreviews || size > maxManualCache {
		var oldest manualPreview
		for _, entry := range previews.entries {
			if oldest.id == "" || entry.expires.Before(oldest.expires) {
				oldest = entry
			}
		}
		size -= len(oldest.data)
		delete(previews.entries, oldest.id)
	}
	previews.entries[preview.id] = preview
}

func (previews *manualPreviews) get(owner, id string, now time.Time) (manualPreview, bool) {
	previews.mu.Lock()
	defer previews.mu.Unlock()
	value, ok := previews.entries[id]
	return value, ok && value.owner == owner && value.expires.After(now)
}

func (previews *manualPreviews) remove(id string) {
	previews.mu.Lock()
	defer previews.mu.Unlock()
	delete(previews.entries, id)
}

func (adder *trackerAdder) manualRoot(savePath string) (root, absolute, relative string, err error) {
	if !strings.HasPrefix(savePath, "/") || strings.HasPrefix(savePath, "//") || strings.TrimSpace(savePath) != savePath {
		return "", "", "", bad("Enter an absolute save path inside a configured library mount.")
	}
	absolute = strings.TrimRight(savePath, "/")
	if absolute == "" {
		absolute = "/"
	}
	if !qbittorrent.ValidTorrentPath(absolute, true) {
		return "", "", "", bad("The save path contains unsafe path segments.")
	}
	longest := 0
	for _, mapping := range []struct{ id, base string }{{"movies", adder.roots.Movies}, {"tvshows", adder.roots.TVShows}} {
		base := strings.TrimRight(mapping.base, "/")
		if base == "" && mapping.base == "/" {
			base = "/"
		}
		if !qbittorrent.ValidTorrentPath(base, true) {
			continue
		}
		if (absolute == base || strings.HasPrefix(absolute, strings.TrimRight(base, "/")+"/")) && len(base) > longest {
			longest, root = len(base), mapping.id
			relative = strings.TrimPrefix(strings.TrimPrefix(absolute, base), "/")
		}
	}
	if root == "" {
		return "", "", "", apiError{http.StatusConflict, "Choose a save path inside a configured library mount to verify it."}
	}
	return root, absolute, relative, nil
}

func manualLayout(layout string, files []string) ([]string, error) {
	if len(files) == 0 {
		return nil, bad("The torrent contains no files.")
	}
	root, _, common := strings.Cut(files[0], "/")
	for _, file := range files {
		common = common && strings.HasPrefix(file, root+"/")
	}
	planned := slices.Clone(files)
	switch {
	case layout == "NoSubfolder" && common:
		for i, file := range planned {
			planned[i] = strings.TrimPrefix(file, root+"/")
		}
	case layout == "Subfolder" && !common:
		folder := strings.TrimSuffix(files[0], path.Ext(files[0]))
		if !qbittorrent.ValidTorrentPath(folder, false) {
			return nil, bad("The torrent cannot use a valid root folder.")
		}
		for i, file := range planned {
			planned[i] = path.Join(folder, file)
		}
	}
	return planned, nil
}

func openManualRoot(mapping MediaPath) (*os.Root, string, string, error) {
	absolute := filepath.Clean(mapping.LocalPath)
	if !filepath.IsAbs(absolute) {
		return nil, "", "", errors.New("The local library root is unavailable.")
	}
	info, err := os.Lstat(absolute)
	if err != nil || !info.IsDir() {
		return nil, "", "", errors.New("The local library root is unavailable.")
	}
	canonical, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return nil, "", "", errors.New("The local library root is unavailable.")
	}
	opened, err := os.OpenRoot(canonical)
	if err != nil {
		return nil, "", "", errors.New("The local library root is unavailable.")
	}
	rootInfo, err := opened.Stat(".")
	if err != nil || !os.SameFile(info, rootInfo) {
		_ = opened.Close()
		return nil, "", "", errors.New("The local library root changed while it was inspected.")
	}
	identity, _ := volumeID(rootInfo)
	if identity == "" {
		_ = opened.Close()
		return nil, "", "", errors.New("The local library root identity could not be verified.")
	}
	if mapping.Marker != "" {
		if !markerCurrent(canonical, mapping.Marker) {
			_ = opened.Close()
			return nil, "", "", errors.New("The library root marker is unavailable.")
		}
		marker, err := opened.Lstat(filepath.FromSlash(mapping.Marker))
		if err != nil || !marker.Mode().IsRegular() {
			_ = opened.Close()
			return nil, "", "", errors.New("The library root marker is unavailable.")
		}
		markerID, _ := volumeID(marker)
		if markerID == "" {
			_ = opened.Close()
			return nil, "", "", errors.New("The library root marker could not be verified.")
		}
		identity += ":" + markerID
	}
	return opened, canonical, identity, nil
}

func verifyManualFiles(root *os.Root, relative string, files []string) error {
	directories := map[string]bool{".": true}
	for _, file := range files {
		target := path.Join(relative, file)
		if !qbittorrent.ValidTorrentPath(file, false) || !qbittorrent.ValidTorrentPath(target, false) {
			return errors.New("The torrent contains an unsafe destination file.")
		}
		parts := strings.Split(target, "/")
		parent := "."
		exists := true
		for _, part := range parts[:len(parts)-1] {
			parent = path.Join(parent, part)
			if present, checked := directories[parent]; checked {
				exists = present
			} else {
				info, err := root.Lstat(filepath.FromSlash(parent))
				switch {
				case errors.Is(err, fs.ErrNotExist):
					exists = false
				case err != nil || !info.IsDir():
					return errors.New("A destination directory is blocked or is a symbolic link.")
				}
				directories[parent] = exists
			}
			if !exists {
				break
			}
		}
		if !exists {
			continue
		}
		for _, filename := range []string{target, target + ".!qB"} {
			if _, err := root.Lstat(filepath.FromSlash(filename)); err == nil {
				return errors.New("A file or partial download already exists at the torrent destination.")
			} else if !errors.Is(err, fs.ErrNotExist) {
				return errors.New("The torrent destination could not be verified.")
			}
		}
	}
	return nil
}

func (adder *trackerAdder) verifyManualDestination(ctx context.Context, expectedRoot string, plan *trackerAddPlan, exceptJob string, preview bool) error {
	root, savePath, relative, err := adder.manualRoot(plan.SavePath)
	if err != nil {
		return err
	}
	if root != expectedRoot || savePath != plan.SavePath || relative != plan.RelativeDirectory || len(plan.Files) != len(plan.Paths) {
		return apiError{http.StatusConflict, "The configured torrent destination changed. Preview the upload again."}
	}
	for i, file := range plan.Files {
		if path.Join(savePath, file) != plan.Paths[i] {
			return apiError{http.StatusConflict, "A torrent file no longer maps to the previewed destination."}
		}
	}
	mapping := adder.search.library.analysisMapping(root)
	configured := adder.roots.Movies
	if root == "tvshows" {
		configured = adder.roots.TVShows
	}
	if mapping.TorrentPath == "" || path.Clean(mapping.TorrentPath) != path.Clean(configured) {
		return apiError{http.StatusConflict, "The qBittorrent library mount does not match the local library configuration."}
	}
	opened, canonical, identity, err := openManualRoot(mapping)
	if err != nil {
		return apiError{http.StatusConflict, err.Error()}
	}
	defer opened.Close()
	local := filepath.Join(canonical, filepath.FromSlash(relative))
	if preview {
		plan.LocalDirectory, plan.RootIdentity = local, identity
	} else if plan.LocalDirectory != local || plan.RootIdentity != identity {
		return apiError{http.StatusConflict, "The local library root or mount changed. Preview the torrent again."}
	}
	if err := verifyManualFiles(opened, relative, plan.Files); err != nil {
		return apiError{http.StatusConflict, err.Error()}
	}
	if reserved, err := adder.search.jobs.reservedPaths(ctx, exceptJob, plan.Paths); err != nil {
		return err
	} else if reserved {
		return apiError{http.StatusConflict, "Another pending confirmation uses part of this destination."}
	}
	if occupied, err := adder.client.DestinationOccupied(ctx, plan.Hash, plan.Paths); err != nil {
		return apiError{http.StatusBadGateway, "Could not verify the current torrent destinations in qBittorrent."}
	} else if occupied {
		return apiError{http.StatusConflict, "Another torrent in qBittorrent uses part of this destination."}
	}
	return nil
}

func (store trackerJobStore) reservedPaths(ctx context.Context, except string, paths []string) (bool, error) {
	rows, err := store.db.QueryContext(ctx, `
		SELECT record FROM torrent_add_requests WHERE id != ?
		AND COALESCE(json_extract(record, '$.outcome.status'), 'pending') IN ('pending', 'needs-review', 'stopped')
	`, except)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var encoded string
		if err := rows.Scan(&encoded); err != nil {
			return false, err
		}
		var record struct {
			Plan         trackerAddPlan `json:"plan"`
			DownloadPath string         `json:"downloadPath"`
		}
		if err := json.Unmarshal([]byte(encoded), &record); err != nil {
			return false, err
		}
		reserved := slices.Clone(record.Plan.Paths)
		if record.DownloadPath != "" {
			for _, file := range record.Plan.Files {
				reserved = append(reserved, path.Join(record.DownloadPath, file))
			}
		}
		for _, first := range paths {
			first = strings.ToLower(norm.NFC.String(first))
			for _, second := range reserved {
				second = strings.ToLower(norm.NFC.String(second))
				if first == second || strings.HasPrefix(first, second+"/") || strings.HasPrefix(second, first+"/") {
					return true, nil
				}
			}
		}
	}
	return false, rows.Err()
}

func (adder *trackerAdder) confirmPreview(ctx context.Context, owner, id string) (trackerAddResult, error) {
	if !trackerResultID.MatchString(id) {
		return trackerAddResult{}, bad("Select a valid torrent preview.")
	}
	if job, err := adder.search.jobs.find(ctx, id); err == nil {
		if job.record.NativeOwner != owner || !(job.record.NativeManual || job.record.NativeCrossSeed) {
			return trackerAddResult{}, absent("This torrent confirmation is unavailable.")
		}
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return trackerAddResult{}, err
	}
	if preview, ok := adder.manual.get(owner, id, adder.search.now()); ok {
		return adder.confirmManual(ctx, preview)
	}
	return adder.addCrossSeed(ctx, owner, id)
}

func (adder *trackerAdder) confirmManual(ctx context.Context, preview manualPreview) (trackerAddResult, error) {
	select {
	case adder.gate <- struct{}{}:
		defer func() { <-adder.gate }()
	case <-ctx.Done():
		return trackerAddResult{}, ctx.Err()
	}
	if job, err := adder.search.jobs.find(ctx, preview.id); err == nil {
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return trackerAddResult{}, err
	}
	plan := preview.plan
	existing, err := adder.client.TorrentByHash(ctx, plan.Hash)
	if err != nil {
		return trackerAddResult{}, apiError{http.StatusBadGateway, "Could not check whether the torrent already exists."}
	}
	if existing != nil {
		return trackerAddResult{Status: "existing", Hash: plan.Hash, SavePath: existing.SavePath, Message: "This torrent already exists in qBittorrent."}, nil
	}
	if preview.existing {
		return trackerAddResult{}, apiError{http.StatusConflict, "The torrent was removed after the preview. Preview the upload again."}
	}
	if err := adder.verifyManualDestination(ctx, preview.root, &plan, "", false); err != nil {
		return trackerAddResult{}, err
	}
	if active, err := adder.search.jobs.activeHash(ctx, plan.Hash); err != nil {
		return trackerAddResult{}, err
	} else if active {
		return trackerAddResult{}, apiError{http.StatusConflict, "An earlier confirmation already uses this torrent. Check Add history."}
	}
	at := adder.search.now().UnixMilli()
	job := storedTrackerJob{id: preview.id, name: preview.name, record: trackerAddRecord{
		Plan: plan, NativeOwner: preview.owner, NativeManual: true, Manual: true, RootID: &preview.root,
		Start: preview.start, CreatedAt: &at, UpdatedAt: &at,
	}}
	if err := adder.search.jobs.create(ctx, &job); err != nil {
		return trackerAddResult{}, err
	}
	defer func() { adder.scheduleJob(job) }()
	adder.manual.remove(preview.id)
	if err := adder.client.AddStoppedWithLayout(ctx, preview.data, plan.Hash, plan.SavePath, plan.ContentLayout); err != nil {
		return adder.complete(ctx, &job, "needs-review", "Could not confirm the stopped upload. Check its status before retrying.", "")
	}
	job.record.Acknowledged = true
	if err := adder.saveJob(ctx, &job); err != nil {
		return trackerAddResult{}, err
	}
	check, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	for {
		if err := adder.checkManual(check, &job, true, false); err != nil || job.record.Outcome != nil {
			return job.outcome(), nil
		}
		select {
		case <-check.Done():
			return job.outcome(), nil
		case <-time.After(150 * time.Millisecond):
		}
	}
}

func (adder *trackerAdder) checkManual(ctx context.Context, job *storedTrackerJob, allowStart, retry bool) error {
	plan := job.record.Plan
	placement, err := adder.client.TorrentByHash(ctx, plan.Hash)
	if err != nil {
		return apiError{http.StatusBadGateway, "Could not check the upload status in qBittorrent."}
	}
	if placement == nil || len(placement.Files) == 0 || placementChanging(placement.State) {
		if adder.jobAge(*job) >= addSettleTime || retry {
			return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed the torrent and its files.", "")
		}
		return nil
	}
	if job.record.StartSent != nil {
		if manualPlacementMatches(placement, plan, false) && activeTransfer(placement.State) {
			return adder.finishJob(ctx, job, "added", "qBittorrent reports that the torrent has started.", plan.SavePath)
		}
		if adder.search.now().Sub(time.UnixMilli(*job.record.StartSent)) < addSettleTime {
			return nil
		}
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed that the torrent started.", placement.SavePath)
	}
	if !manualPlacementMatches(placement, plan, true) {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent reports a different destination, file list, or stopped state.", placement.SavePath)
	}
	if !job.record.Acknowledged && !retry {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent lists this torrent but did not confirm the stopped upload.", placement.SavePath)
	}
	if !job.record.Start {
		return adder.finishJob(ctx, job, "added", "Torrent added to qBittorrent and left stopped.", plan.SavePath)
	}
	if !allowStart {
		return adder.finishJob(ctx, job, "needs-review", "The torrent is stopped at the verified destination. Use Check status to start it.", plan.SavePath)
	}
	if job.record.RootID == nil {
		return apiError{http.StatusConflict, "The torrent's library mount is unavailable."}
	}
	if err := adder.verifyManualDestination(ctx, *job.record.RootID, &plan, job.id, false); err != nil {
		return adder.finishJob(ctx, job, "stopped", err.Error(), plan.SavePath)
	}
	at := adder.search.now().UnixMilli()
	job.record.Acknowledged, job.record.StartSent, job.record.Outcome = true, &at, nil
	if err := adder.saveJob(ctx, job); err != nil {
		return err
	}
	if err := adder.client.StartTorrent(ctx, plan.Hash); err != nil {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent did not acknowledge start. Check its current state before retrying.", "")
	}
	return nil
}

func manualPlacementMatches(placement *qbittorrent.TorrentPlacement, plan trackerAddPlan, stopped bool) bool {
	if placement.AutoTMM == nil || *placement.AutoTMM || placement.DownloadPath == nil || *placement.DownloadPath != "" ||
		path.Clean(placement.SavePath) != plan.SavePath || (stopped && !placement.Stopped()) {
		return false
	}
	actual, expected := slices.Clone(placement.Files), slices.Clone(plan.Files)
	slices.Sort(actual)
	slices.Sort(expected)
	return slices.Equal(actual, expected)
}

func activeTransfer(state string) bool {
	if activeSeed(state) {
		return true
	}
	switch state {
	case "downloading", "stalledDL", "queuedDL", "forcedDL":
		return true
	default:
		return false
	}
}
