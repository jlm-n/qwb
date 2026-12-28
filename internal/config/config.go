package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jlm-n/qwb/internal/trackers"
)

const defaultPort = "15173"
const localAuthSetting = "QWB_DEV_DISABLE_AUTH"

var variableName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

type Config struct {
	ListenAddress       string
	LoadedPath          string
	Origin              *url.URL
	AuthDatabase        string
	DevDisableAuth      bool
	AdminUsername       string
	ResumeAddJobs       bool
	MCPEnabled          bool
	MCPToken            string
	LibraryEnabled      bool
	LibraryDatabase     string
	MonitoringDatabase  string
	MonitoringMounts    string
	MoviesTorrentPath   string
	TVShowsTorrentPath  string
	MoviesMarker        string
	TVShowsMarker       string
	LibraryMappings     string
	TVDBPin             string
	MoviesDir           string
	TVShowsDir          string
	TMDBToken           string
	TMDBRegion          string
	TVDBKey             string
	IdlePollInterval    time.Duration
	ActiveWindow        time.Duration
	Unit3D              []trackers.Unit3DConfig
	MoviesScanInterval  time.Duration
	TVShowsScanInterval time.Duration
	TorrentScanInterval time.Duration
	AnimeZUsername      string
	AnimeZPassword      string
	AnimeZPID           string
	C411Token           string
	TMDBRefreshInterval time.Duration
	TVDBRefreshInterval time.Duration
	MCPNetworks         []netip.Prefix
	TrustedProxies      []netip.Prefix
	PollInterval        time.Duration
	QBittorrentTimeout  time.Duration
	QBittorrentURL      string
	QBittorrentToken    string

	YouTubeEnabled             bool
	YouTubeDatabase            string
	YouTubeYTDLPPath           string
	YouTubeMediaDir            string
	YouTubeDownloadConcurrency int

	PatreonEnabled             bool
	PatreonDatabase            string
	PatreonYTDLPPath           string
	PatreonCookiesFile         string
	PatreonMediaDir            string
	PatreonDownloadConcurrency int
}

// Load reads QWB's runtime settings without opening its data stores.
func Load() (Config, error) {
	workingDir, err := os.Getwd()
	if err != nil {
		return Config{}, fmt.Errorf("determine QWB working directory: %w", err)
	}
	return load(workingDir, os.LookupEnv)
}

