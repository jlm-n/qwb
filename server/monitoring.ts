import { mkdirSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { QBittorrentMaindata } from '../src/types/QBittorrentMaindata.ts'
import type { QBittorrentTorrentData } from '../src/types/QBittorrentTorrent.ts'
import type {
	MonitoringBucket,
	MonitoringConnection,
	MonitoringCurrent,
	MonitoringMount,
	MonitoringPeriod,
	MonitoringReport,
	MonitoringSpeedStats,
	MonitoringUnassociated,
} from '../src/types/monitoring.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WINDOWS = {
	minute: { table: 'monitoring_minutes', width: MINUTE, length: 1_440 },
	hour: { table: 'monitoring_hours', width: HOUR, length: 168 },
	day: { table: 'monitoring_days', width: DAY, length: 60 },
} satisfies Record<MonitoringPeriod, { table: string; width: number; length: number }>
const PERIODS: readonly MonitoringPeriod[] = ['minute', 'hour', 'day']
const MOUNT_TIMEOUT = 800
const HISTORY_SCHEMA = {
	start: 'INTEGER PRIMARY KEY',
	samples: 'INTEGER NOT NULL',
	download_bytes: 'INTEGER',
	upload_bytes: 'INTEGER',
	total_torrents: 'INTEGER NOT NULL',
	error_torrents: 'INTEGER NOT NULL',
	states: 'TEXT NOT NULL',
	mounts: 'TEXT',
	download_speed_minimum: 'INTEGER',
	download_speed_maximum: 'INTEGER',
	download_speed_sum: 'REAL',
	download_speed_count: 'INTEGER',
	upload_speed_minimum: 'INTEGER',
	upload_speed_maximum: 'INTEGER',
	upload_speed_sum: 'REAL',
	upload_speed_count: 'INTEGER',
	gauge_at: 'INTEGER',
	mount_at: 'INTEGER',
}
const HISTORY_COLUMNS = Object.keys(HISTORY_SCHEMA)
const GAUGE_COLUMNS = ['total_torrents', 'error_torrents', 'states', 'gauge_at']
const MOUNT_COLUMNS = ['mounts', 'mount_at']
const SUM_COLUMNS = [
	'samples',
	'download_bytes',
	'upload_bytes',
	'download_speed_sum',
	'download_speed_count',
	'upload_speed_sum',
	'upload_speed_count',
]
const MIN_COLUMNS = ['download_speed_minimum', 'upload_speed_minimum']
const MAX_COLUMNS = ['download_speed_maximum', 'upload_speed_maximum']
const HISTORY_SELECT = `
	SELECT start, samples, download_bytes AS downloadBytes, upload_bytes AS uploadBytes,
		total_torrents AS totalTorrents, error_torrents AS errorTorrents, states, mounts,
		download_speed_minimum AS downloadSpeedMinimum, download_speed_maximum AS downloadSpeedMaximum,
		download_speed_sum AS downloadSpeedSum, download_speed_count AS downloadSpeedCount,
		upload_speed_minimum AS uploadSpeedMinimum, upload_speed_maximum AS uploadSpeedMaximum,
		upload_speed_sum AS uploadSpeedSum, upload_speed_count AS uploadSpeedCount,
		COALESCE(gauge_at, start) AS gaugeAt, COALESCE(mount_at, CASE WHEN mounts IS NOT NULL THEN start END) AS mountAt
`

type TorrentStatus = Pick<Partial<QBittorrentTorrentData>, 'state' | 'has_tracker_error' | 'has_other_announce_error'>
type MountSource = { label: string; path: string; optional: boolean }
type SpeedSamples = Pick<MonitoringSpeedStats, 'minimum' | 'maximum'> & { sum: number; count: number }
type SampledBucket = Omit<MonitoringBucket, 'downloadSpeed' | 'uploadSpeed'> & {
	downloadSpeed: SpeedSamples | null
	uploadSpeed: SpeedSamples | null
	gaugeAt: number
	mountAt: number | null
}
type StoredBucket = Omit<SampledBucket, 'states' | 'mounts' | 'downloadSpeed' | 'uploadSpeed'> & {
	states: string
	mounts: string | null
	downloadSpeedMinimum: number | null
	downloadSpeedMaximum: number | null
	downloadSpeedSum: number | null
	downloadSpeedCount: number | null
	uploadSpeedMinimum: number | null
	uploadSpeedMaximum: number | null
	uploadSpeedSum: number | null
	uploadSpeedCount: number | null
}

