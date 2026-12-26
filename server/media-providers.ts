import type { DiscoverItem, DiscoverQuery, DiscoverRegion } from '../src/types/library-discover.ts'
import type { MediaCandidate, ProviderEpisode, TvShowHeader } from '../src/types/library-media.ts'

export interface MediaProvider {
	search(query: string, year?: number): Promise<MediaCandidate[]>
	title(id: number, language?: string): Promise<MediaCandidate>
	episodes?(id: number, language?: string, season?: number): Promise<ProviderEpisode[]>
	languages?(): Promise<ProviderLanguage[]>
	showHeader?(id: number): Promise<TvShowHeader>
	seriesTmdbId?(id: number): Promise<number | undefined>
	seriesTvdbId?(id: number): Promise<number | undefined>
	movieRelease?(id: number): Promise<MovieRelease>
	discover?(query: DiscoverQuery): Promise<{ region: string | null; page: number; totalPages: number; items: DiscoverItem[] }>
	watchRegions?(): Promise<DiscoverRegion[]>
}

interface ProviderLanguage {
	id: string
	name: string
}

export interface MovieRelease {
	metadata: MediaCandidate
	releaseDate: string | null
	releaseType?: string
	releaseRegion?: string
}

const TMDB_BASE = new URL('https://api.themoviedb.org/3/')
const TMDB_WEB_BASE = 'https://www.themoviedb.org/'
const TMDB_MAX_DISCOVER_PAGE = 500
export const DEFAULT_TMDB_WATCH_REGION = 'US'
const TMDB_SERIES_ID_TTL_MS = 24 * 60 * 60 * 1000
const TMDB_MISSING_SERIES_ID_TTL_MS = 10 * 60 * 1000
const TMDB_SERIES_ID_CACHE_LIMIT = 1_000
const TVDB_BASE = new URL('https://api4.thetvdb.com/v4/')
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w154'
const TVDB_ARTWORK_ORIGIN = 'https://artworks.thetvdb.com'
const TMDB_POSTER_PATH = /^\/[\w-]+\.(?:jpe?g|png|webp)$/i
const TVDB_ARTWORK_PATH = /^\/banners\/(?:[\w.-]+\/)*[\w.-]+\.(?:jpe?g|png|webp)$/i
const REQUEST_TIMEOUT_MS = 15_000
const TVDB_OPERATION_TIMEOUT_MS = 30_000
const RATE_LIMIT_FALLBACK_MS = 60_000
const TVDB_EPISODE_PAGE_SIZE = 500
const TVDB_MAX_EPISODE_PAGES = 200
const TVDB_EPISODE_TRANSLATION_CONCURRENCY = 6
const TVDB_LANGUAGES_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TVDB_LANGUAGE_ID = /^[a-z]{2,8}(?:-[a-z0-9]{2,8})*$/i
const UNSIGNED_INTEGER = /^\d+$/
const IMDB_ID = /^(?:tt)?(\d{1,15})$/i
const TVDB_TMDB_SOURCE = /^themoviedb\.com$/i
const TVDB_IMDB_SOURCE = /^(?:www\.)?imdb(?:\.com)?$/i
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/
const REGION = /^[A-Z]{2}$/

export class MediaProviderError extends Error {
	readonly status: number
	readonly retryAfterMs?: number

	constructor(provider: string, status: number, retryAfterMs?: number) {
		super(`${provider} request failed (HTTP ${status})`)
		this.status = status
		this.retryAfterMs = retryAfterMs
	}
}

function retryDelay(retryAfter: string | null, now: number): number {
	const seconds = numericValue(retryAfter)
	if (seconds !== undefined) {
		return seconds * 1000
	}
	const date = retryAfter ? Date.parse(retryAfter) : Number.NaN
	return Number.isFinite(date) ? Math.max(date - now, 0) : RATE_LIMIT_FALLBACK_MS
}

