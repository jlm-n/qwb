package monitoring

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jlm-n/qwb/internal/library"
	"github.com/jlm-n/qwb/internal/qbittorrent"
)

var sampleStart = time.Date(2026, 1, 1, 13, 35, 0, 0, time.UTC)

type testClock struct {
	ms atomic.Int64
}

func clockAt(at time.Time) *testClock {
	clock := &testClock{}
	clock.ms.Store(at.UnixMilli())
	return clock
}

func (clock *testClock) now() time.Time           { return time.UnixMilli(clock.ms.Load()) }
func (clock *testClock) add(amount time.Duration) { clock.ms.Add(amount.Milliseconds()) }

func openTestMonitoring(t *testing.T, options Options) *Service {
	t.Helper()
	service, err := Open(options)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := service.Close(); err != nil {
			t.Error(err)
		}
	})
	return service
}

func recordSample(t *testing.T, service *Service, at time.Time, payload string) {
	t.Helper()
	var data qbittorrent.MainData
	if err := json.Unmarshal([]byte(payload), &data); err != nil {
		t.Fatal(err)
	}
	if err := service.Observe(data, at); err != nil {
		t.Fatal(err)
	}
}

func readReport(t *testing.T, service *Service, period string) Report {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "/api/monitoring/v1"+period, nil)
	response := httptest.NewRecorder()
	service.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected monitoring response: %d %s", response.Code, response.Body)
	}
	var report Report
	if err := json.Unmarshal(response.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	return report
}

func intEquals(value *int64, want int64) bool { return value != nil && *value == want }

func TestMonitorRoutesStatusSpeedAndSparseHistory(t *testing.T) {
	clock := clockAt(sampleStart)
	service := openTestMonitoring(t, Options{DatabasePath: ":memory:", Now: clock.now})
	initial := readReport(t, service, "")
	if initial.Period != "minute" || initial.Current != nil || initial.Buckets == nil || len(initial.Buckets) != 0 ||
		initial.Mounts == nil || initial.Connection.Connected || initial.Connection.LastSampleAt != nil || initial.Unassociated != nil {
		t.Fatalf("unexpected initial report: %+v", initial)
	}
	for _, invalid := range []string{"?period=all", "?period=", "?period=hour&period=day"} {
		response := httptest.NewRecorder()
		service.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/monitoring/v1"+invalid, nil))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("invalid period %s gave HTTP %d", invalid, response.Code)
		}
	}

	recordSample(t, service, clock.now(), `{"rid":1,"full_update":true,"torrents":{
		"download":{"state":"downloading","has_tracker_warning":true},
		"broken":{"state":"missingFiles","has_tracker_error":true,"has_other_announce_error":true},
		"seed":{"state":"uploading","has_tracker_error":true}},
		"server_state":{"alltime_dl":1000,"alltime_ul":500,"dl_info_speed":20,"up_info_speed":30}}`)
	before := readReport(t, service, "")
	if !before.Connection.Connected || !intEquals(before.Connection.LastSampleAt, sampleStart.UnixMilli()) ||
		before.Current.TotalTorrents != 3 || before.Current.ErrorTorrents != 2 || !intEquals(before.Current.DownloadSpeed, 20) {
		t.Fatalf("unexpected initial counts: %+v %+v", before.Connection, before.Current)
	}
	clock.add(time.Second)
	recordSample(t, service, clock.now(), `{"rid":2,"torrents":{"seed":{"has_tracker_error":false},"download":{"state":"stalledDL"}},
		"torrents_removed":["broken"],"server_state":{"alltime_dl":1020,"alltime_ul":530,"dl_info_speed":0}}`)
	clock.add(59 * time.Second)
	recordSample(t, service, clock.now(), `{"rid":3,"torrents":{"seed":{"state":"stalledUP"}},"server_state":{"alltime_dl":1030,"up_info_speed":0}}`)

	for _, window := range windows[1:] {
		report := readReport(t, service, "?period="+window.period)
		if len(report.Buckets) != 1 {
			t.Fatalf("expected one %s bucket, got %+v", window.period, report.Buckets)
		}
		bucket := report.Buckets[0]
		if bucket.Start != bucketStart(sampleStart.UnixMilli(), window.width) || bucket.Samples != 3 ||
			!intEquals(bucket.DownloadBytes, 30) || !intEquals(bucket.UploadBytes, 30) ||
			bucket.TotalTorrents != 2 || bucket.ErrorTorrents != 0 ||
			!reflect.DeepEqual(bucket.States, map[string]int{"stalledDL": 1, "stalledUP": 1}) ||
			*bucket.DownloadSpeed != (SpeedStats{Minimum: 0, Average: 20.0 / 3, Maximum: 20}) ||
			*bucket.UploadSpeed != (SpeedStats{Minimum: 0, Average: 20, Maximum: 30}) {
			t.Fatalf("unexpected %s bucket: %+v", window.period, bucket)
		}
	}
	if err := service.MarkDisconnected("Unavailable"); err != nil {
		t.Fatal(err)
	}
	clock.add(3 * time.Minute)
	report := readReport(t, service, "?period=minute")
	if report.Connection.Connected || report.Connection.Error == nil || *report.Connection.Error != "Unavailable" ||
		len(report.Buckets) != 2 || !intEquals(report.Connection.LastSampleAt, sampleStart.Add(time.Minute).UnixMilli()) ||
		!intEquals(report.Current.DownloadSpeed, 0) {
		t.Fatalf("disconnected report did not preserve the last valid sample: %+v", report)
	}
}