interface Counter {
	value: number
	position: number
}

interface Direction {
	accounted: number
	total?: Counter
	session?: Counter
}

interface TrafficBaseline {
	at: number | null
	download: Direction
	upload: Direction
}

function emptyTrafficBaseline(): TrafficBaseline {
	return { at: null, download: { accounted: 0 }, upload: { accounted: 0 } }
}

function bucketStart(at: number, width: number = MINUTE) {
	return at - (at % width)
}

function firstBucket(period: MonitoringPeriod, at: number) {
	const { width, length } = WINDOWS[period]
	return bucketStart(at, width) - (length - 1) * width
}

function counterValue(value: number | undefined): number | undefined {
	return Number.isSafeInteger(value) && value !== undefined && value >= 0 ? value : undefined
}

function counterPosition(previous: Counter | undefined, value: number | undefined) {
	return previous && value !== undefined && value >= previous.value ? previous.position + (value - previous.value) : undefined
}

function measureTraffic(previous: Direction, totalValue: number | undefined, sessionValue: number | undefined, sparse: boolean) {
	const total = counterValue(totalValue)
	const session = counterValue(sessionValue)
	// Reset the accounting origin if the lifetime counter of a client is replaced.
	const reset = total !== undefined && previous.total !== undefined && total < previous.total.value
	const base = reset ? { accounted: 0 } : previous
	const totalPosition = counterPosition(base.total, total)
	const sessionPosition = counterPosition(base.session, session)
	// Each counter's position includes bytes already credited while the other counter was absent.
	const measured = totalPosition ?? sessionPosition
	const quiet = sparse && total === undefined && session === undefined && (base.total || base.session)
	const bytes = measured === undefined ? (quiet ? 0 : null) : Math.max(0, measured - base.accounted)
	const accounted = base.accounted + (bytes ?? 0)
	return {
		bytes,
		next: {
			accounted,
			total: total === undefined ? base.total : { value: total, position: totalPosition ?? accounted },
			session: session === undefined ? base.session : { value: session, position: sessionPosition ?? accounted },
		} satisfies Direction,
	}
}

function addBytes(left: number | null, right: number | null) {
	return left === null && right === null ? null : (left ?? 0) + (right ?? 0)
}

function torrentHasError(torrent: TorrentStatus) {
	return Boolean(
		torrent.state === 'error' || torrent.state === 'missingFiles' || torrent.has_tracker_error || torrent.has_other_announce_error
	)
}

function mergeTorrentStatus(previous: TorrentStatus | undefined, changes: TorrentStatus): TorrentStatus {
	return {
		state: changes.state ?? previous?.state,
		has_tracker_error: changes.has_tracker_error ?? previous?.has_tracker_error,
		has_other_announce_error: changes.has_other_announce_error ?? previous?.has_other_announce_error,
	}
}

function reportedSpeed(speed: number | undefined, previous: number | null | undefined, fullUpdate: boolean | undefined) {
	return counterValue(speed) ?? (fullUpdate ? null : (previous ?? null))
}

function speedSample(value: number | null): SpeedSamples | null {
	return value === null ? null : { minimum: value, maximum: value, sum: value, count: 1 }
}

function mergeSpeedSamples(left: SpeedSamples | null, right: SpeedSamples | null): SpeedSamples | null {
	if (!(left && right)) {
		return left ?? right
	}
	return {
		minimum: Math.min(left.minimum, right.minimum),
		maximum: Math.max(left.maximum, right.maximum),
		sum: left.sum + right.sum,
		count: left.count + right.count,
	}
}

