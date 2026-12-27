package youtube

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func fixtureLocalVideo(t *testing.T, root, name string) {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestLocalScanLimitsPreserveCompleteResults(t *testing.T) {
	folder := t.TempDir()
	fixtureLocalVideo(t, folder, "Episode-["+sampleID+"].mp4")
	fixtureLocalVideo(t, folder, "unrecognized.mp4")
	if err := os.WriteFile(filepath.Join(folder, "Empty-["+secondID+"].mp4"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	files, err := readLocalFilesWithLimits(t.Context(), root, "Channel", 3, 1)
	if err != nil || len(files) != 1 || files[0].videoID != sampleID {
		t.Fatalf("exact budget with one identified file: %+v, %v", files, err)
	}
	files, err = readLocalFilesWithLimits(t.Context(), root, "Channel", 2, 1)
	if files != nil || !errors.Is(err, errLocalScanEntries) || !errors.Is(err, errLocalScanLimit) {
		t.Fatalf("exceeded entry budget: %+v, %v", files, err)
	}

	fixtureLocalVideo(t, folder, "Second-["+secondID+"].mp4")
	files, err = readLocalFilesWithLimits(t.Context(), root, "Channel", 4, 1)
	if files != nil || !errors.Is(err, errLocalScanFiles) || !errors.Is(err, errLocalScanLimit) {
		t.Fatalf("exceeded recognized file budget: %+v, %v", files, err)
	}
}

func TestScopedLocalScanUsesVideoIDsAndPreservesArchive(t *testing.T) {
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root, Probe: func(context.Context, string, int) (ProbeResult, error) {
		return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Provider title", AirDate: "2024-01-03", DateApproximate: true}}}, nil
	}})
	handler := service.Handler()
	ctx := t.Context()
	channel := testSource(t, handler, "https://youtube.com/@Example", true)
	other := testSource(t, handler, "https://youtube.com/@Other", true)
	fixtureLocalVideo(t, root, "Channel/Season.2024/Channel.S2024E0102040000.Existing Video-["+sampleID+"].mp4")
	fixtureLocalVideo(t, root, "Channel/Season.2024/Copy ["+sampleID+"].mkv")
	fixtureLocalVideo(t, root, "Channel/Season.2022/Local episode-["+secondID+"].webm")
	fixtureLocalVideo(t, root, "Channel/Season.2024/Partial-[123456789ab].mp4.part")
	fixtureLocalVideo(t, root, "Channel/.qwb-download-staging/Unpublished-[123456789ac].mp4")
	fixtureLocalVideo(t, root, "Other/Season.2024/Other Episode-[123456789ad].mp4")
	if err := os.Symlink(filepath.Join(root, "Other"), filepath.Join(root, "Channel", "Symlink")); err != nil {
		t.Fatal(err)
	}
	folders := request[struct{ Folders []string }](t, handler, http.MethodGet, "/folders", nil, http.StatusOK).Folders
	if !reflect.DeepEqual(folders, []string{"Channel", "Other"}) {
		t.Fatalf("unexpected folder choices: %v", folders)
	}
	request[Source](t, handler, http.MethodPut, sourcePath(channel.ID)+"/folder", map[string]string{"folder": "Channel"}, http.StatusOK)
	request[Source](t, handler, http.MethodPut, sourcePath(other.ID)+"/folder", map[string]string{"folder": "Other"}, http.StatusOK)
	if _, err := service.applyImport(ctx, importInput{Archive: "youtube " + sampleID}); err != nil {
		t.Fatal(err)
	}
	job, err := service.queueVerification(ctx, channel.ID)
	if err != nil {
		t.Fatal(err)
	}
	waitForJob(t, handler, job.ID, "succeeded")
	updated, err := service.scanLocal(ctx, channel.ID)
	if err != nil || updated.LocalFileCount != 3 || updated.VideoCount != 2 || updated.LastScanAt == nil || !updated.Paused {
		t.Fatalf("unexpected local inventory: %+v %v", updated, err)
	}
	videos, err := service.listVideos(ctx, channel.ID)
	if err != nil || len(videos) != 2 {
		t.Fatalf("wanted two episodes, got %+v: %v", videos, err)
	}
	known, local := videos[0], videos[1]
	if known.ID != sampleID || known.Title != "Provider title" || !known.Archived || known.DateApproximate ||
		known.AirDate != "2024-01-02" || len(known.LocalFiles) != 2 || known.LocalFiles[0].Size != 7 {
		t.Fatalf("unexpected combination of metadata and files: %+v", known)
	}
	if local.ID != secondID || local.Title != "Local episode" || local.SeasonYear != 2022 || local.AirDate != "" ||
		local.Archived || !reflect.DeepEqual(local.LocalFiles, []LocalFile{{Path: "Channel/Season.2022/Local episode-[" + secondID + "].webm", Size: 7}}) {
		t.Fatalf("unexpected disk-only episode: %+v", local)
	}
	if videos, err = service.listVideos(ctx, other.ID); err != nil || len(videos) != 0 {
		t.Fatalf("scoped scan touched another source: %v %v", videos, err)
	}
	if _, _, err := service.downloadDestination(ctx, other.ID, sampleID); !errors.Is(err, errNotFound) {
		t.Fatalf("unexpected destination for unrelated video: %v", err)
	}
	if err := os.Remove(filepath.Join(root, local.LocalFiles[0].Path)); err != nil {
		t.Fatal(err)
	}
	updated, err = service.scanLocal(ctx, channel.ID)
	if err != nil || updated.LocalFileCount != 2 || updated.VideoCount != 1 {
		t.Fatalf("scan did not remove the vanished disk-only episode: %+v %v", updated, err)
	}
}

func TestFolderChangesAndUnavailableScansAreScoped(t *testing.T) {
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root})
	handler := service.Handler()
	ctx := t.Context()
	channel := testSource(t, handler, "https://youtube.com/@Example", true)
	other := testSource(t, handler, "https://youtube.com/@Other", true)
	fixtureLocalVideo(t, root, "Channel/Season.2022/2022-08-03 Example-["+sampleID+"].mkv")
	if err := os.Mkdir(filepath.Join(root, "Other"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "Channel"), filepath.Join(root, "Alias")); err != nil {
		t.Fatal(err)
	}
	changed, err := service.setLocalFolder(ctx, channel.ID, "Channel")
	if err != nil || changed.LocalFolder != "Channel" {
		t.Fatalf("folder did not update: %+v %v", changed, err)
	}
	for folder, want := range map[string]error{
		"Channel/Season.2022": errLocalFolderOverlap,
		"Alias":               errLocalFolderUnavailable,
		"Alias/Season.2022":   errLocalFolderUnavailable,
		"Channel/../Other":    errInvalidLocalFolder,
		"/tmp/Media":          errInvalidLocalFolder,
	} {
		if _, err := service.setLocalFolder(ctx, other.ID, folder); !errors.Is(err, want) {
			t.Errorf("folder %q: got %v, want %v", folder, err, want)
		}
	}
	if _, err := service.openMediaFolder(Source{LocalFolder: "Alias/Season.2022"}); err == nil || !strings.Contains(err.Error(), `"Alias" is a symbolic link`) {
		t.Fatalf("expected the inaccessible path component in the symbolic link error: %v", err)
	}
	denied := sourceFolderOpenError("Channel", &fs.PathError{Op: "open", Path: root, Err: fs.ErrPermission})
	if !errors.Is(denied, errLocalFolderUnavailable) || !strings.Contains(denied.Error(), `permission to open "Channel"`) || strings.Contains(denied.Error(), root) {
		t.Fatalf("unexpected permission error: %v", denied)
	}
	if _, err := service.scanLocal(ctx, channel.ID); err != nil {
		t.Fatal(err)
	}
	videos, err := service.listVideos(ctx, channel.ID)
	if err != nil || len(videos) != 1 || videos[0].AirDate != "2022-08-03" || videos[0].Title != "Example" {
		t.Fatalf("did not read the date and title of a QWB download: %+v %v", videos, err)
	}
	if err := os.Rename(filepath.Join(root, "Channel"), filepath.Join(root, ".Offline")); err != nil {
		t.Fatal(err)
	}
	stale, err := service.scanLocal(ctx, channel.ID)
	if !errors.Is(err, errLocalFolderUnavailable) || stale.ScanError == nil || !strings.Contains(*stale.ScanError, `"Channel" was not found`) ||
		stale.LastScanAt == nil || stale.LocalFileCount != 1 {
		t.Fatalf("scan did not retain the last successful inventory: %+v %v", stale, err)
	}
	if _, err := os.Stat(filepath.Join(root, "Channel")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("scan unexpectedly created the missing directory: %v", err)
	}
	recreated, err := service.setLocalFolder(ctx, channel.ID, "Channel")
	if err != nil || recreated.LastScanAt != nil || recreated.ScanError != nil || recreated.LocalFileCount != 0 {
		t.Fatalf("recreating the directory did not clear its stale inventory: %+v %v", recreated, err)
	}
	scan, err := service.startLocalScan(ctx, channel.ID)
	if err != nil {
		t.Fatal(err)
	}
	changed, err = service.setLocalFolder(ctx, channel.ID, "Other")
	if err != nil || changed.LocalFileCount != 0 || changed.LastScanAt != nil || changed.ScanError != nil {
		t.Fatalf("changed folder retained stale metadata: %+v %v", changed, err)
	}
	if _, err := service.finishLocalScan(ctx, scan, nil, nil); !errors.Is(err, errLocalFolderChanged) {
		t.Fatalf("stale scan committed after remapping: %v", err)
	}
	updated, err := service.setLocalFolder(ctx, channel.ID, "")
	if err != nil || updated.LocalFolder != "" {
		t.Fatalf("could not clear the folder: %+v %v", updated, err)
	}
}

