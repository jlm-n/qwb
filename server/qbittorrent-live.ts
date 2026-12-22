import { randomInt } from 'node:crypto'
import type { QBittorrentCategory } from '../src/types/QBittorrentCategory.ts'
import type { QBittorrentMaindata } from '../src/types/QBittorrentMaindata.ts'
import type { QBittorrentServerState } from '../src/types/QBittorrentServerState.ts'
import type { QBittorrentTorrentData } from '../src/types/QBittorrentTorrent.ts'

const DEFAULT_INTERVAL_MS = 1_000
const IDLE_INTERVAL_MS = 60_000
const ACTIVE_WINDOW_MS = 30_000
const REQUEST_TIMEOUT_MS = 5_000
const HISTORY_LIMIT = 30
const MAX_LOCAL_RID = 2 ** 31 - 1
const TRAILING_SLASHES = /\/+$/

interface Options {
	target: URL
	apiKey: string
	onSnapshot?: (data: QBittorrentMaindata, now: number, upstream: QBittorrentMaindata) => void
	onDisconnected?: () => void
	fetch?: typeof fetch
	intervalMs?: number
	idleIntervalMs?: number
	activeWindowMs?: number
}

export class QbittorrentLiveError extends Error {
	readonly status: number

	constructor(status: number, message: string) {
		super(message)
		this.name = 'QbittorrentLiveError'
		this.status = status
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isMaindata(value: unknown): value is QBittorrentMaindata {
	if (!isRecord(value) || typeof value.rid !== 'number' || !Number.isSafeInteger(value.rid) || value.rid <= 0) {
		return false
	}
	return (
		(value.full_update === undefined || typeof value.full_update === 'boolean') &&
		(value.server_state === undefined || isRecord(value.server_state)) &&
		[value.torrents, value.categories].every(
			(items) => items === undefined || (isRecord(items) && Object.values(items).every(isRecord))
		) &&
		(value.trackers === undefined || (isRecord(value.trackers) && Object.values(value.trackers).every(isStringList))) &&
		[value.torrents_removed, value.categories_removed, value.tags, value.tags_removed, value.trackers_removed].every(
			(items) => items === undefined || isStringList(items)
		)
	)
}

function hasUpdates(data: QBittorrentMaindata) {
	return [
		data.torrents,
		data.torrents_removed,
		data.categories,
		data.categories_removed,
		data.trackers,
		data.trackers_removed,
		data.tags,
		data.tags_removed,
		data.server_state,
	].some((section) => section && Object.keys(section).length > 0)
}

function initialLocalRid() {
	// Avoid qBittorrent's own 1–1,000,000 range and leave room for incrementing.
	return randomInt(1_000_001, MAX_LOCAL_RID - 65_536)
}

function notify<Args extends unknown[]>(observer: ((...args: Args) => void) | undefined, ...args: Args) {
	try {
		Promise.resolve(observer?.(...args)).catch(() => undefined)
	} catch {
		// An observer failure must not interrupt qBittorrent polling.
	}
}

function createEntries<T>() {
	return { updates: new Map<string, T>(), removed: new Set<string>() }
}

function applyEntries<T>(
	entries: ReturnType<typeof createEntries<T>>,
	updates: Record<string, T> | undefined,
	removed: string[] | undefined,
	keepRemovals: boolean,
	merge: (previous: T | undefined, update: T) => T
) {
	let restored = false
	for (const [key, update] of Object.entries(updates ?? {})) {
		restored = entries.removed.delete(key) || restored
		entries.updates.set(key, merge(entries.updates.get(key), update))
	}
	for (const key of removed ?? []) {
		entries.updates.delete(key)
		if (keepRemovals) {
			entries.removed.add(key)
		}
	}
	return restored
}

function mergeFields<T extends object>(previous: T | undefined, update: T): T {
	return { ...previous, ...update }
}

function createState(keepRemovals = false) {
	const torrents = createEntries<Partial<QBittorrentTorrentData>>()
	const categories = createEntries<Partial<QBittorrentCategory>>()
	const trackers = createEntries<string[]>()
	const tags = new Set<string>()
	const removedTags = new Set<string>()
	let serverState: QBittorrentServerState = {}

	return {
		apply(data: QBittorrentMaindata) {
			const restoredTorrent = applyEntries(torrents, data.torrents, data.torrents_removed, keepRemovals, mergeFields)
			const restoredCategory = applyEntries(categories, data.categories, data.categories_removed, keepRemovals, mergeFields)
			applyEntries(trackers, data.trackers, data.trackers_removed, keepRemovals, (_previous, update) => update)
			for (const tag of data.tags ?? []) {
				tags.add(tag)
				removedTags.delete(tag)
			}
			for (const tag of data.tags_removed ?? []) {
				tags.delete(tag)
				if (keepRemovals) {
					removedTags.add(tag)
				}
			}
			serverState = mergeFields(serverState, data.server_state ?? {})
			return restoredTorrent || restoredCategory
		},
		snapshot(rid: number): QBittorrentMaindata {
			return {
				rid,
				full_update: true,
				torrents: Object.fromEntries(torrents.updates),
				categories: Object.fromEntries(categories.updates),
				trackers: Object.fromEntries(trackers.updates),
				tags: [...tags],
				server_state: serverState,
			}
		},
		delta(rid: number): QBittorrentMaindata {
			const result: QBittorrentMaindata = { rid }
			if (torrents.updates.size > 0) {
				result.torrents = Object.fromEntries(torrents.updates)
			}
			if (categories.updates.size > 0) {
				result.categories = Object.fromEntries(categories.updates)
			}
			if (trackers.updates.size > 0) {
				result.trackers = Object.fromEntries(trackers.updates)
			}
			if (tags.size > 0) {
				result.tags = [...tags]
			}
			if (Object.keys(serverState).length > 0) {
				result.server_state = serverState
			}
			const removals = {
				torrents_removed: torrents.removed,
				categories_removed: categories.removed,
				trackers_removed: trackers.removed,
				tags_removed: removedTags,
			}
			for (const field of Object.keys(removals) as (keyof typeof removals)[]) {
				if (removals[field].size > 0) {
					result[field] = [...removals[field]]
				}
			}
			return result
		},
	}
}

export function createQbittorrentLive({
	target,
	apiKey,
	onSnapshot,
	onDisconnected,
	fetch: request = fetch,
	intervalMs = DEFAULT_INTERVAL_MS,
	idleIntervalMs = IDLE_INTERVAL_MS,
	activeWindowMs = ACTIVE_WINDOW_MS,
}: Options) {
	const endpoint = new URL(target)
	endpoint.pathname = `${endpoint.pathname.replace(TRAILING_SLASHES, '')}/api/v2/sync/maindata`
	const stop = new AbortController()
	let inFlight: Promise<void> | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let timerAt: number | undefined
	let running = false
	let lastPollAt = Number.NEGATIVE_INFINITY
	let activeUntil = Number.NEGATIVE_INFINITY
	let upstreamRid = 0
	let localRid = initialLocalRid()
	let snapshot: QBittorrentMaindata | undefined
	let state = createState()
	let lastSampleAt: number | null = null
	let failure: QbittorrentLiveError | undefined
	const history: { from: number; data: QBittorrentMaindata }[] = []
	const replies = new Map<number, QBittorrentMaindata>()

	function updateSnapshot(data: QBittorrentMaindata, previous?: QBittorrentMaindata) {
		if (!previous || data.full_update) {
			state = createState()
		}
		if (localRid === MAX_LOCAL_RID) {
			localRid = initialLocalRid()
			history.length = 0
		} else if (previous && !data.full_update) {
			history.push({ from: previous.rid, data })
			if (history.length > HISTORY_LIMIT) {
				history.shift()
			}
		} else {
			history.length = 0
		}
		state.apply(data)
		replies.clear()
		return state.snapshot(++localRid)
	}

	function publish(data: QBittorrentMaindata) {
		if (!snapshot || data.full_update || hasUpdates(data)) {
			snapshot = updateSnapshot(data, snapshot)
		}
		upstreamRid = data.rid
		failure = undefined
		lastSampleAt = Date.now()
		notify(onSnapshot, snapshot, lastSampleAt, data)
	}

	async function requestSample() {
		const url = new URL(endpoint)
		url.searchParams.set('rid', String(upstreamRid))
		const response = await request(url, {
			headers: { Authorization: `Bearer ${apiKey}` },
			redirect: 'error',
			signal: AbortSignal.any([stop.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
		})
		if (!response.ok) {
			response.body?.cancel().catch(() => undefined)
			if (response.status === 401 || response.status === 403) {
				throw new QbittorrentLiveError(response.status, `qBittorrent denied access (HTTP ${response.status}).`)
			}
			throw new QbittorrentLiveError(502, `qBittorrent sync failed (HTTP ${response.status}).`)
		}
		const data: unknown = await response.json().catch(() => undefined)
		if (!isMaindata(data) || (upstreamRid === 0 && !data.full_update)) {
			throw new QbittorrentLiveError(502, 'qBittorrent returned invalid sync data.')
		}
		return data
	}

	async function sample() {
		try {
			const data = await requestSample()
			if (!stop.signal.aborted) {
				publish(data)
			}
		} catch (error) {
			if (stop.signal.aborted) {
				return
			}
			const alreadyDisconnected = failure !== undefined
			failure = error instanceof QbittorrentLiveError ? error : new QbittorrentLiveError(502, 'Could not reach qBittorrent.')
			// A failed request may have advanced the upstream cursor. Reestablish a complete baseline.
			upstreamRid = 0
			if (!alreadyDisconnected) {
				notify(onDisconnected)
			}
		}
	}

	function poll() {
		if (!inFlight) {
			lastPollAt = performance.now()
			inFlight = sample().finally(() => {
				inFlight = undefined
				schedule()
			})
		}
		return inFlight
	}

	function schedule() {
		if (!running || stop.signal.aborted || inFlight) {
			return
		}
		const now = performance.now()
		const nextActiveAt = lastPollAt + intervalMs
		const nextPollAt = Math.max(now, nextActiveAt) < activeUntil ? nextActiveAt : lastPollAt + idleIntervalMs
		if (timerAt === nextPollAt) {
			return
		}
		clearTimeout(timer)
		if (nextPollAt <= now) {
			timerAt = undefined
			poll()
			return
		}
		timerAt = nextPollAt
		timer = setTimeout(
			() => {
				timerAt = undefined
				schedule()
			},
			Math.ceil(nextPollAt - now)
		).unref()
	}

	function reply(rid: number, current: QBittorrentMaindata): QBittorrentMaindata {
		if (rid === current.rid) {
			return { rid }
		}
		const base = history.findIndex(({ from }) => from === rid)
		if (base === -1) {
			return current
		}
		const cached = replies.get(rid)
		if (cached) {
			return cached
		}
		const merged = createState(true)
		for (const { data } of history.slice(base)) {
			// Field patches cannot represent replacing a deleted record for a slower client.
			if (merged.apply(data)) {
				return current
			}
		}
		const delta = merged.delta(current.rid)
		replies.set(rid, delta)
		return delta
	}

	return {
		start(): void {
			if (running || stop.signal.aborted) {
				return
			}
			running = true
			schedule()
		},
		activity(): void {
			activeUntil = performance.now() + activeWindowMs
			schedule()
		},
		close(): void {
			stop.abort()
			clearTimeout(timer)
		},
		async read(rid: number): Promise<QBittorrentMaindata> {
			if (!stop.signal.aborted && (!snapshot || failure)) {
				await (inFlight ?? (failure && running ? undefined : poll()))
			}
			if (stop.signal.aborted) {
				throw new QbittorrentLiveError(503, 'qBittorrent monitoring has stopped.')
			}
			if (failure) {
				throw failure
			}
			if (!snapshot) {
				throw new QbittorrentLiveError(502, 'qBittorrent sync data is unavailable.')
			}
			return reply(rid, snapshot)
		},
		status() {
			return { connected: Boolean(snapshot) && !failure && !stop.signal.aborted, lastSampleAt, error: failure?.message ?? null }
		},
	}
}
