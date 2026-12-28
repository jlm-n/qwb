package patreon

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestPatreonCreatorURLAndRestrictedCookieJar(t *testing.T) {
	for input, want := range map[string]string{
		"https://patreon.com/creator/posts?utm_source=fixture": "https://www.patreon.com/c/creator/posts",
		"https://www.patreon.com/c/Creator/":                   "https://www.patreon.com/c/creator/posts",
		"https://www.patreon.com/m/4321/posts":                 "https://www.patreon.com/m/4321/posts",
		"https://www.patreon.com/api/campaigns/4321":           "https://www.patreon.com/m/4321/posts",
	} {
		if result, err := canonicalSourceURL(input); err != nil || result != want {
			t.Errorf("creator URL %q produced %q, %v; want %q", input, result, err, want)
		}
	}
	for _, input := range []string{
		"http://www.patreon.com/creator", "https://patreon.com.example/creator", "https://user@patreon.com/creator",
		"https://www.patreon.com:443/creator", "https://www.patreon.com/posts/test-123", "https://www.patreon.com/c/a%2fb",
	} {
		if _, err := canonicalSourceURL(input); err == nil {
			t.Errorf("accepted invalid creator URL %q", input)
		}
	}
	now := time.Date(2026, 12, 20, 1, 0, 0, 0, time.UTC)
	jar, err := restrictPatreonCookies([]byte("# Netscape HTTP Cookie File\r\n"+
		"#HttpOnly_.patreon.com\tTRUE\t/\tFALSE\t0\tsession_id\tFAKE_TEST_SESSION\r\n"+
		".patreon.com\tTRUE\t/\tTRUE\t1234\texpired\tOLD_TEST_VALUE\r\n"+
		".example.com\tTRUE\t/\tTRUE\t0\tforeign\tNEVER_SEND_ME\r\n"+
		".patreon.com.example\tTRUE\t/\tTRUE\t0\tlookalike\tNEVER_SEND_ME\r\n"), now)
	if err != nil {
		t.Fatal(err)
	}
	want := "# Netscape HTTP Cookie File\n#HttpOnly_.patreon.com\tTRUE\t/\tTRUE\t0\tsession_id\tFAKE_TEST_SESSION\n"
	if string(jar) != want {
		t.Fatal("Patreon cookies were not restricted to the correct domain and security flags")
	}
	if _, err := restrictPatreonCookies([]byte("# Netscape HTTP Cookie File\n.patreon.com\tTRUE\t/\tTRUE\t1234\tsession_id\tTEST_OLD\n"), now); err == nil {
		t.Fatal("accepted an expired Patreon session")
	}
}

