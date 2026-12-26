import { once } from 'node:events'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { compileSearchPattern } from '../src/lib/search.ts'
import type { QBittorrentMaindata } from '../src/types/QBittorrentMaindata.ts'
import type { GlobalSearchGroup, GlobalSearchKind, GlobalSearchResponse, GlobalSearchResult } from '../src/types/global-search.ts'

const MAX_QUERY_LENGTH = 200
const RESULTS_PER_GROUP = 5
const MAX_PATTERN_SEARCHES = 2
const PATTERN_TIMEOUT_MS = 1_500
const KINDS: GlobalSearchKind[] = ['movie', 'show', 'episode', 'torrent']
const EPISODE_CODE = /(?<![\p{L}\p{N}])(?:s(\d{1,4})((?:[ ._-]*e\d{1,4})+)|(\d{1,4})x(\d{1,4}))(?:v\d{1,3})?(?![\p{L}\p{N}])/gu
const EPISODE_TERM = /^s\d{1,4}e\d{1,4}$/

export class GlobalSearchError extends Error {
	readonly status: number

	constructor(status: number, message: string) {
		super(message)
		this.name = 'GlobalSearchError'
		this.status = status
	}
}

interface SearchEntry {
	result: GlobalSearchResult
	fields: string[]
	normalizedTitle: string
	searchText: string
}

// The live proxy retains unchanged torrent objects when it merges incremental updates.
const cachedTorrentEntries = new WeakMap<object, { hash: string; entry: SearchEntry }>()

function normalizedEpisodeCode(_code: string, season: string, episodeSequence: string | undefined, xSeason: string, xEpisode: string) {
	if (episodeSequence === undefined) {
		return `s${Number(xSeason)}e${Number(xEpisode)}`
	}
	return [...episodeSequence.matchAll(/e(\d+)/g)].map(([, episode]) => `s${Number(season)}e${Number(episode)}`).join(' ')
}

function normalized(value: string) {
	return value
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase()
		.replace(EPISODE_CODE, normalizedEpisodeCode)
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
}

export function searchEntry(result: GlobalSearchResult, fields: string[]) {
	return {
		result,
		fields: [result.title, ...fields],
		normalizedTitle: normalized(result.title),
		searchText: ` ${normalized([result.title, ...fields].join(' • '))} `,
	}
}

function trackerHostname(value: unknown) {
	return typeof value === 'string' ? (URL.parse(value)?.hostname ?? '') : ''
}

function* torrentEntries(snapshot: QBittorrentMaindata) {
	for (const [hash, torrent] of Object.entries(snapshot.torrents ?? {})) {
		if (typeof torrent.name !== 'string' || !torrent.name) {
			continue
		}
		const cached = cachedTorrentEntries.get(torrent)
		if (cached?.hash === hash) {
			yield cached.entry
			continue
		}
		const state = typeof torrent.state === 'string' ? torrent.state : null
		const entry = searchEntry(
			{ kind: 'torrent', hash, title: torrent.name, state, size: typeof torrent.size === 'number' ? torrent.size : null },
			[hash, trackerHostname(torrent.tracker), state ?? '', torrent.category, torrent.tags].filter(
				(field): field is string => typeof field === 'string'
			)
		)
		cachedTorrentEntries.set(torrent, { hash, entry })
		yield entry
	}
}

function containsRepeatedWords(fields: string[], repeated: [string, number][]) {
	return fields.some((field) => {
		const words = normalized(field).split(' ')
		return repeated.every(([word, count]) => words.filter((term) => term === word).length >= count)
	})
}

function literalRank(query: string) {
	const needle = normalized(query)
	const counts = new Map<string, number>()
	for (const word of needle.split(' ')) {
		counts.set(word, (counts.get(word) ?? 0) + 1)
	}
	const repeated = [...counts].filter(([, count]) => count > 1)
	const words = [...counts].map(([word, count]) => (count > 1 || EPISODE_TERM.test(word) ? ` ${word} ` : word))
	return ({ searchText, normalizedTitle, fields }: SearchEntry) => {
		if (!(needle && words.every((word) => searchText.includes(word)))) {
			return 0
		}
		if (repeated.length > 0 && !containsRepeatedWords(fields, repeated)) {
			return 0
		}
		if (normalizedTitle === needle) {
			return 4
		}
		if (normalizedTitle.startsWith(needle)) {
			return 3
		}
		return normalizedTitle.includes(needle) ? 2 : 1
	}
}

