import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test } from 'vitest'
import type { MonitoringConnection } from '../src/types/monitoring.ts'
import { createMonitoring } from './monitoring.ts'

const start = Date.UTC(2026, 0, 1, 13, 35)
const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const connected: MonitoringConnection = { connected: true, lastSampleAt: start, error: null }
const databases: ReturnType<typeof createMonitoring>[] = []
const directories: string[] = []

afterEach(async () => {
	for (const monitoring of databases.splice(0)) {
		monitoring.close()
	}
	await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

function openMonitoring(options: Parameters<typeof createMonitoring>[0] = {}) {
	const monitoring = createMonitoring({ ...options, env: { QWB_MONITORING_DATABASE: ':memory:', ...options.env } })
	databases.push(monitoring)
	return monitoring
}

async function temporaryDirectory() {
	const directory = await mkdtemp(join(tmpdir(), 'qwb-monitoring-'))
	directories.push(directory)
	return directory
}

test('records latest torrent counts per bucket and leaves gaps between observed samples', async () => {
	let now = start
	const monitoring = openMonitoring({ now: () => now })
	monitoring.observe(
		{
			rid: 1,
			full_update: true,
			torrents: {
				download: { state: 'downloading', has_tracker_warning: true },
				broken: { state: 'missingFiles', has_other_announce_error: true, has_tracker_error: true },
				seed: { state: 'uploading', has_tracker_error: true },
			},
			server_state: { alltime_dl: 1_000, alltime_ul: 500, dl_info_speed: 20 },
		},
		now
	)
	const initial = await monitoring.report('minute', connected)
	expect(initial.current).toEqual({
		totalTorrents: 3,
		errorTorrents: 2,
		states: { downloading: 1, missingFiles: 1, uploading: 1 },
		downloadSpeed: 20,
		uploadSpeed: null,
	})
	expect(initial.buckets).toMatchObject([{ downloadSpeed: { minimum: 20, average: 20, maximum: 20 }, uploadSpeed: null }])

	now += 1_000
	monitoring.observe(
		{
			rid: 2,
			torrents: { seed: { has_tracker_error: false }, download: { state: 'stalledDL' } },
			torrents_removed: ['broken'],
			server_state: { alltime_dl: 1_020, alltime_ul: 530 },
		},
		now
	)
	now = start + minute
	monitoring.observe({ rid: 3, torrents: { seed: { state: 'stalledUP' } }, server_state: { alltime_dl: 1_030 } }, now)
	const hour = await monitoring.report('hour', connected)
	expect(hour.buckets).toMatchObject([
		{
			start: start - 35 * minute,
			samples: 3,
			downloadBytes: 30,
			uploadBytes: 30,
			totalTorrents: 2,
			errorTorrents: 0,
			states: { stalledDL: 1, stalledUP: 1 },
		},
	])
	expect((await monitoring.report('day', connected)).buckets).toMatchObject([
		{ start: Date.UTC(2026, 0, 1), samples: 3, downloadBytes: 30, uploadBytes: 30 },
	])

	now += 3 * minute
	const offline = { connected: false, lastSampleAt: start + minute, error: 'Unavailable' }
	const report = await monitoring.report('minute', offline)
	expect(report.connection).toEqual(offline)
	expect(report.buckets.map(({ start }) => start)).toEqual([start, start + minute])
	expect(report.current?.downloadSpeed).toBe(20)
})

test('avoids traffic double counting, preserves the baseline across restart, and ignores reset and outage gaps', async () => {
	let now = start
	const directory = await temporaryDirectory()
	const env = { QWB_MONITORING_DATABASE: join(directory, 'monitoring.sqlite') }
	let monitoring = openMonitoring({ env, now: () => now })
	monitoring.observe({ rid: 1, full_update: true, server_state: { alltime_dl: 100, dl_info_data: 10 } }, now)
	now += 1_000
	monitoring.observe({ rid: 2, server_state: { dl_info_data: 20 } }, now)
	now += 1_000
	monitoring.observe({ rid: 3, server_state: { alltime_dl: 120, dl_info_data: 30 } }, now)
	now += 1_000
	monitoring.observe({ rid: 4, server_state: { alltime_dl: 125, dl_info_data: 4 } }, now)
	now += 1_000
	monitoring.observe({ rid: 5, server_state: { dl_info_data: 9 } }, now)
	monitoring.close()

	monitoring = openMonitoring({ env, now: () => now })
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([{ downloadBytes: 30, uploadBytes: null, samples: 5 }])
	now += 1_000
	monitoring.observe({ rid: 1, full_update: true, server_state: { alltime_dl: 135, dl_info_data: 14 } }, now)
	now += 1_000
	monitoring.observe({ rid: 2, server_state: { alltime_dl: 4, dl_info_data: 16 } }, now)
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([{ downloadBytes: 35, uploadBytes: null, samples: 7 }])

	now = start + 3 * minute
	monitoring.observe({ rid: 3, full_update: true, server_state: { alltime_dl: 100, dl_info_data: 50 } }, now)
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([
		{ start, downloadBytes: 35 },
		{ start: now, downloadBytes: null },
	])
	now += 1_000
	monitoring.observe({ rid: 4, server_state: { alltime_dl: 110, dl_info_data: 60 } }, now)
	expect((await monitoring.report('minute', connected)).buckets.at(-1)).toMatchObject({ start: start + 3 * minute, downloadBytes: 10 })
})

test('records transfer deltas for healthy idle polls with scheduling jitter', async () => {
	let now = start
	const monitoring = openMonitoring({ now: () => now, maxSampleGapMs: minute + 5_000 })
	monitoring.observe({ rid: 1, full_update: true, server_state: { alltime_dl: 1_000, up_info_data: 20 } }, now)
	now += minute + 350
	monitoring.observe({ rid: 2, server_state: { alltime_dl: 1_050, up_info_data: 32 } }, now)
	now += minute + 600
	monitoring.observe({ rid: 3, server_state: { alltime_dl: 1_075, up_info_data: 40 } }, now)
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([
		{ start, downloadBytes: null, uploadBytes: null },
		{ start: start + minute, downloadBytes: 50, uploadBytes: 12 },
		{ start: start + 2 * minute, downloadBytes: 25, uploadBytes: 8 },
	])
	expect((await monitoring.report('hour', connected)).buckets).toMatchObject([{ downloadBytes: 75, uploadBytes: 20 }])

	now += minute + 5_001
	monitoring.observe({ rid: 4, server_state: { alltime_dl: 1_500, up_info_data: 500 } }, now)
	expect((await monitoring.report('minute', connected)).buckets.at(-1)).toMatchObject({ downloadBytes: null, uploadBytes: null })
})

test('severs transfer continuity after a known disconnection, including across restart', async () => {
	let now = start
	const directory = await temporaryDirectory()
	const env = { QWB_MONITORING_DATABASE: join(directory, 'monitoring.sqlite') }
	const options = { env, now: () => now, maxSampleGapMs: minute + 5_000 }
	const monitoring = openMonitoring(options)
	monitoring.observe({ rid: 1, full_update: true, server_state: { alltime_dl: 100 } }, now)
	now += 1_000
	monitoring.observe({ rid: 2, server_state: { alltime_dl: 105 } }, now)
	monitoring.markDisconnected()
	monitoring.close()

	const restarted = openMonitoring(options)
	now += 1_000
	restarted.observe({ rid: 1, full_update: true, server_state: { alltime_dl: 290 } }, now)
	now += 1_000
	restarted.observe({ rid: 2, server_state: { alltime_dl: 300 } }, now)
	expect((await restarted.report('minute', connected)).buckets).toMatchObject([{ downloadBytes: 15, uploadBytes: null, samples: 4 }])
})

test('upgrades legacy history and rolls up persisted speed samples by count, including zero and unchanged speed', async () => {
	let now = start
	const directory = await temporaryDirectory()
	const path = join(directory, 'monitoring.sqlite')
	const legacy = new DatabaseSync(path)
	legacy.exec(`
		CREATE TABLE monitoring_minutes (
			start INTEGER PRIMARY KEY,
			samples INTEGER NOT NULL,
			download_bytes INTEGER,
			upload_bytes INTEGER,
			total_torrents INTEGER NOT NULL,
			error_torrents INTEGER NOT NULL,
			states TEXT NOT NULL,
			mounts TEXT
		);
	`)
	legacy.prepare("INSERT INTO monitoring_minutes VALUES (?, 9, 55, 33, 1, 0, '{}', NULL)").run(start - minute)
	legacy.close()

	const options = { env: { QWB_MONITORING_DATABASE: path }, now: () => now }
	const monitoring = openMonitoring(options)
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([
		{ start: start - minute, downloadBytes: 55, uploadBytes: 33, downloadSpeed: null, uploadSpeed: null },
	])

	monitoring.observe({ rid: 1, full_update: true, server_state: { dl_info_speed: 0, up_info_speed: 30 } }, now)
	now += 1_000
	monitoring.observe({ rid: 2, server_state: { dl_info_speed: 30 } }, now)
	now += 1_000
	monitoring.observe({ rid: 3, server_state: { up_info_speed: 0 } }, now)
	now = start + minute
	monitoring.observe({ rid: 4, server_state: { dl_info_speed: 90 } }, now)
	expect((await monitoring.report('minute', connected)).buckets).toMatchObject([
		{ downloadSpeed: null, uploadSpeed: null },
		{ samples: 3, downloadSpeed: { minimum: 0, average: 20, maximum: 30 }, uploadSpeed: { minimum: 0, average: 20, maximum: 30 } },
		{ samples: 1, downloadSpeed: { minimum: 90, average: 90, maximum: 90 }, uploadSpeed: { minimum: 0, average: 0, maximum: 0 } },
	])
	expect((await monitoring.report('hour', connected)).buckets).toMatchObject([
		{ samples: 13, downloadSpeed: { minimum: 0, average: 37.5, maximum: 90 }, uploadSpeed: { minimum: 0, average: 15, maximum: 30 } },
	])
	monitoring.close()

	const restarted = openMonitoring(options)
	expect((await restarted.report('day', connected)).buckets).toMatchObject([
		{ samples: 13, downloadSpeed: { minimum: 0, average: 37.5, maximum: 90 }, uploadSpeed: { minimum: 0, average: 15, maximum: 30 } },
	])
	now += 1_000
	restarted.observe({ rid: 1, full_update: true, server_state: { dl_info_speed: 10, up_info_speed: 4 } }, now)
	expect((await restarted.report('day', connected)).buckets).toMatchObject([
		{ samples: 14, downloadSpeed: { minimum: 0, average: 32, maximum: 90 }, uploadSpeed: { minimum: 0, average: 12.8, maximum: 30 } },
	])
	restarted.close()
	const persisted = openMonitoring(options)
	expect((await persisted.report('day', connected)).buckets).toMatchObject([
		{ samples: 14, downloadSpeed: { minimum: 0, average: 32, maximum: 90 }, uploadSpeed: { minimum: 0, average: 12.8, maximum: 30 } },
	])
	expect((await persisted.report('minute', connected)).buckets.at(-1)).toMatchObject({
		samples: 2,
		downloadSpeed: { minimum: 10, average: 50, maximum: 90 },
		uploadSpeed: { minimum: 0, average: 2, maximum: 4 },
	})
})

test('backfills UTC hourly and daily history before physically pruning each level to its own window', async () => {
	let now = start
	const directory = await temporaryDirectory()
	const path = join(directory, 'monitoring.sqlite')
	const legacy = new DatabaseSync(path)
	legacy.exec(`
		CREATE TABLE monitoring_minutes (
			start INTEGER PRIMARY KEY,
			samples INTEGER NOT NULL,
			download_bytes INTEGER,
			upload_bytes INTEGER,
			total_torrents INTEGER NOT NULL,
			error_torrents INTEGER NOT NULL,
			states TEXT NOT NULL,
			mounts TEXT,
			download_speed_minimum INTEGER,
			download_speed_maximum INTEGER,
			download_speed_sum REAL,
			download_speed_count INTEGER
		);
	`)
	const earliestMinute = start - 1_439 * minute
	const earliestHour = start - 35 * minute - 167 * hour
	const earliestDay = Date.UTC(2026, 0, 1) - 59 * day
	const oldMount = [{ label: 'Movies', path: '/movies', sampledAt: earliestHour, totalBytes: 100, usedBytes: 70, availableBytes: 30 }]
	const insert = legacy.prepare('INSERT INTO monitoring_minutes VALUES (?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?, ?)')
	insert.run(earliestDay - minute, 1, 100, 1, '{}', null, null, null, null, null)
	insert.run(earliestDay, 1, 200, 2, '{"downloading":2}', null, null, null, null, null)
	insert.run(earliestHour, 2, 300, 3, '{"uploading":3}', JSON.stringify(oldMount), 20, 80, 100, 2)
	insert.run(earliestHour + minute, 1, 400, 4, '{"uploading":4}', null, 50, 50, 50, 1)
	insert.run(earliestMinute - minute, 1, 500, 5, '{"uploading":5}', null, null, null, null, null)
	insert.run(earliestMinute, 1, 600, 6, '{"uploading":6}', null, null, null, null, null)
	insert.run(start, 1, 700, 7, '{"uploading":7}', null, null, null, null, null)
	legacy.close()

	const options = { env: { QWB_MONITORING_DATABASE: path }, now: () => now }
	const monitoring = openMonitoring(options)
	expect((await monitoring.report('minute', connected)).buckets.map(({ start }) => start)).toEqual([earliestMinute, start])
	expect((await monitoring.report('hour', connected)).buckets[0]).toMatchObject({
		start: earliestHour,
		samples: 3,
		downloadBytes: 700,
		downloadSpeed: { minimum: 20, average: 50, maximum: 80 },
		totalTorrents: 4,
		states: { uploading: 4 },
		mounts: oldMount,
	})
	expect((await monitoring.report('day', connected)).buckets[0]).toMatchObject({
		start: earliestDay,
		samples: 1,
		downloadBytes: 200,
		states: { downloading: 2 },
	})

	const stored = new DatabaseSync(path, { readOnly: true })
	try {
		const minuteRows = stored.prepare('SELECT start FROM monitoring_minutes ORDER BY start')
		const firstHourRow = stored.prepare('SELECT start FROM monitoring_hours ORDER BY start LIMIT 1')
		const firstDayRow = stored.prepare('SELECT start FROM monitoring_days ORDER BY start LIMIT 1')
		expect(minuteRows.all().map(({ start }) => start)).toEqual([earliestMinute, start])
		expect(firstHourRow.get()?.start).toBe(earliestHour)
		expect(firstDayRow.get()?.start).toBe(earliestDay)

		// Moving a minute forward expires one minute without dropping its parent hour or day.
		now += minute
		await monitoring.report('minute', connected)
		expect(minuteRows.all().map(({ start }) => start)).toEqual([start])
		expect(firstHourRow.get()?.start).toBe(earliestHour)
		expect(firstDayRow.get()?.start).toBe(earliestDay)

		now = start + 7 * day
		await monitoring.report('day', connected)
		expect(minuteRows.all()).toEqual([])
		expect(firstHourRow.get()).toBeUndefined()
		expect(firstDayRow.get()?.start).toBeGreaterThan(earliestDay)
	} finally {
		stored.close()
	}

	monitoring.close()
	const restarted = openMonitoring(options)
	expect((await restarted.report('day', connected)).buckets.at(-1)).toMatchObject({ samples: 1, downloadBytes: 700 })
})

test('reports usage for accessible mounts and null values for inaccessible configured mounts', async () => {
	const directory = await temporaryDirectory()
	const monitoring = openMonitoring({
		env: {
			QWB_LIBRARY_MOVIES_DIR: directory,
			QWB_MONITORING_MOUNTS: JSON.stringify([{ label: 'Offline', path: join(directory, 'missing') }]),
		},
		now: () => start,
		getUnassociated: () => ({ bytes: 42, fileCount: 1, asOf: start, stale: false }),
	})
	monitoring.observe({ rid: 1, full_update: true }, start)
	const report = await monitoring.report('minute', connected)
	const accessible = report.mounts.find(({ label }) => label === 'Movies')
	expect(accessible?.totalBytes).toBeGreaterThan(0)
	expect(accessible?.usedBytes).toBeGreaterThanOrEqual(0)
	expect(accessible?.availableBytes).toBeGreaterThanOrEqual(0)
	expect(report.mounts.find(({ label }) => label === 'Offline')).toMatchObject({
		totalBytes: null,
		usedBytes: null,
		availableBytes: null,
	})
	expect(report.buckets[0].mounts).toEqual(report.mounts)
	expect(report.unassociated).toEqual({ bytes: 42, fileCount: 1, asOf: start, stale: false })
})