func TestMonitorRestartsWithoutCountingTrafficTwiceOrAcrossOutages(t *testing.T) {
	clock := clockAt(sampleStart)
	options := Options{DatabasePath: filepath.Join(t.TempDir(), "monitoring.sqlite"), Now: clock.now, MaxSampleGap: 65 * time.Second}
	service := openTestMonitoring(t, options)
	for _, sample := range []string{
		`{"rid":1,"full_update":true,"server_state":{"alltime_dl":100,"dl_info_data":10}}`,
		`{"rid":2,"server_state":{"dl_info_data":20}}`,
		`{"rid":3,"server_state":{"alltime_dl":120,"dl_info_data":30}}`,
		`{"rid":4,"server_state":{"alltime_dl":125,"dl_info_data":4}}`,
		`{"rid":5,"server_state":{"dl_info_data":9}}`,
	} {
		recordSample(t, service, clock.now(), sample)
		clock.add(time.Second)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	service = openTestMonitoring(t, options)
	recordSample(t, service, clock.now(), `{"rid":1,"full_update":true,"server_state":{"alltime_dl":135,"dl_info_data":14}}`)
	clock.add(time.Second)
	recordSample(t, service, clock.now(), `{"rid":2,"server_state":{"alltime_dl":4,"dl_info_data":16}}`)
	report := readReport(t, service, "?period=minute")
	if bucket := report.Buckets[0]; bucket.Samples != 7 || !intEquals(bucket.DownloadBytes, 35) || bucket.UploadBytes != nil {
		t.Fatalf("restart double-counted traffic or did not merge history: %+v", bucket)
	}
	if err := service.MarkDisconnected(""); err != nil {
		t.Fatal(err)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	service = openTestMonitoring(t, options)
	clock.add(time.Second)
	recordSample(t, service, clock.now(), `{"rid":1,"full_update":true,"server_state":{"alltime_dl":290}}`)
	clock.add(time.Second)
	recordSample(t, service, clock.now(), `{"rid":2,"server_state":{"alltime_dl":300}}`)
	report = readReport(t, service, "?period=day")
	if bucket := report.Buckets[0]; bucket.Samples != 9 || !intEquals(bucket.DownloadBytes, 45) {
		t.Fatalf("disconnected baseline credited outage bytes: %+v", bucket)
	}

	clock.add(61 * time.Second)
	recordSample(t, service, clock.now(), `{"rid":3,"server_state":{"alltime_dl":350}}`)
	clock.add(66 * time.Second)
	recordSample(t, service, clock.now(), `{"rid":4,"server_state":{"alltime_dl":500}}`)
	report = readReport(t, service, "?period=minute")
	if len(report.Buckets) != 3 || !intEquals(report.Buckets[1].DownloadBytes, 50) || report.Buckets[2].DownloadBytes != nil {
		t.Fatalf("unexpected jitter or accounting gap: %+v", report.Buckets)
	}
}

func legacyHistory(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := openDatabase(path, "rwc")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE monitoring_minutes (
		start INTEGER PRIMARY KEY, samples INTEGER NOT NULL, download_bytes INTEGER, upload_bytes INTEGER,
		total_torrents INTEGER NOT NULL, error_torrents INTEGER NOT NULL, states TEXT NOT NULL, mounts TEXT,
		download_speed_minimum INTEGER, download_speed_maximum INTEGER, download_speed_sum REAL, download_speed_count INTEGER
	)`)
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func TestMonitorBackfillsOldSchemaBeforePruningRetention(t *testing.T) {
	clock := clockAt(sampleStart)
	path := filepath.Join(t.TempDir(), "monitoring.sqlite")
	legacy := legacyHistory(t, path)
	start := sampleStart.UnixMilli()
	earliestMinute, earliestHour, earliestDay := windows[0].first(start), windows[1].first(start), windows[2].first(start)
	insert := func(start, samples, bytes, torrents int64, mount any, speeds ...any) {
		t.Helper()
		args := []any{start, samples, bytes, torrents, fmt.Sprintf(`{"uploading":%d}`, torrents), mount}
		if len(speeds) == 0 {
			speeds = make([]any, 4)
		}
		args = append(args, speeds...)
		if _, err := legacy.Exec(`INSERT INTO monitoring_minutes VALUES (?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?, ?)`, args...); err != nil {
			t.Fatal(err)
		}
	}
	insert(earliestDay-minute, 1, 100, 1, nil)
	insert(earliestDay, 1, 200, 2, nil)
	insert(earliestHour, 2, 300, 3, fmt.Sprintf(`[{"label":"Movies","path":"/movies","sampledAt":%d,"totalBytes":100,"usedBytes":70,"availableBytes":30}]`, earliestHour), 20, 80, 100, 2)
	insert(earliestHour+minute, 1, 400, 4, nil, 50, 50, 50, 1)
	insert(earliestMinute-minute, 1, 500, 5, nil)
	insert(earliestMinute, 1, 600, 6, nil)
	insert(start, 1, 700, 7, nil)
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	service := openTestMonitoring(t, Options{DatabasePath: path, Now: clock.now})
	minutes := readReport(t, service, "?period=minute").Buckets
	if len(minutes) != 2 || minutes[0].Start != earliestMinute || minutes[1].Start != start {
		t.Fatalf("minute retention mismatch: %+v", minutes)
	}
	hour := readReport(t, service, "?period=hour").Buckets[0]
	if hour.Start != earliestHour || hour.Samples != 3 || hour.TotalTorrents != 4 ||
		!intEquals(hour.DownloadBytes, 700) || *hour.DownloadSpeed != (SpeedStats{Minimum: 20, Average: 50, Maximum: 80}) ||
		len(hour.Mounts) != 1 || !intEquals(hour.Mounts[0].AvailableBytes, 30) {
		t.Fatalf("hour backfill mismatch: %+v", hour)
	}
	day := readReport(t, service, "?period=day").Buckets[0]
	if day.Start != earliestDay || day.Samples != 1 || !intEquals(day.DownloadBytes, 200) {
		t.Fatalf("day backfill mismatch: %+v", day)
	}
	clock.add(time.Minute)
	if err := service.Maintain(); err != nil {
		t.Fatal(err)
	}
	for index, want := range []int64{start, earliestHour, earliestDay} {
		var first int64
		if err := service.database.QueryRow("SELECT MIN(start) FROM " + windows[index].table).Scan(&first); err != nil || first != want {
			t.Fatalf("unexpected physical retention for %s: %d, %v", windows[index].period, first, err)
		}
	}
	clock.add(7 * 24 * time.Hour)
	if err := service.Maintain(); err != nil {
		t.Fatal(err)
	}
	for _, window := range windows[:2] {
		var count int
		if err := service.database.QueryRow("SELECT COUNT(*) FROM " + window.table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("expired %s buckets remained: %d, %v", window.period, count, err)
		}
	}
	persisted := readReport(t, service, "?period=day").Buckets
	if last := persisted[len(persisted)-1]; !intEquals(last.DownloadBytes, 700) || last.Samples != 1 {
		t.Fatalf("retention pruned a coarse bucket with live history: %+v", last)
	}
}

func TestMonitorSamplesConfiguredMountsWithoutScanning(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("mount usage is implemented on Linux and macOS")
	}
	directory := t.TempDir()
	options := Options{DatabasePath: ":memory:", MoviesDir: directory, Now: func() time.Time { return sampleStart },
		MountsJSON: fmt.Sprintf(`[{"label":"Offline","path":%q}]`, filepath.Join(directory, "unmounted"))}
	service := openTestMonitoring(t, options)
	recordSample(t, service, sampleStart, `{"rid":1,"full_update":true}`)
	report := readReport(t, service, "?period=minute")
	found := map[string]Mount{}
	for _, mount := range report.Mounts {
		found[mount.Label] = mount
	}
	movies, offline := found["Movies"], found["Offline"]
	if movies.Path != directory || movies.TotalBytes == nil || *movies.TotalBytes <= 0 ||
		offline.Path == "" || offline.TotalBytes != nil || offline.AvailableBytes != nil || offline.UsedBytes != nil ||
		len(report.Buckets) != 1 || !reflect.DeepEqual(report.Buckets[0].Mounts, report.Mounts) {
		t.Fatalf("unexpected mount report: %+v", report)
	}
}

func TestMonitorReadsOnlyActiveInventoryAndMarksStaleEvidence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory.sqlite")
	db, err := openDatabase(path, "rwc")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		CREATE TABLE roots(id TEXT PRIMARY KEY, configuration TEXT, last_scan_at TEXT, generation TEXT);
		CREATE TABLE files(root TEXT, size INTEGER, association TEXT, stale INTEGER);
		CREATE TABLE inventory_files(root TEXT, generation TEXT, size INTEGER, association TEXT, stale INTEGER);
		CREATE TABLE library_inventory_refresh(source TEXT PRIMARY KEY, configuration TEXT, state TEXT);
		INSERT INTO roots VALUES
		  ('movies','["/movies","/movies",null]','2026-01-01T13:00:00Z','active'),
		  ('tvshows','["/tvshows","/tvshows",null]','2026-01-01T13:25:00Z',NULL);
		INSERT INTO files VALUES ('movies',100,'unassociated',0),('tvshows',4,'unassociated',0),('tvshows',2,'linked',0);
		INSERT INTO inventory_files VALUES
		  ('movies','active',38,'unassociated',0),('movies','active',80,'unassociated',1),
		  ('movies','active',5,'linked',0),('movies','other',120,'unassociated',0);
		INSERT INTO library_inventory_refresh VALUES
		  ('filesystem','fixture','{"roots":[{"id":"movies","lastScanAt":"2026-01-01T13:00:00Z"},{"id":"tvshows","lastScanAt":"2026-01-01T13:25:00Z"}]}'),
		  ('torrents','http://qbit.example','{"inventory":{"complete":true},"lastRefreshedAt":"2026-01-01T13:30:00Z","error":null}'),
		  ('links','["fixture","http://qbit.example"]','{}');
	`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	clock := clockAt(sampleStart)
	options := Options{
		DatabasePath: ":memory:", InventoryPath: path, QBittorrentURL: "http://QBIT.EXAMPLE:80/", Now: clock.now,
		InventoryRefresh: library.InventoryRefreshIntervals{Movies: 2 * time.Hour, TVShows: 2 * time.Hour, Torrents: 5 * time.Minute},
	}
	service := openTestMonitoring(t, options)
	usage := readReport(t, service, "").Unassociated
	if usage == nil || usage.Bytes != 42 || usage.FileCount != 2 || usage.Stale ||
		!intEquals(usage.AsOf, sampleStart.Add(-35*time.Minute).UnixMilli()) {
		t.Fatalf("unassociated total did not use active cached roots: %+v", usage)
	}
	if _, err := service.inventory.database.Exec("DELETE FROM files"); err == nil {
		t.Fatal("inventory database accepted a write")
	}
	clock.add(26 * time.Minute)
	if usage := readReport(t, service, "").Unassociated; usage == nil || !usage.Stale {
		t.Fatal("unassociated total was not flagged stale")
	}

	t.Run("uses the configured refresh intervals", func(t *testing.T) {
		boundary := sampleStart.Add(4*time.Hour - 35*time.Minute)
		options := options
		options.Now = func() time.Time { return boundary }
		options.InventoryRefresh = library.InventoryRefreshIntervals{Movies: 2 * time.Hour, TVShows: 3 * time.Hour, Torrents: 4 * time.Hour}
		service := openTestMonitoring(t, options)
		if usage := readReport(t, service, "").Unassociated; usage == nil || usage.Stale {
			t.Fatalf("inventory is stale exactly two movie refresh intervals after the last scan: %+v", usage)
		}
		usage, err := service.inventory.read(context.Background(), boundary.Add(time.Millisecond))
		if err != nil || usage == nil || !usage.Stale {
			t.Fatalf("inventory is fresh past two movie refresh intervals: %+v, %v", usage, err)
		}
	})
	t.Run("keeps a valid manual inventory fresh", func(t *testing.T) {
		options := options
		options.Now = func() time.Time { return sampleStart.Add(24 * time.Hour) }
		options.InventoryRefresh = library.InventoryRefreshIntervals{}
		service := openTestMonitoring(t, options)
		if usage := readReport(t, service, "").Unassociated; usage == nil || usage.Stale {
			t.Fatalf("manual inventory is stale because of its age: %+v", usage)
		}
	})

	options.QBittorrentURL = "http://different.example/"
	other := openTestMonitoring(t, options)
	if usage := readReport(t, other, "").Unassociated; usage != nil {
		t.Fatal("unassociated total was shown for a different qBittorrent source")
	}

	options.InventoryPath = filepath.Join(t.TempDir(), "missing.sqlite")
	missing := openTestMonitoring(t, options)
	if usage, err := missing.inventory.report(context.Background(), clock.now()); err != nil || usage != nil {
		t.Fatalf("missing inventory should be unavailable: %+v, %v", usage, err)
	}
}
