package library

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/jlm-n/qwb/internal/trackers"
)

const trackerStreamContentType = "application/x-ndjson"

type trackerSearchStarted struct {
	Type             string                `json:"type"`
	TraceID          string                `json:"traceId"`
	TargetLabel      string                `json:"targetLabel"`
	Trackers         []string              `json:"trackers"`
	SelectedTrackers []string              `json:"selectedTrackers"`
	Criteria         trackers.Criteria     `json:"criteria"`
	SourceTorrent    *trackerSourceTorrent `json:"sourceTorrent,omitempty"`
}

type trackerSearchBatch struct {
	Type            string                     `json:"type"`
	Tracker         string                     `json:"tracker"`
	TrackerCriteria []trackers.TrackerCriteria `json:"trackerCriteria"`
	Releases        []trackers.Candidate       `json:"releases"`
	Errors          []trackers.TrackerError    `json:"errors"`
	More            []trackerPageRef           `json:"more"`
}

func wantsTrackerStream(r *http.Request) bool {
	for _, value := range r.Header.Values("Accept") {
		for accept := range strings.SplitSeq(value, ",") {
			if strings.TrimSpace(accept) == trackerStreamContentType {
				return true
			}
		}
	}
	return false
}

func (search *TrackerSearch) handleSearch(w http.ResponseWriter, r *http.Request) {
	if !wantsTrackerStream(r) {
		endpoint(search.search)(w, r)
		return
	}
	owner, input, err := search.readSearch(r)
	if err != nil || input.More != "" {
		endpoint(func(r *http.Request) (any, error) {
			if err != nil {
				return nil, err
			}
			return search.searchInput(r.Context(), owner, input)
		})(w, r)
		return
	}
	search.streamSearch(w, r, owner, input)
}

func (search *TrackerSearch) streamSearch(w http.ResponseWriter, r *http.Request, owner string, input trackerInput) {
	ctx := r.Context()
	resolved, err := search.prepareSearch(ctx, input)
	if err != nil {
		endpoint(func(*http.Request) (any, error) { return nil, err })(w, r)
		return
	}
	var session *trackerSession
	encoder := json.NewEncoder(w)
	controller := http.NewResponseController(w)
	send := func(event any) error {
		if err := encoder.Encode(event); err != nil {
			return err
		}
		return controller.Flush()
	}
	_, err = search.engine.SearchWithUpdates(ctx, resolved.request, func(update trackers.SearchUpdate) error {
		if update.Tracker == "" {
			session = search.newTrackerSession(ctx, owner, update.Result.TraceID, resolved.target)
			w.Header().Set("Content-Type", trackerStreamContentType)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Accel-Buffering", "no")
			return send(trackerSearchStarted{
				Type: "start", TraceID: session.traceID, TargetLabel: session.label, Trackers: update.Result.AvailableTrackers,
				SelectedTrackers: update.SelectedTrackers, Criteria: update.Result.Criteria, SourceTorrent: resolved.sourceTorrent,
			})
		}
		batch := search.storeSearchBatch(session, update.Result)
		return send(trackerSearchBatch{
			Type: "tracker", Tracker: update.Tracker, TrackerCriteria: batch.TrackerCriteria,
			Releases: batch.Releases, Errors: batch.Errors, More: batch.More,
		})
	})
	if err != nil {
		if session == nil && ctx.Err() == nil {
			endpoint(func(*http.Request) (any, error) { return nil, bad("Enter valid tracker search criteria.") })(w, r)
		}
		return
	}
	_ = send(map[string]string{"type": "done"})
}