function createRequest(base: URL, provider: string) {
	let blockedUntil = 0
	return async (path: string, init?: RequestInit): Promise<unknown> => {
		const now = Date.now()
		if (blockedUntil > now) {
			throw new MediaProviderError(provider, 429, blockedUntil - now)
		}
		const headers = new Headers(init?.headers)
		headers.set('Accept', 'application/json')
		const requestTimeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		const signal = init?.signal ? AbortSignal.any([requestTimeout, init.signal]) : requestTimeout
		signal.throwIfAborted()
		const response = await fetch(new URL(path, base), {
			...init,
			headers,
			signal,
			redirect: 'error',
		})
		if (!response.ok) {
			const receivedAt = Date.now()
			const retryAfterMs = response.status === 429 ? retryDelay(response.headers.get('Retry-After'), receivedAt) : undefined
			if (retryAfterMs !== undefined) {
				blockedUntil = Math.max(blockedUntil, receivedAt + retryAfterMs)
			}
			await response.body?.cancel()
			throw new MediaProviderError(provider, response.status, retryAfterMs)
		}
		return response.json()
	}
}

function shareActiveRequests<Args extends (number | string | undefined)[], Result>(perform: (...args: Args) => Promise<Result>) {
	const active = new Map<string, Promise<Result>>()
	return (...args: Args) => {
		const key = JSON.stringify(args.filter((arg) => arg !== undefined))
		let request = active.get(key)
		if (!request) {
			request = perform(...args).finally(() => active.delete(key))
			active.set(key, request)
		}
		return request
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		return value as Record<string, unknown>
	}
}

function text(value: unknown): string | null {
	return typeof value === 'string' ? value.trim() || null : null
}

function nonnegativeInteger(value: unknown): number | undefined {
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
		return value
	}
}

function numericValue(value: unknown): number | undefined {
	const numeric = typeof value === 'string' && UNSIGNED_INTEGER.test(value) ? Number(value) : value
	return nonnegativeInteger(numeric)
}

function imdbIdentifier(value: unknown): string | undefined {
	const digits = IMDB_ID.exec(typeof value === 'number' ? String(value) : (text(value) ?? ''))?.[1]
	const id = Number(digits)
	return id > 0 ? `tt${String(id).padStart(7, '0')}` : undefined
}

function readYear(value: unknown): number | null {
	const year = numericValue(value)
	return year !== undefined && year >= 1000 && year < 10000 ? year : null
}

function readDate(value: unknown): string | null {
	if (typeof value !== 'string' || !CALENDAR_DATE.test(value)) {
		return null
	}
	const time = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null
}

function uniqueAliases(values: unknown[], title: string): string[] {
	return [...new Set(values.map(text).filter((value): value is string => value !== null && value !== title))]
}

function aliases(value: unknown): unknown[] {
	if (!Array.isArray(value)) {
		return []
	}
	return value.map((alias: unknown) => asRecord(alias)?.name ?? alias)
}

function queryPath(path: string, params: Record<string, string>, year?: number): string {
	const query = new URLSearchParams(params)
	if (year !== undefined) {
		query.set('year', String(year))
	}
	return `${path}?${query}`
}

function itemPath(path: string, id: number): string {
	if (!(Number.isSafeInteger(id) && id > 0)) {
		throw new Error('Invalid metadata provider ID')
	}
	return `${path}/${id}`
}

function tmdbPosterUrl(value: unknown): string | null {
	const path = text(value)
	return path && TMDB_POSTER_PATH.test(path) ? `${TMDB_POSTER_BASE}${path}` : null
}

function tvdbArtworkUrl(value: unknown): string | null {
	const path = text(value)
	if (!path || path.includes('?') || path.includes('#')) {
		return null
	}
	const url = path.startsWith('/banners/') ? URL.parse(path, TVDB_ARTWORK_ORIGIN) : URL.parse(path)
	return url?.origin === TVDB_ARTWORK_ORIGIN && !url.username && !url.password && TVDB_ARTWORK_PATH.test(url.pathname) ? url.href : null
}

