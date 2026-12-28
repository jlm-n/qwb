package patreon

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const patreonSite = "https://www.patreon.com"
const maxCookieBytes = 1 << 20

var (
	errPatreonSource  = errors.New("Enter an HTTPS Patreon creator URL.")
	errPatreonFolder  = errors.New("Choose a relative folder inside the Patreon media root.")
	errPatreonCookies = errors.New("The server needs a readable Netscape cookie file with a current Patreon session.")
	patreonName       = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_-]{0,119}$`)
	patreonID         = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
)

func parsePatreonURL(raw string) (*url.URL, bool) {
	if len(raw) > 2048 {
		return nil, false
	}
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Opaque != "" ||
		strings.ContainsAny(parsed.Path, "\\\x00") || strings.Contains(strings.ToLower(parsed.EscapedPath()), "%2f") {
		return nil, false
	}
	host := strings.ToLower(parsed.Host)
	return parsed, host == "www.patreon.com" || host == "patreon.com"
}

func canonicalSourceURL(raw string) (string, error) {
	parsed, ok := parsePatreonURL(raw)
	if !ok {
		return "", errPatreonSource
	}
	parts := strings.Split(strings.Trim(strings.TrimSuffix(strings.TrimRight(parsed.Path, "/"), "/posts"), "/"), "/")
	if (len(parts) == 2 && parts[0] == "m" && validPostID(parts[1])) ||
		(len(parts) == 3 && parts[0] == "api" && parts[1] == "campaigns" && validPostID(parts[2])) {
		return patreonSite + "/m/" + parts[len(parts)-1] + "/posts", nil
	}
	if len(parts) == 2 && (parts[0] == "c" || parts[0] == "cw") {
		parts = parts[1:]
	}
	if len(parts) != 1 || !patreonName.MatchString(parts[0]) {
		return "", errPatreonSource
	}
	name := strings.ToLower(parts[0])
	switch name {
	case "about", "api", "c", "creation", "cw", "explore", "home", "join", "login", "logout", "m", "posts", "rss", "settings", "signup":
		return "", errPatreonSource
	}
	return patreonSite + "/c/" + name + "/posts", nil
}

func validPostID(id string) bool { return patreonID.MatchString(id) }

func patreonPostURL(id string) string { return patreonSite + "/posts/" + id }

func validateFolder(folder string) error {
	if folder == "" || len(folder) > 512 || path.Clean(folder) != folder || strings.HasPrefix(folder, "/") ||
		strings.ContainsAny(folder, `\:*?"<>|`) || strings.IndexFunc(folder, unicode.IsControl) != -1 {
		return errPatreonFolder
	}
	for _, part := range strings.Split(folder, "/") {
		if strings.HasPrefix(part, ".") || strings.TrimSpace(part) != part || len(part) > 180 {
			return errPatreonFolder
		}
	}
	return nil
}

func readPatreonCookieJar(filename string, now time.Time) ([]byte, error) {
	if filename == "" {
		return nil, errPatreonCookies
	}
	before, err := os.Lstat(filename)
	if err != nil || !before.Mode().IsRegular() || before.Size() > maxCookieBytes {
		return nil, errPatreonCookies
	}
	file, err := os.Open(filename)
	if err != nil {
		return nil, errPatreonCookies
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(before, opened) || !opened.Mode().IsRegular() {
		return nil, errPatreonCookies
	}
	data, err := io.ReadAll(io.LimitReader(file, maxCookieBytes+1))
	if err != nil || len(data) > maxCookieBytes {
		return nil, errPatreonCookies
	}
	return restrictPatreonCookies(data, now)
}

func restrictPatreonCookies(input []byte, now time.Time) ([]byte, error) {
	lines := bufio.NewScanner(bytes.NewReader(input))
	if !lines.Scan() || !strings.HasPrefix(lines.Text(), "# Netscape HTTP Cookie File") &&
		!strings.HasPrefix(lines.Text(), "# HTTP Cookie File") {
		return nil, errPatreonCookies
	}
	var jar strings.Builder
	jar.WriteString("# Netscape HTTP Cookie File\n")
	hasSession := false
	for lines.Scan() {
		fields := strings.Split(lines.Text(), "\t")
		if len(fields) != 7 {
			continue
		}
		domain, httpOnly := strings.CutPrefix(fields[0], "#HttpOnly_")
		domain = strings.ToLower(domain)
		switch domain {
		case "patreon.com", ".patreon.com", "www.patreon.com", ".www.patreon.com":
		default:
			continue
		}
		expires, err := strconv.ParseInt(fields[4], 10, 64)
		if err != nil && fields[4] != "" || expires < 0 || expires > 0 && expires <= now.Unix() ||
			!strings.HasPrefix(fields[2], "/") || fields[5] == "" || strings.IndexFunc(lines.Text(), func(r rune) bool {
			return r != '\t' && unicode.IsControl(r)
		}) != -1 {
			continue
		}
		fields[0] = domain
		if httpOnly {
			fields[0] = "#HttpOnly_" + domain
		}
		fields[1] = "FALSE"
		if strings.HasPrefix(domain, ".") {
			fields[1] = "TRUE"
		}
		fields[3] = "TRUE"
		jar.WriteString(strings.Join(fields, "\t") + "\n")
		hasSession = hasSession || (fields[5] == "session_id" && fields[6] != "" && fields[2] == "/")
	}
	if lines.Err() != nil || !hasSession {
		return nil, errPatreonCookies
	}
	return []byte(jar.String()), nil
}