func load(workingDir string, lookupEnv func(string) (string, bool)) (Config, error) {
	path, required := configFile(workingDir, lookupEnv)
	settings, err := readConfigFile(path, required)
	if err != nil {
		return Config{}, err
	}

	lookup := func(key string) (string, bool) {
		if value, exists := lookupEnv(key); exists {
			return value, true
		}
		value, exists := settings[key]
		return value, exists
	}

	host, _ := lookup("QWB_BIND_HOST")
	port, hasPort := lookup("QWB_PORT")
	if !hasPort {
		port = defaultPort
	}
	originSetting, _ := lookup("QWB_ORIGIN")
	origin, err := readOrigin(originSetting, port)
	if err != nil {
		return Config{}, err
	}
	address, err := listenAddress(host, port, origin.Scheme == "https")
	if err != nil {
		return Config{}, err
	}
	devAuthSetting, _ := lookup(localAuthSetting)
	devDisableAuth := strings.TrimSpace(devAuthSetting) == "1"
	if devDisableAuth {
		bindHost, bindPort, _ := net.SplitHostPort(address)
		ip, _ := netip.ParseAddr(bindHost)
		originPort := origin.Port()
		if originPort == "" {
			originPort = "80"
		}
		if !ip.IsLoopback() || origin.Scheme != "http" || origin.Hostname() != "localhost" || originPort != bindPort {
			return Config{}, errors.New(localAuthSetting + " requires a loopback listener and an HTTP localhost origin on QWB_PORT")
		}
	}

	authPath, _ := lookup("QWB_GO_AUTH_DATABASE")
	docker, _ := lookupEnv("QWB_DOCKER")
	dataDir := filepath.Join(workingDir, ".qwb-library")
	if docker == "1" {
		dataDir = "/data"
	}
	if strings.TrimSpace(authPath) == "" {
		authPath = filepath.Join(dataDir, "auth-go.sqlite")
	}
	authPath = resolvePath(workingDir, authPath)
	for _, entry := range [][2]string{
		{"QWB_AUTH_DATABASE", "auth.sqlite"},
		{"QWB_LIBRARY_DATABASE", "inventory.sqlite"},
		{"QWB_MONITORING_DATABASE", "monitoring.sqlite"},
	} {
		path, _ := lookup(entry[0])
		if path == "" {
			path = filepath.Join(dataDir, entry[1])
		}
		if authPath == resolvePath(workingDir, path) {
			return Config{}, errors.New("QWB_GO_AUTH_DATABASE must use a separate file")
		}
	}

	interval, err := durationSetting(lookup, "QWB_QBITTORRENT_POLL_INTERVAL_SECONDS", time.Second)
	if err != nil {
		return Config{}, err
	}
	timeout, err := durationSetting(lookup, "QWB_QBITTORRENT_REQUEST_TIMEOUT_SECONDS", 25*time.Second)
	if err != nil {
		return Config{}, err
	}
	idle, err := durationSetting(lookup, "QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS", time.Minute)
	if err != nil {
		return Config{}, err
	}
	active, err := durationSetting(lookup, "QWB_QBITTORRENT_ACTIVE_WINDOW_SECONDS", 30*time.Second)
	if err != nil {
		return Config{}, err
	}
	value := func(key, fallback string) string {
		if raw, _ := lookup(key); strings.TrimSpace(raw) != "" {
			return strings.TrimSpace(raw)
		}
		return fallback
	}
	const downloadConcurrencyKey = "QWB_YOUTUBE_DOWNLOAD_CONCURRENCY"
	downloadConcurrency, err := strconv.Atoi(value(downloadConcurrencyKey, "1"))
	if err != nil || downloadConcurrency < 1 || downloadConcurrency > 8 {
		return Config{}, fmt.Errorf("%s must be an integer between 1 and 8", downloadConcurrencyKey)
	}
	result := Config{
		ListenAddress: address, Origin: origin, AuthDatabase: authPath, DevDisableAuth: devDisableAuth,
		PollInterval: interval, QBittorrentTimeout: timeout,
		IdlePollInterval: idle, ActiveWindow: active,
		LibraryEnabled:     value("QWB_LIBRARY_ENABLED", "") == "1",
		LibraryDatabase:    resolvePath(workingDir, value("QWB_LIBRARY_DATABASE", filepath.Join(dataDir, "inventory.sqlite"))),
		MonitoringDatabase: resolvePath(workingDir, value("QWB_MONITORING_DATABASE", filepath.Join(dataDir, "monitoring.sqlite"))),
		MonitoringMounts:   value("QWB_MONITORING_MOUNTS", ""),
		MoviesDir:          resolvePath(workingDir, value("QWB_LIBRARY_MOVIES_DIR", "/movies")),
		TVShowsDir:         resolvePath(workingDir, value("QWB_LIBRARY_TVSHOWS_DIR", "/tvshows")),
		MoviesTorrentPath:  value("QWB_LIBRARY_MOVIES_QBITTORRENT_PATH", "/movies"),
		TVShowsTorrentPath: value("QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH", "/tvshows"),
		MoviesMarker:       value("QWB_LIBRARY_MOVIES_MARKER", ""),
		TVShowsMarker:      value("QWB_LIBRARY_TVSHOWS_MARKER", ""),
		LibraryMappings:    value("QWB_LIBRARY_PATH_MAPPINGS", ""),
		TVDBPin:            value("TVDB_PIN", ""),
		TMDBToken:          value("TMDB_ACCESS_TOKEN", ""),
		TMDBRegion:         value("QWB_TMDB_RELEASE_REGION", ""),
		TVDBKey:            value("TVDB_API_KEY", ""),
		MCPToken:           value("QWB_MCP_HTTP_TOKEN", ""),

		YouTubeEnabled:             value("QWB_YOUTUBE_ENABLED", "") == "1",
		YouTubeDatabase:            resolvePath(workingDir, value("QWB_YOUTUBE_DATABASE", filepath.Join(dataDir, "youtube.sqlite"))),
		YouTubeDownloadConcurrency: downloadConcurrency,
		PatreonEnabled:             value("QWB_PATREON_ENABLED", "") == "1",
		PatreonDownloadConcurrency: 1,
	}
	result.MCPEnabled = result.MCPToken != ""
	result.ResumeAddJobs = value("QWB_GO_ADD_RECOVERY_ON_STARTUP", "") == "1"
	if result.LibraryEnabled && result.LibraryDatabase == result.MonitoringDatabase {
		return Config{}, errors.New("QWB_LIBRARY_DATABASE and QWB_MONITORING_DATABASE must use separate files")
	}
	legacyAuthPath := resolvePath(workingDir, value("QWB_AUTH_DATABASE", filepath.Join(dataDir, "auth.sqlite")))
	otherDatabases := []string{result.AuthDatabase, legacyAuthPath, result.LibraryDatabase, result.MonitoringDatabase}
	if result.YouTubeEnabled || result.PatreonEnabled {
		for _, database := range otherDatabases {
			if result.YouTubeDatabase == database {
				return Config{}, errors.New("QWB_YOUTUBE_DATABASE must use a separate file")
			}
		}
	}
	if result.YouTubeEnabled {
		if binary := value("QWB_YOUTUBE_YTDLP_PATH", ""); binary != "" {
			result.YouTubeYTDLPPath = resolvePath(workingDir, binary)
		}
		if root := value("QWB_YOUTUBE_MEDIA_DIR", ""); root != "" {
			result.YouTubeMediaDir = resolvePath(workingDir, root)
		}
	}
	if result.PatreonEnabled {
		result.PatreonDatabase = resolvePath(workingDir, value("QWB_PATREON_DATABASE", filepath.Join(dataDir, "patreon.sqlite")))
		for _, database := range append(otherDatabases, result.YouTubeDatabase) {
			if result.PatreonDatabase == database {
				return Config{}, errors.New("QWB_PATREON_DATABASE must use a separate file")
			}
		}
		if binary := value("QWB_PATREON_YTDLP_PATH", ""); binary != "" {
			result.PatreonYTDLPPath = resolvePath(workingDir, binary)
		}
		if cookieFile := value("QWB_PATREON_COOKIES_FILE", ""); cookieFile != "" {
			result.PatreonCookiesFile = resolvePath(workingDir, cookieFile)
		}
		if root := value("QWB_PATREON_MEDIA_DIR", ""); root != "" {
			result.PatreonMediaDir = resolvePath(workingDir, root)
		}
		const key = "QWB_PATREON_DOWNLOAD_CONCURRENCY"
		result.PatreonDownloadConcurrency, err = strconv.Atoi(value(key, "1"))
		if err != nil || result.PatreonDownloadConcurrency < 1 || result.PatreonDownloadConcurrency > 8 {
			return Config{}, fmt.Errorf("%s must be an integer between 1 and 8", key)
		}
	}
	if settings != nil {
		result.LoadedPath = path
	}
	result.QBittorrentURL, _ = lookup("QBITTORRENT_INSTANCE_URL")
	result.QBittorrentToken, _ = lookup("QBITTORRENT_API_TOKEN")
	result.AdminUsername, _ = lookup("QWB_ADMIN_USERNAME")
	result.TrustedProxies, err = readCIDRs("QWB_GO_TRUSTED_PROXIES", lookup)
	if err != nil {
		return Config{}, err
	}
	if devDisableAuth && len(result.TrustedProxies) != 0 {
		return Config{}, errors.New(localAuthSetting + " requires a direct localhost connection without trusted proxies")
	}
	result.MCPNetworks, err = readCIDRs("QWB_GO_MCP_NETWORKS", lookup)
	if err != nil {
		return Config{}, err
	}
	result.Unit3D, err = trackers.ReadUnit3D(func(key string) string { return value(key, "") })
	if err != nil {
		return Config{}, err
	}
	refreshFallback, err := refreshInterval(lookup, "QWB_LIBRARY_SCAN_INTERVAL_SECONDS", 5*time.Minute)
	if err != nil {
		return Config{}, err
	}
	result.C411Token = value("QWB_C411_TOKEN", "")
	result.AnimeZUsername = value("QWB_ANIMEZ_USERNAME", "")
	result.AnimeZPassword, _ = lookup("QWB_ANIMEZ_PASSWORD")
	result.AnimeZPID = value("QWB_ANIMEZ_PID", "")
	result.TorrentScanInterval = refreshFallback
	result.MoviesScanInterval, err = refreshInterval(lookup, "QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS", refreshFallback)
	if err != nil {
		return Config{}, err
	}
	result.TVShowsScanInterval, err = refreshInterval(lookup, "QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS", refreshFallback)
	if err != nil {
		return Config{}, err
	}

	result.TMDBRefreshInterval, err = refreshInterval(lookup, "QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS", refreshFallback)
	if err != nil {
		return Config{}, err
	}
	result.TVDBRefreshInterval, err = refreshInterval(lookup, "QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS", refreshFallback)
	if err != nil {
		return Config{}, err
	}
	return result, nil
}

