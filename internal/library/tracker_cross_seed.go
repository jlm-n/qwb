package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
	"github.com/jlm-n/qwb/internal/trackers"
)

const (
	crossSeedPreviewTTL       = 15 * time.Minute
	maxCrossSeedPreviews      = 20
	crossSeedObservationGrace = 15 * time.Second
	crossSeedCheckTimeout     = 12 * time.Hour
)

type crossSeedPreview struct {
	id, owner, sourceResult string
	expires                 time.Time
	plan                    trackerAddPlan
	candidate               trackers.Candidate
	existing                bool
}

type crossSeedPreviews struct {
	mu      sync.Mutex
	entries map[string]crossSeedPreview
}

type crossSeedPreviewView struct {
	ID       string             `json:"id"`
	Release  trackers.Candidate `json:"release"`
	SavePath string             `json:"savePath"`
	Paths    []string           `json:"paths"`
	Warnings []string           `json:"warnings"`
	Existing bool               `json:"existing"`
}

func (adder *trackerAdder) previewCrossSeed(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	if adder.client == nil || !adder.search.jobs.writable {
		return nil, apiError{http.StatusServiceUnavailable, "qBittorrent cross-seeding is unavailable."}
	}
	var body struct {
		ResultID string `json:"resultId"`
	}
	if err := decodeBody(r, &body); err != nil {
		return nil, err
	}
	selection, err := adder.search.Selection(owner, body.ResultID)
	if err != nil {
		return nil, err
	}
	if selection.Source.Kind != "cross-seed" {
		return nil, apiError{http.StatusConflict, "This preview is available for cross-seeds. Use Add stopped for this release."}
	}
	ctx := r.Context()
	if err := adder.client.CrossSeedSettings(ctx); err != nil {
		return nil, apiError{http.StatusConflict, err.Error()}
	}
	current, err := adder.search.resolve(ctx, selection.Source)
	if err != nil {
		return nil, err
	}
	if !adder.search.engine.CanCrossSeedTo(selection.Release.Tracker, current.request.ExistingTrackerHosts) {
		return nil, apiError{http.StatusConflict, "The original torrent or one of its copies already uses this tracker, or the tracker is unsupported for cross-seeding."}
	}
	_, data, err := adder.search.Download(ctx, owner, body.ResultID)
	if err != nil {
		return nil, err
	}
	manifest, err := adder.client.ParseTorrent(ctx, data)
	if err != nil {
		return nil, apiError{http.StatusBadGateway, "qBittorrent could not verify the torrent metadata."}
	}
	if manifest.Hash == selection.Source.Hash || len(manifest.Members) == 0 || len(manifest.Members) != len(manifest.Files) {
		return nil, apiError{http.StatusConflict, "The cross-seed must contain distinct torrent metadata and known file sizes."}
	}
	source, err := adder.client.TorrentByHash(ctx, selection.Source.Hash)
	if err != nil {
		return nil, apiError{http.StatusBadGateway, "Could not read the original torrent from qBittorrent."}
	}
	if !validCrossSeedSource(source) {
		return nil, apiError{http.StatusConflict, "The original torrent and all of its files must be complete."}
	}
	var files []string
	var members []qbittorrent.TorrentMember
	var layout string
	for _, candidate := range []string{"Original", "NoSubfolder", "Subfolder"} {
		paths, planned := crossSeedLayout(manifest, candidate)
		if sameMembers(planned, source.Members) {
			files, members, layout = paths, planned, candidate
			break
		}
	}
	if layout == "" {
		return nil, apiError{http.StatusConflict, "The candidate must have the same file paths and sizes as a complete original torrent."}
	}
	existing, err := adder.client.TorrentByHash(ctx, manifest.Hash)
	if err != nil {
		return nil, apiError{http.StatusBadGateway, "Could not check whether the candidate is already in qBittorrent."}
	}
	paths := make([]string, len(files))
	for i, file := range files {
		paths[i] = path.Join(source.SavePath, file)
	}
	savePath := strings.TrimRight(source.SavePath, "/")
	if savePath == "" {
		savePath = "/"
	}
	plan := trackerAddPlan{
		Hash: manifest.Hash, SourceHash: selection.Source.Hash, Tracker: selection.Release.Tracker,
		SavePath: savePath, ContentLayout: layout, Files: files, Members: members, Paths: paths,
		Warnings: make([]string, 0),
	}
	id := opaqueTrackerID()
	now := adder.search.now()
	adder.previews.put(crossSeedPreview{
		id: id, owner: owner, sourceResult: body.ResultID, expires: now.Add(crossSeedPreviewTTL),
		plan: plan, candidate: selection.Release, existing: existing != nil,
	}, now)
	if existing != nil {
		paths, savePath = make([]string, 0), existing.SavePath
	}
	return crossSeedPreviewView{
		ID: id, Release: selection.Release, SavePath: savePath, Paths: paths, Warnings: plan.Warnings, Existing: existing != nil,
	}, nil
}