function patternRank(query: string) {
	const pattern = compileSearchPattern(query)
	return ({ fields }: SearchEntry) => (pattern && fields.some(pattern.matches) ? 1 : 0)
}

function entriesByRank(entries: Iterable<SearchEntry>, rank: (entry: SearchEntry) => number): GlobalSearchGroup[] {
	const groups = new Map<GlobalSearchKind, { total: number; top: { score: number; result: GlobalSearchResult }[] }>()
	for (const entry of entries) {
		const score = rank(entry)
		if (score === 0) {
			continue
		}
		const { result } = entry
		let group = groups.get(result.kind)
		if (!group) {
			group = { total: 0, top: [] }
			groups.set(result.kind, group)
		}
		group.total += 1
		const index = group.top.findIndex(
			(previous) => score > previous.score || (score === previous.score && result.title.localeCompare(previous.result.title) < 0)
		)
		if (index !== -1) {
			group.top.splice(index, 0, { score, result })
			group.top.length = Math.min(RESULTS_PER_GROUP, group.top.length)
		} else if (group.top.length < RESULTS_PER_GROUP) {
			group.top.push({ score, result })
		}
	}
	return KINDS.flatMap((kind) => {
		const group = groups.get(kind)
		return group ? [{ kind, total: group.total, results: group.top.map(({ result }) => result) }] : []
	})
}

if (parentPort && workerData?.type === 'global-search-pattern') {
	parentPort.postMessage(entriesByRank(workerData.entries, patternRank(workerData.query)))
}

async function searchPattern(entries: Iterable<SearchEntry>, query: string, signal: AbortSignal) {
	const deadline = AbortSignal.timeout(PATTERN_TIMEOUT_MS)
	const worker = new Worker(new URL(import.meta.url), { workerData: { type: 'global-search-pattern', query, entries: [...entries] } })
	try {
		const [groups] = await once(worker, 'message', { signal: AbortSignal.any([signal, deadline]) })
		return groups as GlobalSearchGroup[]
	} catch (error) {
		if (deadline.aborted) {
			throw new GlobalSearchError(422, 'This regular expression took too long to evaluate.')
		}
		throw error
	} finally {
		await worker.terminate()
	}
}

interface SearchSources {
	library?: () => Promise<readonly SearchEntry[]>
	torrents: () => Promise<QBittorrentMaindata>
}

function* sourceEntries(library: readonly SearchEntry[] | undefined, torrents: QBittorrentMaindata | undefined) {
	yield* library ?? []
	if (torrents) {
		yield* torrentEntries(torrents)
	}
}

async function readSources(sources: SearchSources) {
	const [library, torrents] = await Promise.allSettled([sources.library?.(), sources.torrents()])
	const libraryEntries = library.status === 'fulfilled' ? library.value : undefined
	const torrentSnapshot = torrents.status === 'fulfilled' ? torrents.value : undefined
	const unavailable: GlobalSearchResponse['unavailable'] = []
	if (!libraryEntries) {
		unavailable.push('library')
	}
	if (!torrentSnapshot) {
		unavailable.push('torrents')
	}
	return { entries: sourceEntries(libraryEntries, torrentSnapshot), unavailable }
}

export function createGlobalSearch(sources: SearchSources) {
	let activePatterns = 0
	return async (value: unknown, signal: AbortSignal): Promise<GlobalSearchResponse> => {
		if (typeof value !== 'string' || value.length > MAX_QUERY_LENGTH) {
			throw new GlobalSearchError(400, `Enter a search of up to ${MAX_QUERY_LENGTH} characters.`)
		}
		const query = value.trim()
		const pattern = compileSearchPattern(query)
		if (pattern?.error) {
			throw new GlobalSearchError(400, pattern.error)
		}
		if (!query || query === '/') {
			return { groups: [], unavailable: [] }
		}
		if (pattern && activePatterns >= MAX_PATTERN_SEARCHES) {
			throw new GlobalSearchError(429, 'Search is busy. Try again.')
		}
		signal.throwIfAborted()
		activePatterns += Number(Boolean(pattern))
		try {
			const { entries, unavailable } = await readSources(sources)
			signal.throwIfAborted()
			const groups = pattern ? await searchPattern(entries, query, signal) : entriesByRank(entries, literalRank(query))
			return { groups, unavailable }
		} finally {
			activePatterns -= Number(Boolean(pattern))
		}
	}
}
