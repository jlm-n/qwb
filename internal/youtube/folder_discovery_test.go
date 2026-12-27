package youtube

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func discoverySource(t *testing.T, service *Service, url, title, label string) Source {
	t.Helper()
	source, err := service.addSource(t.Context(), sourceInput{URL: &url, Label: &label})
	if err != nil {
		t.Fatal(err)
	}
	if title != "" {
		if _, err := service.db.ExecContext(t.Context(), "UPDATE sources SET title=? WHERE id=?", title, source.ID); err != nil {
			t.Fatal(err)
		}
	}
	return source
}

func discoveryFolder(t *testing.T, root, name string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, name), 0o700); err != nil {
		t.Fatal(err)
	}
}

func discoveryVideo(t *testing.T, root, name string) {
	t.Helper()
	discoveryFolder(t, root, filepath.Dir(name))
	if err := os.WriteFile(filepath.Join(root, name), []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func discoveryCached(t *testing.T, service *Service, source Source, ids ...string) {
	t.Helper()
	for i, id := range ids {
		if _, err := service.db.ExecContext(t.Context(), `INSERT INTO source_videos(source_id,video_id,position,title,channel)
			VALUES(?,?,?,'Fixture','')`, source.ID, id, i); err != nil {
			t.Fatal(err)
		}
	}
}

func discoveryBySource(result folderDiscovery) map[int64]folderMatch {
	matches := make(map[int64]folderMatch, len(result.Matches))
	for _, match := range result.Matches {
		matches[match.SourceID] = match
	}
	return matches
}

func TestDiscoverMatchesCachedIDsAndExactNamesOffline(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses symlinks")
	}
	const videoID = "FolderID000"
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "not-yt-dlp")})
	byID := discoverySource(t, service, "https://youtube.com/@different", "", "")
	discoveryCached(t, service, byID, videoID, "Hidden00001", "Symlink0001", "Partial0001")
	discoveryVideo(t, root, "Legacy Downloads/Season.2024/Episode-["+videoID+"].mp4")
	discoveryVideo(t, root, "Legacy Downloads/Season.2024/Other release-["+videoID+"].mkv")
	discoveryVideo(t, root, "Unrelated/.staging/Episode-[Hidden00001].mp4")
	discoveryVideo(t, root, "Unrelated/Episode-[Partial0001].mp4.part")
	discoveryVideo(t, root, "Reserved/My Show/Another file-["+videoID+"].mkv")
	discoveryVideo(t, root, ".hidden/Episode-[Hidden00001].mkv")
	outside := t.TempDir()
	discoveryVideo(t, outside, "Episode-[Symlink0001].mp4")
	if err := os.Symlink(filepath.Join(root, "Legacy Downloads"), filepath.Join(root, "Alias link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "Unrelated", "Symlink subdirectory")); err != nil {
		t.Fatal(err)
	}
	byHandle := discoverySource(t, service, "https://youtube.com/@CiteDesSciences", "", "")
	discoveryFolder(t, root, "Cité_des.Sciences")
	byTitle := discoverySource(t, service, "https://youtube.com/@somehandle", "Science Club – Videos", "")
	discoveryFolder(t, root, "Science Club")
	playlist := discoverySource(t, service, "https://youtube.com/playlist?list=PLExample", "", "Raconte-moi la science")
	discoveryFolder(t, root, "Raconte moi la science!")
	assigned := discoverySource(t, service, "https://youtube.com/@Assigned", "", "")
	assigned, err := service.setLocalFolder(t.Context(), assigned.ID, "Reserved/My Show")
	if err != nil {
		t.Fatal(err)
	}
	unmatched := discoverySource(t, service, "https://youtube.com/@Reserved", "Not even close", "")

	result, err := service.discoverFolderMatches(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if result.ScannedFolders != 5 || result.SkippedFolders != 0 || len(result.FolderInfos) != 4 {
		t.Fatalf("unexpected folder discovery counts: %+v", result)
	}
	matches := discoveryBySource(result)
	for _, wanted := range []struct {
		sourceID  int64
		candidate folderCandidate
	}{
		{byID.ID, folderCandidate{Folder: "Legacy Downloads", MatchedBy: "video-id", VideoMatches: 1}},
		{byHandle.ID, folderCandidate{Folder: "Cité_des.Sciences", MatchedBy: "name"}},
		{byTitle.ID, folderCandidate{Folder: "Science Club", MatchedBy: "name"}},
		{playlist.ID, folderCandidate{Folder: "Raconte moi la science!", MatchedBy: "name"}},
	} {
		match := matches[wanted.sourceID]
		if match.Status != "suggested" || len(match.Candidates) != 1 || match.Candidates[0] != wanted.candidate || match.CurrentFolder != "" {
			t.Errorf("unexpected suggestion: %+v, want %+v", match, wanted.candidate)
		}
		actual, err := os.Stat(filepath.Join(root, wanted.candidate.Folder))
		if err != nil || !os.SameFile(actual, result.FolderInfos[wanted.candidate.Folder]) {
			t.Errorf("no captured identity for %s: %v", wanted.candidate.Folder, err)
		}
	}
	if match := matches[assigned.ID]; match.Status != "assigned" || match.CurrentFolder != assigned.LocalFolder || match.folderRevision != assigned.folderRevision || len(match.Candidates) != 0 {
		t.Fatalf("existing assignment was not reserved: %+v", match)
	}
	if match := matches[unmatched.ID]; match.Status != "unmatched" || len(match.Candidates) != 0 {
		t.Fatalf("reserved folder suggested to another source: %+v", match)
	}
	var mapped int
	if err := service.db.QueryRowContext(t.Context(), "SELECT count(*) FROM sources WHERE local_folder<>''").Scan(&mapped); err != nil || mapped != 1 {
		t.Fatalf("preview changed stored assignments: %d / %v", mapped, err)
	}
}

func TestDiscoverReportsSharedAndMultipleCandidatesWithoutPicking(t *testing.T) {
	const firstID, secondID = "FolderID000", "FolderID001"
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "not-yt-dlp")})
	channel := discoverySource(t, service, "https://youtube.com/@Channel", "", "Library Alias")
	playlist := discoverySource(t, service, "https://youtube.com/playlist?list=PLExample", "", "")
	discoveryCached(t, service, channel, firstID, secondID)
	discoveryCached(t, service, playlist, firstID)
	discoveryVideo(t, root, "Real folder/Episode-["+firstID+"].mp4")
	discoveryVideo(t, root, "Real folder/Episode-["+secondID+"].mp4")
	discoveryFolder(t, root, "Library Alias")
	result, err := service.discoverFolderMatches(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	matches := discoveryBySource(result)
	first, second := matches[channel.ID], matches[playlist.ID]
	if first.Status != "ambiguous" || len(first.Candidates) != 2 || first.Candidates[0].Folder != "Real folder" || first.Candidates[0].VideoMatches != 2 {
		t.Errorf("expected both candidates, strongest first: %+v", first)
	}
	if second.Status != "ambiguous" || len(second.Candidates) != 1 || second.Candidates[0].Folder != "Real folder" {
		t.Errorf("shared folder was not flagged for review: %+v", second)
	}
}

