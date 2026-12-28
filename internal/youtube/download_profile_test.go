package youtube

import (
	"encoding/xml"
	"fmt"
	"image"
	"image/jpeg"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func argumentValue(args []string, name string) string {
	i := slices.Index(args, name)
	if i < 0 || i+1 == len(args) {
		return ""
	}
	return args[i+1]
}

func TestDownloadUsesTheSourceProfile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	argsFile := filepath.Join(t.TempDir(), "args")
	t.Setenv("QWB_TEST_PROFILE_ARGS", argsFile)
	thumbnail := filepath.Join(t.TempDir(), "thumb.jpg")
	imageFile, err := os.Create(thumbnail)
	if err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(imageFile, image.NewRGBA(image.Rect(0, 0, 3, 2)), nil); err != nil {
		t.Fatal(err)
	}
	if err := imageFile.Close(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("QWB_TEST_PROFILE_THUMBNAIL", thumbnail)
	root, handler, source := downloadFixture(t, `#!/bin/sh
set -eu
printf '%s\n' "$@" > "$QWB_TEST_PROFILE_ARGS"
printf '%s\n' 'synthetic video' > video.mkv
cp "$QWB_TEST_PROFILE_THUMBNAIL" video.jpg
printf '%s\n' 'QWB_FILE "video.mkv"' 'QWB_DATE "20231231"'
`)
	global := DownloadSettings{MaxHeight: 2160, Container: "mp4", Subtitles: "off", SubtitleLanguages: []string{}}
	override := DownloadSettings{
		MaxHeight: 720, Container: "mkv", Subtitles: "auto", SubtitleLanguages: []string{"fr", "en-US"},
		EmbedMetadata: true, EmbedThumbnail: true,
	}
	request[any](t, handler, http.MethodPut, "/download-settings", map[string]any{"settings": global}, http.StatusOK)
	request[any](t, handler, http.MethodPut, sourcePath(source.ID)+"/download-settings", map[string]any{"settings": override}, http.StatusOK)
	path := fmt.Sprintf("/sources/%d/videos/%s/download", source.ID, sampleID)
	job := request[DownloadJob](t, handler, http.MethodPost, path, nil, http.StatusAccepted)
	waitForDownload(t, handler, job.ID, func(job DownloadJob) bool { return job.Status == "succeeded" })
	data, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	args := strings.Split(strings.TrimSpace(string(data)), "\n")
	for name, want := range map[string]string{
		"--format": "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format": "mkv", "--remux-video": "mkv",
		"--sub-langs": "fr,en-US", "--convert-subs": "srt", "--": watchURL(sampleID),
	} {
		if got := argumentValue(args, name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	for _, option := range []string{"--embed-subs", "--write-auto-subs", "--embed-metadata", "--embed-chapters", "--embed-thumbnail", "--write-thumbnail", "--ignore-config"} {
		if !slices.Contains(args, option) {
			t.Errorf("missing %s", option)
		}
	}
	season := filepath.Join(root, "Example", "Season.2023")
	stem := filepath.Join(season, "Example.S2023E20231231000001.Manual.Fixture.77E7ED9A")
	if movie, err := os.ReadFile(stem + ".mkv"); err != nil || string(movie) != "synthetic video\n" {
		t.Fatalf("downloaded video changed: %q, %v", movie, err)
	}
	if got, err := readEpisodeThumbnail(stem + ".jpg"); err != nil || len(got) == 0 {
		t.Fatalf("missing episode JPEG: %v", err)
	}
	nfo, err := os.ReadFile(stem + ".nfo")
	if err != nil {
		t.Fatal(err)
	}
	var details episodeNFO
	if err := xml.Unmarshal(nfo, &details); err != nil || details.Title != "Manual / Fixture" ||
		details.Aired != "2023-12-31" || details.Season != 2023 || details.Episode != 1231000001 {
		t.Fatalf("unexpected episode NFO: %+v, %v", details, err)
	}
	const expectedHints = "Pattern: *.S{s,l4}E2023{e,l10}.*.mkv\nPattern: *.S{s,l4}E2023{e,l10}.*.mp4\n"
	if hints, err := os.ReadFile(filepath.Join(season, ".plexmatch")); err != nil || string(hints) != expectedHints {
		t.Fatalf("missing Plex scan pattern: %q, %v", hints, err)
	}
}

func TestDownloadProfileDefaultsAndThumbnailContainer(t *testing.T) {
	settings := DownloadSettings{Container: "auto", Subtitles: "off"}
	args := downloadArgs(sampleID, settings)
	if argumentValue(args, "--format") != "bv*+ba/b" || argumentValue(args, "--merge-output-format") != "mkv" ||
		slices.Contains(args, "--write-subs") || slices.Contains(args, "--embed-thumbnail") || !slices.Contains(args, "--write-thumbnail") {
		t.Fatalf("default downloader behavior changed: %v", args)
	}
	settings.EmbedThumbnail = true
	args = downloadArgs(sampleID, settings)
	if argumentValue(args, "--remux-video") != "mkv" || !slices.Contains(args, "--embed-thumbnail") {
		t.Fatalf("automatic container selection must support thumbnails: %v", args)
	}
	settings.Container = "mp4"
	if args := downloadArgs(sampleID, settings); argumentValue(args, "--remux-video") != "mp4" || !slices.Contains(args, "--write-thumbnail") {
		t.Fatalf("the explicit MP4 profile must be preserved: %v", args)
	}
}