function tmdbCandidate(value: unknown): MediaCandidate | undefined {
	const entry = asRecord(value)
	const id = nonnegativeInteger(entry?.id)
	const title = text(entry?.title) ?? text(entry?.original_title)
	if (!(entry && id && title)) {
		return
	}
	const imdbId = imdbIdentifier(entry.imdb_id)
	return {
		id,
		title,
		year: readYear(readDate(entry.release_date)?.slice(0, 4)),
		slug: null,
		aliases: uniqueAliases([entry.original_title], title),
		posterUrl: tmdbPosterUrl(entry.poster_path),
		...(imdbId && { imdbId }),
	}
}

function tmdbDiscoverPath({ feed, kind, period, page, region }: DiscoverQuery, watchRegion: string) {
	if (!Number.isSafeInteger(page) || page < 1 || page > TMDB_MAX_DISCOVER_PAGE) {
		throw new Error('Invalid TMDB discovery page')
	}
	const params = { page: String(page) }
	const media = kind === 'movie' ? 'movie' : 'tv'
	switch (feed) {
		case 'trending':
			return { path: queryPath(`trending/${media}/${period}`, params), region: null }
		case 'on-tv': {
			if (kind !== 'show') {
				throw new Error('TMDB On TV requires TV shows')
			}
			return { path: queryPath('tv/on_the_air', params), region: null }
		}
		case 'rent': {
			if (kind !== 'movie') {
				throw new Error('TMDB rentals require movies')
			}
			return tmdbWatchPath(media, params.page, region || watchRegion, 'rent')
		}
		case 'streaming':
			return tmdbWatchPath(media, params.page, region || watchRegion, 'flatrate')
		default:
			throw new Error('Invalid TMDB discovery feed')
	}
}

function tmdbRegionCode(value: unknown): string | undefined {
	const code = text(value)?.toUpperCase()
	return code && REGION.test(code) ? code : undefined
}

function tmdbWatchPath(media: 'movie' | 'tv', page: string, requestedRegion: string, monetization: 'rent' | 'flatrate') {
	const region = tmdbRegionCode(requestedRegion)
	if (!region) {
		throw new Error('Invalid TMDB watch region')
	}
	return {
		path: queryPath(`discover/${media}`, {
			page,
			include_adult: 'false',
			sort_by: 'popularity.desc',
			watch_region: region,
			with_watch_monetization_types: monetization,
		}),
		region,
	}
}

function tmdbWatchRegions(value: unknown): DiscoverRegion[] {
	const results = asRecord(value)?.results
	if (!Array.isArray(results)) {
		throw new Error('TMDB returned an invalid watch region list')
	}
	const regions = new Map<string, DiscoverRegion>()
	for (const result of results) {
		const entry = asRecord(result)
		const code = tmdbRegionCode(entry?.iso_3166_1)
		const name = text(entry?.english_name) ?? text(entry?.native_name)
		if (code && name && !regions.has(code)) {
			regions.set(code, { code, name })
		}
	}
	return [...regions.values()].sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code))
}

function tmdbDiscoverItem(value: unknown, kind: DiscoverQuery['kind']): DiscoverItem | undefined {
	const entry = asRecord(value)
	const id = nonnegativeInteger(entry?.id)
	const movie = kind === 'movie'
	const title = movie ? (text(entry?.title) ?? text(entry?.original_title)) : (text(entry?.name) ?? text(entry?.original_name))
	if (!(entry && id && title) || entry.adult === true) {
		return
	}
	const date = readDate(movie ? entry.release_date : entry.first_air_date)
	return {
		id,
		kind,
		title,
		year: readYear(date?.slice(0, 4)),
		posterUrl: tmdbPosterUrl(entry.poster_path),
		tmdbUrl: new URL(itemPath(movie ? 'movie' : 'tv', id), TMDB_WEB_BASE).href,
	}
}