func TestDiscoveryWalkStopsAtBudgetAndCancellation(t *testing.T) {
	root := t.TempDir()
	discoveryVideo(t, root, "Season.2024/Episode-[FolderID000].mp4")
	directory, err := os.OpenRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	defer directory.Close()
	known := map[string][]int64{"FolderID000": {1}}
	count := maxFolderDiscoveryEntries
	if _, err := discoveryVideoIDs(t.Context(), directory, &count, known); !errors.Is(err, errLocalScanLimit) {
		t.Fatalf("walk ignored shared budget: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	count = 0
	if _, err := discoveryVideoIDs(ctx, directory, &count, known); !errors.Is(err, context.Canceled) {
		t.Fatalf("walk ignored cancellation: %v", err)
	}
}

func TestDiscoveryUsesOnlyKnownVideoIDsInLargeShares(t *testing.T) {
	root := t.TempDir()
	const knownID = "FolderID000"
	discoveryVideo(t, root, "Season.2024/Known-["+knownID+"].mp4")
	discoveryVideo(t, root, "Season.2024/Not in the index-[FolderID001].mp4")
	if err := os.WriteFile(filepath.Join(root, "Season.2024/Empty-[FolderID002].mp4"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	directory, err := os.OpenRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	defer directory.Close()
	// The preview accepts a share that has already consumed the former global entry budget.
	count := 100000
	ids, err := discoveryVideoIDs(t.Context(), directory, &count, map[string][]int64{knownID: {1}, "FolderID002": {1}})
	if err != nil || len(ids) != 1 || !ids[knownID] {
		t.Fatalf("got evidence %v and error %v, want only %q", ids, err, knownID)
	}
}