func refreshInterval(lookup func(string) (string, bool), key string, fallback time.Duration) (time.Duration, error) {
	if value, _ := lookup(key); strings.TrimSpace(value) == "0" {
		return 0, nil
	}
	return durationSetting(lookup, key, fallback)
}

func durationSetting(lookup func(string) (string, bool), key string, fallback time.Duration) (time.Duration, error) {
	raw, _ := lookup(key)
	seconds := strings.TrimSpace(raw)
	if seconds == "" {
		return fallback, nil
	}
	value, err := strconv.ParseUint(seconds, 10, 32)
	if err != nil || value == 0 || value > 2147483 {
		return 0, fmt.Errorf("%s must be a positive number of whole seconds within the timer limit", key)
	}
	return time.Duration(value) * time.Second, nil
}

func readCIDRs(key string, lookup func(string) (string, bool)) ([]netip.Prefix, error) {
	value, _ := lookup(key)
	if strings.TrimSpace(value) == "" {
		return nil, nil
	}
	var result []netip.Prefix
	for _, entry := range strings.Split(value, ",") {
		prefix, err := netip.ParsePrefix(strings.TrimSpace(entry))
		if err != nil || prefix.Bits() == 0 {
			return nil, fmt.Errorf("%s must contain explicit CIDRs", key)
		}
		result = append(result, prefix.Masked())
	}
	return result, nil
}