function tmdbDiscoverResults(value: unknown, { kind, page }: DiscoverQuery) {
	const result = asRecord(value)
	const totalPages = nonnegativeInteger(result?.total_pages)
	if (result?.page !== page || totalPages === undefined || !Array.isArray(result.results)) {
		throw new Error('TMDB returned an invalid discovery page')
	}
	const items = result.results.map((item) => tmdbDiscoverItem(item, kind)).filter((item): item is DiscoverItem => item !== undefined)
	return { page, totalPages: Math.min(totalPages, TMDB_MAX_DISCOVER_PAGE), items }
}

const MOVIE_RELEASE_TYPES = [
	[4, 'Digital'],
	[5, 'Physical'],
	[3, 'Theatrical'],
	[2, 'Limited theatrical'],
	[6, 'TV'],
	[1, 'Premiere'],
] as const

function regionalRelease(details: Record<string, unknown>, region: string) {
	const results = asRecord(details.release_dates)?.results
	const regional = Array.isArray(results) ? results.map(asRecord).find((entry) => entry?.iso_3166_1 === region) : undefined
	const dates = Array.isArray(regional?.release_dates) ? regional.release_dates.map(asRecord) : []
	for (const [type, label] of MOVIE_RELEASE_TYPES) {
		const matching = dates
			.filter((entry) => entry?.type === type)
			.map((entry) => readDate(text(entry?.release_date)?.slice(0, 10)))
			.filter((date): date is string => date !== null)
			.sort()
		if (matching.length > 0) {
			return { releaseDate: matching[0], releaseType: label, releaseRegion: region }
		}
	}
}

function createTmdbProvider(accessToken: string, region?: string): MediaProvider {
	const request = createRequest(TMDB_BASE, 'TMDB')
	const get = (path: string) => request(path, { headers: { Authorization: `Bearer ${accessToken}` } })
	const seriesIds = new Map<number, { tvdbId: number | undefined; expiresAt: number }>()
	return {
		search: shareActiveRequests(async (query: string, year?: number) => {
			const { results } = asRecord(await get(queryPath('search/movie', { query: query.normalize('NFC') }, year))) ?? {}
			if (!Array.isArray(results)) {
				throw new Error('TMDB returned an invalid movie search result')
			}
			return results.map(tmdbCandidate).filter((candidate): candidate is MediaCandidate => candidate !== undefined)
		}),
		title: shareActiveRequests(async (id: number) => {
			const candidate = tmdbCandidate(await get(itemPath('movie', id)))
			if (candidate?.id !== id) {
				throw new Error('TMDB returned an invalid movie record')
			}
			return candidate
		}),
		seriesTvdbId: shareActiveRequests(async (id: number) => {
			const cached = seriesIds.get(id)
			if (cached && Date.now() < cached.expiresAt) {
				return cached.tvdbId
			}
			seriesIds.delete(id)
			const response = await get(`${itemPath('tv', id)}/external_ids`).catch(ignoreNotFound)
			const externalIds = asRecord(response)
			if (response !== undefined && externalIds?.id !== id) {
				throw new Error('TMDB returned invalid TV external IDs')
			}
			const tvdbId = nonnegativeInteger(externalIds?.tvdb_id) || undefined
			const ttl = tvdbId === undefined ? TMDB_MISSING_SERIES_ID_TTL_MS : TMDB_SERIES_ID_TTL_MS
			if (seriesIds.size >= TMDB_SERIES_ID_CACHE_LIMIT) {
				const oldest = seriesIds.keys().next().value
				if (oldest !== undefined) {
					seriesIds.delete(oldest)
				}
			}
			seriesIds.set(id, { tvdbId, expiresAt: Date.now() + ttl })
			return tvdbId
		}),
		movieRelease: shareActiveRequests(async (id: number) => {
			const path = itemPath('movie', id)
			const details = asRecord(await get(region ? `${path}?append_to_response=release_dates` : path))
			const metadata = tmdbCandidate(details)
			if (!(details && metadata?.id === id)) {
				throw new Error('TMDB returned an invalid movie record')
			}
			const release = region ? regionalRelease(details, region) : undefined
			return { metadata, ...(release ?? { releaseDate: readDate(details.release_date) }) }
		}),
		async discover(query) {
			const browse = tmdbDiscoverPath(query, region || DEFAULT_TMDB_WATCH_REGION)
			return { region: browse.region, ...tmdbDiscoverResults(await get(browse.path), query) }
		},
		watchRegions: shareActiveRequests(async () => tmdbWatchRegions(await get('watch/providers/regions'))),
	}
}

