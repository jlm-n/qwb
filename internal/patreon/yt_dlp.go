package patreon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxPatreonEntries = 100
	maxPatreonMedia   = 20
	maxProbeBytes     = 4 << 20
	maxToolError      = 16 << 10
)

type postMetadata struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	URL     string `json:"url"`
	AirDate string `json:"airDate,omitempty"`
}

type downloader struct {
	binary, cookieFile, mediaRoot string
}

func newDownloader(binary, cookieFile, mediaRoot string) *downloader {
	if binary == "" {
		binary = "yt-dlp"
	}
	binary, err := exec.LookPath(binary)
	if err == nil {
		binary, err = filepath.Abs(binary)
	}
	if err != nil {
		binary = ""
	}
	return &downloader{binary: binary, cookieFile: cookieFile, mediaRoot: mediaRoot}
}

func (d *downloader) verificationAvailable() bool {
	if d == nil || d.binary == "" {
		return false
	}
	_, err := readPatreonCookieJar(d.cookieFile, time.Now())
	return err == nil
}

func (d *downloader) available() bool {
	if !d.verificationAvailable() || d.mediaRoot == "" {
		return false
	}
	info, err := os.Stat(d.mediaRoot)
	return err == nil && info.IsDir()
}

func (d *downloader) command(ctx context.Context, args []string, source string) (*exec.Cmd, string, error) {
	if d == nil || d.binary == "" {
		return nil, "", errors.New("Patreon requires yt-dlp on the server.")
	}
	jar, err := readPatreonCookieJar(d.cookieFile, time.Now())
	if err != nil {
		return nil, "", err
	}
	staging, err := os.MkdirTemp("", "qwb-patreon-")
	if err != nil {
		return nil, "", errors.New("Could not create a private Patreon staging folder.")
	}
	cookiePath := filepath.Join(staging, "cookies.txt")
	if err := os.WriteFile(cookiePath, jar, 0600); err != nil {
		_ = os.RemoveAll(staging)
		return nil, "", errors.New("Could not stage Patreon authentication.")
	}
	common := []string{
		"--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-remote-components",
		"--use-extractors", "patreon,patreon:campaign", "--cookies", cookiePath,
		"--socket-timeout", "30", "--color", "never",
	}
	common = append(common, args...)
	cmd := exec.CommandContext(ctx, d.binary, append(common, "--", source)...)
	configurePatreonProcess(cmd)
	cmd.Dir = staging
	cmd.WaitDelay = 5 * time.Second
	return cmd, staging, nil
}

type patreonOutputLimit struct {
	data   bytes.Buffer
	limit  int
	capped bool
}

func (b *patreonOutputLimit) Write(data []byte) (int, error) {
	count := min(len(data), b.limit-b.data.Len())
	b.capped = b.capped || count < len(data)
	_, _ = b.data.Write(data[:count])
	return len(data), nil
}

type patreonErrorTail []byte

func (b *patreonErrorTail) Write(data []byte) (int, error) {
	if len(data) >= maxToolError {
		*b = append((*b)[:0], data[len(data)-maxToolError:]...)
		return len(data), nil
	}
	if drop := len(*b) + len(data) - maxToolError; drop > 0 {
		*b = (*b)[:copy(*b, (*b)[drop:])]
	}
	*b = append(*b, data...)
	return len(data), nil
}

func (d *downloader) discover(ctx context.Context, raw string, limit int) (string, []postMetadata, error) {
	canonical, err := canonicalSourceURL(raw)
	if err != nil {
		return "", nil, err
	}
	if limit < 1 || limit > maxPatreonEntries {
		return "", nil, errors.New("Choose a Patreon discovery limit between 1 and 100.")
	}
	cmd, staging, err := d.command(ctx, []string{
		"--simulate", "--skip-download", "--flat-playlist", "--dump-single-json", "--playlist-end", strconv.Itoa(limit),
	}, canonical)
	if err != nil {
		return "", nil, err
	}
	defer os.RemoveAll(staging)
	stdout := patreonOutputLimit{limit: maxProbeBytes}
	var stderr patreonErrorTail
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return "", nil, patreonToolFailure(ctx, err, []byte(stderr))
	}
	if stdout.capped {
		return "", nil, errors.New("The Patreon creator listing exceeds the permitted size.")
	}
	return parsePatreonListing(stdout.data.Bytes(), limit)
}

