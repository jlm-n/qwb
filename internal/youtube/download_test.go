package youtube

import (
	"context"
	"errors"
	"fmt"
	"hash/crc32"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestManualDownloadPublishesOnceWithExactDate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	gate := filepath.Join(t.TempDir(), "continue")
	t.Setenv("QWB_TEST_DOWNLOAD_GATE", gate)
	builder := `#!/bin/sh
set -eu
seen_watch=false
seen_no_playlist=false
seen_no_config=false
seen_date_template=false
for arg do
  case "$arg" in
    'https://www.youtube.com/watch?v=AbCdEfGhIj0') seen_watch=true ;;
    --no-playlist) seen_no_playlist=true ;;
    --ignore-config) seen_no_config=true ;;
    'after_move:QWB_DATE %(release_date,release_timestamp>%Y%m%d,upload_date,timestamp>%Y%m%d)j') seen_date_template=true ;;
    --yes-playlist|--exec|--cookies|--download-archive) exit 7 ;;
  esac
done
[ "$seen_watch" = true ]
[ "$seen_no_playlist" = true ]
[ "$seen_no_config" = true ]
[ "$seen_date_template" = true ]
workspace=$(pwd -P)
media_root=$(cd "$QWB_TEST_YOUTUBE_ROOT" && pwd -P)
[ "${workspace%/*}" = "$media_root/.qwb-download-staging" ]
[ "$TMPDIR" = "$workspace" ]
[ "$TMP" = "$workspace" ]
[ "$TEMP" = "$workspace" ]
[ "$DENO_DIR" = "$workspace/.deno" ]
mkdir -p "$DENO_DIR"
printf 'scratch\n' > "$TMPDIR/fragment.part"
printf 'cache\n' > "$DENO_DIR/cache"
printf '%s\n' 'QWB_PROGRESS 240 800 NA'
while [ ! -f "$QWB_TEST_DOWNLOAD_GATE" ]; do sleep 0.02; done
printf '%s\n' 'QWB_POSTPROCESS'
printf 'synthetic video bytes\n' > video.mp4
printf 'QWB_FILE "%s/video.mp4"\n' "$(pwd -P)"
printf '%s\n' 'QWB_DATE "20231231"'
printf '%s\n' 'QWB_INDEX 7' 'QWB_TIMESTAMP 1704033000'
`
	root, handler, source := downloadFixture(t, builder)
	t.Setenv("QWB_TEST_YOUTUBE_ROOT", root)
	t.Setenv("TMPDIR", filepath.Join(root, "unavailable-process-temp"))
	stagingRoot := filepath.Join(root, ".qwb-download-staging")
	if _, err := os.Lstat(stagingRoot); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("verification created a download staging directory: %v", err)
	}
	settings := defaultDownloadSettings()
	settings.Container = "mp4"
	request[any](t, handler, http.MethodPut, "/download-settings", map[string]any{"settings": settings}, http.StatusOK)
	if err := os.Remove(filepath.Join(root, source.LocalFolder)); err != nil {
		t.Fatal(err)
	}
	destination := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	request[map[string]string](t, handler, http.MethodPost, fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, secondID), nil, http.StatusNotFound)
	job := request[DownloadJob](t, handler, http.MethodPost, destination, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Progress != nil })
	if job.Status != "running" || *job.Progress != 28.5 {
		t.Fatalf("unexpected progress: %+v", job)
	}
	workspaces, err := os.ReadDir(stagingRoot)
	if err != nil || len(workspaces) != 1 || !workspaces[0].IsDir() {
		t.Fatalf("expected a single active workspace: %v, %v", workspaces, err)
	}
	workspace, err := workspaces[0].Info()
	if err != nil || workspace.Mode().Perm()&0o077 != 0 {
		t.Fatalf("workspace is not private: %v, %v", workspace, err)
	}
	duplicate := request[DownloadJob](t, handler, http.MethodPost, destination, nil, http.StatusAccepted)
	if duplicate.ID != job.ID {
		t.Fatalf("duplicate download queued with ID %d instead of %d", duplicate.ID, job.ID)
	}
	active := request[struct {
		Jobs []DownloadJob `json:"jobs"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/downloads", nil, http.StatusOK)
	if len(active.Jobs) != 1 || active.Jobs[0].ID != job.ID || active.Jobs[0].Status != "running" {
		t.Fatalf("could not resume the running download on opening the source: %+v", active)
	}
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	if job.Progress == nil || *job.Progress != 100 {
		t.Fatalf("missing final progress: %+v", job)
	}
	if entries, err := os.ReadDir(stagingRoot); err != nil || len(entries) != 0 {
		t.Fatalf("staging files left behind after publication: %v, %v", entries, err)
	}
	season := filepath.Join(root, "Example", "Season.2023")
	files, err := filepath.Glob(filepath.Join(season, "*.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 || filepath.Base(files[0]) != "Example.S2023E20231231000007.Manual.Fixture.53D827AA.mp4" {
		t.Fatalf("unexpected season files: %v", files)
	}
	body, err := os.ReadFile(files[0])
	if err != nil || string(body) != "synthetic video bytes\n" {
		t.Fatalf("publication did not preserve the synthetic payload: %v", err)
	}
	if data, err := os.ReadFile(strings.TrimSuffix(files[0], ".mp4") + ".nfo"); err != nil || !strings.Contains(string(data), "<episode>1231000007</episode>") {
		t.Fatalf("missing MP4 sidecar or unexpected number: %q, %v", data, err)
	}
	videos := request[struct {
		Videos []Video `json:"videos"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 {
		t.Fatalf("unexpected video results: %+v", videos)
	}
	video := videos.Videos[0]
	if video.ID != sampleID || !video.Archived || video.AirDate != "2023-12-31" || video.DateApproximate || len(video.LocalFiles) != 1 {
		t.Fatalf("completed download not reflected in video inventory: %+v", video)
	}
	scan := request[refreshJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/scan", nil, http.StatusAccepted)
	waitRefresh(t, handler, scan.ID, func(job refreshJob) bool { return job.Status == "succeeded" })
	videos = request[struct {
		Videos []Video `json:"videos"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || videos.Videos[0].ID != sampleID || len(videos.Videos[0].LocalFiles) != 1 || videos.Videos[0].LocalFiles[0].Path != video.LocalFiles[0].Path {
		t.Fatalf("rescan lost the ID or renamed file: %+v", videos)
	}
	request[map[string]string](t, handler, http.MethodPost, destination, nil, http.StatusConflict)
}

func TestDownloadRejectsSymlinkStagingRoot(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture and symlinks")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'unexpected download\n' > "$QWB_TEST_STAGE_MARKER"
exit 1
`)
	outside := t.TempDir()
	marker := filepath.Join(outside, "started")
	t.Setenv("QWB_TEST_STAGE_MARKER", marker)
	if err := os.Symlink(outside, filepath.Join(root, ".qwb-download-staging")); err != nil {
		t.Fatal(err)
	}
	job := request[DownloadJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/videos/"+sampleID+"/download", nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if !strings.Contains(job.Error, ".qwb-download-staging") || !strings.Contains(strings.ToLower(job.Error), "symbolic link") {
		t.Fatalf("expected a staging symlink diagnostic, got %+v", job)
	}
	if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
		t.Fatalf("symlink target changed or yt-dlp ran: %v, %v", entries, err)
	}
}

func TestDownloadStagingOutOfSpaceCleansUpWithoutRetry(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'partial video\n' > video.part
printf '%s\n' 'ERROR: unable to write video.part: No space left on device' >&2
exit 1
`)
	job := request[DownloadJob](t, handler, http.MethodPost, sourcePath(source.ID)+"/videos/"+sampleID+"/download", nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if !strings.Contains(job.Error, ".qwb-download-staging") || !strings.Contains(strings.ToLower(job.Error), "space") || job.RetryAt != nil {
		t.Fatalf("expected a staging-space failure without a retry, got %+v", job)
	}
	if entries, err := os.ReadDir(filepath.Join(root, ".qwb-download-staging")); err != nil || len(entries) != 0 {
		t.Fatalf("staging files left behind after failure: %v, %v", entries, err)
	}
}

func TestDownloadWithNoDateUsesUndatedFolder(t *testing.T) {
	var output downloadOutput
	_, _ = output.Write([]byte("QWB_DATE NA\n"))
	output.flush()
	if got := downloadSeason(downloadAirDate(output.date)); got != "Undated" {
		t.Fatalf("got season folder %q for a missing date, want Undated", got)
	}
}

func TestDownloadWriteErrorShowsTheSeasonAndCause(t *testing.T) {
	for _, item := range []struct {
		err  error
		want string
	}{
		{fs.ErrPermission, "does not have write permission"},
		{syscall.EROFS, "read-only"},
		{syscall.ENOSPC, "out of space"},
		{syscall.EDQUOT, "quota"},
	} {
		stage := &fs.PathError{Op: "open", Path: ".qwb-download-hidden", Err: item.err}
		err := downloadWriteError("stage the video", "Fixture/Season.2026", stage)
		if !errors.Is(err, item.err) || !strings.Contains(err.Error(), item.want) ||
			!strings.Contains(err.Error(), "Fixture/Season.2026") || strings.Contains(err.Error(), stage.Path) {
			t.Errorf("unexpected staging error: %v", err)
		}
	}
}

func TestUnwritableKnownSeasonStopsDownloadBeforeYTDLP(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX permissions and a shell fixture")
	}
	media := t.TempDir()
	season := filepath.Join(media, "Example", "Season.2026")
	if err := os.MkdirAll(season, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(season, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(season, 0o700) })
	if probe, err := os.CreateTemp(season, "test-write-"); err == nil {
		probe.Close()
		os.Remove(probe.Name())
		t.Skip("the test process can write to a non-writable directory")
	} else if !errors.Is(err, fs.ErrPermission) {
		t.Fatal(err)
	}
	bin := filepath.Join(t.TempDir(), "yt-dlp")
	marker := filepath.Join(t.TempDir(), "started")
	t.Setenv("QWB_TEST_STAGE_MARKER", marker)
	if err := os.WriteFile(bin, []byte("#!/bin/sh\ntouch \"$QWB_TEST_STAGE_MARKER\"\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{Binary: bin, MediaRoot: media, Probe: func(context.Context, string, int) (ProbeResult, error) {
		return ProbeResult{Videos: []Video{{ID: sampleID, AirDate: "2026-12-17"}}}, nil
	}})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	base := sourcePath(source.ID)
	request[Source](t, handler, http.MethodPut, base+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verify := request[Job](t, handler, http.MethodPost, base+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, verify.ID, "succeeded")
	job := request[DownloadJob](t, handler, http.MethodPost, base+"/videos/"+sampleID+"/download", nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if !strings.Contains(job.Error, "Example/Season.2026") || !strings.Contains(job.Error, "does not have write permission") {
		t.Fatalf("expected the specific write failure: %+v", job)
	}
	if _, err := os.Stat(marker); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("yt-dlp started despite the write failure: %v", err)
	}
}

func TestRecoverLinkedDownloadFromPublicationIntent(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	store := testService(t, Options{MediaRoot: root, Binary: filepath.Join(t.TempDir(), "no-yt-dlp")})
	source := testSource(t, store.Handler(), "https://youtube.com/@Example", true)
	source, err := store.setLocalFolder(ctx, source.ID, "Example")
	if err != nil {
		t.Fatal(err)
	}
	checksum := crc32.ChecksumIEEE([]byte("fixture"))
	name := fmt.Sprintf("Example.S2023E20231231000001.Sample.%08X.mkv", checksum)
	rel := filepath.ToSlash(filepath.Join("Example", "Season.2023", name))
	fixtureLocalVideo(t, root, rel)
	body, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		t.Fatal(err)
	}
	// This represents a restart after the completed file was linked but before
	// its archive and inventory records were committed.
	tx, err := store.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	intent := publishedVideo{localEpisodeFile: localEpisodeFile{
		LocalFile: LocalFile{Path: rel, Size: int64(len(body))}, videoID: sampleID,
		title: "Sample", airDate: "2023-12-31", seasonYear: 2023,
	}, checksum: checksum}
	if err := savePublicationIntent(ctx, tx, source.ID, intent); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO source_episode_numbers(source_id, air_date, video_id, episode_index)
		VALUES (?, ?, ?, 1)`, source.ID, intent.airDate, sampleID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	folder, err := store.openMediaFolder(source)
	if err != nil {
		t.Fatal(err)
	}
	defer folder.Close()
	if recovered, err := store.recoverDownload(ctx, source, folder, sampleID); err != nil || !recovered {
		t.Fatalf("expected the completed file to be reused before retrying yt-dlp: %v, %v", recovered, err)
	}
	if data, err := os.ReadFile(filepath.Join(root, strings.TrimSuffix(rel, ".mkv")+".nfo")); err != nil || !strings.Contains(string(data), "<episode>1231000001</episode>") {
		t.Fatalf("recovery lost the published episode number: %q, %v", data, err)
	}
	if _, err := store.scanLocal(ctx, source.ID); err != nil {
		t.Fatal(err)
	}
	videos, err := store.listVideos(ctx, source.ID)
	if err != nil || len(videos) != 1 || videos[0].ID != sampleID || !videos[0].Archived || len(videos[0].LocalFiles) != 1 || videos[0].LocalFiles[0].Path != rel {
		t.Fatalf("publication intent did not restore the YouTube ID: %+v, %v", videos, err)
	}
}

func TestManualDownloadRejectsSymlinkDestinationAndKeepsArchiveUnchanged(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture and symlinks")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'synthetic fixture bytes\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "Example", "Season.2023")); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	job := request[DownloadJob](t, handler, http.MethodPost, path, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if !strings.Contains(job.Error, "destination") {
		t.Fatalf("expected destination failure, got %+v", job)
	}
	files, err := os.ReadDir(outside)
	if err != nil || len(files) != 0 {
		t.Fatalf("symlink target changed: %v, %v", files, err)
	}
	videos := request[struct {
		Videos []Video `json:"videos"`
	}](t, handler, http.MethodGet, sourcePath(source.ID)+"/videos", nil, http.StatusOK)
	if len(videos.Videos) != 1 || videos.Videos[0].Archived {
		t.Fatalf("failed download changed archive: %+v", videos)
	}
}

func TestManualDownloadDoesNotReplaceAnUnindexedFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf 'new fixture bytes\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`)
	season := filepath.Join(root, "Example", "Season.2023")
	if err := os.Mkdir(season, 0700); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(season, "Example.S2023E20231231000001.Manual.Fixture.43D3FABE.mp4")
	if err := os.WriteFile(existing, []byte("existing video"), 0600); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	job := request[DownloadJob](t, handler, http.MethodPost, path, nil, http.StatusAccepted)
	job = waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "failed" })
	if job.Error != errVideoOnDisk.Error() {
		t.Fatalf("unexpected result for conflicting path: %+v", job)
	}
	retained, err := os.ReadFile(existing)
	if err != nil || string(retained) != "existing video" {
		t.Fatalf("existing video was overwritten: %v", err)
	}
	contents, err := os.ReadDir(season)
	if err != nil || len(contents) != 1 {
		t.Fatalf("failed download left extra files: %v, %v", contents, err)
	}
}

