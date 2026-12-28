package patreon

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/jlm-n/qwb/internal/downloadqueue"
)

const api = "/api/patreon/v1"

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+api+"/status", s.serveStatus)
	mux.HandleFunc("GET "+api+"/sources", s.serveSources)
	mux.HandleFunc("POST "+api+"/sources", s.serveAddSource)
	mux.HandleFunc("GET "+api+"/sources/{id}", s.serveSource)
	mux.HandleFunc("PATCH "+api+"/sources/{id}", s.serveEditSource)
	mux.HandleFunc("GET "+api+"/sources/{id}/posts", s.servePosts)
	mux.HandleFunc("POST "+api+"/sources/{id}/refresh", s.serveRefresh)
	mux.HandleFunc("POST "+api+"/sources/{id}/posts/{postId}/download", s.serveDownload)
	return mux
}

func (s *Service) serveStatus(w http.ResponseWriter, _ *http.Request) {
	respond(w, http.StatusOK, map[string]bool{"available": true, "verificationAvailable": s.dl.verificationAvailable(), "downloadAvailable": s.Available()}, nil)
}

func (s *Service) serveSources(w http.ResponseWriter, r *http.Request) {
	sources, err := s.listSources(r.Context())
	respond(w, http.StatusOK, map[string][]Source{"sources": sources}, err)
}

func (s *Service) serveAddSource(w http.ResponseWriter, r *http.Request) {
	var input sourceInput
	if readBody(w, r, &input) {
		source, err := s.saveSource(r.Context(), 0, input)
		respond(w, http.StatusCreated, source, err)
	}
}

func (s *Service) serveSource(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if ok {
		source, err := readSource(r.Context(), s.db, id)
		respond(w, http.StatusOK, source, err)
	}
}

func (s *Service) serveEditSource(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	var input sourceInput
	if ok && readBody(w, r, &input) {
		source, err := s.saveSource(r.Context(), id, input)
		respond(w, http.StatusOK, source, err)
	}
}

func (s *Service) servePosts(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if ok {
		posts, err := s.listPosts(r.Context(), id)
		respond(w, http.StatusOK, map[string][]Post{"posts": posts}, err)
	}
}

func (s *Service) serveRefresh(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if ok {
		source, err := s.startRefresh(r.Context(), id)
		respond(w, http.StatusAccepted, source, err)
	}
}

func (s *Service) serveDownload(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	postID := r.PathValue("postId")
	if !validPostID(postID) {
		respond(w, http.StatusNotFound, nil, downloadqueue.ErrNotFound)
		return
	}
	job, err := s.enqueue(r.Context(), id, postID, false)
	respond(w, http.StatusAccepted, job, err)
}

func readID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		respond(w, http.StatusNotFound, nil, downloadqueue.ErrNotFound)
		return 0, false
	}
	return id, true
}

func readBody(w http.ResponseWriter, r *http.Request, input any) bool {
	reader := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	reader.DisallowUnknownFields()
	if err := reader.Decode(input); err == nil && errors.Is(reader.Decode(new(any)), io.EOF) {
		return true
	}
	respond(w, http.StatusBadRequest, nil, failure(400, "Invalid Patreon source settings."))
	return false
}

func respond(w http.ResponseWriter, status int, result any, err error) {
	if err != nil {
		var message string
		var safe interface{ HTTPStatus() int }
		switch {
		case errors.Is(err, downloadqueue.ErrNotFound):
			status, message = http.StatusNotFound, "This Patreon source or post was not found."
		case errors.Is(err, downloadqueue.ErrConflict):
			status, message = http.StatusConflict, "This Patreon post already has an active download."
		case errors.Is(err, downloadqueue.ErrFull):
			status, message = http.StatusServiceUnavailable, "The download queue is full."
		case errors.As(err, &safe):
			status, message = safe.HTTPStatus(), err.Error()
		default:
			status, message = http.StatusInternalServerError, "The Patreon request failed."
			slog.Error("Patreon request failed", "error", err)
		}
		result = map[string]string{"error": message}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(result)
}