func parsePatreonListing(data []byte, limit int) (string, []postMetadata, error) {
	var listing struct {
		Title   string `json:"title"`
		Entries *[]struct {
			ID         string  `json:"id"`
			URL        string  `json:"url"`
			Title      string  `json:"title"`
			UploadDate string  `json:"upload_date"`
			Timestamp  float64 `json:"timestamp"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(data, &listing); err != nil || listing.Entries == nil {
		return "", nil, errors.New("yt-dlp did not return a Patreon creator listing.")
	}
	posts := make([]postMetadata, 0, min(len(*listing.Entries), limit))
	seen := make(map[string]bool)
	for _, entry := range (*listing.Entries)[:min(len(*listing.Entries), limit)] {
		id, slug := entry.ID, ""
		if entry.URL != "" {
			id, slug = idFromPostURL(entry.URL)
		}
		if !validPostID(id) || seen[id] {
			continue
		}
		seen[id] = true
		title := patreonText(entry.Title, 300)
		if title == "" {
			title = patreonText(strings.ReplaceAll(slug, "-", " "), 300)
		}
		if title == "" {
			title = "Patreon post " + id
		}
		date := ""
		if parsed, err := time.Parse("20060102", entry.UploadDate); err == nil && parsed.Year() >= 1900 {
			date = parsed.Format(time.DateOnly)
		} else if entry.Timestamp > 0 && entry.Timestamp < 253402300800 {
			date = time.Unix(int64(entry.Timestamp), 0).UTC().Format(time.DateOnly)
		}
		posts = append(posts, postMetadata{ID: id, URL: patreonPostURL(id), Title: title, AirDate: date})
	}
	return patreonText(listing.Title, 300), posts, nil
}

func idFromPostURL(raw string) (string, string) {
	parsed, ok := parsePatreonURL(raw)
	if !ok {
		return "", ""
	}
	pathname := strings.Trim(parsed.Path, "/")
	if pathname == "creation" {
		return parsed.Query().Get("hid"), ""
	}
	parts := strings.Split(pathname, "/")
	if len(parts) < 2 || len(parts) > 3 || parts[len(parts)-2] != "posts" {
		return "", ""
	}
	last := parts[len(parts)-1]
	if idx := strings.LastIndexByte(last, '-'); idx != -1 {
		return last[idx+1:], last[:idx]
	}
	return last, ""
}

func patreonText(value string, limit int) string {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return ' '
		}
		return r
	}, value))
	if len(value) <= limit {
		return value
	}
	for !utf8.RuneStart(value[limit]) {
		limit--
	}
	return strings.TrimSpace(value[:limit])
}

type patreonProcessError struct {
	message   string
	temporary bool
}

func (err *patreonProcessError) Error() string { return err.message }

func patreonToolFailure(ctx context.Context, failure error, stderr []byte) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &patreonProcessError{"The Patreon request timed out.", true}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var process *exec.ExitError
	if !errors.As(failure, &process) {
		return errors.New("Could not run yt-dlp for Patreon.")
	}
	// Never forward process output. Extractor diagnostics can contain signed
	// media URLs and values from the authenticated request.
	message := strings.ToLower(string(stderr))
	if strings.Contains(message, "rate limit") || strings.Contains(message, "too many requests") {
		return &patreonProcessError{"Patreon temporarily limited requests (HTTP 429).", true}
	}
	for _, text := range []string{"http error 401", "http error 403", "unauthorized", "do not have access", "sign in", "log in", "not authorized"} {
		if strings.Contains(message, text) {
			return errors.New("Patreon denied access. Check the subscription and the cookie file.")
		}
	}
	for _, text := range []string{"http error 404", "http error 410", "no supported media", "no suitable extractor", "requested format is not available", "unsupported url"} {
		if strings.Contains(message, text) {
			return errors.New("The Patreon post is unavailable or has no supported Patreon-hosted media.")
		}
	}
	for _, text := range []string{"no space left", "permission denied", "read-only file system", "ffmpeg", "ffprobe"} {
		if strings.Contains(message, text) {
			return errors.New("yt-dlp could not write or process the Patreon media. Check the server storage and FFmpeg.")
		}
	}
	var status string
	for _, code := range []string{"429", "500", "502", "503", "504"} {
		if strings.Contains(message, "http error "+code) {
			status = code
			break
		}
	}
	if status != "" {
		return &patreonProcessError{fmt.Sprintf("Patreon temporarily failed (HTTP %s).", status), true}
	}
	for _, text := range []string{"timed out", "temporary failure", "connection reset", "server disconnected", "connection refused"} {
		if strings.Contains(message, text) {
			return &patreonProcessError{"The Patreon network request temporarily failed.", true}
		}
	}
	return errors.New("yt-dlp could not complete the Patreon request.")
}

func retryAt(err error, attempt int, now time.Time) *time.Time {
	var failure *patreonProcessError
	if attempt >= 3 || !errors.As(err, &failure) || !failure.temporary {
		return nil
	}
	delay := time.Minute
	if attempt > 1 {
		delay = 5 * time.Minute
	}
	next := now.UTC().Add(delay)
	return &next
}