func TestSavingLocalFolderCreatesIt(t *testing.T) {
	root := t.TempDir()
	service := testService(t, Options{MediaRoot: root})
	handler := service.Handler()
	first := testSource(t, handler, "https://youtube.com/@Example", true)
	other := testSource(t, handler, "https://youtube.com/@Other", true)
	const folder = "New show/Clips"
	fullPath := filepath.Join(root, filepath.FromSlash(folder))
	save := func() Source {
		return request[Source](t, handler, http.MethodPut, sourcePath(first.ID)+"/folder", map[string]string{"folder": folder}, http.StatusOK)
	}
	updated := save()
	if info, err := os.Stat(fullPath); err != nil || !info.IsDir() || updated.LocalFolder != folder {
		t.Fatalf("folder was not created and assigned: %+v, %v", updated, err)
	}
	request[map[string]string](t, handler, http.MethodPut, sourcePath(other.ID)+"/folder",
		map[string]string{"folder": folder + "/Blocked"}, http.StatusConflict)
	if _, err := os.Stat(filepath.Join(fullPath, "Blocked")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("an overlapping assignment created a folder: %v", err)
	}
	if err := os.Remove(fullPath); err != nil {
		t.Fatal(err)
	}
	updated = save()
	if info, err := os.Stat(fullPath); err != nil || !info.IsDir() || updated.LocalFolder != folder {
		t.Fatalf("saving the same path did not recreate the directory: %+v, %v", updated, err)
	}
}