function speedStats(samples: SpeedSamples | null): MonitoringSpeedStats | null {
	return samples && { minimum: samples.minimum, average: samples.sum / samples.count, maximum: samples.maximum }
}

function unavailableMount({ label, path }: MountSource, sampledAt: number | null): MonitoringMount {
	return { label, path, sampledAt, totalBytes: null, usedBytes: null, availableBytes: null }
}

function readMountSources(env: NodeJS.ProcessEnv) {
	const sources = new Map<string, MountSource>()
	const defaults = [
		{ label: 'Movies', configured: env.QWB_LIBRARY_MOVIES_DIR, fallback: '/movies' },
		{ label: 'TV Shows', configured: env.QWB_LIBRARY_TVSHOWS_DIR, fallback: '/tvshows' },
	]
	for (const { label, configured, fallback } of defaults) {
		const path = resolve(configured?.trim() || fallback)
		sources.set(path, { label, path, optional: !configured?.trim() })
	}
	const configured: unknown = JSON.parse(env.QWB_MONITORING_MOUNTS?.trim() || '[]')
	if (!Array.isArray(configured)) {
		throw new Error('QWB_MONITORING_MOUNTS must be a JSON array of labeled absolute paths')
	}
	for (const entry of configured) {
		const label = typeof entry?.label === 'string' ? entry.label.trim() : ''
		const path = typeof entry?.path === 'string' ? entry.path.trim() : ''
		if (!(label && isAbsolute(path))) {
			throw new Error('Every QWB_MONITORING_MOUNTS entry must have a label and an absolute path')
		}
		sources.set(resolve(path), { label, path: resolve(path), optional: false })
	}
	return Array.from(sources.values())
}

function createMountReader(sources: MountSource[], now: () => number) {
	const pending = new Map<string, Promise<MonitoringMount | null>>()
	let cached: { at: number; mounts: MonitoringMount[] } | null = null
	let refresh: Promise<MonitoringMount[]> | null = null

	async function sample(source: MountSource) {
		try {
			const { blocks, bsize, bfree, bavail } = await statfs(source.path, { bigint: true })
			return {
				label: source.label,
				path: source.path,
				sampledAt: now(),
				totalBytes: Number(blocks * bsize),
				usedBytes: Number((blocks - bfree) * bsize),
				availableBytes: Number(bavail * bsize),
			}
		} catch {
			return source.optional ? null : unavailableMount(source, now())
		}
	}

	async function read(source: MountSource) {
		let reading = pending.get(source.path)
		if (!reading) {
			reading = sample(source).finally(() => pending.delete(source.path))
			pending.set(source.path, reading)
		}
		let timeout: NodeJS.Timeout | undefined
		try {
			return await Promise.race([
				reading,
				new Promise<MonitoringMount | null>((done) => {
					timeout = setTimeout(() => done(source.optional ? null : unavailableMount(source, now())), MOUNT_TIMEOUT)
				}),
			])
		} finally {
			clearTimeout(timeout)
		}
	}

	return () => {
		const at = now()
		if (cached && bucketStart(cached.at) === bucketStart(at)) {
			return Promise.resolve(cached.mounts)
		}
		refresh ??= Promise.all(sources.map(read))
			.then((items) => {
				const mounts = items.filter((mount) => mount !== null)
				cached = { at: now(), mounts }
				return mounts
			})
			.finally(() => {
				refresh = null
			})
		return refresh
	}
}

function readSpeedSamples(minimum: number | null, maximum: number | null, sum: number | null, count: number | null) {
	return minimum === null || maximum === null || sum === null || !count ? null : { minimum, maximum, sum, count }
}

function decodeBucket(row: StoredBucket): SampledBucket {
	const {
		states,
		mounts,
		downloadSpeedMinimum,
		downloadSpeedMaximum,
		downloadSpeedSum,
		downloadSpeedCount,
		uploadSpeedMinimum,
		uploadSpeedMaximum,
		uploadSpeedSum,
		uploadSpeedCount,
		...fields
	} = row
	return {
		...fields,
		states: JSON.parse(states),
		downloadSpeed: readSpeedSamples(downloadSpeedMinimum, downloadSpeedMaximum, downloadSpeedSum, downloadSpeedCount),
		uploadSpeed: readSpeedSamples(uploadSpeedMinimum, uploadSpeedMaximum, uploadSpeedSum, uploadSpeedCount),
		...(mounts === null ? {} : { mounts: JSON.parse(mounts) }),
	}
}