func (previews *crossSeedPreviews) put(preview crossSeedPreview, now time.Time) {
	previews.mu.Lock()
	defer previews.mu.Unlock()
	if previews.entries == nil {
		previews.entries = make(map[string]crossSeedPreview)
	}
	var earliest time.Time
	var oldest string
	for id, entry := range previews.entries {
		if !entry.expires.After(now) {
			delete(previews.entries, id)
			continue
		}
		if oldest == "" || entry.expires.Before(earliest) {
			earliest, oldest = entry.expires, id
		}
	}
	if len(previews.entries) >= maxCrossSeedPreviews {
		delete(previews.entries, oldest)
	}
	previews.entries[preview.id] = preview
}

func (previews *crossSeedPreviews) get(owner, id string, now time.Time) (crossSeedPreview, bool) {
	previews.mu.Lock()
	defer previews.mu.Unlock()
	value, exists := previews.entries[id]
	return value, exists && value.owner == owner && value.expires.After(now)
}

func (adder *trackerAdder) addCrossSeed(ctx context.Context, owner, id string) (trackerAddResult, error) {
	if !trackerResultID.MatchString(id) {
		return trackerAddResult{}, bad("Select a valid cross-seed preview.")
	}
	if job, err := adder.search.jobs.find(ctx, id); err == nil {
		if job.record.NativeOwner != owner || !job.record.NativeCrossSeed {
			return trackerAddResult{}, absent("This cross-seed confirmation is unavailable.")
		}
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return trackerAddResult{}, err
	}
	preview, exists := adder.previews.get(owner, id, adder.search.now())
	if !exists {
		return trackerAddResult{}, expiredTrackerSearch()
	}
	_, data, err := adder.search.Download(ctx, owner, preview.sourceResult)
	if err != nil {
		return trackerAddResult{}, err
	}
	manifest, err := adder.client.ParseTorrent(ctx, data)
	_, members := crossSeedLayout(manifest, preview.plan.ContentLayout)
	if err != nil || manifest.Hash != preview.plan.Hash || !sameMembers(members, preview.plan.Members) {
		return trackerAddResult{}, apiError{http.StatusConflict, "The tracker torrent changed. Preview the cross-seed again."}
	}
	select {
	case adder.gate <- struct{}{}:
		defer func() { <-adder.gate }()
	case <-ctx.Done():
		return trackerAddResult{}, ctx.Err()
	}
	if job, err := adder.search.jobs.find(ctx, id); err == nil {
		if job.record.NativeOwner != owner || !job.record.NativeCrossSeed {
			return trackerAddResult{}, absent("This cross-seed confirmation is unavailable.")
		}
		return job.outcome(), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return trackerAddResult{}, err
	}
	if existing, err := adder.client.TorrentByHash(ctx, manifest.Hash); err != nil {
		return trackerAddResult{}, apiError{http.StatusBadGateway, "Could not check whether the candidate is already in qBittorrent."}
	} else if existing != nil {
		return trackerAddResult{Status: "existing", Hash: manifest.Hash, SavePath: existing.SavePath, Message: "This torrent already exists in qBittorrent."}, nil
	}
	if preview.existing {
		return trackerAddResult{}, apiError{http.StatusConflict, "The torrent was removed after the preview. Preview the cross-seed again."}
	}
	if err := adder.verifyCrossSeedSource(ctx, preview.plan); err != nil {
		return trackerAddResult{}, err
	}
	if active, err := adder.search.jobs.activeHash(ctx, manifest.Hash); err != nil {
		return trackerAddResult{}, err
	} else if active {
		return trackerAddResult{}, apiError{http.StatusConflict, "An earlier confirmation already uses this torrent. Check Add history."}
	}
	at := adder.search.now().UnixMilli()
	job := storedTrackerJob{id: id, name: preview.candidate.Name, record: trackerAddRecord{
		Plan: preview.plan, NativeOwner: owner, NativeCrossSeed: true, CreatedAt: &at, UpdatedAt: &at,
	}}
	if err := adder.search.jobs.create(ctx, &job); err != nil {
		return trackerAddResult{}, err
	}
	defer func() { adder.scheduleJob(job) }()
	if err := adder.client.AddStoppedCrossSeed(ctx, data, manifest.Hash, preview.plan.SavePath, preview.plan.ContentLayout); err != nil {
		return adder.complete(ctx, &job, "needs-review", "Could not confirm the stopped cross-seed upload. Check its status before retrying.", "")
	}
	job.record.Acknowledged = true
	if err := adder.saveJob(ctx, &job); err != nil {
		return trackerAddResult{}, err
	}
	check, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	for {
		if err := adder.checkCrossSeed(check, &job, true, false); err != nil {
			return job.outcome(), nil
		}
		if job.record.Outcome != nil {
			return job.outcome(), nil
		}
		select {
		case <-check.Done():
			return job.outcome(), nil
		case <-time.After(150 * time.Millisecond):
		}
	}
}

