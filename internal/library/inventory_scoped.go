package library

import (
	"context"
	"net/http"
	"slices"
	"strings"
)

// The same refresh gate serializes scoped updates, full scans, and deletion.
func (s *Service) reserveInventoryProgress(source string) (func(), error) {
	job := s.inventoryJobs
	if job == nil {
		return nil, unavailable()
	}
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.active != nil || job.ctx.Err() != nil {
		return nil, apiError{http.StatusConflict, "Wait for the current inventory operation to finish."}
	}
	job.active = &inventoryProgress{Source: source, Phase: "discovering"}
	job.wg.Add(1)
	return func() {
		s.finishInventoryRefresh(job)
		job.wg.Done()
	}, nil
}

type scopedRefreshResult struct {
	Folders         []string `json:"folders"`
	LastRefreshedAt string   `json:"lastRefreshedAt"`
}

func titleInventoryFolders(group *mediaGroup) []string {
	folders := make([]string, 0, len(group.folders)+1)
	for _, folder := range group.folders {
		if validFolder(folder) && folder != "" && !slices.Contains(folders, folder) {
			folders = append(folders, folder)
		}
	}
	for _, file := range group.files {
		if !strings.ContainsRune(file.Path, '/') && validFolder(file.Path) && !slices.Contains(folders, file.Path) {
			folders = append(folders, file.Path)
		}
	}
	if group.preferred != nil && (group.kind == "show" || len(folders) == 0) && *group.preferred != "" &&
		validFolder(*group.preferred) && !slices.Contains(folders, *group.preferred) {
		folders = append(folders, *group.preferred)
	}
	slices.Sort(folders)
	return folders
}

func (s *Service) refreshTitleInventory(r *http.Request) (any, error) {
	_, key, group, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	root := "movies"
	if group.kind == "show" {
		root = "tvshows"
	}
	folders := titleInventoryFolders(group)
	if len(folders) == 0 {
		return nil, apiError{http.StatusConflict, "This title has no indexed folder to refresh."}
	}
	result, err := s.refreshIndexedFolders(r.Context(), root, folders)
	if err != nil {
		return nil, err
	}
	if !strings.HasSuffix(r.URL.Path, "/rescan-match") {
		return result, nil
	}
	r.SetPathValue("key", key)
	if group.match.Metadata == nil {
		return s.autoMatch(r)
	}
	_, canonical, current, err := s.loadTitle(r)
	if err != nil {
		return nil, err
	}
	detail, err := s.refreshGroupMetadata(r.Context(), canonical, current, nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"title": detail.Title}, nil
}

func (s *Service) refreshIndexedFolders(ctx context.Context, root string, folders []string) (scopedRefreshResult, error) {
	var result scopedRefreshResult
	if !slices.Contains(roots[:], root) || len(folders) == 0 || slices.ContainsFunc(folders, func(folder string) bool { return folder == "" || !validFolder(folder) }) {
		return result, bad("Choose indexed folders inside a library root.")
	}
	release, err := s.reserveInventoryProgress(root)
	if err != nil {
		return result, err
	}
	defer release()
	filesystem, torrents, err := s.cachedInventoryRefresh(ctx)
	if err != nil {
		return result, err
	}
	current, err := s.cachedInventoryRoot(ctx, root, filesystem)
	if err != nil {
		return result, err
	}
	scanned, err := s.scanInventoryRoot(ctx, current, folders...)
	if err != nil {
		return result, apiError{http.StatusConflict, err.Error()}
	}
	all := make([]rootInventory, 0, len(roots))
	for _, other := range roots {
		if other == root {
			all = append(all, scanned)
			continue
		}
		previous, err := s.cachedInventoryRoot(ctx, other, filesystem)
		if err != nil {
			return result, err
		}
		all = append(all, previous)
	}
	changed := map[string]bool{root: true}
	s.reconcileInventory(all, changed, torrents.Inventory)
	s.changeProgress(func(p *inventoryProgress) { p.Phase, p.FilesToSave = "saving", len(scanned.Files) })
	for i, status := range filesystem.Roots {
		if status.ID != root {
			continue
		}
		kept := make([]string, 0, len(status.UnreadablePaths)+len(scanned.UnreadablePaths))
		for _, path := range status.UnreadablePaths {
			if !slices.ContainsFunc(folders, func(folder string) bool { return path == folder || strings.HasPrefix(path, folder+"/") }) {
				kept = append(kept, path)
			}
		}
		filesystem.Roots[i].UnreadablePaths = append(kept, scanned.UnreadablePaths...)
	}
	if err = s.publishInventory(ctx, all, changed, filesystem, torrents); err != nil {
		return result, err
	}
	return scopedRefreshResult{Folders: folders, LastRefreshedAt: nowISO()}, nil
}
