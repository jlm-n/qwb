package youtube

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
)

const basePath = "/api/youtube/v1"
const maxSourceRequestBytes = 32 << 10

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+basePath+"/status", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{
			"available": true, "verificationAvailable": s.probe != nil, "tvdbAvailable": s.hasTVDB(),
			"storageAvailable": s.mediaRoot != "", "downloadAvailable": s.downloads != nil,
			"automaticDownloadAvailable": s.automaticDownloadAvailable(), "mediaInfoAvailable": s.mediaInfo != nil,
		})
	})
	mux.HandleFunc("GET "+basePath+"/sources", s.serveSources)
	mux.HandleFunc("POST "+basePath+"/sources", s.serveAddSource)
	mux.HandleFunc("POST "+basePath+"/playlists", s.serveChannelPlaylists)
	mux.HandleFunc("GET "+basePath+"/sources/{id}", s.serveSource)
	mux.HandleFunc("PATCH "+basePath+"/sources/{id}", s.serveEditSource)
	mux.HandleFunc("DELETE "+basePath+"/sources/{id}", s.serveDeleteSource)
	mux.HandleFunc("DELETE "+basePath+"/sources/{id}/files", s.serveDeleteSourceFile)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/videos", s.serveVideos)
	mux.HandleFunc("POST "+basePath+"/sources/{id}/media-info", s.serveMediaInfo)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/media-info/scan", s.serveMediaInfoScan)
	mux.HandleFunc("POST "+basePath+"/sources/{id}/media-info/scan", s.serveMediaInfoScan)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/tvdb-matches", s.serveTVDBMatches)
	mux.HandleFunc("PUT "+basePath+"/sources/{id}/tvdb-match", s.serveTVDBMatch)
	mux.HandleFunc("POST "+basePath+"/sources/{id}/verify", s.serveVerify)
	mux.HandleFunc("GET "+basePath+"/jobs/{id}", s.serveJob)
	mux.HandleFunc("GET "+basePath+"/refresh", s.serveRefresh)
	mux.HandleFunc("POST "+basePath+"/refresh", s.serveRefresh)
	mux.HandleFunc("GET "+basePath+"/refresh-jobs/{id}", s.serveRefreshJob)
	mux.HandleFunc("GET "+basePath+"/folders", s.serveFolders)
	mux.HandleFunc("POST "+basePath+"/folder-matches/preview", s.serveFolderReviewPreview)
	mux.HandleFunc("POST "+basePath+"/folder-matches/apply", s.serveFolderReviewApply)
	mux.HandleFunc("PUT "+basePath+"/sources/{id}/folder", s.serveSetLocalFolder)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/scan", s.serveScan)
	mux.HandleFunc("POST "+basePath+"/sources/{id}/scan", s.serveScan)
	mux.HandleFunc("POST "+basePath+"/sources/{id}/videos/{videoId}/download", s.serveDownload)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/downloads", s.serveSourceDownloads)
	mux.HandleFunc("GET "+basePath+"/download-jobs/{id}", s.serveDownloadJob)
	mux.HandleFunc("GET "+basePath+"/download-settings", s.serveDownloadSettings)
	mux.HandleFunc("PUT "+basePath+"/download-settings", s.serveDownloadSettings)
	mux.HandleFunc("GET "+basePath+"/sources/{id}/download-settings", s.serveDownloadSettings)
	mux.HandleFunc("PUT "+basePath+"/sources/{id}/download-settings", s.serveDownloadSettings)
	mux.HandleFunc("POST "+basePath+"/import/preview", s.serveImportPreview)
	mux.HandleFunc("POST "+basePath+"/import/apply", s.serveImportApply)
	return mux
}

func (s *Service) serveSources(w http.ResponseWriter, r *http.Request) {
	sources, err := s.listSources(r.Context())
	respond(w, http.StatusOK, map[string][]Source{"sources": sources}, err)
}

func (s *Service) serveSource(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	source, err := readSource(r.Context(), s.db, id)
	respond(w, http.StatusOK, source, err)
}

func (s *Service) serveAddSource(w http.ResponseWriter, r *http.Request) {
	var input sourceInput
	if !decodeBody(w, r, &input, maxSourceRequestBytes) {
		return
	}
	source, err := s.addSource(r.Context(), input)
	respond(w, http.StatusCreated, source, err)
}

func (s *Service) serveEditSource(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	var input sourceInput
	if !decodeBody(w, r, &input, maxSourceRequestBytes) {
		return
	}
	source, err := s.editSource(r.Context(), id, input)
	respond(w, http.StatusOK, source, err)
}

