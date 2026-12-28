package patreon

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
)

var (
	patreonStagedMedia = regexp.MustCompile(`^media-([0-9]{1,6})\.([a-z0-9]{2,6})$`)
	errPatreonStorage  = errors.New("Could not publish into the selected Patreon folder. Check the media mount and folder permissions.")
	errPatreonOccupied = errors.New("The Patreon post folder already exists without a usable QWB download record.")
)

const patreonManifestName = ".qwb-patreon.json"

type patreonManifest struct {
	PostID string   `json:"postId"`
	Title  string   `json:"title"`
	Aired  string   `json:"aired,omitempty"`
	Files  []string `json:"files"`
}

type patreonDownloadOutput struct {
	line     []byte
	capped   bool
	progress func(string, *float64)
	title    string
	date     string
}

func (o *patreonDownloadOutput) Write(data []byte) (int, error) {
	for _, c := range data {
		if c == '\r' || c == '\n' {
			o.flush()
		} else if len(o.line) < 8192 {
			o.line = append(o.line, c)
		} else {
			o.capped = true
		}
	}
	return len(data), nil
}

func (o *patreonDownloadOutput) flush() {
	value := strings.TrimSpace(string(o.line))
	capped := o.capped
	o.line, o.capped = o.line[:0], false
	if capped {
		return
	}
	switch {
	case strings.HasPrefix(value, "QWB_TITLE "):
		_ = json.Unmarshal([]byte(strings.TrimPrefix(value, "QWB_TITLE ")), &o.title)
	case strings.HasPrefix(value, "QWB_DATE "):
		_ = json.Unmarshal([]byte(strings.TrimPrefix(value, "QWB_DATE ")), &o.date)
	case value == "QWB_POSTPROCESS":
		if o.progress != nil {
			o.progress("postprocess", nil)
		}
	case strings.HasPrefix(value, "QWB_PROGRESS "):
		fields := strings.Fields(strings.TrimPrefix(value, "QWB_PROGRESS "))
		if o.progress == nil || len(fields) != 3 {
			return
		}
		done, err := strconv.ParseFloat(fields[0], 64)
		if err != nil || done < 0 || math.IsNaN(done) || math.IsInf(done, 0) {
			return
		}
		for _, field := range fields[1:] {
			total, err := strconv.ParseFloat(field, 64)
			if err == nil && total > 0 && !math.IsInf(total, 0) {
				percentage := min(done/total*95, 95)
				o.progress("download", &percentage)
				return
			}
		}
	}
}

func (d *downloader) download(ctx context.Context, folder string, post postMetadata, progress func(string, *float64)) ([]string, error) {
	if !validPostID(post.ID) {
		return nil, errors.New("Choose a valid Patreon post.")
	}
	if err := validateFolder(folder); err != nil {
		return nil, err
	}
	if d == nil || d.mediaRoot == "" {
		return nil, errPatreonStorage
	}
	root, err := openPatreonMediaFolder(d.mediaRoot, folder, true)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	postFolder := "Patreon." + post.ID
	if existing, err := existingPatreonDownload(root, postFolder, post.ID); !errors.Is(err, fs.ErrNotExist) {
		return patreonRelativeFiles(folder, postFolder, existing), err
	}

	cmd, staging, err := d.command(ctx, []string{
		"--no-simulate", "--abort-on-error", "--no-overwrites", "--playlist-end", strconv.Itoa(maxPatreonMedia + 1),
		"--retries", "3", "--fragment-retries", "3", "--format", "bv*+ba/b/bestaudio", "--merge-output-format", "mkv",
		"--newline", "--progress", "--output", "media-%(playlist_index|1)s.%(ext)s",
		"--progress-template", "download:QWB_PROGRESS %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
		"--progress-template", "postprocess:QWB_POSTPROCESS", "--print", "after_move:QWB_TITLE %(title)j",
		"--print", "after_move:QWB_DATE %(release_date,upload_date)j",
	}, patreonPostURL(post.ID))
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(staging)
	var stderr patreonErrorTail
	stdout := &patreonDownloadOutput{progress: progress}
	cmd.Stdout, cmd.Stderr = stdout, &stderr
	if err := cmd.Run(); err != nil {
		return nil, patreonToolFailure(ctx, err, []byte(stderr))
	}
	stdout.flush()
	if progress != nil {
		progress("publish", nil)
	}
	manifest := patreonManifest{PostID: post.ID, Title: post.Title, Aired: post.AirDate}
	if title := patreonText(stdout.title, 300); title != "" && title != "NA" {
		manifest.Title = title
	}
	if day, err := time.Parse("20060102", stdout.date); err == nil && day.Year() >= 1900 {
		manifest.Aired = day.Format(time.DateOnly)
	} else if _, err := time.Parse(time.DateOnly, manifest.Aired); err != nil {
		manifest.Aired = ""
	}
	fresh, err := openPatreonMediaFolder(d.mediaRoot, folder, false)
	if err != nil {
		return nil, err
	}
	defer fresh.Close()
	before, beforeErr := root.Stat(".")
	after, afterErr := fresh.Stat(".")
	if beforeErr != nil || afterErr != nil || !os.SameFile(before, after) {
		return nil, errPatreonStorage
	}
	files, err := publishPatreonDownload(ctx, root, staging, postFolder, manifest)
	return patreonRelativeFiles(folder, postFolder, files), err
}

