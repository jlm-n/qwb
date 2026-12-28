package config

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fixture(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func lookup(values map[string]string) func(string) (string, bool) {
	return func(key string) (string, bool) {
		value, exists := values[key]
		return value, exists
	}
}

func TestLoadExplicitFile(t *testing.T) {
	workingDir := t.TempDir()
	path := filepath.Join(workingDir, "config", "custom.conf")
	const token = ` literal #$="demo="  `
	fixture(t, path, "\uFEFF  # QWB configuration\r\n\r\n"+
		"  QWB_BIND_HOST=::1\r\nQWB_PORT=8080\r\n"+
		"QBITTORRENT_INSTANCE_URL=http://fixture.example/\r\n"+
		"QWB_QBITTORRENT_REQUEST_TIMEOUT_SECONDS=25\r\n"+
		"QBITTORRENT_API_TOKEN=old-value\r\nQBITTORRENT_API_TOKEN="+token+"\r\n"+
		"FUTURE_SETTING=irrelevant\r\n")
	environment := map[string]string{
		"QWB_CONFIG_PATH":          " config/custom.conf ",
		"QWB_LIBRARY_DATABASE":     "elsewhere/library.sqlite",
		"QWB_PORT":                 "15174",
		"QBITTORRENT_INSTANCE_URL": "",
	}
	got, err := load(workingDir, lookup(environment))
	if err != nil {
		t.Fatal(err)
	}
	if got.ListenAddress != "[::1]:15174" || got.LoadedPath != path || got.QBittorrentToken != token ||
		got.QBittorrentURL != "" || got.QBittorrentTimeout != 25*time.Second || got.Origin.String() != "http://localhost:15174" {
		t.Fatal("unexpected config for literal file values and environment overrides")
	}
}

func TestYouTubeConfigurationUsesItsOwnDatabase(t *testing.T) {
	work := t.TempDir()
	database := filepath.Join(work, "subscriptions", "youtube.sqlite")
	fixture(t, filepath.Join(filepath.Dir(database), "qwb.conf"), "QWB_YOUTUBE_ENABLED=1\nQWB_YOUTUBE_YTDLP_PATH=bin/yt-dlp\nQWB_YOUTUBE_MEDIA_DIR=videos/youtube\n")
	settings := map[string]string{"QWB_YOUTUBE_DATABASE": database}
	got, err := load(work, lookup(settings))
	if err != nil {
		t.Fatal(err)
	}
	if !got.YouTubeEnabled || got.YouTubeDatabase != database || got.YouTubeYTDLPPath != filepath.Join(work, "bin", "yt-dlp") ||
		got.YouTubeMediaDir != filepath.Join(work, "videos", "youtube") {
		t.Fatalf("unexpected YouTube settings: enabled=%v, database=%q, binary=%q, media=%q", got.YouTubeEnabled, got.YouTubeDatabase, got.YouTubeYTDLPPath, got.YouTubeMediaDir)
	}
	settings["QWB_MONITORING_DATABASE"] = database
	settings["QWB_CONFIG_PATH"] = filepath.Join(filepath.Dir(database), "qwb.conf")
	if _, err := load(work, lookup(settings)); err == nil || !strings.Contains(err.Error(), "QWB_YOUTUBE_DATABASE") {
		t.Fatalf("expected the shared database to be rejected, got %v", err)
	}
}

func TestYouTubeDownloadConcurrency(t *testing.T) {
	const key = "QWB_YOUTUBE_DOWNLOAD_CONCURRENCY"
	work := t.TempDir()
	got, err := load(work, lookup(nil))
	if err != nil || got.YouTubeDownloadConcurrency != 1 {
		t.Fatalf("expected one YouTube download worker by default, got %d: %v", got.YouTubeDownloadConcurrency, err)
	}
	path := filepath.Join(work, "config", "qwb.conf")
	fixture(t, path, key+"=3\n")
	settings := map[string]string{"QWB_CONFIG_PATH": path}
	got, err = load(work, lookup(settings))
	if err != nil || got.YouTubeDownloadConcurrency != 3 {
		t.Fatalf("expected qwb.conf to configure three workers, got %d: %v", got.YouTubeDownloadConcurrency, err)
	}
	settings[key] = "8"
	got, err = load(work, lookup(settings))
	if err != nil || got.YouTubeDownloadConcurrency != 8 {
		t.Fatalf("expected environment override with eight workers, got %d: %v", got.YouTubeDownloadConcurrency, err)
	}
	for _, value := range []string{"0", "-1", "9", "2.5", "bad"} {
		settings[key] = value
		if _, err := load(work, lookup(settings)); err == nil || !strings.Contains(err.Error(), key) {
			t.Errorf("expected invalid concurrency %q to be rejected, got %v", value, err)
		}
	}
}

func TestPatreonConfigurationUsesTheSharedQueueAndSeparateCatalog(t *testing.T) {
	work := t.TempDir()
	settings := map[string]string{
		"QWB_PATREON_ENABLED":              "1",
		"QWB_PATREON_DATABASE":             "subscriptions/patreon.sqlite",
		"QWB_PATREON_YTDLP_PATH":           "bin/yt-dlp",
		"QWB_PATREON_MEDIA_DIR":            "videos/patreon",
		"QWB_PATREON_COOKIES_FILE":         "secrets/patreon.cookies.txt",
		"QWB_PATREON_DOWNLOAD_CONCURRENCY": "2",
		"QWB_YOUTUBE_DATABASE":             "subscriptions/shared.sqlite",
	}
	got, err := load(work, lookup(settings))
	if err != nil {
		t.Fatal(err)
	}
	if !got.PatreonEnabled || got.YouTubeEnabled || got.PatreonDatabase != filepath.Join(work, settings["QWB_PATREON_DATABASE"]) ||
		got.YouTubeDatabase != filepath.Join(work, settings["QWB_YOUTUBE_DATABASE"]) ||
		got.PatreonYTDLPPath != filepath.Join(work, settings["QWB_PATREON_YTDLP_PATH"]) ||
		got.PatreonMediaDir != filepath.Join(work, settings["QWB_PATREON_MEDIA_DIR"]) ||
		got.PatreonCookiesFile != filepath.Join(work, settings["QWB_PATREON_COOKIES_FILE"]) || got.PatreonDownloadConcurrency != 2 {
		t.Fatal("Patreon configuration did not resolve its own catalog and the existing queue path")
	}
	settings["QWB_PATREON_DOWNLOAD_CONCURRENCY"] = "9"
	if _, err := load(work, lookup(settings)); err == nil || !strings.Contains(err.Error(), "QWB_PATREON_DOWNLOAD_CONCURRENCY") {
		t.Fatalf("expected the invalid concurrency to be rejected, got %v", err)
	}
	delete(settings, "QWB_PATREON_DOWNLOAD_CONCURRENCY")
	settings["QWB_PATREON_DATABASE"] = settings["QWB_YOUTUBE_DATABASE"]
	if _, err := load(work, lookup(settings)); err == nil || !strings.Contains(err.Error(), "QWB_PATREON_DATABASE") {
		t.Fatalf("expected the shared catalog to be rejected, got %v", err)
	}
}

func TestLocalDevelopmentAuthRequiresDirectLoopback(t *testing.T) {
	for _, test := range []struct {
		name        string
		settings    map[string]string
		wantAllowed bool
	}{
		{"default listener", nil, true},
		{"IPv6 loopback", map[string]string{"QWB_BIND_HOST": "::1"}, true},
		{"public origin", map[string]string{"QWB_ORIGIN": "https://qwb.example.test"}, false},
		{"wildcard listener", map[string]string{"QWB_BIND_HOST": "0.0.0.0"}, false},
		{"different port", map[string]string{"QWB_ORIGIN": "http://localhost:5173"}, false},
		{"trusted proxy", map[string]string{"QWB_GO_TRUSTED_PROXIES": "127.0.0.1/32"}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			settings := test.settings
			if settings == nil {
				settings = make(map[string]string)
			}
			settings[localAuthSetting] = "1"
			cfg, err := load(t.TempDir(), lookup(settings))
			if (err == nil && cfg.DevDisableAuth) != test.wantAllowed {
				t.Fatalf("local development mode enabled = %v, error = %v", cfg.DevDisableAuth, err)
			}
		})
	}
}

