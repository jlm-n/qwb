package downloadqueue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
)

const APIPath = "/api/downloads/v1"

type Provider struct {
	Available func() bool
	Wake      func()
	Cancel    func(context.Context, *sql.Tx, Job) error
	Retry     func(context.Context, Job) (Job, error)
}

type requestError struct {
	status  int
	message string
}

func (err requestError) Error() string   { return err.message }
func (err requestError) HTTPStatus() int { return err.status }

func RequestError(status int, message string) error {
	return requestError{status: status, message: message}
}

func (q *Queue) Handler(providers map[string]Provider) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+APIPath+"/queue", func(w http.ResponseWriter, r *http.Request) {
		paused, err := q.Paused(r.Context())
		if err != nil {
			writeQueueError(w, err)
			return
		}
		jobs, err := q.List(r.Context(), "", "", 640)
		if err != nil {
			writeQueueError(w, err)
			return
		}
		available := false
		for _, provider := range providers {
			available = available || (provider.Available != nil && provider.Available())
		}
		writeQueueJSON(w, http.StatusOK, struct {
			Paused    bool  `json:"paused"`
			Available bool  `json:"available"`
			Jobs      []Job `json:"jobs"`
		}{Paused: paused, Available: available, Jobs: jobs})
	})
	mux.HandleFunc("PATCH "+APIPath+"/queue", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Paused *bool `json:"paused"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) || input.Paused == nil {
			writeQueueError(w, RequestError(http.StatusBadRequest, "Choose whether to pause the download queue."))
			return
		}
		if err := q.SetPaused(r.Context(), *input.Paused); err != nil {
			writeQueueError(w, err)
			return
		}
		if !*input.Paused {
			for _, provider := range providers {
				if provider.Wake != nil {
					provider.Wake()
				}
			}
		}
		writeQueueJSON(w, http.StatusOK, map[string]bool{"paused": *input.Paused})
	})
	mux.HandleFunc("POST "+APIPath+"/jobs/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		id, err := readQueueID(r)
		if err != nil {
			writeQueueError(w, err)
			return
		}
		ctx := r.Context()
		job, err := q.CancelWith(ctx, id, func(tx *sql.Tx, job Job) error {
			if cancel := providers[job.Provider].Cancel; cancel != nil {
				return cancel(ctx, tx, job)
			}
			return nil
		})
		if err != nil {
			writeQueueError(w, err)
			return
		}
		writeQueueJSON(w, http.StatusOK, job)
	})
	mux.HandleFunc("POST "+APIPath+"/jobs/{id}/retry", func(w http.ResponseWriter, r *http.Request) {
		id, err := readQueueID(r)
		if err != nil {
			writeQueueError(w, err)
			return
		}
		job, err := q.Get(r.Context(), id)
		if err != nil {
			writeQueueError(w, err)
			return
		}
		if job.Status != Failed && job.Status != Cancelled {
			writeQueueError(w, ErrConflict)
			return
		}
		provider := providers[job.Provider]
		if provider.Retry == nil || provider.Available == nil || !provider.Available() {
			writeQueueError(w, RequestError(http.StatusServiceUnavailable, "The download provider is unavailable."))
			return
		}
		job, err = provider.Retry(r.Context(), job)
		if err != nil {
			writeQueueError(w, err)
			return
		}
		writeQueueJSON(w, http.StatusAccepted, job)
	})
	return mux
}

func readQueueID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		return 0, ErrNotFound
	}
	return id, nil
}

func writeQueueError(w http.ResponseWriter, err error) {
	var statusError interface{ HTTPStatus() int }
	status, message := http.StatusInternalServerError, "The download queue request failed."
	switch {
	case errors.Is(err, ErrNotFound):
		status, message = http.StatusNotFound, "This download could not be found."
	case errors.Is(err, ErrConflict):
		status, message = http.StatusConflict, "This action is unavailable for the current download status."
	case errors.Is(err, ErrFull):
		status, message = http.StatusServiceUnavailable, err.Error()
	case errors.As(err, &statusError):
		status, message = statusError.HTTPStatus(), err.Error()
	default:
		slog.Error("Download queue request failed", "error", err)
	}
	writeQueueJSON(w, status, map[string]string{"error": message})
}

func writeQueueJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
