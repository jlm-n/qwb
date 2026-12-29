package youtube

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
)

const downloadStagingFolder = ".qwb-download-staging"

func (s *Service) openDownloadStaging() (*os.Root, error) {
	root, err := s.openMediaRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if err := root.Mkdir(downloadStagingFolder, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, downloadWriteError("create the YouTube staging folder", downloadStagingFolder, err)
	}
	info, err := root.Lstat(downloadStagingFolder)
	if err != nil {
		return nil, downloadWriteError("inspect the YouTube staging folder", downloadStagingFolder, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("The YouTube staging path %q must be a directory without a symbolic link.", downloadStagingFolder)
	}
	staging, err := openInspectedSourceFolder(root, downloadStagingFolder, info)
	if err != nil {
		return nil, downloadWriteError("open the YouTube staging folder", downloadStagingFolder, err)
	}
	return staging, nil
}

func createDownloadWorkspace(parent *os.Root) (*os.Root, func(), error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, nil, err
	}
	name := "job-" + hex.EncodeToString(random[:])
	if err := parent.Mkdir(name, 0o700); err != nil {
		return nil, nil, downloadWriteError("create a YouTube download workspace", downloadStagingFolder, err)
	}
	cleanup := func() {
		if err := parent.RemoveAll(name); err != nil {
			slog.Warn("Could not clean the YouTube download workspace", "workspace", name, "error", err)
		}
	}
	info, err := inspectSourceFolder(parent, name, false)
	if err != nil {
		cleanup()
		return nil, nil, downloadWriteError("inspect the YouTube download workspace", downloadStagingFolder, err)
	}
	workspace, err := openInspectedSourceFolder(parent, name, info)
	if err != nil {
		cleanup()
		return nil, nil, downloadWriteError("open the YouTube download workspace", downloadStagingFolder, err)
	}
	return workspace, func() {
		workspace.Close()
		cleanup()
	}, nil
}

func downloadWorkspacePath(workspace *os.Root) (string, error) {
	dir, err := filepath.EvalSymlinks(workspace.Name())
	if err != nil {
		return "", downloadWriteError("resolve the YouTube download workspace", downloadStagingFolder, err)
	}
	attached, err := os.Stat(dir)
	if err != nil {
		return "", downloadWriteError("open the YouTube download workspace", downloadStagingFolder, err)
	}
	original, err := workspace.Stat(".")
	if err != nil || !os.SameFile(attached, original) {
		return "", errors.New("The YouTube download workspace changed before yt-dlp could start.")
	}
	return dir, nil
}

func configureDownloadWorkspace(cmd *exec.Cmd, dir string) {
	cmd.Dir = dir
	// Standalone yt-dlp extracts its runtime into the process temp directory.
	// Deno and all postprocessors inherit the same private workspace.
	cmd.Env = append(cmd.Environ(), "TMPDIR="+dir, "TMP="+dir, "TEMP="+dir, "DENO_DIR="+filepath.Join(dir, ".deno"))
}