func TestLoadDefaultFilePathSelection(t *testing.T) {
	workingDir := t.TempDir()
	cases := []struct {
		name        string
		environment map[string]string
		path        string
	}{
		{
			name: "local default",
			path: filepath.Join(workingDir, ".qwb-library", "qwb.conf"),
		},
		{
			name:        "Docker default",
			environment: map[string]string{"QWB_DOCKER": "1"},
			path:        "/data/qwb.conf",
		},
		{
			name: "library database directory takes priority",
			environment: map[string]string{
				"QWB_DOCKER":              "1",
				"QWB_LIBRARY_DATABASE":    filepath.Join(workingDir, "library", "inventory.sqlite"),
				"QWB_AUTH_DATABASE":       "auth.sqlite",
				"QWB_MONITORING_DATABASE": "monitor.sqlite",
			},
			path: filepath.Join(workingDir, "library", "qwb.conf"),
		},
		{
			name: "auth database after in-memory library",
			environment: map[string]string{
				"QWB_LIBRARY_DATABASE":    ":memory:",
				"QWB_AUTH_DATABASE":       "auth/data.sqlite",
				"QWB_MONITORING_DATABASE": "monitor/data.sqlite",
			},
			path: filepath.Join(workingDir, "auth", "qwb.conf"),
		},
		{
			name: "monitoring database",
			environment: map[string]string{
				"QWB_LIBRARY_DATABASE":    "",
				"QWB_AUTH_DATABASE":       ":memory:",
				"QWB_MONITORING_DATABASE": "monitor/data.sqlite",
			},
			path: filepath.Join(workingDir, "monitor", "qwb.conf"),
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if path, required := configFile(workingDir, lookup(test.environment)); path != test.path || required {
				t.Errorf("configFile = %q, required %t; want %q, optional", path, required, test.path)
			}
		})
	}
}