const automaticDownloadScript = `#!/bin/sh
set -eu
printf '%s\n' 'QWB_PROGRESS 240 800 NA'
while [ ! -f "$QWB_TEST_DOWNLOAD_GATE" ]; do sleep 0.02; done
printf 'automatic synthetic fixture\n' > video.mp4
printf '%s\n' 'QWB_FILE "video.mp4"' 'QWB_DATE "20231231"'
`

func TestAutomaticDownloadCreatesMissingSourceFolder(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root, store, source := automaticQueueFixture(t)
	folder := filepath.Join(root, source.LocalFolder)
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if err := store.startAutomaticVerification(ctx, source.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	waitAutomaticVerification(t, store, source.ID, 0)
	if _, err := os.Stat(folder); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("metadata verification created a media folder: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `UPDATE automatic_pending SET leased_folder_revision=NULL WHERE source_id=?`, source.ID); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("QWB_TEST_DOWNLOAD_GATE"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.dispatchAutomaticSource(ctx, source.ID, time.Now().Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	jobs, err := store.recentDownloads(ctx, source.ID)
	if err != nil || len(jobs) != 1 || !jobs[0].Automatic {
		t.Fatalf("expected one automatic download: %+v, %v", jobs, err)
	}
	waitForDownload(t, store.Handler(), jobs[0].ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	if _, err := os.Stat(filepath.Join(folder, "Season.2023", "Example.S2023E20231231000001.Automatic.Fixture.BA5176D0.mp4")); err != nil {
		t.Fatalf("automatic download did not publish to the recreated folder: %v", err)
	}
}

func TestAutomaticDownloadIgnoresArchivedAndLocalVideos(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	for _, state := range []string{"archive", "another-source", "unindexed-file"} {
		t.Run(state, func(t *testing.T) {
			root, store, source := automaticQueueFixture(t)
			switch state {
			case "archive":
				if _, err := store.db.ExecContext(t.Context(), "INSERT INTO archive(video_id) VALUES (?)", sampleID); err != nil {
					t.Fatal(err)
				}
			case "another-source":
				other := testSource(t, store.Handler(), "https://youtube.com/@OtherFolder", true)
				folder := filepath.Join(root, "Other")
				if err := os.Mkdir(folder, 0o700); err != nil {
					t.Fatal(err)
				}
				writeAutomaticFixtureFile(t, folder)
				if _, err := store.setLocalFolder(t.Context(), other.ID, "Other"); err != nil {
					t.Fatal(err)
				}
				if _, err := store.scanLocal(t.Context(), other.ID); err != nil {
					t.Fatal(err)
				}
			case "unindexed-file":
				writeAutomaticFixtureFile(t, filepath.Join(root, "Example"))
			}
			job, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID)
			if state == "unindexed-file" {
				if err != nil {
					t.Fatal(err)
				}
				job = waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Skipped })
				if !job.Automatic || job.Progress != nil {
					t.Fatalf("an unindexed video was transferred: %+v", job)
				}
			} else if !errors.Is(err, errAutomaticSatisfied) {
				t.Fatalf("queued an automatic download instead of reusing existing media: %+v, %v", job, err)
			}
			if state == "archive" {
				if _, err := store.queueDownload(t.Context(), source.ID, sampleID, false); err != nil {
					t.Fatalf("an archive entry should not prevent an explicit manual download: %v", err)
				}
			}
		})
	}
}