function addMissingMinuteColumns(database: DatabaseSync) {
	const existing = new Set(
		database
			.prepare('PRAGMA table_info(monitoring_minutes)')
			.all()
			.map(({ name }) => name)
	)
	for (const [name, type] of Object.entries(HISTORY_SCHEMA)) {
		if (!existing.has(name)) {
			database.exec(`ALTER TABLE monitoring_minutes ADD COLUMN ${name} ${type}`)
		}
	}
}

function backfillHistory(database: DatabaseSync, period: 'hour' | 'day', at: number) {
	const { table, width } = WINDOWS[period]
	const aggregates = [
		...SUM_COLUMNS.map((column) => `SUM(${column}) AS ${column}`),
		...MIN_COLUMNS.map((column) => `MIN(${column}) AS ${column}`),
		...MAX_COLUMNS.map((column) => `MAX(${column}) AS ${column}`),
	]
	database
		.prepare(`
			WITH buckets AS (
				SELECT start - (start % ?) AS start, ${aggregates.join(', ')},
					MAX(start) AS latest, MAX(CASE WHEN mounts IS NOT NULL THEN start END) AS mount_sample
				FROM monitoring_minutes
				WHERE start BETWEEN ? AND ?
				GROUP BY start - (start % ?)
			)
			INSERT INTO ${table} (${HISTORY_COLUMNS.join(', ')})
			SELECT b.start, b.samples, b.download_bytes, b.upload_bytes, g.total_torrents, g.error_torrents, g.states, m.mounts,
				b.download_speed_minimum, b.download_speed_maximum, b.download_speed_sum, b.download_speed_count,
				b.upload_speed_minimum, b.upload_speed_maximum, b.upload_speed_sum, b.upload_speed_count,
				COALESCE(g.gauge_at, g.start), COALESCE(m.mount_at, m.start)
			FROM buckets b JOIN monitoring_minutes g ON g.start = b.latest
			LEFT JOIN monitoring_minutes m ON m.start = b.mount_sample
		`)
		.run(width, firstBucket(period, at), bucketStart(at), width)
}

function initializeHistory(database: DatabaseSync, at: number) {
	database.exec('BEGIN IMMEDIATE')
	try {
		const schema = Object.entries(HISTORY_SCHEMA)
			.map(([name, type]) => `${name} ${type}`)
			.join(', ')
		for (const period of PERIODS) {
			database.exec(`CREATE TABLE IF NOT EXISTS ${WINDOWS[period].table} (${schema})`)
		}
		const version = database.prepare('PRAGMA user_version').get()?.user_version
		if (version === 0) {
			addMissingMinuteColumns(database)
			backfillHistory(database, 'hour', at)
			backfillHistory(database, 'day', at)
			database.exec('PRAGMA user_version = 1')
		}
		database.exec('COMMIT')
	} catch (error) {
		database.exec('ROLLBACK')
		throw error
	}
}

