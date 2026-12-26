package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/qbittorrent"
)

const (
	trackerJobsPath = prefix + "/media/add-jobs"
	addSettleTime   = 2 * time.Minute
)

type trackerAddPlan struct {
	Hash              string                      `json:"hash"`
	SavePath          string                      `json:"savePath"`
	Files             []string                    `json:"files"`
	Paths             []string                    `json:"paths,omitempty"`
	ContentLayout     string                      `json:"contentLayout,omitempty"`
	Warnings          []string                    `json:"warnings,omitempty"`
	SourceHash        string                      `json:"sourceHash,omitempty"`
	Tracker           string                      `json:"tracker,omitempty"`
	Members           []qbittorrent.TorrentMember `json:"members,omitempty"`
	RootIdentity      string                      `json:"rootIdentity,omitempty"`
	LocalDirectory    string                      `json:"localDirectory,omitempty"`
	RelativeDirectory string                      `json:"relativeDirectory,omitempty"`
}

type trackerAddRecord struct {
	Plan            trackerAddPlan    `json:"plan"`
	NativeOwner     string            `json:"nativeOwner,omitempty"`
	RootID          *string           `json:"rootId,omitempty"`
	ClientDefaults  bool              `json:"clientDefaults,omitempty"`
	SetLocation     bool              `json:"setLocation,omitempty"`
	NativeCrossSeed bool              `json:"nativeCrossSeed,omitempty"`
	NativeManual    bool              `json:"nativeManual,omitempty"`
	LocationSet     bool              `json:"locationSet,omitempty"`
	Manual          bool              `json:"manual,omitempty"`
	Start           bool              `json:"start"`
	Acknowledged    bool              `json:"acknowledged"`
	CreatedAt       *int64            `json:"createdAt,omitempty"`
	UpdatedAt       *int64            `json:"updatedAt,omitempty"`
	WaitSince       *int64            `json:"waitSince,omitempty"`
	StartSent       *int64            `json:"startSent,omitempty"`
	TraceID         string            `json:"traceId,omitempty"`
	Recheck         json.RawMessage   `json:"recheck,omitempty"`
	Outcome         *trackerAddResult `json:"outcome,omitempty"`
}

type storedTrackerJob struct {
	id, name, json string
	record         trackerAddRecord
}

type trackerAddJob struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Hash      string   `json:"hash"`
	Kind      string   `json:"kind"`
	State     string   `json:"state"`
	SavePath  string   `json:"savePath"`
	Message   string   `json:"message"`
	CreatedAt *string  `json:"createdAt"`
	UpdatedAt *string  `json:"updatedAt"`
	Actions   []string `json:"actions"`
}

type trackerJobHistory struct {
	Jobs       []trackerAddJob `json:"jobs"`
	Refreshing bool            `json:"refreshing"`
}

type trackerJobStore struct {
	db       *sql.DB
	writable bool
	exists   bool
}

func newTrackerJobStore(db *sql.DB, writable, exists bool) (trackerJobStore, error) {
	if writable {
		if _, err := db.Exec(`
			CREATE TABLE IF NOT EXISTS torrent_add_requests (
				id TEXT PRIMARY KEY, hash TEXT NOT NULL, release_name TEXT NOT NULL, record TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS torrent_add_requests_by_hash ON torrent_add_requests(hash)
		`); err != nil {
			return trackerJobStore{}, err
		}
		exists = true
	}
	return trackerJobStore{db: db, writable: writable, exists: exists}, nil
}

func scanTrackerJob(row interface{ Scan(...any) error }) (storedTrackerJob, error) {
	var job storedTrackerJob
	if err := row.Scan(&job.id, &job.name, &job.json); err != nil {
		return storedTrackerJob{}, err
	}
	if err := json.Unmarshal([]byte(job.json), &job.record); err != nil {
		return storedTrackerJob{}, err
	}
	return job, nil
}

func (store trackerJobStore) find(ctx context.Context, id string) (storedTrackerJob, error) {
	if !store.exists {
		return storedTrackerJob{}, sql.ErrNoRows
	}
	return scanTrackerJob(store.db.QueryRowContext(ctx, "SELECT id, release_name, record FROM torrent_add_requests WHERE id = ?", id))
}

func (store trackerJobStore) activeHash(ctx context.Context, hash string) (bool, error) {
	var exists bool
	err := store.db.QueryRowContext(ctx, `
		SELECT EXISTS(SELECT 1 FROM torrent_add_requests WHERE hash = ?
			AND COALESCE(json_extract(record, '$.outcome.status'), 'pending') IN ('pending', 'needs-review', 'stopped'))
	`, hash).Scan(&exists)
	return exists, err
}