func TestAutomaticDownloadRechecksPublicationAfterPauseOrImport(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	for _, change := range []string{"pause", "archive"} {
		t.Run(change, func(t *testing.T) {
			root, store, source := automaticQueueFixture(t)
			gate := filepath.Join(t.TempDir(), "publish-gate")
			t.Setenv("QWB_TEST_DOWNLOAD_GATE", gate)
			if _, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID, source.folderRevision-1); !errors.Is(err, errLocalFolderChanged) {
				t.Fatalf("an old folder revision was accepted: %v", err)
			}
			job, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID, source.folderRevision)
			if err != nil {
				t.Fatal(err)
			}
			waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Progress != nil })
			duplicate, err := store.queueAutomaticDownload(t.Context(), source.ID, sampleID)
			if err != nil || duplicate.ID != job.ID {
				t.Fatalf("unexpected duplicate automatic job: %+v, %v", duplicate, err)
			}
			if change == "pause" {
				other := testSource(t, store.Handler(), "https://youtube.com/@DuplicateDownload", true)
				if err := os.Mkdir(filepath.Join(root, "Other"), 0o700); err != nil {
					t.Fatal(err)
				}
				if _, err := store.setLocalFolder(t.Context(), other.ID, "Other"); err != nil {
					t.Fatal(err)
				}
				verification := request[Job](t, store.Handler(), http.MethodPost, sourcePath(other.ID)+"/verify", nil, http.StatusAccepted)
				waitForJob(t, store.Handler(), verification.ID, "succeeded")
				if _, err := store.queueDownload(t.Context(), other.ID, sampleID, false); !errors.Is(err, errAutomaticBusy) {
					t.Fatalf("allowed a duplicate while an automatic download was active: %v", err)
				}
				request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID), map[string]bool{"paused": true}, http.StatusOK)
			} else {
				if _, err := store.db.ExecContext(t.Context(), "INSERT INTO archive(video_id) VALUES (?)", sampleID); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(gate, nil, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			waitForDownload(t, store.Handler(), job.ID, func(job DownloadJob) bool { return job.Skipped })
			if files, err := filepath.Glob(filepath.Join(root, "Example", "*", "*.mp4")); err != nil || len(files) != 0 {
				t.Fatalf("a disabled or previously archived job published a video: %v, %v", files, err)
			}
		})
	}
}