function tvdbRemoteId<Identifier extends number | string>(
	entry: Record<string, unknown>,
	source: RegExp,
	readId: (value: unknown) => Identifier | undefined
): Identifier | undefined {
	const ids = new Set(
		[entry.remoteIds, entry.remote_ids].flatMap((entries) =>
			Array.isArray(entries)
				? entries.flatMap((value: unknown) => {
						const remote = asRecord(value)
						const id = readId(remote?.id)
						return id && source.test(text(remote?.sourceName) ?? '') ? [id] : []
					})
				: []
		)
	)
	return ids.size === 1 ? ids.values().next().value : undefined
}

function tvdbCandidate(value: unknown): MediaCandidate | undefined {
	const entry = asRecord(value)
	const id = numericValue(entry?.tvdb_id ?? entry?.id)
	const title = text(entry?.name) ?? text(entry?.title)
	if (!(entry && id && title)) {
		return
	}
	const tmdbId = tvdbRemoteId(entry, TVDB_TMDB_SOURCE, numericValue)
	const imdbId = tvdbRemoteId(entry, TVDB_IMDB_SOURCE, imdbIdentifier)
	return {
		id,
		title,
		year: readYear(entry.year) ?? readYear(readDate(entry.firstAired ?? entry.first_air_time)?.slice(0, 4)),
		slug: text(entry.slug),
		aliases: uniqueAliases([...aliases(entry.aliases), entry.title, ...Object.values(asRecord(entry.translations) ?? {})], title),
		posterUrl: tvdbArtworkUrl(entry.thumbnail) ?? tvdbArtworkUrl(entry.image) ?? tvdbArtworkUrl(entry.image_url),
		...(tmdbId && { tmdbId }),
		...(imdbId && { imdbId }),
	}
}

function tvdbLanguageId(value: unknown): string | undefined {
	const id = text(value)?.toLowerCase()
	return id && TVDB_LANGUAGE_ID.test(id) ? id : undefined
}

function tvdbLanguagePath(language: string) {
	const id = tvdbLanguageId(language)
	if (!id) {
		throw new Error('Invalid TVDB language ID')
	}
	return encodeURIComponent(id)
}

