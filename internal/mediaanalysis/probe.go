// Package mediaanalysis runs bounded local MediaInfo and HDR probes.
package mediaanalysis

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

type Error struct {
	Status  int
	Message string
}

func (e Error) Error() string { return e.Message }

func (e Error) HTTPStatus() int { return e.Status }

var (
	changed          = Error{http.StatusConflict, "The file changed or is no longer at the selected location."}
	mountUnavailable = Error{http.StatusNotFound, "The file location is unavailable. Check the media mount and read permissions on the QWB server."}
	safeExtension    = regexp.MustCompile(`(?i)^\.[a-z0-9]{1,16}$`)
	completeName     = regexp.MustCompile(`(?m)^Complete name\s*: [^\r\n]*`)
)

type File struct {
	LocalRoot, Marker                  string
	Path, RootIdentity, Identity, Date string
	Size                               int64
}

func (file File) Name() string { return filepath.Base(file.Path) }

type Handle struct {
	*os.File
	info fs.FileInfo
	file File
	root string
	id   string
}

// Open pins a verified file inside the configured mount. Callers pass only indexed
// paths or resolved qBittorrent members, never arbitrary browser paths.
func (file File) Open() (*Handle, error) {
	return file.open(true)
}

// OpenCurrent pins the current occupant of an indexed path so that a scan can
// reconcile changed file metadata. It uses the same rooted path checks as Open.
func (file File) OpenCurrent() (*Handle, error) {
	return file.open(false)
}

func (file File) open(checkInventory bool) (*Handle, error) {
	if file.Path == "." || !fs.ValidPath(file.Path) || strings.Contains(file.Path, "\\") {
		return nil, changed
	}
	directory := filepath.Clean(file.LocalRoot)
	rootStat, err := os.Lstat(directory)
	if err != nil || !rootStat.IsDir() {
		return nil, mountUnavailable
	}
	real, err := filepath.EvalSymlinks(directory)
	if err != nil {
		return nil, mountUnavailable
	}
	root, err := os.OpenRoot(real)
	if err != nil {
		return nil, mountUnavailable
	}
	defer root.Close()
	openedRoot, err := root.Stat(".")
	if err != nil || !os.SameFile(rootStat, openedRoot) {
		return nil, mountUnavailable
	}
	rootID, ok := Identity(openedRoot)
	if !ok || (file.RootIdentity != "" && file.RootIdentity != rootID) {
		return nil, changed
	}
	if file.Marker != "" {
		if file.Marker == "." || !fs.ValidPath(file.Marker) || strings.Contains(file.Marker, "\\") {
			return nil, mountUnavailable
		}
		marker, err := root.Lstat(file.Marker)
		if err != nil || !marker.Mode().IsRegular() {
			return nil, mountUnavailable
		}
	}
	absolute := filepath.Join(real, filepath.FromSlash(file.Path))
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil || resolved != absolute {
		return nil, changed
	}
	before, err := root.Lstat(file.Path)
	if err != nil || !before.Mode().IsRegular() || (checkInventory && !file.matches(before)) {
		return nil, changed
	}
	handle, err := openFile(root, file.Path)
	if err != nil {
		return nil, changed
	}
	after, err := handle.Stat()
	if err != nil || !sameContents(before, after) {
		_ = handle.Close()
		return nil, changed
	}
	if !checkInventory {
		file.Size = after.Size()
		file.Identity, _ = Identity(after)
		file.Date = after.ModTime().UTC().Format(time.RFC3339Nano)
	}
	return &Handle{File: handle, info: after, file: file, root: real, id: rootID}, nil
}

func (file File) matches(info fs.FileInfo) bool {
	if info.Size() != file.Size {
		return false
	}
	id, ok := Identity(info)
	if file.Identity != "" && (!ok || id != file.Identity) {
		return false
	}
	if file.Date == "" {
		return true
	}
	at, err := time.Parse(time.RFC3339Nano, file.Date)
	return err == nil && info.ModTime().Truncate(time.Millisecond).Equal(at.Truncate(time.Millisecond))
}

func (h *Handle) Verify() error {
	after, err := h.Stat()
	if err != nil || !sameContents(h.info, after) {
		return changed
	}
	return nil
}