func crossSeedLayout(manifest qbittorrent.TorrentManifest, layout string) ([]string, []qbittorrent.TorrentMember) {
	if len(manifest.Files) == 0 || len(manifest.Files) != len(manifest.Members) {
		return nil, nil
	}
	paths, err := manualLayout(layout, manifest.Files)
	if err != nil {
		return nil, nil
	}
	members := make([]qbittorrent.TorrentMember, len(paths))
	for i, file := range paths {
		member := manifest.Members[i]
		if member.Path != manifest.Files[i] || member.Size <= 0 {
			return nil, nil
		}
		member.Path = file
		members[i] = member
	}
	return paths, members
}

func sameMembers(expected, actual []qbittorrent.TorrentMember) bool {
	if len(expected) == 0 || len(expected) != len(actual) {
		return false
	}
	sizes := make(map[string]int64, len(actual))
	for _, file := range actual {
		sizes[file.Path] = file.Size
	}
	if len(sizes) != len(expected) {
		return false
	}
	for _, file := range expected {
		if file.Size <= 0 || sizes[file.Path] != file.Size {
			return false
		}
	}
	return true
}

func completePayload(torrent *qbittorrent.TorrentPlacement) bool {
	if !torrent.AtomicMembers || torrent.Progress == nil || *torrent.Progress != 1 ||
		torrent.AmountLeft == nil || *torrent.AmountLeft != 0 || torrent.Completed == nil || len(torrent.Members) == 0 {
		return false
	}
	var total int64
	for _, file := range torrent.Members {
		if file.Priority <= 0 || file.Progress != 1 || file.Size <= 0 || file.Size > math.MaxInt64-total {
			return false
		}
		total += file.Size
	}
	return total == *torrent.Completed
}

func storageMatches(torrent *qbittorrent.TorrentPlacement) bool {
	if len(torrent.Files) == 0 || !qbittorrent.ValidTorrentPath(strings.TrimRight(torrent.SavePath, "/"), true) && torrent.SavePath != "/" ||
		torrent.ContentPath == nil {
		return false
	}
	root, _, inFolder := strings.Cut(torrent.Files[0], "/")
	if !inFolder {
		root = ""
	}
	for _, file := range torrent.Files {
		if !strings.HasPrefix(file, root+"/") {
			root = ""
			break
		}
	}
	relative := root
	if len(torrent.Files) == 1 {
		relative = torrent.Files[0]
	}
	if *torrent.ContentPath != path.Join(torrent.SavePath, relative) {
		return false
	}
	if torrent.RootPath == nil {
		return true
	}
	if root == "" {
		return *torrent.RootPath == ""
	}
	return *torrent.RootPath == path.Join(torrent.SavePath, root)
}

func validCrossSeedSource(source *qbittorrent.TorrentPlacement) bool {
	if source == nil {
		return false
	}
	switch source.State {
	case "uploading", "stalledUP", "queuedUP", "forcedUP", "stoppedUP", "pausedUP":
		return completePayload(source) && storageMatches(source)
	default:
		return false
	}
}