func TestPatreonDiscoveryAndDownloadUsePrivateCookieCopy(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root := t.TempDir()
	binary := filepath.Join(root, "fixture-yt-dlp")
	cookies := filepath.Join(root, "cookie-export.txt")
	trace := filepath.Join(root, "trace")
	t.Setenv("QWB_PATREON_TEST_TRACE", trace)
	const exported = "# Netscape HTTP Cookie File\n#HttpOnly_.patreon.com\tTRUE\t/\tTRUE\t0\tsession_id\tFAKE_TEST_SESSION\n.example.org\tTRUE\t/\tTRUE\t0\tother\tFORBIDDEN_TEST_SECRET\n"
	if err := os.WriteFile(cookies, []byte(exported), 0400); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binary, []byte(`#!/bin/sh
set -eu
found=0
flat=0
extractors=0
for argument do
  if [ "$found" = 1 ]; then
    cookie="$argument"
    found=2
  fi
  case "$argument" in
    '--cookies') found=1 ;;
    '--flat-playlist') flat=1 ;;
    'patreon,patreon:campaign') extractors=1 ;;
  esac
  target="$argument"
done
[ "$extractors" = 1 ]
[ -f "$cookie" ]
grep -q 'FAKE_TEST_SESSION' "$cookie"
if grep -q 'FORBIDDEN_TEST_SECRET' "$cookie"; then exit 90; fi
printf 'modified by fixture only\n' > "$cookie"
printf '%s\n' "$target" >> "$QWB_PATREON_TEST_TRACE"
if [ "$flat" = 1 ]; then
  [ "$target" = 'https://www.patreon.com/c/creator/posts' ]
  printf '%s\n' '{"title":"QWB Fixture","entries":[{"url":"https://www.patreon.com/posts/sample-audio-12345"},{"url":"https://example.org/posts/12345"},{"url":"https://www.patreon.com/posts/12345"}]}'
else
  [ "$target" = 'https://www.patreon.com/posts/12345' ]
  printf 'fixture audio' > media-2.mp3
  printf 'fixture video' > media-10.mkv
  printf 'not media' > media-1.zip
  printf 'other file' > stray.mkv
  printf '%s\n' 'QWB_PROGRESS 10 100 NA' 'QWB_TITLE "Original / Fixture"' 'QWB_DATE "20250203"'
fi
`), 0700); err != nil {
		t.Fatal(err)
	}
	d := newDownloader(binary, cookies, root)
	if !d.available() || !d.verificationAvailable() {
		t.Fatal("fixture requirements should be available")
	}
	ctx := t.Context()
	title, posts, err := d.discover(ctx, "https://patreon.com/Creator", 10)
	wantPost := postMetadata{ID: "12345", Title: "sample audio", URL: patreonPostURL("12345")}
	if err != nil || title != "QWB Fixture" || !slices.Equal(posts, []postMetadata{wantPost}) {
		t.Fatalf("unexpected Patreon listing: %q, %+v, %v", title, posts, err)
	}
	post := posts[0]
	post.URL = "https://example.org/should-never-be-used"
	var phases []string
	files, err := d.download(ctx, "Podcasts/Creator", post, func(phase string, _ *float64) { phases = append(phases, phase) })
	want := []string{
		"Podcasts/Creator/Patreon.12345/01 2025-02-03 Original Fixture.mp3",
		"Podcasts/Creator/Patreon.12345/02 2025-02-03 Original Fixture.mkv",
	}
	if err != nil || !slices.Equal(files, want) || !slices.Equal(phases, []string{"download", "publish"}) {
		t.Fatalf("unexpected files or progress: %v, %v, %v", files, phases, err)
	}
	for _, file := range files {
		if info, err := os.Stat(filepath.Join(root, file)); err != nil || info.Size() == 0 {
			t.Fatalf("published file is missing: %s (%v)", file, err)
		}
	}
	if files, err := d.download(ctx, "Podcasts/Creator", post, nil); err != nil || !slices.Equal(files, want) {
		t.Fatalf("existing result did not resume: %v, %v", files, err)
	}
	if count, err := os.ReadFile(trace); err != nil || len(strings.Fields(string(count))) != 2 {
		t.Fatalf("retry unexpectedly called the extractor again: %q, %v", count, err)
	}
	if current, err := os.ReadFile(cookies); err != nil || string(current) != exported {
		t.Fatal("yt-dlp changed the configured cookie file")
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	for _, unsafe := range []string{"../outside", "link", "link/Creator"} {
		if _, err := d.download(ctx, unsafe, post, nil); err == nil {
			t.Fatalf("unsafe folder %q accepted", unsafe)
		}
	}
}

func TestPatreonFailureDoesNotExposeAuthenticationDiagnostics(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell fixture")
	}
	root := t.TempDir()
	binary := filepath.Join(root, "fixture-yt-dlp")
	cookies := filepath.Join(root, "cookie-export.txt")
	if err := os.WriteFile(cookies, []byte("# Netscape HTTP Cookie File\n.patreon.com\tTRUE\t/\tTRUE\t0\tsession_id\tFAKE_TEST_SESSION\n"), 0600); err != nil {
		t.Fatal(err)
	}
	const script = `#!/bin/sh
printf '%%s\n' 'ERROR: HTTP Error %d with https://patreon.com/?private=DO_NOT_RETURN_TEST' >&2
exit 1
`
	for _, code := range []int{401, 429, 503} {
		if err := os.WriteFile(binary, []byte(fmt.Sprintf(script, code)), 0700); err != nil {
			t.Fatal(err)
		}
		d := newDownloader(binary, cookies, root)
		_, _, err := d.discover(context.Background(), "https://www.patreon.com/c/creator", 5)
		if err == nil || strings.Contains(err.Error(), "DO_NOT_RETURN_TEST") {
			t.Fatalf("upstream failure was missing or exposed unsafe details: %v", err)
		}
		first := retryAt(err, 1, time.Now())
		if (first != nil) != (code != 401) || retryAt(err, 3, time.Now()) != nil {
			t.Fatalf("unexpected retry policy for HTTP %d: %v", code, first)
		}
	}
}