func (store trackerJobStore) list(ctx context.Context, owner string) (trackerJobHistory, error) {
	history := trackerJobHistory{Jobs: make([]trackerAddJob, 0)}
	if !store.exists {
		return history, nil
	}
	rows, err := store.db.QueryContext(ctx, "SELECT id, release_name, record FROM torrent_add_requests ORDER BY rowid DESC")
	if err != nil {
		return history, err
	}
	defer rows.Close()
	for rows.Next() {
		job, err := scanTrackerJob(rows)
		if err != nil {
			return history, err
		}
		if job.visible(owner) {
			details := store.details(job)
			history.Refreshing = history.Refreshing || details.State == "pending"
			history.Jobs = append(history.Jobs, details)
		}
	}
	return history, rows.Err()
}

func (store trackerJobStore) create(ctx context.Context, job *storedTrackerJob) error {
	if !store.writable {
		return errors.New("add history is read-only")
	}
	encoded, err := json.Marshal(job.record)
	if err != nil {
		return err
	}
	_, err = store.db.ExecContext(ctx, "INSERT INTO torrent_add_requests (id, hash, release_name, record) VALUES (?, ?, ?, ?)",
		job.id, job.record.Plan.Hash, job.name, string(encoded))
	if err == nil {
		job.json = string(encoded)
	}
	return err
}

func (store trackerJobStore) save(ctx context.Context, job *storedTrackerJob) error {
	if !store.writable {
		return errors.New("add history is read-only")
	}
	var encoded []byte
	var err error
	if job.record.NativeOwner == "" {
		// Preserve legacy fields used to recover advanced/manual operations in the Node backend.
		var legacy map[string]json.RawMessage
		if err := json.Unmarshal([]byte(job.json), &legacy); err != nil {
			return err
		}
		legacy["updatedAt"], _ = json.Marshal(job.record.UpdatedAt)
		legacy["outcome"], _ = json.Marshal(job.record.Outcome)
		encoded, err = json.Marshal(legacy)
	} else {
		encoded, err = json.Marshal(job.record)
	}
	if err != nil {
		return err
	}
	response, err := store.db.ExecContext(ctx, "UPDATE torrent_add_requests SET record = ? WHERE id = ? AND record = ?",
		string(encoded), job.id, job.json)
	if err != nil {
		return err
	}
	count, err := response.RowsAffected()
	if err == nil && count != 1 {
		return apiError{http.StatusConflict, "This confirmation changed. Refresh Add history."}
	}
	job.json = string(encoded)
	return err
}

func (job storedTrackerJob) visible(owner string) bool {
	return job.record.NativeOwner == "" || job.record.NativeOwner == owner
}

func (job storedTrackerJob) outcome() trackerAddResult {
	if outcome := job.record.Outcome; outcome != nil {
		result := *outcome
		result.ID = job.id
		return result
	}
	message := "Waiting to confirm the upload."
	switch {
	case job.record.StartSent != nil:
		message = "Waiting for qBittorrent to confirm the start."
	case job.record.LocationSet:
		message = "Waiting for qBittorrent to confirm the download location."
	case len(job.record.Recheck) > 0 && string(job.record.Recheck) != "null":
		message = "qBittorrent is verifying the existing files."
	case job.record.Acknowledged:
		message = "Waiting for qBittorrent to finish adding the torrent."
	}
	return trackerAddResult{ID: job.id, Status: "pending", Hash: job.record.Plan.Hash, SavePath: job.record.Plan.SavePath, Message: message}
}

func (store trackerJobStore) details(job storedTrackerJob) trackerAddJob {
	outcome := job.outcome()
	actions := make([]string, 0, 3)
	if store.writable {
		switch outcome.Status {
		case "pending":
			actions = append(actions, "check", "cancel")
		case "needs-review", "stopped":
			actions = append(actions, "check")
			if job.record.NativeOwner != "" {
				actions = append(actions, "retry")
			}
			actions = append(actions, "cancel")
		}
	}
	kind := "media"
	if !job.record.ClientDefaults && job.record.RootID == nil {
		kind = "cross-seed"
	} else if !job.record.ClientDefaults && job.record.Manual {
		kind = "manual"
	}
	date := func(value *int64) *string {
		if value == nil {
			return nil
		}
		formatted := time.UnixMilli(*value).UTC().Format("2006-01-02T15:04:05.000Z")
		return &formatted
	}
	return trackerAddJob{
		ID: job.id, Name: job.name, Hash: job.record.Plan.Hash, Kind: kind, State: outcome.Status,
		SavePath: outcome.SavePath, Message: outcome.Message, Actions: actions,
		CreatedAt: date(job.record.CreatedAt), UpdatedAt: date(job.record.UpdatedAt),
	}
}