func validCrossSeedDestination(plan trackerAddPlan, destination *qbittorrent.TorrentPlacement) bool {
	if destination == nil || !destination.AtomicMembers || destination.AutoTMM == nil || *destination.AutoTMM ||
		destination.DownloadPath == nil || *destination.DownloadPath != "" || destination.ShareLimitAction != "Stop" ||
		path.Clean(destination.SavePath) != plan.SavePath || !sameMembers(plan.Members, destination.Members) || !storageMatches(destination) {
		return false
	}
	for _, file := range destination.Members {
		if file.Priority <= 0 {
			return false
		}
	}
	return true
}

func (adder *trackerAdder) verifyCrossSeedSource(ctx context.Context, plan trackerAddPlan) error {
	if err := adder.client.CrossSeedSettings(ctx); err != nil {
		return apiError{http.StatusConflict, err.Error()}
	}
	source, err := adder.client.TorrentByHash(ctx, plan.SourceHash)
	if err != nil || !validCrossSeedSource(source) || path.Clean(source.SavePath) != plan.SavePath || !sameMembers(plan.Members, source.Members) {
		return apiError{http.StatusConflict, "The original torrent changed or is no longer complete at the verified destination."}
	}
	hosts, err := adder.crossSeedHosts(ctx, plan.SourceHash, plan.Hash)
	if err != nil || !adder.search.engine.CanCrossSeedTo(plan.Tracker, hosts) {
		return apiError{http.StatusConflict, "The original torrent no longer has a distinct tracker and verified source."}
	}
	return nil
}

func (adder *trackerAdder) crossSeedHosts(ctx context.Context, source, candidate string) ([]string, error) {
	if adder.search.torrents == nil {
		return nil, errors.New("qBittorrent torrent data is unavailable")
	}
	snapshot, err := adder.search.torrents.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	var name string
	if err := json.Unmarshal(snapshot.Torrents[source]["name"], &name); err != nil || name == "" {
		return nil, errors.New("the original torrent is unavailable")
	}
	var hosts []string
	related := make(map[string]bool)
	for hash, fields := range snapshot.Torrents {
		if strings.EqualFold(hash, candidate) {
			continue
		}
		var title, tracker string
		_ = json.Unmarshal(fields["name"], &title)
		if strings.EqualFold(title, name) {
			related[strings.ToLower(hash)] = true
			_ = json.Unmarshal(fields["tracker"], &tracker)
			if tracker != "" {
				hosts = append(hosts, tracker)
			}
		}
	}
	for tracker, hashes := range snapshot.Trackers {
		for _, hash := range hashes {
			if related[strings.ToLower(hash)] {
				hosts = append(hosts, tracker)
				break
			}
		}
	}
	return hosts, nil
}

type crossSeedRecheck struct {
	Phase     string `json:"phase"`
	StartedAt int64  `json:"startedAt,omitempty"`
	Observed  bool   `json:"observed,omitempty"`
}