func TestLoadWithoutOpeningDatabases(t *testing.T) {
	workingDir := t.TempDir()
	path := filepath.Join(workingDir, "data", "qwb.conf")
	database := filepath.Join(workingDir, "data", "inventory.sqlite")
	missingDatabase := filepath.Join(workingDir, "new", "auth.sqlite")
	const originalDatabase = "opaque database fixture"
	fixture(t, database, originalDatabase)
	fixture(t, path, "QBITTORRENT_INSTANCE_URL=http://fixture.example/\nQWB_DOCKER=1\n")
	fixture(t, filepath.Join(workingDir, "tools", ".env"), "QWB_PORT=9999\n")
	environment := map[string]string{
		"QWB_LIBRARY_DATABASE": database,
		"QWB_AUTH_DATABASE":    missingDatabase,
	}

	got, err := load(workingDir, lookup(environment))
	if err != nil {
		t.Fatal(err)
	}
	if got.ListenAddress != "127.0.0.1:15173" || got.LoadedPath != path ||
		got.QBittorrentURL != "http://fixture.example/" || got.AuthDatabase != filepath.Join(workingDir, ".qwb-library", "auth-go.sqlite") {
		t.Fatal("unexpected configuration loaded from the library directory")
	}
	contents, err := os.ReadFile(database)
	if err != nil || string(contents) != originalDatabase {
		t.Errorf("existing database changed: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(missingDatabase)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("expected missing database parent to stay absent, got %v", err)
	}

	defaults, err := load(workingDir, lookup(nil))
	if err != nil || defaults.ListenAddress != "127.0.0.1:15173" || defaults.LoadedPath != "" || defaults.QBittorrentURL != "" ||
		defaults.QBittorrentTimeout != 25*time.Second {
		t.Fatalf("load without qwb.conf did not return local defaults: %v", err)
	}
}

func TestLoadConfigFileErrors(t *testing.T) {
	workingDir := t.TempDir()
	environment := lookup(map[string]string{"QWB_CONFIG_PATH": "qwb.conf"})
	path := filepath.Join(workingDir, "qwb.conf")
	if _, err := load(workingDir, environment); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("missing explicit file error = %v; want missing file error", err)
	}

	const secret = "test-secret-value"
	fixture(t, path, "# QWB settings\nQBITTORRENT API TOKEN="+secret+"\n")
	_, err := load(workingDir, environment)
	if err == nil || !strings.Contains(err.Error(), path+", line 2") || strings.Contains(err.Error(), secret) {
		t.Fatalf("expected filename and line number without the assignment in the error")
	}
}

func TestLoadValidatesPrivateListener(t *testing.T) {
	workingDir := t.TempDir()
	cases := []struct {
		name        string
		environment map[string]string
		address     string
		invalidKey  string
	}{
		{name: "default", address: "127.0.0.1:15173"},
		{name: "localhost", environment: map[string]string{"QWB_BIND_HOST": "LoCalHost"}, address: "127.0.0.1:15173"},
		{name: "IPv4", environment: map[string]string{"QWB_BIND_HOST": "127.0.0.2", "QWB_PORT": "1"}, address: "127.0.0.2:1"},
		{name: "IPv6", environment: map[string]string{"QWB_BIND_HOST": "::1", "QWB_PORT": "65535"}, address: "[::1]:65535"},
		{name: "IPv4 wildcard", environment: map[string]string{"QWB_BIND_HOST": "0.0.0.0"}, invalidKey: "QWB_BIND_HOST"},
		{name: "HTTPS proxy bind", environment: map[string]string{"QWB_BIND_HOST": "0.0.0.0", "QWB_ORIGIN": "https://qwb.example.net"}, address: "0.0.0.0:15173"},
		{name: "insecure remote origin", environment: map[string]string{"QWB_ORIGIN": "http://qwb.example.net"}, invalidKey: "QWB_ORIGIN"},
		{name: "IPv6 wildcard", environment: map[string]string{"QWB_BIND_HOST": "::"}, invalidKey: "QWB_BIND_HOST"},
		{name: "private LAN", environment: map[string]string{"QWB_BIND_HOST": "192.168.1.1"}, invalidKey: "QWB_BIND_HOST"},
		{name: "hostname", environment: map[string]string{"QWB_BIND_HOST": "example.test"}, invalidKey: "QWB_BIND_HOST"},
		{name: "out-of-range port", environment: map[string]string{"QWB_PORT": "65536"}, invalidKey: "QWB_PORT"},
		{name: "zero port", environment: map[string]string{"QWB_PORT": "0"}, invalidKey: "QWB_PORT"},
		{name: "blank port", environment: map[string]string{"QWB_PORT": ""}, invalidKey: "QWB_PORT"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			settings, err := load(workingDir, lookup(test.environment))
			if test.invalidKey != "" {
				if err == nil || !strings.Contains(err.Error(), test.invalidKey) {
					t.Fatalf("load error = %v; want %s validation error", err, test.invalidKey)
				}
				return
			}
			if err != nil || settings.ListenAddress != test.address {
				t.Errorf("listen address = %q, %v; want %q", settings.ListenAddress, err, test.address)
			}
		})
	}
}