func patreonRelativeFiles(folder, postFolder string, files []string) []string {
	if files == nil {
		return nil
	}
	result := make([]string, len(files))
	for i, file := range files {
		result[i] = path.Join(folder, postFolder, file)
	}
	return result
}

func openPatreonMediaFolder(base, folder string, create bool) (*os.Root, error) {
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, errPatreonStorage
	}
	for _, part := range strings.Split(folder, "/") {
		if create {
			if err := root.Mkdir(part, 0755); err != nil && !errors.Is(err, fs.ErrExist) {
				root.Close()
				return nil, errPatreonStorage
			}
		}
		child, err := openPatreonDirectory(root, part)
		root.Close()
		if err != nil {
			return nil, errPatreonStorage
		}
		root = child
	}
	return root, nil
}

func openPatreonDirectory(root *os.Root, name string) (*os.Root, error) {
	before, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.IsDir() {
		return nil, errPatreonStorage
	}
	directory, err := root.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	after, err := directory.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		directory.Close()
		return nil, errPatreonStorage
	}
	return directory, nil
}

func existingPatreonDownload(root *os.Root, folder, postID string) ([]string, error) {
	postRoot, err := openPatreonDirectory(root, folder)
	if err != nil {
		return nil, err
	}
	defer postRoot.Close()
	before, err := postRoot.Lstat(patreonManifestName)
	if err != nil || !before.Mode().IsRegular() || before.Size() > 8192 {
		return nil, errPatreonOccupied
	}
	file, err := postRoot.Open(patreonManifestName)
	if err != nil {
		return nil, errPatreonOccupied
	}
	defer file.Close()
	after, err := file.Stat()
	if err != nil || !os.SameFile(before, after) {
		return nil, errPatreonOccupied
	}
	var manifest patreonManifest
	if err := json.NewDecoder(io.LimitReader(file, 8192)).Decode(&manifest); err != nil || manifest.PostID != postID ||
		len(manifest.Files) == 0 || len(manifest.Files) > maxPatreonMedia {
		return nil, errPatreonOccupied
	}
	for _, filename := range manifest.Files {
		if filename != filepath.Base(filename) || !patreonMediaExtension(strings.TrimPrefix(filepath.Ext(filename), ".")) {
			return nil, errPatreonOccupied
		}
		info, err := postRoot.Lstat(filename)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return nil, errPatreonOccupied
		}
	}
	return manifest.Files, nil
}

func patreonMediaExtension(extension string) bool {
	switch extension {
	case "aac", "aif", "aiff", "alac", "avi", "flac", "m4a", "m4v", "mka", "mkv", "mov", "mp3", "mp4", "mpeg", "oga", "ogg", "ogv", "opus", "ts", "wav", "webm", "wma", "wmv":
		return true
	default:
		return false
	}
}