func (adder *trackerAdder) listJobs(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	return adder.search.jobs.list(r.Context(), owner)
}

func (adder *trackerAdder) job(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	job, err := adder.visibleJob(r.Context(), owner, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if job.record.NativeOwner != "" && job.record.Outcome == nil && adder.client != nil && adder.search.jobs.writable &&
		(adder.recovery == nil || !adder.recovery.scheduled(job.id)) {
		// Browser polling can confirm an earlier location request using read-only qBittorrent APIs.
		// It never replays an upload, starts a torrent, or issues a relocation.
		select {
		case adder.gate <- struct{}{}:
			defer func() { <-adder.gate }()
			job, err = adder.visibleJob(r.Context(), owner, job.id)
			if err != nil {
				return nil, err
			}
			if job.record.Outcome == nil {
				if job.record.NativeCrossSeed {
					_ = adder.checkCrossSeed(r.Context(), &job, false, false)
				} else if job.record.NativeManual {
					_ = adder.checkManual(r.Context(), &job, false, false)
				} else {
					_ = adder.checkNative(r.Context(), &job, false, false)
				}
			}
		default:
		}
	}
	return adder.search.jobs.details(job), nil
}

func (adder *trackerAdder) recoverJob(r *http.Request) (any, error) {
	owner, err := adder.search.principal(r)
	if err != nil {
		return nil, err
	}
	if !adder.search.jobs.writable || adder.client == nil {
		return nil, apiError{http.StatusServiceUnavailable, "Add recovery is unavailable."}
	}
	action := r.PathValue("action")
	if !slices.Contains([]string{"check", "retry", "cancel"}, action) {
		return nil, absent("This add recovery action does not exist.")
	}
	select {
	case adder.gate <- struct{}{}:
		defer func() { <-adder.gate }()
	default:
		return nil, apiError{http.StatusConflict, "An add confirmation is already running."}
	}
	job, err := adder.visibleJob(r.Context(), owner, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if !slices.Contains(adder.search.jobs.details(job).Actions, action) {
		return nil, apiError{http.StatusConflict, "This action is unavailable for the current add status."}
	}
	switch {
	case action == "cancel":
		err = adder.cancelJob(r.Context(), &job)
	case job.record.NativeCrossSeed:
		err = adder.checkCrossSeed(r.Context(), &job, true, action == "retry")
	case job.record.NativeManual:
		err = adder.checkManual(r.Context(), &job, true, action == "retry")
	case job.record.NativeOwner != "":
		err = adder.checkNative(r.Context(), &job, true, action == "retry")
	default:
		err = adder.checkLegacy(r.Context(), &job)
	}
	if err != nil {
		return nil, err
	}
	adder.scheduleJob(job)
	return adder.search.jobs.details(job), nil
}

func (adder *trackerAdder) visibleJob(ctx context.Context, owner, id string) (storedTrackerJob, error) {
	if !trackerResultID.MatchString(id) {
		return storedTrackerJob{}, absent("This add confirmation no longer exists.")
	}
	job, err := adder.search.jobs.find(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !job.visible(owner) {
		return storedTrackerJob{}, absent("This add confirmation no longer exists.")
	}
	return job, err
}

func (adder *trackerAdder) reserveJob(ctx context.Context, id, owner, name, savePath string, manifest qbittorrent.TorrentManifest) (storedTrackerJob, error) {
	files := manifest.Files
	paths := make([]string, len(files))
	for i, file := range files {
		paths[i] = path.Join(savePath, file)
	}
	at := adder.search.now().UnixMilli()
	job := storedTrackerJob{id: id, name: name, record: trackerAddRecord{
		Plan:        trackerAddPlan{Hash: manifest.Hash, SavePath: savePath, Files: files, Paths: paths, ContentLayout: "Original", Warnings: []string{}},
		NativeOwner: owner, ClientDefaults: true, SetLocation: true, CreatedAt: &at, UpdatedAt: &at,
	}}
	err := adder.search.jobs.create(ctx, &job)
	return job, err
}

func (adder *trackerAdder) saveJob(ctx context.Context, job *storedTrackerJob) error {
	at := adder.search.now().UnixMilli()
	job.record.UpdatedAt = &at
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	return adder.search.jobs.save(ctx, job)
}

func (adder *trackerAdder) finishJob(ctx context.Context, job *storedTrackerJob, status, message, savePath string) error {
	if savePath == "" {
		savePath = job.record.Plan.SavePath
	}
	job.record.Outcome = &trackerAddResult{ID: job.id, Status: status, Hash: job.record.Plan.Hash, SavePath: savePath, Message: message}
	return adder.saveJob(ctx, job)
}

func (adder *trackerAdder) cancelJob(ctx context.Context, job *storedTrackerJob) error {
	placement, err := adder.client.TorrentByHash(ctx, job.record.Plan.Hash)
	if err != nil {
		return apiError{http.StatusBadGateway, "Could not check the upload status in qBittorrent."}
	}
	if placement == nil && adder.jobAge(*job) < addSettleTime {
		return apiError{http.StatusConflict, "qBittorrent may still be processing the upload. Check its status before cancelling."}
	}
	if placement != nil {
		return adder.finishJob(ctx, job, "cancelled", "Confirmation cancelled. The torrent in qBittorrent was left unchanged.", placement.SavePath)
	}
	return adder.finishJob(ctx, job, "cancelled", "Confirmation cancelled. Search again to prepare a new upload.", "")
}

func (adder *trackerAdder) jobAge(job storedTrackerJob) time.Duration {
	for _, at := range []*int64{job.record.WaitSince, job.record.CreatedAt, job.record.UpdatedAt} {
		if at != nil {
			return adder.search.now().Sub(time.UnixMilli(*at))
		}
	}
	return addSettleTime
}

func (adder *trackerAdder) checkLegacy(ctx context.Context, job *storedTrackerJob) error {
	placement, err := adder.client.TorrentByHash(ctx, job.record.Plan.Hash)
	if err != nil {
		return apiError{http.StatusBadGateway, "Could not check the existing confirmation in qBittorrent."}
	}
	message, savePath := "qBittorrent does not list this torrent.", ""
	if placement != nil {
		savePath = placement.SavePath
		message = fmt.Sprintf("qBittorrent reports this torrent in state %s. Review the saved confirmation before taking further action.", placement.State)
	}
	return adder.finishJob(ctx, job, "needs-review", message, savePath)
}

func (adder *trackerAdder) checkNative(ctx context.Context, job *storedTrackerJob, allowLocation, retry bool) error {
	plan := job.record.Plan
	manifest := qbittorrent.TorrentManifest{Hash: plan.Hash, Files: plan.Files}
	if job.record.Start || job.record.Manual || !job.record.ClientDefaults || !job.record.SetLocation ||
		!qbittorrent.ValidTorrentPath(plan.SavePath, true) || strings.TrimSpace(plan.SavePath) != plan.SavePath {
		return apiError{http.StatusConflict, "This confirmation does not describe a supported stopped upload."}
	}
	placement, err := adder.client.TorrentByHash(ctx, plan.Hash)
	if err != nil {
		return apiError{http.StatusBadGateway, "Could not check the upload status in qBittorrent."}
	}
	if placement == nil || len(placement.Files) == 0 || placementChanging(placement.State) {
		if retry {
			return apiError{http.StatusConflict, "Wait until qBittorrent reports the expected stopped torrent and files."}
		}
		if adder.jobAge(*job) >= addSettleTime {
			return adder.finishJob(ctx, job, "needs-review", "qBittorrent has not confirmed the torrent and its files.", "")
		}
		return nil
	}
	if len(plan.Files) == 0 || !placementMatches(placement, manifest, plan.SavePath) {
		if retry {
			return apiError{http.StatusConflict, "The torrent must be stopped at the expected destination with the expected files to retry."}
		}
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent reports a different destination, file list, or stopped state.", placement.SavePath)
	}
	if !job.record.Acknowledged && !retry {
		return adder.finishJob(ctx, job, "needs-review", "qBittorrent lists this torrent but the original upload was not acknowledged.", placement.SavePath)
	}
	if !job.record.LocationSet {
		if !allowLocation {
			return adder.finishJob(ctx, job, "needs-review", "The torrent is stopped at the selected folder. Use Check status to confirm its download location.", placement.SavePath)
		}
		job.record.Acknowledged = true
		if err := adder.client.SetTorrentLocation(ctx, plan.Hash, plan.SavePath); err != nil {
			return adder.finishJob(ctx, job, "needs-review", "qBittorrent could not confirm the download location.", placement.SavePath)
		}
		job.record.LocationSet = true
		job.record.Outcome = nil
		now := adder.search.now().UnixMilli()
		job.record.WaitSince = &now
		return adder.saveJob(ctx, job)
	}
	return adder.finishJob(ctx, job, "added", "Torrent added to qBittorrent and left stopped.", plan.SavePath)
}