func (adder *trackerAdder) checkCrossSeed(ctx context.Context, job *storedTrackerJob, allowMutation, retry bool) error {
	plan := job.record.Plan
	destination, err := adder.client.TorrentByHash(ctx, plan.Hash)
	if err != nil {
		return apiError{http.StatusBadGateway, "Could not check the cross-seed in qBittorrent."}
	}
	if destination == nil || !destination.AtomicMembers {
		if retry || adder.jobAge(*job) >= addSettleTime {
			return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed the cross-seed and its files.", "")
		}
		return nil
	}
	if !validCrossSeedDestination(plan, destination) {
		return adder.finishJob(ctx, job, "needs-review", "The cross-seed destination, file list, or storage settings do not match the preview.", destination.SavePath)
	}
	if job.record.StartSent != nil {
		if activeSeed(destination.State) && completePayload(destination) {
			return adder.finishJob(ctx, job, "added", "qBittorrent verified and started seeding the cross-seed.", plan.SavePath)
		}
		if adder.search.now().Sub(time.UnixMilli(*job.record.StartSent)) < addSettleTime {
			return nil
		}
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed that the verified torrent is seeding.", plan.SavePath)
	}

	var recheck crossSeedRecheck
	if len(job.record.Recheck) > 0 {
		_ = json.Unmarshal(job.record.Recheck, &recheck)
	}
	if retry || recheck.Phase == "" {
		if !allowMutation {
			return nil
		}
		if !destination.Stopped() || !job.record.Acknowledged && !retry {
			return adder.finishJob(ctx, job, "needs-review", "The cross-seed must be stopped at its verified destination before requesting a recheck.", plan.SavePath)
		}
		return adder.requestCrossSeedRecheck(ctx, job)
	}
	if recheck.Phase != "checking" {
		return adder.finishJob(ctx, job, "needs-review", "The cross-seed recheck was not acknowledged. Retry verification from Add history.", plan.SavePath)
	}
	if crossSeedChecking(destination.State) {
		if !recheck.Observed {
			recheck.Observed = true
			job.record.Recheck, _ = json.Marshal(recheck)
			return adder.saveJob(ctx, job)
		}
		if adder.search.now().Sub(time.UnixMilli(recheck.StartedAt)) >= crossSeedCheckTimeout {
			return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed the recheck. Review its current status before retrying.", plan.SavePath)
		}
		return nil
	}
	if !destination.Stopped() {
		return adder.finishJob(ctx, job, "needs-review", "The cross-seed is no longer stopped. Check its current state in qBittorrent.", plan.SavePath)
	}
	if !recheck.Observed {
		if adder.search.now().Sub(time.UnixMilli(recheck.StartedAt)) < crossSeedObservationGrace {
			return nil
		}
		return adder.finishJob(ctx, job, "needs-review", "QWB could not observe the recheck. The torrent was left stopped.", plan.SavePath)
	}
	if !completePayload(destination) || (destination.State != "stoppedUP" && destination.State != "pausedUP") {
		return adder.finishJob(ctx, job, "stopped", "The cross-seed failed verification and was left stopped.", plan.SavePath)
	}
	if !allowMutation {
		return adder.finishJob(ctx, job, "needs-review", "The recheck passed. Use Check status to start seeding at the verified destination.", plan.SavePath)
	}
	return adder.startCrossSeed(ctx, job)
}

func (adder *trackerAdder) requestCrossSeedRecheck(ctx context.Context, job *storedTrackerJob) error {
	if err := adder.verifyCrossSeedSource(ctx, job.record.Plan); err != nil {
		return adder.finishJob(ctx, job, "stopped", err.Error(), "")
	}
	now := adder.search.now().UnixMilli()
	recheck := crossSeedRecheck{Phase: "requested", StartedAt: now}
	job.record.Recheck, _ = json.Marshal(recheck)
	job.record.Acknowledged = true
	job.record.Outcome = nil
	job.record.WaitSince = &now
	if err := adder.saveJob(ctx, job); err != nil {
		return err
	}
	if err := adder.client.RecheckTorrent(ctx, job.record.Plan.Hash); err != nil {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent did not acknowledge the recheck.", "")
	}
	recheck.Phase = "checking"
	job.record.Recheck, _ = json.Marshal(recheck)
	return adder.saveJob(ctx, job)
}

func (adder *trackerAdder) startCrossSeed(ctx context.Context, job *storedTrackerJob) error {
	plan := job.record.Plan
	if err := adder.verifyCrossSeedSource(ctx, plan); err != nil {
		return adder.finishJob(ctx, job, "stopped", err.Error(), "")
	}
	destination, err := adder.client.TorrentByHash(ctx, plan.Hash)
	if err != nil || !validCrossSeedDestination(plan, destination) || !completePayload(destination) ||
		(destination.State != "stoppedUP" && destination.State != "pausedUP") {
		return adder.finishJob(ctx, job, "stopped", "The verified files or destination changed. The torrent was left stopped.", "")
	}
	at := adder.search.now().UnixMilli()
	job.record.StartSent = &at
	job.record.Outcome = nil
	if err := adder.saveJob(ctx, job); err != nil {
		return err
	}
	if err := adder.client.StartTorrent(ctx, plan.Hash); err != nil {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent did not acknowledge the seed start. Check its current state before retrying.", "")
	}
	return nil
}

func crossSeedChecking(state string) bool {
	switch state {
	case "checkingDL", "checkingUP", "checkingResumeData":
		return true
	default:
		return false
	}
}

func activeSeed(state string) bool {
	switch state {
	case "uploading", "stalledUP", "queuedUP", "forcedUP":
		return true
	default:
		return false
	}
}
