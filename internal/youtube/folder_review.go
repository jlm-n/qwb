package youtube

import (
	"context"
	"crypto/rand"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"sync"
	"time"
)

const (
	maxFolderReviews            = 8
	folderReviewLifetime        = 15 * time.Minute
	maxFolderReviewRequestBytes = maxSources*(maxFolderBytes+128) + 1024
)

type folderReviewError struct {
	status  int
	message string
}

func (err folderReviewError) HTTPStatus() int { return err.status }
func (err folderReviewError) Error() string   { return err.message }

var (
	errFolderPreviewBusy = folderReviewError{http.StatusConflict, "A scan of the YouTube media root is already in progress."}
	errFolderReviewGone  = folderReviewError{http.StatusConflict, "These folder suggestions expired. Scan the YouTube media root again."}
	errFolderReviewBusy  = folderReviewError{http.StatusConflict, "These folder suggestions are already being applied."}
	errFolderReviewStale = folderReviewError{http.StatusConflict, "A source or folder changed since this scan. Scan again before saving."}
	errFolderReviewPick  = folderReviewError{http.StatusBadRequest, "Select one proposed folder per source before saving."}
)

type folderReviewSource struct {
	url            string
	folderRevision int64
	folders        map[string]fs.FileInfo
}

type folderReview struct {
	expiresAt time.Time
	sources   map[int64]folderReviewSource
	applying  bool
}

type folderReviewCache struct {
	mu       sync.Mutex
	scanning bool
	reviews  map[string]*folderReview
}

func (cache *folderReviewCache) startScan() bool {
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if cache.scanning {
		return false
	}
	cache.scanning = true
	return true
}

func (cache *folderReviewCache) finishScan() {
	cache.mu.Lock()
	defer cache.mu.Unlock()
	cache.scanning = false
}

func (cache *folderReviewCache) save(discovery folderDiscovery, now time.Time) (string, error) {
	review := &folderReview{expiresAt: now.Add(folderReviewLifetime), sources: make(map[int64]folderReviewSource)}
	for _, match := range discovery.Matches {
		if match.Status != "suggested" && match.Status != "ambiguous" {
			continue
		}
		folders := make(map[string]fs.FileInfo, len(match.Candidates))
		for _, candidate := range match.Candidates {
			if info := discovery.FolderInfos[candidate.Folder]; info != nil {
				folders[candidate.Folder] = info
			}
		}
		review.sources[match.SourceID] = folderReviewSource{url: match.SourceURL, folderRevision: match.folderRevision, folders: folders}
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	var oldest string
	for id, existing := range cache.reviews {
		if existing.applying {
			continue
		}
		if !existing.expiresAt.After(now) {
			delete(cache.reviews, id)
			continue
		}
		if oldest == "" || existing.expiresAt.Before(cache.reviews[oldest].expiresAt) {
			oldest = id
		}
	}
	if len(cache.reviews) >= maxFolderReviews {
		if oldest == "" {
			return "", errFolderReviewBusy
		}
		delete(cache.reviews, oldest)
	}
	if cache.reviews == nil {
		cache.reviews = make(map[string]*folderReview)
	}
	id := rand.Text()
	cache.reviews[id] = review
	return id, nil
}

func (cache *folderReviewCache) beginApply(id string, now time.Time) (*folderReview, error) {
	cache.mu.Lock()
	defer cache.mu.Unlock()
	review := cache.reviews[id]
	if review == nil {
		return nil, errFolderReviewGone
	}
	if review.applying {
		return nil, errFolderReviewBusy
	}
	if !review.expiresAt.After(now) {
		delete(cache.reviews, id)
		return nil, errFolderReviewGone
	}
	review.applying = true
	return review, nil
}

func (cache *folderReviewCache) finishApply(id string, committed bool) {
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if committed {
		delete(cache.reviews, id)
		return
	}
	cache.reviews[id].applying = false
}

type folderReviewSelection struct {
	SourceID int64  `json:"sourceId"`
	Folder   string `json:"folder"`
}

func (s *Service) serveFolderReviewPreview(w http.ResponseWriter, r *http.Request) {
	if !s.folderReviews.startScan() {
		writeError(w, errFolderPreviewBusy)
		return
	}
	defer s.folderReviews.finishScan()
	discovery, err := s.discoverFolderMatches(r.Context())
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	id, err := s.folderReviews.save(discovery, time.Now())
	respond(w, http.StatusOK, struct {
		PreviewID string `json:"previewId"`
		folderDiscovery
	}{id, discovery}, err)
}

func (s *Service) serveFolderReviewApply(w http.ResponseWriter, r *http.Request) {
	var input struct {
		PreviewID string                  `json:"previewId"`
		Matches   []folderReviewSelection `json:"matches"`
	}
	if !decodeBody(w, r, &input, maxFolderReviewRequestBytes) {
		return
	}
	if len(input.Matches) == 0 || len(input.Matches) > maxSources {
		writeError(w, errFolderReviewPick)
		return
	}
	review, err := s.folderReviews.beginApply(input.PreviewID, time.Now())
	if err != nil {
		writeError(w, err)
		return
	}
	committed := false
	defer func() { s.folderReviews.finishApply(input.PreviewID, committed) }()
	sources, err := s.applyFolderReview(r.Context(), review, input.Matches)
	committed = err == nil
	respond(w, http.StatusOK, struct {
		Sources []Source `json:"sources"`
	}{sources}, err)
}

func (s *Service) applyFolderReview(ctx context.Context, review *folderReview, matches []folderReviewSelection) ([]Source, error) {
	if err := validateFolderReview(review, matches); err != nil {
		return nil, err
	}
	s.mediaMutation.Lock()
	defer s.mediaMutation.Unlock()
	if err := s.recheckFolderReview(ctx, review, matches); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	sources := make([]Source, 0, len(matches))
	for _, match := range matches {
		planned := review.sources[match.SourceID]
		source, err := readSource(ctx, tx, match.SourceID)
		if errors.Is(err, errNotFound) {
			return nil, errFolderReviewStale
		}
		if err != nil {
			return nil, err
		}
		if source.LocalFolder != "" || source.URL != planned.url || source.folderRevision != planned.folderRevision {
			return nil, errFolderReviewStale
		}
		updated, err := updateLocalFolder(ctx, tx, source.ID, match.Folder)
		if err != nil {
			return nil, err
		}
		sources = append(sources, updated)
	}
	return sources, tx.Commit()
}

func validateFolderReview(review *folderReview, matches []folderReviewSelection) error {
	seen := make(map[int64]bool, len(matches))
	for _, match := range matches {
		if seen[match.SourceID] || review.sources[match.SourceID].folders[match.Folder] == nil {
			return errFolderReviewPick
		}
		seen[match.SourceID] = true
	}
	return nil
}

func (s *Service) recheckFolderReview(ctx context.Context, review *folderReview, matches []folderReviewSelection) error {
	for _, match := range matches {
		if err := ctx.Err(); err != nil {
			return err
		}
		folder, err := s.openMediaFolder(Source{LocalFolder: match.Folder})
		if err != nil {
			if errors.Is(err, errStorageUnavailable) {
				return err
			}
			return errFolderReviewStale
		}
		info, err := folder.Stat(".")
		folder.Close()
		if err != nil || !os.SameFile(info, review.sources[match.SourceID].folders[match.Folder]) {
			return errFolderReviewStale
		}
	}
	return nil
}