func writeAutomaticFixtureFile(t *testing.T, folder string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(folder, "Original-["+sampleID+"].mp4"), []byte("fixture media"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func automaticQueueFixture(t *testing.T) (string, *Service, Source) {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "Example"), 0o700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "fixture-yt-dlp")
	if err := os.WriteFile(binary, []byte(automaticDownloadScript), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("QWB_TEST_DOWNLOAD_GATE", filepath.Join(t.TempDir(), "unused-gate"))
	store := testService(t, Options{Binary: binary, MediaRoot: root, Probe: func(context.Context, string, int) (ProbeResult, error) {
		return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Automatic Fixture"}}}, nil
	}})
	source := testSource(t, store.Handler(), "https://youtube.com/@AutomaticDownload", true)
	source = request[Source](t, store.Handler(), http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verification := request[Job](t, store.Handler(), http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, store.Handler(), verification.ID, "succeeded")
	source, err := readSource(t.Context(), store.db, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), `INSERT INTO automatic_pending(source_id,video_id,not_before,leased_folder_revision)
		VALUES (?,?,?,?)`, source.ID, sampleID, time.Now().Add(time.Hour).Unix(), source.folderRevision); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), `UPDATE sources SET automatic_checked_at=?,automatic_baselined=1
		WHERE id=?`, time.Now().Unix(), source.ID); err != nil {
		t.Fatal(err)
	}
	request[Source](t, store.Handler(), http.MethodPatch, sourcePath(source.ID), map[string]any{"paused": false, "intervalSeconds": 3600}, http.StatusOK)
	source, err = readSource(t.Context(), store.db, source.ID)
	if err != nil {
		t.Fatal(err)
	}
	return root, store, source
}

