import { groupCrossSeedReleases } from '../src/lib/crossSeedGroups.ts'
import type { CrossSeedSource } from '../src/types/library-acquisition.ts'
import { MediaCatalogError } from './media-catalog.ts'

export const TORRENT_ID = /^(?:[\da-f]{40}|[\da-f]{64})$/i
const TRAILING_DOT = /\.$/
const TRAILING_SLASHES = /\/+$/
const REQUEST_TIMEOUT_MS = 15_000
const TRACKER_REQUEST_CONCURRENCY = 4
const LIST_TTL_MS = 30_000
const TRACKER_ERROR = 'Could not read completed torrents and trackers from qBittorrent.'

interface CompletedTorrent {
	source: CrossSeedSource
	inlineTrackers: boolean
}

function trackerHost(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return
	}
	try {
		const url = new URL(value)
		if (['http:', 'https:', 'udp:', 'ws:', 'wss:'].includes(url.protocol)) {
			return url.hostname.toLowerCase().replace(TRAILING_DOT, '') || undefined
		}
	} catch {
		return
	}
}

function trackerUrls(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return
	}
	const urls = value.map((entry: unknown) => (entry && typeof entry === 'object' && 'url' in entry ? entry.url : undefined))
	if (urls.every((url): url is string => typeof url === 'string')) {
		return urls
	}
}

function trackerHosts(urls: unknown[]): string[] {
	const hosts = urls.map(trackerHost).filter((host): host is string => host !== undefined)
	return [...new Set(hosts)].sort()
}

function completedTorrent(value: unknown): CompletedTorrent | undefined {
	if (!value || typeof value !== 'object') {
		return
	}
	const { hash, name, size, total_size, progress, tracker, trackers } = value as Record<string, unknown>
	if (typeof hash !== 'string' || !TORRENT_ID.test(hash) || typeof name !== 'string' || !name.trim() || progress !== 1) {
		return
	}
	const urls = trackerUrls(trackers)
	const payloadSize = readSize(total_size) ?? readSize(size)
	return {
		inlineTrackers: urls !== undefined,
		source: { hash: hash.toLowerCase(), name, size: payloadSize, trackerHosts: trackerHosts([tracker, ...(urls ?? [])]) },
	}
}

function readSize(value: unknown): number | null {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function groupSource(selected: CrossSeedSource, group: CompletedTorrent[]): CrossSeedSource {
	const relatedHashes = group
		.map(({ source }) => source.hash)
		.filter((hash) => hash !== selected.hash)
		.sort()
	return {
		...selected,
		size: selected.size ?? group.find(({ source }) => source.size !== null)?.source.size ?? null,
		trackerHosts: [...new Set(group.flatMap(({ source }) => source.trackerHosts))].sort(),
		...(relatedHashes.length > 0
			? {
					relatedHashes,
					copies: group
						.map(({ source: { hash, trackerHosts } }) => ({ hash, trackerHosts }))
						.sort((a, b) => a.hash.localeCompare(b.hash)),
				}
			: {}),
	}
}

export function createCrossSeedSources(target: URL, apiKey: string) {
	const base = new URL(target)
	base.pathname = `${base.pathname.replace(TRAILING_SLASHES, '')}/api/v2/torrents/`
	base.search = ''
	base.hash = ''

	async function readRows(
		endpoint: string,
		params: Record<string, string>,
		signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	): Promise<unknown[]> {
		const url = new URL(endpoint, base)
		url.search = new URLSearchParams(params).toString()
		try {
			const response = await fetch(url, {
				headers: { Authorization: `Bearer ${apiKey}` },
				redirect: 'error',
				signal,
			})
			if (response.ok) {
				const rows: unknown = await response.json()
				if (Array.isArray(rows)) {
					return rows
				}
			} else {
				await response.body?.cancel()
			}
		} catch {
			// Turn connection and response failures into the same client error.
		}
		throw new MediaCatalogError(502, TRACKER_ERROR)
	}

	async function completed() {
		const rows = await readRows('info', { filter: 'completed', includeTrackers: 'true' })
		const torrents = rows.map(completedTorrent).filter((torrent): torrent is CompletedTorrent => torrent !== undefined)
		return [...new Map(torrents.map((torrent) => [torrent.source.hash, torrent])).values()]
	}

	async function populateTrackers(torrents: CompletedTorrent[], strict: boolean): Promise<void> {
		const pending = torrents.filter(({ inlineTrackers }) => !inlineTrackers)
		const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		let next = 0

		async function readTrackers() {
			while (next < pending.length && !signal.aborted) {
				const { source } = pending[next++]
				const urls = await readRows('trackers', { hash: source.hash }, signal)
					.then(trackerUrls)
					.catch((error: unknown) => {
						if (strict) {
							throw error
						}
					})
				if (urls) {
					source.trackerHosts = [...new Set([...source.trackerHosts, ...trackerHosts(urls)])].sort()
				} else if (strict) {
					throw new MediaCatalogError(502, TRACKER_ERROR)
				}
			}
		}

		await Promise.all(Array.from({ length: Math.min(pending.length, TRACKER_REQUEST_CONCURRENCY) }, readTrackers))
		if (strict && next < pending.length) {
			throw new MediaCatalogError(502, TRACKER_ERROR)
		}
	}

	let cached: { sources: CrossSeedSource[]; expiresAt: number } | undefined
	let loading: Promise<CrossSeedSource[]> | undefined
	const currentSources = new Map<string, Promise<CrossSeedSource>>()

	async function loadList() {
		const torrents = await completed()
		await populateTrackers(torrents, false)
		const sources = groupCrossSeedReleases(torrents, ({ source }) => source).map(({ items: group }) => {
			const selected = group.reduce((first, next) => (next.source.hash < first.source.hash ? next : first), group[0])
			return groupSource(selected.source, group)
		})
		cached = { sources, expiresAt: Date.now() + LIST_TTL_MS }
		return sources
	}

	async function getSelected(hash: string) {
		const groups = groupCrossSeedReleases(await completed(), ({ source }) => source)
		const group = groups.find(({ items }) => items.some(({ source }) => source.hash === hash))?.items
		const source = group?.find((entry) => entry.source.hash === hash)?.source
		if (!(group && source)) {
			throw new MediaCatalogError(404, 'This torrent is no longer available as a completed cross-seed source.')
		}
		await populateTrackers(group, true)
		return groupSource(source, group)
	}

	return {
		async list() {
			if (cached && cached.expiresAt > Date.now()) {
				return cached.sources
			}
			loading ??= loadList().finally(() => {
				loading = undefined
			})
			return loading
		},
		get(hash: string) {
			const normalized = hash.toLowerCase()
			let pending = currentSources.get(normalized)
			if (!pending) {
				pending = getSelected(normalized).finally(() => currentSources.delete(normalized))
				currentSources.set(normalized, pending)
			}
			return pending
		},
	}
}