func (s *Service) serveDeleteSource(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	if err := s.deleteSource(r.Context(), id, r.URL.Query().Get("folder")); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) serveVideos(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	videos, err := s.listVideos(r.Context(), id)
	respond(w, http.StatusOK, map[string][]Video{"videos": videos}, err)
}

func (s *Service) serveVerify(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	job, err := s.queueVerification(r.Context(), id)
	respond(w, http.StatusAccepted, job, err)
}

func (s *Service) serveJob(w http.ResponseWriter, r *http.Request) {
	id, ok := readID(w, r)
	if !ok {
		return
	}
	job, err := s.readJob(r.Context(), id)
	respond(w, http.StatusOK, job, err)
}

func (s *Service) serveImportPreview(w http.ResponseWriter, r *http.Request) {
	var input importInput
	if !decodeBody(w, r, &input, 2*(maxScriptBytes+maxArchiveBytes)+1024) {
		return
	}
	preview, err := s.previewImport(r.Context(), input)
	respond(w, http.StatusOK, preview, err)
}

func (s *Service) serveImportApply(w http.ResponseWriter, r *http.Request) {
	var input importInput
	if !decodeBody(w, r, &input, 2*(maxScriptBytes+maxArchiveBytes)+1024) {
		return
	}
	result, err := s.applyImport(r.Context(), input)
	respond(w, http.StatusOK, result, err)
}

func readID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		writeError(w, errNotFound)
		return 0, false
	}
	return id, true
}

func decodeBody(w http.ResponseWriter, r *http.Request, target any, maxBytes int64) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(target)
	if err == nil {
		if err = decoder.Decode(new(any)); errors.Is(err, io.EOF) {
			return true
		}
	}
	var sizeErr *http.MaxBytesError
	if errors.As(err, &sizeErr) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request is too large."})
		return false
	}
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON request."})
	return false
}

func respond(w http.ResponseWriter, status int, body any, err error) {
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, status, body)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, err error) {
	status, message := http.StatusInternalServerError, "The YouTube request failed."
	var clientError interface{ HTTPStatus() int }
	switch {
	case errors.Is(err, errInvalidSource), errors.Is(err, errUnsupported), errors.Is(err, errInvalidLimit), errors.Is(err, errInvalidLabel),
		errors.Is(err, errInterval), errors.Is(err, errSyncMode), errors.Is(err, errSyncPlaylists), errors.Is(err, errLegacyPlaylistConversion),
		errors.Is(err, errImportEmpty), errors.Is(err, errImportSize), errors.Is(err, errTVDBQuery), errors.Is(err, errTVDBID),
		errors.Is(err, errScanUnavailable), errors.Is(err, errInvalidLocalFolder), errors.Is(err, errNoLocalFolder), errors.Is(err, errInvalidSourceFile):
		status, message = http.StatusBadRequest, err.Error()
	case errors.Is(err, errNotFound), errors.Is(err, errTVDBNotFound), errors.Is(err, errSourceFileNotFound):
		status, message = http.StatusNotFound, err.Error()
	case errors.Is(err, errActiveJob), errors.Is(err, errSourceTaken), errors.Is(err, errSourceLimit), errors.Is(err, errSourceChanged),
		errors.Is(err, errLocalFolderOverlap), errors.Is(err, errLocalFolderChanged), errors.Is(err, errDeleteFolderConfirmation),
		errors.Is(err, errSourceDownloadActive), errors.Is(err, errSourceFileChanged), errors.Is(err, errEpisodeDownloadActive):
		status, message = http.StatusConflict, err.Error()
	case errors.Is(err, errUnavailable), errors.Is(err, errQueueFull), errors.Is(err, errTVDBUnavailable), errors.Is(err, errTVDBRateLimited),
		errors.Is(err, errRefreshUnavailable), errors.Is(err, errStorageUnavailable), errors.Is(err, errLocalFolderUnavailable), errors.Is(err, errLocalScanRead),
		errors.Is(err, errSourceFolderDelete), errors.Is(err, errSourceFileDelete):
		status, message = http.StatusServiceUnavailable, err.Error()
	case errors.Is(err, errLocalScanLimit):
		status, message = http.StatusUnprocessableEntity, err.Error()
	case errors.Is(err, errTVDBTimeout):
		status, message = http.StatusGatewayTimeout, err.Error()
	case errors.Is(err, errTVDBLookup):
		status, message = http.StatusBadGateway, err.Error()
	case errors.As(err, &clientError):
		status, message = clientError.HTTPStatus(), err.Error()
	default:
		slog.Error("YouTube API request failed", "error", err)
	}
	writeJSON(w, status, map[string]string{"error": message})
}