func configFile(workingDir string, lookupEnv func(string) (string, bool)) (path string, required bool) {
	override, _ := lookupEnv("QWB_CONFIG_PATH")
	if override = strings.TrimSpace(override); override != "" {
		return resolvePath(workingDir, override), true
	}

	for _, key := range []string{"QWB_LIBRARY_DATABASE", "QWB_AUTH_DATABASE", "QWB_MONITORING_DATABASE", "QWB_YOUTUBE_DATABASE", "QWB_PATREON_DATABASE"} {
		database, _ := lookupEnv(key)
		if database != "" && database != ":memory:" {
			return resolvePath(workingDir, filepath.Join(filepath.Dir(database), "qwb.conf")), false
		}
	}

	if docker, _ := lookupEnv("QWB_DOCKER"); docker == "1" {
		return "/data/qwb.conf", false
	}
	return filepath.Join(workingDir, ".qwb-library", "qwb.conf"), false
}

func resolvePath(workingDir, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(workingDir, path)
}

func readConfigFile(path string, required bool) (map[string]string, error) {
	contents, err := os.ReadFile(path)
	if err != nil {
		if !required && errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read QWB configuration at %s: %w", path, err)
	}

	settings := make(map[string]string)
	for index, rawLine := range strings.Split(strings.ReplaceAll(string(contents), "\r\n", "\n"), "\n") {
		line := strings.TrimLeftFunc(rawLine, func(character rune) bool {
			return unicode.IsSpace(character) || character == '\uFEFF'
		})
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, value, found := strings.Cut(line, "=")
		if !found || !variableName.MatchString(name) {
			return nil, fmt.Errorf("expected KEY=value in QWB configuration at %s, line %d", path, index+1)
		}
		settings[name] = value
	}
	return settings, nil
}

func readOrigin(setting, port string) (*url.URL, error) {
	value := strings.TrimSpace(setting)
	if value == "" {
		value = "http://localhost:" + strings.TrimSpace(port)
	}
	origin, err := url.Parse(value)
	if err != nil || origin.Hostname() == "" || origin.User != nil || origin.Opaque != "" ||
		(origin.Path != "" && origin.Path != "/") || origin.RawPath != "" || origin.ForceQuery || origin.RawQuery != "" || origin.Fragment != "" {
		return nil, errors.New("QWB_ORIGIN must be an origin such as https://qwb.example.net")
	}
	origin.Host = strings.ToLower(origin.Host)
	origin.Path = ""
	if origin.Scheme == "https" {
		if origin.Port() == "443" {
			origin.Host = strings.TrimSuffix(origin.Host, ":443")
		}
		return origin, nil
	}
	if origin.Scheme == "http" && strings.EqualFold(origin.Hostname(), "localhost") {
		if origin.Port() == "80" {
			origin.Host = strings.TrimSuffix(origin.Host, ":80")
		}
		return origin, nil
	}
	return nil, errors.New("QWB_ORIGIN must use HTTPS or localhost HTTP")
}

func listenAddress(host, port string, https bool) (string, error) {
	host = strings.TrimSpace(host)
	if host == "" || strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || ip.Zone() != "" || (!ip.IsLoopback() && !https) {
		return "", errors.New("QWB_BIND_HOST must be a loopback IP or localhost unless QWB_ORIGIN uses HTTPS")
	}

	portNumber, err := strconv.ParseUint(strings.TrimSpace(port), 10, 16)
	if err != nil || portNumber == 0 {
		return "", errors.New("QWB_PORT must be between 1 and 65535")
	}
	return net.JoinHostPort(ip.String(), strconv.FormatUint(portNumber, 10)), nil
}