function prepareHistory(database: DatabaseSync, period: MonitoringPeriod) {
	const { table } = WINDOWS[period]
	const useNewGauge = 'excluded.gauge_at >= COALESCE(gauge_at, start)'
	const useNewMount = 'excluded.mount_at IS NOT NULL AND excluded.mount_at >= COALESCE(mount_at, start)'
	const updates = [
		...SUM_COLUMNS.map((column) => `${column} = COALESCE(${column} + excluded.${column}, ${column}, excluded.${column})`),
		...MIN_COLUMNS.map((column) => `${column} = COALESCE(MIN(${column}, excluded.${column}), ${column}, excluded.${column})`),
		...MAX_COLUMNS.map((column) => `${column} = COALESCE(MAX(${column}, excluded.${column}), ${column}, excluded.${column})`),
		...GAUGE_COLUMNS.map((column) => `${column} = CASE WHEN ${useNewGauge} THEN excluded.${column} ELSE ${column} END`),
		...MOUNT_COLUMNS.map((column) => `${column} = CASE WHEN ${useNewMount} THEN excluded.${column} ELSE ${column} END`),
	]
	return {
		read: database.prepare(`${HISTORY_SELECT} FROM ${table} WHERE start BETWEEN ? AND ? ORDER BY start`),
		write: database.prepare(`
			INSERT INTO ${table} (${HISTORY_COLUMNS.join(', ')})
			VALUES (${HISTORY_COLUMNS.map((column) => `$${column}`).join(', ')})
			ON CONFLICT (start) DO UPDATE SET ${updates.join(', ')}
		`),
		prune: database.prepare(`DELETE FROM ${table} WHERE start < ?`),
	}
}

function encodeBucket(bucket: SampledBucket, period: MonitoringPeriod) {
	return {
		$start: bucketStart(bucket.start, WINDOWS[period].width),
		$samples: bucket.samples,
		$download_bytes: bucket.downloadBytes,
		$upload_bytes: bucket.uploadBytes,
		$total_torrents: bucket.totalTorrents,
		$error_torrents: bucket.errorTorrents,
		$states: JSON.stringify(bucket.states),
		$mounts: bucket.mounts ? JSON.stringify(bucket.mounts) : null,
		$download_speed_minimum: bucket.downloadSpeed?.minimum ?? null,
		$download_speed_maximum: bucket.downloadSpeed?.maximum ?? null,
		$download_speed_sum: bucket.downloadSpeed?.sum ?? null,
		$download_speed_count: bucket.downloadSpeed?.count ?? null,
		$upload_speed_minimum: bucket.uploadSpeed?.minimum ?? null,
		$upload_speed_maximum: bucket.uploadSpeed?.maximum ?? null,
		$upload_speed_sum: bucket.uploadSpeed?.sum ?? null,
		$upload_speed_count: bucket.uploadSpeed?.count ?? null,
		$gauge_at: bucket.gaugeAt,
		$mount_at: bucket.mountAt,
	}
}

function mergeBucket(previous: SampledBucket, sample: SampledBucket): SampledBucket {
	const latestGauge = sample.gaugeAt >= previous.gaugeAt ? sample : previous
	const latestMount = (sample.mountAt ?? -1) >= (previous.mountAt ?? -1) ? sample : previous
	return {
		start: previous.start,
		samples: previous.samples + sample.samples,
		downloadBytes: addBytes(previous.downloadBytes, sample.downloadBytes),
		uploadBytes: addBytes(previous.uploadBytes, sample.uploadBytes),
		downloadSpeed: mergeSpeedSamples(previous.downloadSpeed, sample.downloadSpeed),
		uploadSpeed: mergeSpeedSamples(previous.uploadSpeed, sample.uploadSpeed),
		totalTorrents: latestGauge.totalTorrents,
		errorTorrents: latestGauge.errorTorrents,
		states: latestGauge.states,
		gaugeAt: latestGauge.gaugeAt,
		mountAt: latestMount.mountAt,
		...(latestMount.mounts ? { mounts: latestMount.mounts } : {}),
	}
}

