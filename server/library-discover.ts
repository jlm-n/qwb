import type { DiscoverFeed, DiscoverItem, DiscoverQuery, DiscoverRegionsResponse, DiscoverResponse } from '../src/types/library-discover.ts'
import { DEFAULT_TMDB_WATCH_REGION, createMediaProviders } from './media-providers.ts'

const CACHE_DURATION_MS = 5 * 60 * 1000
const MAX_CACHED_PAGES = 64
const PAGE_NUMBER = /^[1-9]\d{0,2}$/
const REGION_CODE = /^[a-z]{2}$/i
const REGIONS_CACHE_DURATION_MS = 24 * 60 * 60 * 1000

type DiscoverPage = Omit<DiscoverResponse, 'items' | 'watchlistAvailable'> & { items: DiscoverItem[] }

function readDiscoverRegion(feed: DiscoverFeed, value: unknown) {
	if (value === undefined) {
		return
	}
	if (typeof value !== 'string' || !REGION_CODE.test(value)) {
		throw new Error('Choose a two-letter region code.')
	}
	return feed === 'streaming' || feed === 'rent' ? value.toUpperCase() : undefined
}

export function readDiscoverQuery({
	feed = 'trending',
	kind = 'movie',
	period = 'week',
	page = '1',
	region,
}: Record<string, unknown>): DiscoverQuery {
	if (feed !== 'trending' && feed !== 'streaming' && feed !== 'on-tv' && feed !== 'rent') {
		throw new Error('Choose Trending, Streaming, On TV, or For Rent.')
	}
	if (kind !== 'movie' && kind !== 'show') {
		throw new Error('Choose movies or TV shows.')
	}
	if (period !== 'day' && period !== 'week') {
		throw new Error('Choose 24 hours or 7 days.')
	}
	if (typeof page !== 'string' || !PAGE_NUMBER.test(page) || Number(page) > 500) {
		throw new Error('Choose a page from 1 to 500.')
	}
	const market = readDiscoverRegion(feed, region)
	return {
		feed,
		kind: feed === 'on-tv' ? 'show' : feed === 'rent' ? 'movie' : kind,
		period,
		page: Number(page),
		...(market && { region: market }),
	}
}

export function createLibraryDiscover(settings: NodeJS.ProcessEnv) {
	const tmdb = createMediaProviders(settings).tmdb
	const discover = tmdb?.discover
	const defaultRegion = settings.QWB_TMDB_RELEASE_REGION?.trim().toUpperCase() || DEFAULT_TMDB_WATCH_REGION
	const cache = new Map<string, { expiresAt: number; reply: Promise<DiscoverPage> }>()
	let regionCache: { expiresAt: number; reply: DiscoverRegionsResponse } | undefined
	async function browse(query: DiscoverQuery): Promise<DiscoverPage> {
		if (!discover) {
			return { ...query, status: 'unconfigured', region: null, totalPages: 0, items: [] }
		}
		const key = JSON.stringify(query)
		const now = Date.now()
		const cached = cache.get(key)
		if (cached && cached.expiresAt > now) {
			return cached.reply
		}
		cache.delete(key)
		if (cache.size >= MAX_CACHED_PAGES) {
			const oldest = cache.keys().next().value
			if (oldest !== undefined) {
				cache.delete(oldest)
			}
		}
		const reply = discover(query).then((result): DiscoverPage => ({ ...query, ...result, status: 'ready' }))
		const entry = { expiresAt: now + CACHE_DURATION_MS, reply }
		cache.set(key, entry)
		try {
			return await reply
		} catch (error) {
			if (cache.get(key) === entry) {
				cache.delete(key)
			}
			throw error
		}
	}

	async function regions(): Promise<DiscoverRegionsResponse> {
		if (regionCache && regionCache.expiresAt > Date.now()) {
			return regionCache.reply
		}
		const reply = { defaultRegion, regions: (await tmdb?.watchRegions?.()) ?? [] }
		regionCache = { expiresAt: Date.now() + REGIONS_CACHE_DURATION_MS, reply }
		return reply
	}

	return { browse, regions }
}