func downloadFixture(t *testing.T, script string) (string, http.Handler, Source) {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "Example"), 0700); err != nil {
		t.Fatal(err)
	}
	binary := filepath.Join(t.TempDir(), "fixture-dlp")
	if err := os.WriteFile(binary, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	service := testService(t, Options{
		Binary: binary, MediaRoot: root, Probe: func(context.Context, string, int) (ProbeResult, error) {
			return ProbeResult{Videos: []Video{{ID: sampleID, Title: "Manual / Fixture", AirDate: "2021-01-02", DateApproximate: true}}}, nil
		},
	})
	handler := service.Handler()
	source := testSource(t, handler, "https://youtube.com/@Example", true)
	source = request[Source](t, handler, http.MethodPut, sourcePath(source.ID)+"/folder", map[string]string{"folder": "Example"}, http.StatusOK)
	verification := request[Job](t, handler, http.MethodPost, sourcePath(source.ID)+"/verify", nil, http.StatusAccepted)
	waitForJob(t, handler, verification.ID, "succeeded")
	return root, handler, source
}

func waitForDownload(t *testing.T, handler http.Handler, id int64, done func(DownloadJob) bool) DownloadJob {
	t.Helper()
	timeout := time.After(5 * time.Second)
	for {
		job := request[DownloadJob](t, handler, http.MethodGet, fmt.Sprintf("/download-jobs/%d", id), nil, http.StatusOK)
		if done(job) {
			return job
		}
		if job.Status == "succeeded" || job.Status == "failed" {
			t.Fatalf("unexpected terminal download: %+v", job)
		}
		select {
		case <-timeout:
			t.Fatalf("download did not reach expected state: %+v", job)
		case <-time.After(5 * time.Millisecond):
		}
	}
}