export function createMonitoring({
	env = process.env,
	getUnassociated,
	maxSampleGapMs = MINUTE,
	now = Date.now,
}: {
	env?: NodeJS.ProcessEnv
	getUnassociated?: () => MonitoringUnassociated | null | Promise<MonitoringUnassociated | null>
	maxSampleGapMs?: number
	now?: () => number
} = {}) {
	const readMounts = createMountReader(readMountSources(env), now)
	const filename = env.QWB_MONITORING_DATABASE?.trim() || '.qwb-library/monitoring.sqlite'
	if (filename !== ':memory:') {
		mkdirSync(dirname(resolve(filename)), { recursive: true })
	}
	const database = new DatabaseSync(filename)
	database.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 100;
		CREATE TABLE IF NOT EXISTS monitoring_baseline (
			id INTEGER PRIMARY KEY CHECK(id = 1),
			state TEXT NOT NULL
		);
	`)
	initializeHistory(database, now())
	const history = {
		minute: prepareHistory(database, 'minute'),
		hour: prepareHistory(database, 'hour'),
		day: prepareHistory(database, 'day'),
	}
	const saveBaseline = database.prepare('INSERT OR REPLACE INTO monitoring_baseline (id, state) VALUES (1, ?)')
	const saved = database.prepare('SELECT state FROM monitoring_baseline WHERE id = 1').get()?.state
	let baseline: TrafficBaseline = typeof saved === 'string' ? JSON.parse(saved) : emptyTrafficBaseline()
	let pending: SampledBucket | undefined
	let closed = false
	let hasFullUpdate = false
	let current: MonitoringCurrent | null = null
	let errors = 0
	const states = new Map<string, number>()
	const torrents = new Map<string, TorrentStatus>()
	const historical = new Map<MonitoringPeriod, { key: string; buckets: SampledBucket[] }>()
	const prunedBefore = new Map<MonitoringPeriod, number>()

	function pruneHistory(at: number) {
		for (const period of PERIODS) {
			const first = firstBucket(period, at)
			if (prunedBefore.get(period) !== first) {
				history[period].prune.run(first)
				prunedBefore.set(period, first)
				historical.delete(period)
			}
		}
	}

	pruneHistory(now())

	function flush() {
		const bucket = pending
		if (!bucket) {
			return
		}
		database.exec('BEGIN IMMEDIATE')
		try {
			for (const period of PERIODS) {
				history[period].write.run(encodeBucket(bucket, period))
			}
			saveBaseline.run(JSON.stringify(baseline))
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
		pending = undefined
		historical.clear()
	}

	function maintainHistory(at: number) {
		if (pending && pending.start < bucketStart(at)) {
			flush()
		}
		pruneHistory(at)
	}

	const maintenanceTimer = setInterval(() => {
		try {
			maintainHistory(now())
		} catch (error) {
			process.stderr.write(`[monitoring] Could not maintain monitoring history: ${String(error)}\n`)
		}
	}, MINUTE).unref()

	function markDisconnected() {
		if (closed || baseline.at === null) {
			return
		}
		// Commit the last good sample together with the cleared traffic baseline.
		baseline = emptyTrafficBaseline()
		if (pending) {
			flush()
		} else {
			saveBaseline.run(JSON.stringify(baseline))
		}
	}

	function tally(torrent: TorrentStatus, direction: 1 | -1) {
		const state = torrent.state || 'unknown'
		const count = (states.get(state) ?? 0) + direction
		if (count === 0) {
			states.delete(state)
		} else {
			states.set(state, count)
		}
		errors += Number(torrentHasError(torrent)) * direction
	}

	function syncTorrentCounts(data: QBittorrentMaindata) {
		if (data.full_update) {
			torrents.clear()
			states.clear()
			errors = 0
			hasFullUpdate = true
		}
		for (const [hash, partial] of Object.entries(data.torrents ?? {})) {
			const previous = torrents.get(hash)
			if (previous) {
				tally(previous, -1)
			}
			const updated = mergeTorrentStatus(previous, partial)
			torrents.set(hash, updated)
			tally(updated, 1)
		}
		for (const hash of data.torrents_removed ?? []) {
			const previous = torrents.get(hash)
			if (previous) {
				torrents.delete(hash)
				tally(previous, -1)
			}
		}
	}

	function updateMountHistory(mounts: MonitoringMount[]) {
		const bucket = pending
		if (!bucket) {
			return
		}
		const mountAt = Math.max(-1, ...mounts.map(({ sampledAt }) => sampledAt ?? -1))
		if (mountAt >= bucket.start && bucketStart(mountAt) === bucket.start && mountAt >= (bucket.mountAt ?? -1)) {
			bucket.mounts = mounts
			bucket.mountAt = mountAt
		}
	}

	function openMinute(at: number) {
		const start = bucketStart(at)
		if (pending?.start !== start) {
			flush()
			pruneHistory(at)
			// A persisted row at this start can already contain samples from before a restart.
			pending = {
				start,
				samples: 0,
				downloadBytes: null,
				uploadBytes: null,
				downloadSpeed: null,
				uploadSpeed: null,
				totalTorrents: 0,
				errorTorrents: 0,
				states: {},
				gaugeAt: at,
				mountAt: null,
			}
			readMounts().then(updateMountHistory)
		}
		return pending
	}

	function observe(data: QBittorrentMaindata, at: number) {
		if (closed || !Number.isSafeInteger(at) || at < 0 || (baseline.at !== null && at < baseline.at)) {
			return
		}
		if (data.full_update !== true && !hasFullUpdate) {
			return
		}
		const bucket = openMinute(at)
		const previous = baseline.at !== null && at - baseline.at <= maxSampleGapMs ? baseline : null
		const { alltime_dl, dl_info_data, alltime_ul, up_info_data, dl_info_speed, up_info_speed } = data.server_state ?? {}
		const download = measureTraffic(previous?.download ?? { accounted: 0 }, alltime_dl, dl_info_data, !data.full_update)
		const upload = measureTraffic(previous?.upload ?? { accounted: 0 }, alltime_ul, up_info_data, !data.full_update)
		baseline = { at, download: download.next, upload: upload.next }
		syncTorrentCounts(data)
		const torrentCounts = { totalTorrents: torrents.size, errorTorrents: errors, states: Object.fromEntries(states) }
		current = {
			...torrentCounts,
			downloadSpeed: reportedSpeed(dl_info_speed, current?.downloadSpeed, data.full_update),
			uploadSpeed: reportedSpeed(up_info_speed, current?.uploadSpeed, data.full_update),
		}
		Object.assign(bucket, torrentCounts, {
			samples: bucket.samples + 1,
			downloadBytes: addBytes(bucket.downloadBytes, download.bytes),
			uploadBytes: addBytes(bucket.uploadBytes, upload.bytes),
			downloadSpeed: mergeSpeedSamples(bucket.downloadSpeed, speedSample(current.downloadSpeed)),
			uploadSpeed: mergeSpeedSamples(bucket.uploadSpeed, speedSample(current.uploadSpeed)),
			gaugeAt: at,
		})
	}

	async function report(period: MonitoringPeriod, connection: MonitoringConnection): Promise<MonitoringReport> {
		const [mounts, unassociated] = await Promise.all([readMounts(), getUnassociated?.() ?? null])
		updateMountHistory(mounts)
		const at = now()
		maintainHistory(at)
		const { width } = WINDOWS[period]
		const first = firstBucket(period, at)
		const last = bucketStart(at, width)
		const key = `${first}/${last}`
		let saved = historical.get(period)
		if (saved?.key !== key) {
			const rows = history[period].read.all(first, last) as unknown as StoredBucket[]
			saved = { key, buckets: rows.map(decodeBucket) }
			historical.set(period, saved)
		}
		const buckets = [...saved.buckets]
		if (pending && pending.start >= first && pending.start <= bucketStart(at)) {
			const start = bucketStart(pending.start, width)
			const existing = buckets[buckets.length - 1]
			if (existing?.start === start) {
				buckets[buckets.length - 1] = mergeBucket(existing, pending)
			} else {
				buckets.push({ ...pending, start })
			}
		}
		return {
			period,
			connection,
			current,
			buckets: buckets.map(({ downloadSpeed, uploadSpeed, gaugeAt: _gaugeAt, mountAt: _mountAt, ...fields }) => ({
				...fields,
				downloadSpeed: speedStats(downloadSpeed),
				uploadSpeed: speedStats(uploadSpeed),
			})),
			mounts,
			unassociated,
		}
	}

	return {
		observe,
		markDisconnected,
		report,
		close() {
			if (closed) {
				return
			}
			closed = true
			clearInterval(maintenanceTimer)
			try {
				flush()
			} finally {
				database.close()
			}
		},
	}
}