function tvdbLanguages(value: unknown): ProviderLanguage[] {
	if (!Array.isArray(value)) {
		throw new Error('TVDB returned an invalid language list')
	}
	const languages = new Map<string, string>()
	for (const row of value) {
		const record = asRecord(row)
		const id = tvdbLanguageId(record?.id)
		const name = text(record?.name) ?? text(record?.nativeName)
		if (id && name && !languages.has(id)) {
			languages.set(id, name)
		}
	}
	if (languages.size === 0) {
		throw new Error('TVDB returned no valid languages')
	}
	return [...languages].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

function ignoreNotFound(error: unknown): undefined {
	if (!(error instanceof MediaProviderError && error.status === 404)) {
		throw error
	}
}

function tvdbSeriesStatus(value: unknown): TvShowHeader['status'] {
	const status = text(asRecord(value)?.name)?.toLowerCase()
	return status === 'continuing' || status === 'ended' || status === 'upcoming' ? status : 'unknown'
}

function tvdbShowHeader(value: unknown, id: number): TvShowHeader {
	const entry = asRecord(value)
	if (!entry || numericValue(entry.id) !== id) {
		throw new Error('TVDB returned an invalid series record')
	}
	const status = tvdbSeriesStatus(entry.status)
	const startYear = readYear(readDate(entry.firstAired)?.slice(0, 4)) ?? readYear(entry.year)
	const lastAiredYear = status === 'ended' ? readYear(readDate(entry.lastAired)?.slice(0, 4)) : null
	return {
		posterUrl: tvdbArtworkUrl(entry.image),
		startYear,
		endYear: startYear !== null && lastAiredYear !== null && lastAiredYear < startYear ? null : lastAiredYear,
		status,
	}
}

function episodeName(value: unknown) {
	const entry = asRecord(value)
	const id = nonnegativeInteger(entry?.id)
	if (!id) {
		throw new Error('TVDB returned an invalid episode record')
	}
	return { id, title: text(entry?.name) }
}

function episodeRecord(value: unknown) {
	const entry = asRecord(value)
	const name = episodeName(entry)
	const season = nonnegativeInteger(entry?.seasonNumber)
	const number = nonnegativeInteger(entry?.number)
	if (season === undefined || number === undefined) {
		throw new Error('TVDB returned an invalid episode record')
	}
	const absoluteNumber = nonnegativeInteger(entry?.absoluteNumber)
	return {
		...name,
		season,
		number,
		...(absoluteNumber ? { absoluteNumber } : {}),
		airDate: readDate(entry?.aired),
		language: tvdbLanguageId(entry?.language),
	}
}

function episodePage(envelope: Record<string, unknown> | undefined) {
	const data = asRecord(envelope?.data)
	const series = asRecord(data?.series)
	const rows = data?.episodes ?? series?.episodes
	if (!Array.isArray(rows)) {
		throw new Error('TVDB returned an invalid episode page')
	}
	return { rows, links: asRecord(envelope?.links), originalLanguage: tvdbLanguageId(series?.originalLanguage) }
}

function nextEpisodePage(links: Record<string, unknown> | undefined, page: number, size: number, records: number): number | undefined {
	const total = nonnegativeInteger(links?.total_items)
	const next = links?.next
	if (next) {
		const url = typeof next === 'string' ? URL.parse(next, TVDB_BASE) : null
		const nextPage = numericValue(url?.searchParams.get('page')) ?? numericValue(next)
		if (nextPage !== page + 1 || size === 0) {
			throw new Error('TVDB returned invalid episode pagination')
		}
		return nextPage
	}
	if (total !== undefined && records < total) {
		if (next === undefined && size > 0) {
			return page + 1
		}
		throw new Error('TVDB returned an incomplete episode catalog')
	}
	if (links?.next === undefined && total === undefined && size === TVDB_EPISODE_PAGE_SIZE) {
		return page + 1
	}
}

function waitForToken(session: Promise<string>, signal: AbortSignal) {
	signal.throwIfAborted()
	return new Promise<string>((resolve, reject) => {
		const onAbort = () => reject(signal.reason)
		signal.addEventListener('abort', onAbort, { once: true })
		session.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
	})
}

function createTvdbProvider(apiKey: string, pin?: string): MediaProvider {
	const request = createRequest(TVDB_BASE, 'TVDB')
	let session: Promise<string> | undefined

	async function login() {
		const credentials = pin ? { apikey: apiKey, pin } : { apikey: apiKey }
		const envelope = asRecord(
			await request('login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(credentials),
			})
		)
		const token = text(asRecord(envelope?.data)?.token)
		if (!token) {
			throw new Error('TVDB did not return an API token')
		}
		return token
	}

	function sessionToken() {
		session ??= login().catch((error: unknown) => {
			session = undefined
			throw error
		})
		return session
	}

	async function get(path: string, signal = AbortSignal.timeout(TVDB_OPERATION_TIMEOUT_MS)) {
		signal.throwIfAborted()
		const active = sessionToken()
		const token = await waitForToken(active, signal)
		try {
			return asRecord(await request(path, { headers: { Authorization: `Bearer ${token}` }, signal }))
		} catch (error) {
			if (!(error instanceof MediaProviderError && error.status === 401)) {
				throw error
			}
			if (session === active) {
				session = undefined
			}
			signal.throwIfAborted()
			const freshToken = await waitForToken(sessionToken(), signal)
			return asRecord(await request(path, { headers: { Authorization: `Bearer ${freshToken}` }, signal }))
		}
	}

	const readSeries = shareActiveRequests(async (id: number) => {
		const record = asRecord((await get(itemPath('series', id)))?.data)
		if (!record || numericValue(record.tvdb_id ?? record.id) !== id) {
			throw new Error('TVDB returned an invalid series record')
		}
		return record
	})
	const readTranslation = shareActiveRequests(async (id: number, language: string) => {
		const envelope = await get(`${itemPath('series', id)}/translations/${language}`).catch(ignoreNotFound)
		return asRecord(envelope?.data)
	})

	let languageCache: { entries: ProviderLanguage[]; expiresAt: number } | undefined
	const readLanguages = shareActiveRequests(async () => {
		const entries = tvdbLanguages((await get('languages'))?.data)
		languageCache = { entries, expiresAt: Date.now() + TVDB_LANGUAGES_TTL_MS }
		return entries
	})

	async function readEpisodes<Row extends { id: number }>(path: string, readRecord: (value: unknown) => Row, season?: number) {
		const signal = AbortSignal.timeout(TVDB_OPERATION_TIMEOUT_MS)
		const byId = new Map<number, Row>()
		let originalLanguage: string | undefined
		let page: number | undefined = 0
		while (page !== undefined) {
			if (page >= TVDB_MAX_EPISODE_PAGES) {
				throw new Error('TVDB returned too many episode pages')
			}
			const query = { page: String(page), ...(season !== undefined && { season: String(season) }) }
			const result = episodePage(await get(queryPath(path, query), signal))
			const { rows, links } = result
			originalLanguage ??= result.originalLanguage
			for (const row of rows) {
				const episode = readRecord(row)
				if (byId.has(episode.id)) {
					throw new Error('TVDB returned overlapping episode pages')
				}
				byId.set(episode.id, episode)
			}
			page = nextEpisodePage(links, page, rows.length, byId.size)
		}
		return { byId, originalLanguage }
	}

	const officialEpisodes = shareActiveRequests((id: number, season?: number) =>
		readEpisodes(
			`${itemPath('series', id)}/episodes/official`,
			(value) => {
				const episode = episodeRecord(value)
				if (season !== undefined && episode.season !== season) {
					throw new Error('TVDB returned an episode outside the requested season')
				}
				return episode
			},
			season
		)
	)

	const translatedEpisodeNames = shareActiveRequests((id: number, language: string) =>
		readEpisodes(`${itemPath('series', id)}/episodes/official/${language}`, episodeName).catch(ignoreNotFound)
	)

	async function seasonEpisodeTranslations(ids: number[], language: string) {
		// TVDB documents the season filter only on the unlocalized list, so translate the selected season's IDs.
		const signal = AbortSignal.timeout(TVDB_OPERATION_TIMEOUT_MS)
		const names = new Map<number, ReturnType<typeof episodeName>>()
		for (let offset = 0; offset < ids.length; offset += TVDB_EPISODE_TRANSLATION_CONCURRENCY) {
			const batch = ids.slice(offset, offset + TVDB_EPISODE_TRANSLATION_CONCURRENCY)
			const translations = await Promise.all(
				batch.map(async (id) => {
					const response = await get(`${itemPath('episodes', id)}/translations/${language}`, signal).catch(ignoreNotFound)
					return { id, title: text(asRecord(response?.data)?.name) }
				})
			)
			for (const translation of translations) {
				names.set(translation.id, translation)
			}
		}
		return names
	}

	return {
		search: shareActiveRequests(async (query: string, year?: number) => {
			const envelope = await get(queryPath('search', { type: 'series', query }, year))
			if (!Array.isArray(envelope?.data)) {
				throw new Error('TVDB returned an invalid series search result')
			}
			return envelope.data.map(tvdbCandidate).filter((candidate): candidate is MediaCandidate => candidate !== undefined)
		}),
		async title(id: number, language?: string) {
			const requested = language === undefined ? undefined : tvdbLanguagePath(language)
			const record = await readSeries(id)
			const original = tvdbLanguageId(record.originalLanguage)
			const target = requested ?? original
			const baseLanguage = tvdbLanguageId(record.language) ?? original
			const baseTitle = text(record.name) ?? text(record.title)
			const translation = target && (!baseTitle || baseLanguage !== target) ? await readTranslation(id, target) : undefined
			const candidate = tvdbCandidate({ ...record, name: text(translation?.name) ?? baseTitle })
			if (!candidate) {
				throw new Error('TVDB returned an invalid series record')
			}
			return {
				...candidate,
				aliases: uniqueAliases([...candidate.aliases, baseTitle, ...aliases(translation?.aliases)], candidate.title),
				...(record.status !== undefined && { showStatus: tvdbSeriesStatus(record.status) }),
			}
		},
		async showHeader(id: number) {
			return tvdbShowHeader(await readSeries(id), id)
		},
		seriesTmdbId: shareActiveRequests(async (id: number) => {
			const path = queryPath(`${itemPath('series', id)}/extended`, { short: 'true' })
			const result = asRecord((await get(path))?.data)
			if (!result || numericValue(result.id) !== id) {
				throw new Error('TVDB returned an invalid series record')
			}
			return tvdbRemoteId(result, TVDB_TMDB_SOURCE, numericValue)
		}),
		languages() {
			return languageCache && Date.now() < languageCache.expiresAt ? Promise.resolve(languageCache.entries) : readLanguages()
		},
		episodes: shareActiveRequests(async (id: number, language?: string, season?: number) => {
			const requested = language === undefined ? undefined : tvdbLanguagePath(language)
			if (season !== undefined && (!Number.isSafeInteger(season) || season < 0)) {
				throw new Error('Invalid TVDB season')
			}
			const { byId, originalLanguage } = await officialEpisodes(id, season)
			const official = [...byId.values()]
			const target = requested ?? originalLanguage
			const needsTranslation = target
				? new Set(
						official
							.filter((episode) => !episode.title || (episode.language ?? originalLanguage) !== target)
							.map(({ id }) => id)
					)
				: new Set<number>()
			let translated: Map<number, ReturnType<typeof episodeName>> | undefined
			if (target && needsTranslation.size > 0) {
				translated =
					season === undefined
						? (await translatedEpisodeNames(id, target))?.byId
						: await seasonEpisodeTranslations([...needsTranslation], target)
			}
			const episodes: ProviderEpisode[] = official.map(({ title: original, language: _, ...episode }) => {
				const localized = needsTranslation.has(episode.id) ? translated?.get(episode.id)?.title : undefined
				const title = localized ?? original ?? `Episode ${episode.number}`
				return { ...episode, title, ...(original && original !== title ? { aliases: [original] } : {}) }
			})
			return episodes.sort((a, b) => a.season - b.season || a.number - b.number || a.id - b.id)
		}),
	}
}

export function createMediaProviders(env: NodeJS.ProcessEnv = process.env) {
	const tmdb = env.TMDB_ACCESS_TOKEN?.trim()
	const tvdb = env.TVDB_API_KEY?.trim()
	const region = env.QWB_TMDB_RELEASE_REGION?.trim().toUpperCase()
	if (region && !REGION.test(region)) {
		throw new Error('QWB_TMDB_RELEASE_REGION must be a two-letter country code')
	}
	return {
		tmdb: tmdb ? createTmdbProvider(tmdb, region) : undefined,
		tvdb: tvdb ? createTvdbProvider(tvdb, env.TVDB_PIN?.trim()) : undefined,
	}
}