func (h *Handle) Fingerprint() (string, string) {
	id, _ := Identity(h.info)
	return filepath.Join(h.root, filepath.FromSlash(h.file.Path)),
		fmt.Sprintf("%s:%s:%d:%d", h.id, id, h.info.Size(), h.info.ModTime().UnixNano())
}

func sameContents(before, after fs.FileInfo) bool {
	return after.Mode().IsRegular() && os.SameFile(before, after) && before.Size() == after.Size() && before.ModTime().Equal(after.ModTime())
}

type Analyzer struct {
	probes chan struct{}
	plots  chan struct{}
}

func New() *Analyzer { return &Analyzer{probes: make(chan struct{}, 2), plots: make(chan struct{}, 1)} }

func (a *Analyzer) Acquire(ctx context.Context, wait bool) (func(), error) {
	if wait {
		select {
		case a.probes <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	} else {
		select {
		case a.probes <- struct{}{}:
		default:
			return nil, Error{http.StatusTooManyRequests, "MediaInfo is busy. Try again when an analysis finishes."}
		}
	}
	return func() { <-a.probes }, nil
}

func Report(ctx context.Context, h *Handle) (string, error) {
	output, err := readMedia(ctx, h, false)
	if err != nil {
		return "", err
	}
	return completeName.ReplaceAllStringFunc(output, func(value string) string {
		label, _, _ := strings.Cut(value, ":")
		return label + ": " + h.file.Name()
	}), nil
}

func ReadTags(ctx context.Context, h *Handle) (Tags, error) {
	// MediaInfo can change the descriptor offset. Reopen to isolate the probes.
	fresh, err := h.file.Open()
	if err != nil {
		return Tags{}, err
	}
	defer fresh.Close()
	if !sameContents(h.info, fresh.info) {
		return Tags{}, changed
	}
	output, err := readMedia(ctx, fresh, true)
	if err != nil {
		return Tags{}, err
	}
	return parseTags(output)
}

func readMedia(ctx context.Context, h *Handle, jsonOutput bool) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var result string
	err := withAlias(h, func(input string) error {
		args := []string{input}
		if jsonOutput {
			args = []string{"--Output=JSON", input}
		}
		command := localCommand(ctx, "mediainfo", args...)
		command.ExtraFiles = []*os.File{h.File}
		buffer := boundedOutput{remaining: 256 << 10}
		command.Stdout = &buffer
		err := command.Run()
		if ctx.Err() != nil {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return Error{http.StatusGatewayTimeout, "MediaInfo timed out while reading this file."}
			}
			return ctx.Err()
		}
		if errors.Is(err, exec.ErrNotFound) {
			return Error{http.StatusServiceUnavailable, "MediaInfo is not installed on the QWB server."}
		}
		if buffer.exceeded {
			return Error{http.StatusUnprocessableEntity, "The MediaInfo report exceeds the maximum size."}
		}
		result = strings.TrimSpace(buffer.buffer.String())
		if err != nil || result == "" {
			return Error{http.StatusUnprocessableEntity, "MediaInfo could not read this file."}
		}
		return h.Verify()
	})
	return result, err
}

type boundedOutput struct {
	buffer    bytes.Buffer
	remaining int
	exceeded  bool
}

func (b *boundedOutput) Write(p []byte) (int, error) {
	if len(p) > b.remaining {
		b.exceeded = true
		return 0, io.ErrShortWrite
	}
	b.remaining -= len(p)
	return b.buffer.Write(p)
}

func withAlias(handle *Handle, run func(string) error) error {
	directory, err := os.MkdirTemp("", "qwb-mediainfo-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(directory)
	extension := filepath.Ext(handle.file.Path)
	if !safeExtension.MatchString(extension) {
		extension = ""
	}
	alias := filepath.Join(directory, "media"+extension)
	descriptor := "/dev/fd/3"
	if runtime.GOOS == "linux" {
		descriptor = "/proc/self/fd/3"
	}
	if err := os.Symlink(descriptor, alias); err != nil {
		return err
	}
	return run(alias)
}

func localCommand(ctx context.Context, binary string, args ...string) *exec.Cmd {
	command := exec.CommandContext(ctx, binary, args...)
	command.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8"}
	command.WaitDelay = time.Second
	return command
}