func publishPatreonDownload(ctx context.Context, root *os.Root, staging, folder string, manifest patreonManifest) ([]string, error) {
	entries, err := os.ReadDir(staging)
	if err != nil {
		return nil, errPatreonStorage
	}
	type numberedMedia struct {
		name   string
		number int
	}
	var media []numberedMedia
	for _, entry := range entries {
		match := patreonStagedMedia.FindStringSubmatch(entry.Name())
		if match != nil && entry.Type().IsRegular() && patreonMediaExtension(match[2]) {
			number, _ := strconv.Atoi(match[1])
			media = append(media, numberedMedia{name: entry.Name(), number: number})
		}
	}
	if len(media) == 0 {
		return nil, errors.New("yt-dlp did not produce any supported Patreon audio or video.")
	}
	if len(media) > maxPatreonMedia {
		return nil, errors.New("The Patreon post contains too many media attachments.")
	}
	sort.SliceStable(media, func(i, j int) bool { return media[i].number < media[j].number })
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, errPatreonStorage
	}
	pending := ".qwb-patreon-" + hex.EncodeToString(random[:])
	if err := root.Mkdir(pending, 0700); err != nil {
		return nil, errPatreonStorage
	}
	defer root.RemoveAll(pending)
	target, err := openPatreonDirectory(root, pending)
	if err != nil {
		return nil, errPatreonStorage
	}
	defer target.Close()
	name := patreonFileTitle(manifest.Title, manifest.PostID)
	if manifest.Aired != "" {
		name = manifest.Aired + " " + name
	}
	for index, entry := range media {
		filename := name
		if len(media) > 1 {
			filename = fmt.Sprintf("%02d %s", index+1, filename)
		}
		filename += filepath.Ext(entry.name)
		if err := copyPatreonMedia(ctx, filepath.Join(staging, entry.name), target, filename); err != nil {
			return nil, err
		}
		manifest.Files = append(manifest.Files, filename)
	}
	data, err := json.Marshal(manifest)
	if err != nil {
		return nil, errPatreonStorage
	}
	manifestFile, err := target.OpenFile(patreonManifestName, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, errPatreonStorage
	}
	_, err = manifestFile.Write(data)
	if err := errors.Join(err, manifestFile.Sync(), manifestFile.Close()); err != nil {
		return nil, errPatreonStorage
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if existing, err := existingPatreonDownload(root, folder, manifest.PostID); !errors.Is(err, fs.ErrNotExist) {
		return existing, err
	}
	if err := root.Rename(pending, folder); err != nil {
		if existing, lookup := existingPatreonDownload(root, folder, manifest.PostID); lookup == nil {
			return existing, nil
		}
		return nil, errPatreonStorage
	}
	return manifest.Files, nil
}

func patreonFileTitle(title, id string) string {
	name := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || strings.ContainsRune(`/\:*?"<>|`, r) {
			return ' '
		}
		return r
	}, title)
	name = strings.Trim(patreonText(strings.Join(strings.Fields(name), " "), 110), " .")
	if name == "" {
		return "Patreon " + id
	}
	return name
}

func copyPatreonMedia(ctx context.Context, source string, target *os.Root, filename string) error {
	info, err := os.Lstat(source)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errPatreonStorage
	}
	input, err := os.Open(source)
	if err != nil {
		return errPatreonStorage
	}
	defer input.Close()
	opened, err := input.Stat()
	if err != nil || !os.SameFile(info, opened) || !opened.Mode().IsRegular() {
		return errPatreonStorage
	}
	output, err := target.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return errPatreonStorage
	}
	_, err = io.Copy(output, patreonContextReader{ctx: ctx, input: input})
	if err := errors.Join(err, output.Sync(), output.Close()); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errPatreonStorage
	}
	return nil
}

type patreonContextReader struct {
	ctx   context.Context
	input io.Reader
}

func (r patreonContextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.input.Read(buffer)
}
