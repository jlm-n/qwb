package library

import (
	"context"
	"errors"
	"net/http"
	"path"
	"reflect"
)

type batchDeletionPlan struct {
	Targets []deletionRequest
	Roots   []deletionPlan
}

type batchDeletionFile struct {
	Root string `json:"root"`
	deletionFile
}

func (s *Service) previewBatchDeletion(r *http.Request) (any, error) {
	owner := s.opts.Deletion.Owner(r)
	if owner == "" {
		return nil, apiError{http.StatusUnauthorized, "Sign in to manage library files."}
	}
	var request struct {
		Targets []struct {
			Root string  `json:"root"`
			Path *string `json:"path"`
			Kind string  `json:"kind,omitempty"`
		} `json:"targets"`
	}
	if err := decodeBodyWithLimit(r, &request, maxBulkLibraryBody); err != nil {
		return nil, err
	}
	if len(request.Targets) == 0 {
		return nil, bad("Select indexed library files or folders.")
	}
	targets := make([]deletionRequest, 0, len(request.Targets))
	for _, target := range request.Targets {
		if target.Path == nil {
			return nil, bad("Select indexed library files or folders.")
		}
		ref := deletionRequest{Root: target.Root, Path: *target.Path, Kind: target.Kind}
		if !ref.valid() {
			return nil, bad("Select indexed library files or folders.")
		}
		targets = append(targets, ref)
	}
	plans, err := s.inspectBatchDeletion(r.Context(), targets)
	if err != nil {
		return nil, err
	}
	files := []batchDeletionFile{}
	for _, plan := range plans {
		for _, file := range plan.Files {
			files = append(files, batchDeletionFile{Root: plan.Root, deletionFile: file})
		}
	}
	id := s.deletion.store(deletionPlan{Owner: owner, Batch: &batchDeletionPlan{Targets: targets, Roots: plans}})
	return map[string]any{"id": id, "files": files}, nil
}

func (s *Service) inspectBatchDeletion(ctx context.Context, targets []deletionRequest) ([]deletionPlan, error) {
	byRoot := make(map[string][]deletionRequest)
	for _, target := range targets {
		byRoot[target.Root] = append(byRoot[target.Root], target)
	}
	plans := make([]deletionPlan, 0, len(byRoot))
	total := 0
	for _, root := range roots {
		if len(byRoot[root]) == 0 {
			continue
		}
		plan, err := s.inspectDeletionFiles(ctx, deletionPlan{Root: root}, byRoot[root])
		if err != nil {
			return nil, err
		}
		total += len(plan.Files)
		if total > maxDeletionFiles {
			return nil, bad("Select a smaller set of files to delete.")
		}
		plans = append(plans, plan)
	}
	return plans, nil
}

func (s *Service) confirmBatchDeletion(r *http.Request) (any, error) {
	var request struct {
		ID string `json:"id"`
	}
	if err := decodeBody(r, &request); err != nil {
		return nil, err
	}
	plan, exists := s.deletion.take(s.opts.Deletion.Owner(r), request.ID)
	if !exists || plan.Batch == nil {
		return nil, apiError{http.StatusGone, "This deletion preview expired. Review the selection again."}
	}
	release, err := s.reserveInventoryProgress("deletion")
	if err != nil {
		return nil, err
	}
	defer release()
	ctx := r.Context()
	current, err := s.inspectBatchDeletion(ctx, plan.Batch.Targets)
	if err != nil {
		var failure apiError
		if errors.As(err, &failure) && failure.code == http.StatusNotFound {
			return nil, deletionChanged
		}
		return nil, err
	}
	if !reflect.DeepEqual(plan.Batch.Roots, current) {
		return nil, deletionChanged
	}
	deleted := 0
	failures := []deletionFailure{}
	for _, rootPlan := range plan.Batch.Roots {
		count, _, issues := s.applyFileDeletion(ctx, rootPlan)
		deleted += count
		for _, issue := range issues {
			issue.Path = path.Join("/", rootPlan.Root, issue.Path)
			failures = append(failures, issue)
		}
	}
	return map[string]any{"deleted": deleted, "errors": failures}, nil
}
