import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { normalizeTorrentSearchPrefill } from '../src/lib/search.ts'
import type {
	CrossSeedSource,
	TrackerMetadataMatch,
	TrackerRelease,
	TrackerSearchCriteria,
	TrackerSearchCriteriaByTracker,
	TrackerSearchOptions,
	TrackerSearchTarget,
} from '../src/types/library-acquisition.ts'
import { animeZReleaseFilter } from './animez-matching.ts'
import { AnimeZApiError, type AnimeZItem, createAnimeZClient } from './animez.ts'
import { type C411Item, type C411SearchParams, C411_REQUEST_DELAY_MS, c411SearchUrl, parseC411Feed } from './c411.ts'
import { normalizedTitle, parseEpisode } from './media-matching.ts'
import { showPackScope, showPackTitleMatches } from './show-pack-matching.ts'
import { type Unit3dMediaReference, type Unit3dMediaTarget, createUnit3dMediaMatches } from './unit3d-media-matches.ts'

const requestTimeout = 12_000
const maxTorrentBytes = 8 * 1024 * 1024
const maxFeedBytes = 4 * 1024 * 1024
const maxRedirects = 3
const noise = new Set(['rarbg', 'sdr', 'limited', 'hdr10plus', 'proper'])
const querySeparators = /[\s._-]+/
const fullReleaseSeparators = /[\p{P}\s]+/gu
const releaseExtension = /\.(?:mkv|mp4|avi|m2ts|torrent)$/i
const movieRelease = /^(.+?)[\s._(-]+((?:19|20)\d{2})(?=[\s._)-])(.+)-([\p{L}\p{N}_]+)$/u
const resolution = /^(?:480|576|720|1080|1440|2160|4320)[pi]$/
const movieGroupSuffix = /-\s*[[(]?\s*([\p{L}\p{N}_]+)\s*[\])]*\s*$/u
const movieTitleYear = /^(.+) ((?:19|20)\d{2})(?: |$)/u
const titleAlias = / (?:aka|a k a) /
const releaseRevision = /^(?:proper|repack|rerip)\d*$/
const newline = /[\r\n]/
const trailingSlashes = /\/+$/
const escapedPathChars = /%(?:25|2e|2f|5c)/i
const torrentDetailsPath = /^torrents?\/\d+\/?$/
const c411DetailsPath = /^\/torrents\/(?:[a-f\d]{40}|\d+)\/?$/i
const cursorPattern = /^[A-Za-z0-9_=-]+$/
const digits = /^\d+$/
const imdbIdPattern = /^(?:tt)?(\d{1,15})$/i
const seasonPack = /(?:^|[\W_])S(?:eason[ ._-]+)?(\d{1,3})(?:$|[\W_])/i
const magnetHashPrefix = /^urn:btih:/i
const infoHashPattern = /^(?:[\da-f]{40}|[\da-f]{64}|[a-z2-7]{32})$/i
const base32Digits = 'abcdefghijklmnopqrstuvwxyz234567'
const televisionCategory = /^(?:tv|television|tvshows?|series)(?:$|[\s/_-])/i
const movieCategory = /^(?:movies?|films?|cin[eé]ma)(?:$|[\s/_-])/i
const animeZDownloadPath = /^\/api\/v1\/jackett\/download\/([1-9]\d*)$/
const movieLookupPages = 2
const movieLookupSpacingMs = 1_250
const aitherMovieLookupSpacingMs = 2_100

type JsonRecord = Record<string, unknown>
type TrackerIdentity = { name: string; base: URL; aliases?: string[] }
type TrackerConfig = TrackerIdentity & {
	kind: 'unit3d' | 'c411'
	token: string
	retryAt: number
	nextRequestAt: number
}
type AnimeZTracker = TrackerIdentity & { kind: 'animez'; client: ReturnType<typeof createAnimeZClient> }
type SearchTracker = TrackerConfig | AnimeZTracker
type TvSearchTarget = Exclude<TrackerSearchTarget, { kind: 'movie' }>
type FilterParams = {
	name?: string
	tmdbId?: number
	tvdbId?: number
	imdbId?: number
	seasonNumber?: number
	episodeNumber?: number
	'categories[]'?: number
	perPage?: number
}
type AdvancedSearchKind = TrackerSearchTarget['kind'] | 'torrent' | 'folder' | 'file'
type SearchMediaKind = 'movie' | 'tv'
type SearchMatch = TrackerMetadataMatch | TrackerSearchTarget
type RecordTrackerCriteria = (entry: TrackerSearchCriteriaByTracker) => void
type SearchLog = (event: string, fields: JsonRecord, level?: 'info' | 'warn') => void
export type IndexedRelease = Omit<TrackerRelease, 'id'> & { downloadUrl: string; infoHash?: string }
export type TrackerContinuation = () => Promise<TrackerPage>
interface TrackerPage<Result = IndexedRelease> {
	releases: Result[]
	next?: () => Promise<TrackerPage<Result>>
	incomplete?: boolean
	error?: string
}
type PagePosition = { page: number } | { cursor: string }

interface MovieLookupSource {
	hash: string
	name: string
	tracker: string
	size?: number
	fileCount?: number
}

interface MovieReleaseIdentity {
	titles: string[]
	year: string
	resolution: string
	group: string
	revision: string
}

type PreparedMovieLookupSource = MovieLookupSource & { identity?: MovieReleaseIdentity }

interface MovieReleaseFingerprint {
	name: string
	size: number
	fileCount?: number
	releaseId?: number
	hasHash: boolean
	identity?: MovieReleaseIdentity
}

interface MovieLookupEvidence {
	hash?: string
	tmdbId?: number
	movie: boolean
	idConflict?: boolean
	fingerprint?: MovieReleaseFingerprint
}

export function logTrackerSearch(traceId: string, event: string, fields: JsonRecord, level: 'info' | 'warn' = 'info') {
	const stream = level === 'warn' ? process.stderr : process.stdout
	stream.write(`${new Date().toISOString()} [library tracker search] [${level}] [search ${traceId}] ${event} ${JSON.stringify(fields)}\n`)
}

class TrackerHttpError extends Error {
	readonly status: number

	constructor(status: number, message = `Tracker returned HTTP ${status}.`) {
		super(message)
		this.status = status
	}
}

class TrackerRequestError extends Error {
	readonly code: 'timeout' | 'unreachable' | 'invalid-results'

	constructor(code: TrackerRequestError['code'], message: string) {
		super(message)
		this.code = code
	}
}

function record(value: unknown): JsonRecord | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : null
}

function text(value: unknown): string {
	return typeof value === 'string' ? value.trim() : ''
}

function nonnegativeInteger(value: unknown): number | null {
	if (typeof value !== 'number' && !text(value)) {
		return null
	}
	const number = Number(value)
	return Number.isSafeInteger(number) && number >= 0 ? number : null
}

export function normalizeTrackerImdbId(value: unknown): string | undefined {
	const match = imdbIdPattern.exec(typeof value === 'number' ? String(value) : text(value))
	const id = match && positiveInteger(match[1])
	return id ? `tt${String(id).padStart(7, '0')}` : undefined
}

function normalizeTrackerQuery(query: string): string {
	return query
		.normalize('NFKC')
		.toLowerCase()
		.replace(/[()[\]]/g, '')
		.split(querySeparators)
		.filter((word) => word && !noise.has(word))
		.join(' ')
}

function normalizeReleaseName(name: string): string {
	return name.trim().replace(releaseExtension, '').normalize('NFC').toLowerCase().replace(fullReleaseSeparators, ' ').trim()
}

function movieReleaseIdentity(value: string): MovieReleaseIdentity | undefined {
	const name = value.trim().replace(releaseExtension, '')
	const suffix = movieGroupSuffix.exec(name)
	if (!suffix) {
		return
	}
	const words = normalizeReleaseName(name.slice(0, suffix.index)).split(' ')
	const resolutionIndex = words.findIndex((word) => resolution.test(word))
	if (resolutionIndex < 0) {
		return
	}
	const labels = words.slice(resolutionIndex)
	const resolutions = new Set(labels.filter((word) => resolution.test(word)))
	const header = movieTitleYear.exec(words.slice(0, resolutionIndex).join(' '))
	if (!header || resolutions.size !== 1) {
		return
	}
	const [, title, year] = header
	const titles = title.split(titleAlias)
	const technical = words.slice(title.split(' ').length + 1)
	return {
		titles,
		year,
		resolution: words[resolutionIndex],
		group: suffix[1].toLowerCase(),
		revision: [...new Set(technical.filter((word) => releaseRevision.test(word)))].sort().join(' '),
	}
}

function sameMovieReleaseIdentity(candidate: MovieReleaseIdentity | undefined, source: MovieReleaseIdentity | undefined): boolean {
	if (!(candidate && source)) {
		return false
	}
	return (
		candidate.year === source.year &&
		candidate.group === source.group &&
		candidate.resolution === source.resolution &&
		candidate.revision === source.revision &&
		(source.titles.every((title) => candidate.titles.includes(title)) ||
			candidate.titles.every((title) => source.titles.includes(title)))
	)
}

function releaseTraits(name: string) {
	const match = movieRelease.exec(name.replace(releaseExtension, ''))
	if (!match) {
		return
	}

	const [, title, year, labels, group] = match
	const traits = labels
		.toLowerCase()
		.replace(/[()[\]]/g, '')
		.split(querySeparators)
		.map((marker) => (marker.startsWith('hdr') ? 'hdr' : marker))
		.filter((marker) => ['remux', 'dv', 'dovi', 'hdr'].includes(marker) || resolution.test(marker))
	return { title: normalizeTrackerQuery(title), year, group: normalizeTrackerQuery(group), traits: [...new Set(traits)] }
}

function matchesReleaseTraits(name: string, source: NonNullable<ReturnType<typeof releaseTraits>>): boolean {
	const candidate = releaseTraits(name)
	if (!candidate || candidate.title !== source.title || candidate.year !== source.year || candidate.group !== source.group) {
		return false
	}
	return source.traits.every((trait) => {
		if (trait === 'dv' || trait === 'dovi') {
			return candidate.traits.includes('dv') || candidate.traits.includes('dovi')
		}
		return candidate.traits.includes(trait)
	})
}

function isLoopback(hostname: string): boolean {
	return ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
}

function readUnit3dTrackers(env: NodeJS.ProcessEnv): TrackerConfig[] {
	const defaults = [
		{ name: 'Aither', url: 'https://aither.cc', token: env.QWB_AITHER_TOKEN },
		{ name: 'Blutopia', url: 'https://blutopia.cc', token: env.QWB_BLUTOPIA_TOKEN },
		{ name: 'Hawke Uno', url: 'https://hawke.uno', token: env.QWB_HAWK_UNO_TOKEN },
	].filter(({ token }) => text(token))
	let extra: unknown = []
	try {
		if (env.QWB_UNIT3D_TRACKERS) {
			extra = JSON.parse(env.QWB_UNIT3D_TRACKERS)
		}
	} catch {
		throw new Error('QWB_UNIT3D_TRACKERS must be a JSON array.')
	}
	if (!Array.isArray(extra)) {
		throw new Error('QWB_UNIT3D_TRACKERS must be a JSON array.')
	}

	const names = new Set<string>()
	return [...defaults, ...extra].map((value, index) => {
		const entry = record(value)
		const name = text(entry?.name)
		const token = text(entry?.token)
		const base = URL.parse(text(entry?.url))
		if (
			!(name && token) ||
			newline.test(token) ||
			!base ||
			base.username ||
			base.password ||
			base.search ||
			base.hash ||
			(base.protocol !== 'https:' && !(base.protocol === 'http:' && isLoopback(base.hostname)))
		) {
			throw new Error(`Invalid UNIT3D tracker configuration at entry ${index + 1}.`)
		}
		if (names.has(name.toLowerCase())) {
			throw new Error('UNIT3D tracker names must be unique.')
		}
		names.add(name.toLowerCase())
		base.pathname = `${base.pathname.replace(trailingSlashes, '')}/`
		return { kind: 'unit3d', name, token, base, retryAt: 0, nextRequestAt: 0 }
	})
}

function readAnimeZTracker(env: NodeJS.ProcessEnv): AnimeZTracker | undefined {
	const username = text(env.QWB_ANIMEZ_USERNAME)
	const password = env.QWB_ANIMEZ_PASSWORD ?? ''
	const pid = text(env.QWB_ANIMEZ_PID)
	if (!(username || password || pid)) {
		return
	}
	if (!(username && password && pid.length === 32)) {
		throw new Error('AnimeZ requires QWB_ANIMEZ_USERNAME, QWB_ANIMEZ_PASSWORD, and a 32-character QWB_ANIMEZ_PID.')
	}
	return {
		kind: 'animez',
		name: 'AnimeZ',
		base: new URL('https://animez.to/'),
		aliases: ['animetorrents.me', 'animetorrents.com'],
		client: createAnimeZClient({ username, password, pid }),
	}
}

function readTrackers(env: NodeJS.ProcessEnv): SearchTracker[] {
	const trackers: SearchTracker[] = readUnit3dTrackers(env)
	const token = text(env.QWB_C411_TOKEN)
	if (token) {
		if (newline.test(token) || trackers.some(({ name }) => name.toLowerCase() === 'c411')) {
			throw new Error('Invalid C411 tracker configuration. Use QWB_C411_TOKEN and reserve the C411 tracker name.')
		}
		trackers.push({
			kind: 'c411',
			name: 'C411',
			token,
			base: new URL('https://c411.org/'),
			aliases: ['c411.tw'],
			retryAt: 0,
			nextRequestAt: 0,
		})
	}
	const animeZ = readAnimeZTracker(env)
	if (animeZ) {
		if (trackers.some(({ name }) => name.toLowerCase() === 'animez')) {
			throw new Error('The tracker name AnimeZ is reserved for the built-in AnimeZ indexer.')
		}
		trackers.push(animeZ)
	}
	return trackers
}

function trackerUrl(tracker: TrackerIdentity, value: string, from = tracker.base): URL | null {
	const url = value ? URL.parse(value, from) : null
	if (
		!url ||
		url.origin !== tracker.base.origin ||
		url.username ||
		url.password ||
		!url.pathname.startsWith(tracker.base.pathname) ||
		escapedPathChars.test(url.pathname)
	) {
		return null
	}
	url.hash = ''
	return url
}

function detailsUrl(tracker: TrackerConfig, attributes: JsonRecord, id: unknown): string | null {
	const details = trackerUrl(tracker, text(attributes.details_link))
	if (details && torrentDetailsPath.test(details.pathname.slice(tracker.base.pathname.length))) {
		details.search = ''
		return details.href
	}
	const numericId = nonnegativeInteger(id)
	return numericId ? new URL(`torrents/${numericId}`, tracker.base).href : null
}

function retryDelay(value: string | null): number {
	if (value && digits.test(value)) {
		const seconds = nonnegativeInteger(value)
		return seconds === null ? 60_000 : seconds * 1000
	}
	const date = value ? Date.parse(value) : Number.NaN
	return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60_000
}

function rateLimitError(tracker: TrackerConfig): TrackerHttpError {
	const seconds = Math.max(1, Math.ceil((tracker.retryAt - Date.now()) / 1000))
	return new TrackerHttpError(429, `Tracker rate limit reached. Try again in ${seconds} seconds.`)
}

async function waitForTracker(tracker: TrackerConfig, signal: AbortSignal) {
	for (;;) {
		const now = Date.now()
		if (tracker.retryAt > now) {
			throw rateLimitError(tracker)
		}
		const remaining = tracker.nextRequestAt - now
		if (remaining <= 0) {
			tracker.nextRequestAt = now + C411_REQUEST_DELAY_MS
			return
		}
		await delay(remaining, undefined, { signal })
	}
}

async function trackerFetch(tracker: TrackerConfig, url: URL, accept: string, signal: AbortSignal): Promise<Response> {
	if (tracker.retryAt > Date.now()) {
		throw rateLimitError(tracker)
	}
	let response: Response
	try {
		if (tracker.kind === 'c411') {
			await waitForTracker(tracker, signal)
		}
		const headers: Record<string, string> = { Accept: accept }
		if (tracker.kind === 'unit3d') {
			headers.Authorization = `Bearer ${tracker.token}`
		}
		response = await fetch(url, {
			headers,
			redirect: 'manual',
			signal,
		})
	} catch (error) {
		if (error instanceof TrackerHttpError) {
			throw error
		}
		throw signal.aborted
			? new TrackerRequestError('timeout', 'The tracker request timed out.')
			: new TrackerRequestError('unreachable', 'The tracker could not be reached.')
	}
	if (response.status === 429) {
		tracker.retryAt = Date.now() + retryDelay(response.headers.get('Retry-After'))
		await response.body?.cancel()
		throw rateLimitError(tracker)
	}
	return response
}

function releasePaths(attributes: JsonRecord) {
	const paths = Array.isArray(attributes.files) ? attributes.files.map((file) => text(record(file)?.name)) : []
	return [text(attributes.name), ...paths]
}

function hasExpectedSeason(attributes: JsonRecord, expected: number): boolean {
	const reported = nonnegativeInteger(attributes.season_number)
	if (reported && reported !== expected) {
		return false
	}

	const seasons = releasePaths(attributes).flatMap((path) => {
		const episodes = parseEpisode(path).coordinates.map(({ season }) => season)
		const pack = seasonPack.exec(path)
		return pack ? [Number(pack[1]), ...episodes] : episodes
	})
	// Some trackers use zero as the default season. Require a release or file name that identifies specials.
	return seasons.length > 0 ? seasons.includes(expected) : Boolean(reported)
}

function hasExpectedShowPack(attributes: JsonRecord, target: Extract<TrackerSearchTarget, { kind: 'show' }>): boolean {
	if (movieCategory.test(text(attributes.category)) || nonnegativeInteger(attributes.episode_number)) {
		return false
	}
	const name = text(attributes.name)
	const hasIdentity =
		nonnegativeInteger(attributes.tvdb_id) === target.tvdbId ||
		[target.title, ...(target.aliases ?? [])].some((title) => showPackTitleMatches(name, normalizedTitle(title), target.year))
	return hasIdentity && showPackScope(name, target) === true
}

function hasExpectedCoordinates(
	attributes: JsonRecord,
	target: TrackerMetadataMatch | TrackerSearchTarget,
	{ allowMissingId = false, requireEpisodeEvidence = false } = {}
): boolean {
	const reportedId = target.kind === 'movie' ? attributes.tmdb_id : attributes.tvdb_id
	const targetId = target.kind === 'movie' ? target.tmdbId : target.tvdbId
	const id = nonnegativeInteger(reportedId)
	if (targetId && reportedId !== undefined && id !== targetId && !(allowMissingId && !id)) {
		return false
	}
	if (target.kind === 'movie') {
		// UNIT3D's TMDB filter searches both its movie and TV ID columns.
		return !televisionCategory.test(text(attributes.category))
	}
	if (target.kind === 'season') {
		return hasExpectedSeason(attributes, target.season)
	}
	if (target.kind === 'show') {
		return hasExpectedShowPack(attributes, target)
	}
	return hasExpectedEpisode(attributes, target, requireEpisodeEvidence)
}

function hasExpectedEpisode(attributes: JsonRecord, target: { season?: number; episode?: number }, requireEvidence: boolean): boolean {
	if (target.season === undefined && target.episode === undefined) {
		return true
	}

	const season = nonnegativeInteger(attributes.season_number)
	const episode = nonnegativeInteger(attributes.episode_number)
	if (season && target.season !== undefined && season !== target.season) {
		return false
	}
	if (episode && target.episode !== undefined && episode !== target.episode) {
		return false
	}

	const paths = releasePaths(attributes)
	const coords = paths.flatMap((path) => parseEpisode(path).coordinates)
	if (coords.length > 0) {
		return coords.some(
			({ season, number }) =>
				(target.season === undefined || season === target.season) && (target.episode === undefined || number === target.episode)
		)
	}
	if (requireEvidence) {
		return (target.season === undefined || season === target.season) && (target.episode === undefined || episode === target.episode)
	}
	const pack = seasonPack.exec(paths[0])
	return !pack || target.season === undefined || Number(pack[1]) === target.season
}

function canonicalInfoHash(value: string): string | undefined {
	if (!infoHashPattern.test(value)) {
		return
	}
	const hash = value.toLowerCase()
	if (hash.length !== 32) {
		return hash
	}

	// A 32-character Base32 BTIH encodes the same 20 bytes as a v1 hex hash.
	const bytes: number[] = []
	let bits = 0
	let valueBuffer = 0
	for (const character of hash) {
		valueBuffer = valueBuffer * 32 + base32Digits.indexOf(character)
		bits += 5
		if (bits >= 8) {
			bits -= 8
			const divisor = 2 ** bits
			bytes.push(Math.floor(valueBuffer / divisor))
			valueBuffer %= divisor
		}
	}
	return Buffer.from(bytes).toString('hex')
}

function releaseInfoHash(attributes: JsonRecord, result: JsonRecord): string | undefined {
	const direct = canonicalInfoHash(text(attributes.info_hash) || text(attributes.infoHash) || text(result.info_hash))
	if (direct) {
		return direct
	}
	const magnet = URL.parse(text(attributes.magnet_link))
	const btih = magnet?.searchParams
		.getAll('xt')
		.find((urn) => magnetHashPrefix.test(urn))
		?.replace(magnetHashPrefix, '')
	return canonicalInfoHash(btih ?? '')
}

function parseReleases(tracker: TrackerConfig, results: unknown[], matches: (attributes: JsonRecord) => boolean): IndexedRelease[] {
	return results.flatMap((result) => {
		const entry = record(result)
		const attributes = record(entry?.attributes)
		if (!(entry && attributes && matches(attributes))) {
			return []
		}
		const name = text(attributes.name)
		const download = trackerUrl(tracker, text(attributes.download_link))
		if (!(name && download)) {
			return []
		}
		return [
			{
				tracker: tracker.name,
				name,
				size: nonnegativeInteger(attributes.size),
				seeders: nonnegativeInteger(attributes.seeders),
				completed: nonnegativeInteger(attributes.times_completed),
				detailsUrl: detailsUrl(tracker, attributes, entry.id),
				downloadUrl: download.href,
				infoHash: releaseInfoHash(attributes, entry),
			},
		]
	})
}

function logFailure(error: unknown): JsonRecord {
	if (error instanceof AnimeZApiError) {
		return { status: error.status, reason: error.reason }
	}
	if (error instanceof TrackerHttpError) {
		return { status: error.status, reason: error.status === 429 ? 'rate-limit' : 'http-error' }
	}
	return { reason: error instanceof TrackerRequestError ? error.code : 'unexpected-error' }
}

function nextPosition(value: unknown, url: URL, position: PagePosition): PagePosition | undefined {
	const next = typeof value === 'string' ? URL.parse(value, url) : null
	if (!next || next.origin !== url.origin || next.pathname !== url.pathname) {
		return
	}
	const page = nonnegativeInteger(next.searchParams.get('page'))
	if ('page' in position && page === position.page + 1) {
		return { page }
	}
	const cursor = next.searchParams.get('cursor')
	if (cursor && cursor.length <= 2048 && cursorPattern.test(cursor) && !('cursor' in position && position.cursor === cursor)) {
		return { cursor }
	}
}

async function projectUnit3d<Result>(
	tracker: TrackerConfig,
	log: SearchLog,
	params: FilterParams,
	project: (items: unknown[]) => Result[],
	position: PagePosition = { page: 1 }
): Promise<TrackerPage<Result>> {
	const { name, ...ids } = params
	const mode = ids.tmdbId || ids.tvdbId || ids.imdbId ? (name ? 'provider-id-and-name' : 'provider-id') : 'name'
	const fields = { tracker: tracker.name, mode, page: 'page' in position ? position.page : undefined, ...ids }
	const started = performance.now()
	log('tracker request', fields)
	try {
		const url = new URL('api/torrents/filter', tracker.base)
		const query = new URLSearchParams({ perPage: '10', sortField: 'times_completed', sortDirection: 'desc' })
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined) {
				query.set(key, String(value))
			}
		}
		if ('cursor' in position) {
			query.set('cursor', position.cursor)
		} else if (position.page > 1) {
			query.set('page', String(position.page))
		}
		url.search = query.toString()
		const response = await trackerFetch(tracker, url, 'application/json', AbortSignal.timeout(requestTimeout))
		if (!response.ok) {
			await response.body?.cancel()
			throw new TrackerHttpError(response.status)
		}
		const body: unknown = await response.json().catch(() => null)
		const result = record(body)
		const items = result?.data
		if (!Array.isArray(items)) {
			throw new TrackerRequestError('invalid-results', 'The tracker returned an invalid result list.')
		}
		const releases = project(items)
		const reportedNext = record(result?.links)?.next
		const next = nextPosition(reportedNext, url, position)
		log('tracker response', {
			...fields,
			status: response.status,
			received: items.length,
			results: releases.length,
			hasMore: Boolean(next),
			durationMs: Math.round(performance.now() - started),
		})
		return {
			releases,
			next: next && (() => projectUnit3d(tracker, log, params, project, next)),
			incomplete: Boolean(reportedNext && !next),
		}
	} catch (error) {
		log('tracker failure', { ...fields, ...logFailure(error), durationMs: Math.round(performance.now() - started) }, 'warn')
		throw error
	}
}

function filterUnit3d(
	tracker: TrackerConfig,
	log: SearchLog,
	params: FilterParams,
	target?: TrackerMetadataMatch | TrackerSearchTarget,
	reference?: Unit3dMediaReference
) {
	return projectUnit3d(tracker, log, params, (items) =>
		parseReleases(tracker, items, (attributes) => {
			if (!(target && reference) || target.kind === 'movie') {
				return !target || hasExpectedCoordinates(attributes, target)
			}
			return (
				!movieCategory.test(text(attributes.category)) &&
				nonnegativeInteger(attributes.tmdb_id) === reference.tmdbId &&
				hasExpectedCoordinates(attributes, target, { allowMissingId: true })
			)
		})
	)
}

function unit3dMediaIdentity(attributes: JsonRecord, target: Unit3dMediaTarget, tmdbId?: number) {
	const category = text(attributes.category)
	const tvdbId = nonnegativeInteger(attributes.tvdb_id)
	if (target.kind === 'movie') {
		return !(televisionCategory.test(category) || tvdbId)
	}
	return !movieCategory.test(category) && (tvdbId === target.id || (tmdbId && !tvdbId && televisionCategory.test(category)))
}

function unit3dMediaEvidence(items: unknown[], target: Unit3dMediaTarget, tmdbId?: number): Unit3dMediaReference[] {
	const ids = new Set<number>()
	const categories = new Set<number>()
	for (const item of items) {
		const attributes = record(record(item)?.attributes)
		const id = nonnegativeInteger(attributes?.tmdb_id)
		if (!(attributes && id) || (tmdbId && id !== tmdbId) || !unit3dMediaIdentity(attributes, target, tmdbId)) {
			continue
		}
		ids.add(id)
		const categoryId = nonnegativeInteger(attributes.category_id)
		if (categoryId) {
			categories.add(categoryId)
		}
	}
	return ids.size === 1 ? [{ tmdbId: [...ids][0], categoryId: categories.size === 1 ? [...categories][0] : undefined }] : []
}

function filterUnit3dTvTitle(tracker: TrackerConfig, log: SearchLog, name: string, target: TvSearchTarget) {
	const titles = [target.title, ...(target.aliases ?? [])].map(normalizedTitle).filter(Boolean)
	return projectUnit3d(tracker, log, { name }, (items) =>
		parseReleases(
			tracker,
			items,
			(attributes) =>
				!movieCategory.test(text(attributes.category)) &&
				titles.some((title) => showPackTitleMatches(text(attributes.name), title, target.year)) &&
				hasExpectedCoordinates(attributes, target, { allowMissingId: true, requireEpisodeEvidence: true })
		)
	)
}

async function mergeTrackerQueries(queries: TrackerContinuation[]): Promise<TrackerPage> {
	const results = await Promise.allSettled(queries.map((query) => query()))
	const pages = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
	const failure = results.find((result) => result.status === 'rejected')
	if (pages.length === 0 && failure) {
		throw failure.reason
	}
	const continuations = pages.flatMap(({ next }) => (next ? [next] : []))
	return {
		releases: pages.flatMap(({ releases }) => releases),
		next: continuations.length > 0 ? () => mergeTrackerQueries(continuations) : undefined,
		error: failure && trackerSearchError(failure.reason),
	}
}

function c411Release(
	tracker: TrackerConfig,
	item: C411Item,
	target?: SearchMatch,
	matches?: (attributes: JsonRecord) => boolean
): IndexedRelease | undefined {
	const download = trackerUrl(tracker, item.downloadUrl)
	if (!(item.title && download)) {
		return
	}
	const attributes = c411Attributes(item)
	if ((target && !hasExpectedCoordinates(attributes, target)) || (matches && !matches(attributes))) {
		return
	}

	const details = trackerUrl(tracker, item.detailsUrl)
	return {
		tracker: tracker.name,
		name: item.title,
		size: nonnegativeInteger(item.size),
		seeders: nonnegativeInteger(item.seeders),
		completed: nonnegativeInteger(item.completed),
		detailsUrl: details && c411DetailsPath.test(details.pathname) ? `${details.origin}${details.pathname}` : null,
		downloadUrl: download.href,
		infoHash: canonicalInfoHash(item.infoHash ?? ''),
	}
}

function c411Attributes(item: C411Item): JsonRecord {
	const category = nonnegativeInteger(item.category)
	const television = category !== null && category >= 5000 && category < 6000
	return {
		name: item.title,
		tmdb_id: nonnegativeInteger(item.tmdbId) || undefined,
		imdb_id: item.imdbId,
		category: television ? 'TV' : category !== null && category >= 2000 && category < 3000 ? 'Movie' : '',
	}
}

async function projectC411<Result>(
	tracker: TrackerConfig,
	log: SearchLog,
	params: C411SearchParams,
	project: (items: C411Item[]) => Result[],
	offset = 0
): Promise<TrackerPage<Result>> {
	const { name, kind, ...ids } = params
	const mode = ids.tmdbId || ids.imdbId ? (name ? 'provider-id-and-name' : 'provider-id') : 'name'
	const fields = { tracker: tracker.name, mode, kind, offset, ...ids }
	const started = performance.now()
	log('tracker request', fields)
	try {
		const url = c411SearchUrl(tracker.base, tracker.token, params, offset)
		const response = await trackerFetch(
			tracker,
			url,
			'application/rss+xml, application/xml, text/xml',
			AbortSignal.timeout(requestTimeout)
		)
		if (!response.ok) {
			await response.body?.cancel()
			throw new TrackerHttpError(response.status)
		}
		const { items, total, offset: reportedOffset } = await readC411Feed(response)
		const releases = project(items)
		const nextOffset = offset + items.length
		const hasMore = reportedOffset === offset && total !== undefined && nextOffset > offset && nextOffset < total
		log('tracker response', {
			...fields,
			status: response.status,
			received: items.length,
			results: releases.length,
			hasMore,
			durationMs: Math.round(performance.now() - started),
		})
		return { releases, next: hasMore ? () => projectC411(tracker, log, params, project, nextOffset) : undefined }
	} catch (error) {
		log('tracker failure', { ...fields, ...logFailure(error), durationMs: Math.round(performance.now() - started) }, 'warn')
		throw error
	}
}

function filterC411(
	tracker: TrackerConfig,
	log: SearchLog,
	params: C411SearchParams,
	target?: SearchMatch,
	matches?: (attributes: JsonRecord) => boolean
) {
	return projectC411(tracker, log, params, (items) =>
		items.map((item) => c411Release(tracker, item, target, matches)).filter((release) => release !== undefined)
	)
}

function c411Filters(target: TrackerMetadataMatch | TrackerSearchTarget | undefined, name?: string): C411SearchParams {
	if (!target) {
		return { name }
	}
	if (target.kind === 'movie') {
		return { kind: 'movie', name, tmdbId: target.tmdbId }
	}
	return { kind: 'tv', name, season: target.season, episode: target.episode }
}

function animeZRelease(tracker: AnimeZTracker, item: AnimeZItem): IndexedRelease {
	return {
		tracker: tracker.name,
		name: item.name,
		size: item.size,
		seeders: item.seeders,
		completed: item.completed,
		infoHash: canonicalInfoHash(item.infoHash ?? ''),
		detailsUrl: new URL(`torrents/${item.id}`, tracker.base).href,
		downloadUrl: new URL(`api/v1/jackett/download/${item.id}`, tracker.base).href,
	}
}

async function filterAnimeZ(
	tracker: AnimeZTracker,
	log: SearchLog,
	name: string | undefined,
	match?: TrackerMetadataMatch | TrackerSearchTarget,
	refinement?: string,
	page = 1
): Promise<TrackerPage> {
	if (!name) {
		return { releases: [] }
	}
	const kind = match && (match.kind === 'movie' ? 'movie' : 'tv')
	const fields = { tracker: tracker.name, mode: 'name', page }
	const started = performance.now()
	log('tracker request', fields)
	try {
		const { items, nextPage } = await tracker.client.search(name, page, kind)
		const releases = items.filter(animeZReleaseFilter(name, match, refinement)).map((item) => animeZRelease(tracker, item))
		log('tracker response', {
			...fields,
			status: 200,
			received: items.length,
			results: releases.length,
			hasMore: nextPage !== undefined,
			durationMs: Math.round(performance.now() - started),
		})
		return { releases, next: nextPage === undefined ? undefined : () => filterAnimeZ(tracker, log, name, match, refinement, nextPage) }
	} catch (error) {
		log('tracker failure', { ...fields, ...logFailure(error), durationMs: Math.round(performance.now() - started) }, 'warn')
		throw error
	}
}

function mediaQuery(target: TrackerSearchTarget): string {
	const terms = [target.title]
	if (target.kind === 'movie') {
		if (target.year) {
			terms.push(String(target.year))
		}
	} else if (target.kind !== 'show') {
		const season = `S${String(target.season).padStart(2, '0')}`
		terms.push(target.kind === 'season' ? season : `${season}E${String(target.episode).padStart(2, '0')}`)
	}
	return normalizeTrackerQuery(terms.join(' '))
}

function providerFilters(match?: TrackerMetadataMatch | TrackerSearchTarget): FilterParams {
	if (match?.kind === 'movie' && match.tmdbId) {
		return { tmdbId: match.tmdbId }
	}
	if (match && match.kind !== 'movie' && match.tvdbId) {
		return { tvdbId: match.tvdbId, seasonNumber: match.season, episodeNumber: match.episode }
	}
	return {}
}

function librarySearchCriteria(match?: SearchMatch, linkedTmdbId?: number, imdbId?: string): TrackerSearchCriteria {
	const { tmdbId, tvdbId, seasonNumber, episodeNumber } = providerFilters(match)
	return { tmdbId: tmdbId ?? linkedTmdbId, tvdbId, imdbId, season: seasonNumber, episode: episodeNumber }
}

function automaticTrackerCriteria(tracker: SearchTracker, match?: SearchMatch, reference?: Unit3dMediaReference): TrackerSearchCriteria {
	if (tracker.kind === 'animez') {
		return {}
	}
	if (tracker.kind === 'c411') {
		const { tmdbId, season, episode } = c411Filters(match)
		return { tmdbId, season, episode }
	}
	const { tmdbId, tvdbId, season, episode } = librarySearchCriteria(match)
	return reference ? { tmdbId: reference.tmdbId, season, episode } : { tmdbId, tvdbId, season, episode }
}

const criterionLabels = {
	tmdbId: 'TMDB ID',
	tvdbId: 'TVDB ID',
	imdbId: 'IMDb ID',
	season: 'season',
	episode: 'episode',
} satisfies Record<keyof TrackerSearchCriteria, string>
const criteriaKeys = Object.keys(criterionLabels) as (keyof TrackerSearchCriteria)[]

function advancedTrackerCriteria(tracker: SearchTracker, criteria: TrackerSearchCriteria): TrackerSearchCriteriaByTracker {
	const unsupported = criteriaKeys.filter(
		(key) => criteria[key] !== undefined && (tracker.kind === 'animez' || (tracker.kind === 'c411' && key === 'tvdbId'))
	)
	return unsupported.length > 0 ? { tracker: tracker.name, criteria: {}, unsupported } : { tracker: tracker.name, criteria }
}

function hasSearchId({ imdbId, tmdbId, tvdbId }: TrackerSearchCriteria) {
	return Boolean(imdbId || tmdbId || tvdbId)
}

function advancedMediaKind({ tvdbId, season, episode }: TrackerSearchCriteria, fallback?: SearchMediaKind): SearchMediaKind | undefined {
	return tvdbId || season !== undefined || episode !== undefined ? 'tv' : fallback
}

function matchesAdvancedCriteria(attributes: JsonRecord, criteria: TrackerSearchCriteria, kind?: SearchMediaKind) {
	const category = text(attributes.category)
	if ((kind === 'movie' && televisionCategory.test(category)) || (kind === 'tv' && movieCategory.test(category))) {
		return false
	}
	if (
		conflicts(positiveInteger(attributes.tmdb_id), criteria.tmdbId) ||
		conflicts(positiveInteger(attributes.tvdb_id), criteria.tvdbId) ||
		conflicts(normalizeTrackerImdbId(attributes.imdb_id), criteria.imdbId)
	) {
		return false
	}
	return criteria.season !== undefined && criteria.episode === undefined
		? hasExpectedSeason(attributes, criteria.season)
		: hasExpectedEpisode(attributes, criteria, true)
}

function conflicts(reported: string | number | undefined, requested: string | number | undefined) {
	return reported !== undefined && requested !== undefined && reported !== requested
}

function searchAdvancedC411(
	tracker: TrackerConfig,
	log: SearchLog,
	criteria: TrackerSearchCriteria,
	name?: string,
	kind?: SearchMediaKind
) {
	const { tmdbId, imdbId, season, episode } = criteria
	const marker = season !== undefined && episode === undefined ? `s${String(season).padStart(2, '0')}` : undefined
	const query = marker ? [...new Set([...(name?.split(' ') ?? []), marker])].join(' ') : name
	const providerSearch = (type?: SearchMediaKind) =>
		filterC411(tracker, log, { name: query, kind: type, tmdbId, imdbId, season, episode }, undefined, (attributes) =>
			matchesAdvancedCriteria(attributes, criteria, type)
		)
	// A bare ID in Find alternatives may belong to a movie or a show.
	return !kind && (tmdbId || imdbId)
		? mergeTrackerQueries([() => providerSearch('movie'), () => providerSearch('tv')])
		: providerSearch(kind)
}

function searchAdvancedTracker(
	tracker: SearchTracker,
	log: SearchLog,
	criteria: TrackerSearchCriteria,
	name: string | undefined,
	kind: SearchMediaKind | undefined
): Promise<TrackerPage> {
	if (tracker.kind === 'animez') {
		return filterAnimeZ(tracker, log, name)
	}
	if (tracker.kind === 'c411') {
		return searchAdvancedC411(tracker, log, criteria, name, kind)
	}
	const { tmdbId, tvdbId, imdbId, season, episode } = criteria
	return projectUnit3d(
		tracker,
		log,
		{ name, tmdbId, tvdbId, imdbId: imdbId ? Number(imdbId.slice(2)) : undefined, seasonNumber: season, episodeNumber: episode },
		(items) => parseReleases(tracker, items, (attributes) => matchesAdvancedCriteria(attributes, criteria, kind))
	)
}

function filterByMatch(
	tracker: SearchTracker,
	log: SearchLog,
	match: TrackerMetadataMatch | TrackerSearchTarget | undefined,
	name?: string,
	coordinateFallback?: string,
	reference?: Unit3dMediaReference
): Promise<TrackerPage> {
	if (tracker.kind === 'animez') {
		return filterAnimeZ(tracker, log, name ?? coordinateFallback, match)
	}
	if (tracker.kind === 'c411') {
		return filterC411(tracker, log, c411Filters(match, name ?? coordinateFallback), match)
	}
	return filterUnit3dByMatch(tracker, log, match, name, coordinateFallback, reference)
}

async function filterUnit3dByMatch(
	tracker: TrackerConfig,
	log: SearchLog,
	match: TrackerMetadataMatch | TrackerSearchTarget | undefined,
	name: string | undefined,
	coordinateFallback: string | undefined,
	reference: Unit3dMediaReference | undefined
): Promise<TrackerPage> {
	const { tvdbId, tmdbId, seasonNumber, episodeNumber } = providerFilters(match)
	const identity = reference ? { tmdbId: reference.tmdbId } : { tvdbId, tmdbId }
	const base = { ...identity, 'categories[]': reference?.categoryId }
	const params = { ...base, seasonNumber, episodeNumber, name }
	if (
		!(identity.tvdbId || (match?.kind !== 'movie' && identity.tmdbId)) ||
		(seasonNumber === undefined && episodeNumber === undefined) ||
		!coordinateFallback
	) {
		return filterUnit3d(tracker, log, params, match, reference)
	}
	try {
		const result = await filterUnit3d(tracker, log, params, match, reference)
		if (result.releases.length > 0 || result.next) {
			return result
		}
	} catch (error) {
		if (!(error instanceof TrackerHttpError && [400, 404, 422].includes(error.status))) {
			throw error
		}
	}
	const coordinates = match?.kind === 'season' ? 'season' : 'episode'
	log(`retrying without ${coordinates} coordinates`, { tracker: tracker.name, ...identity, seasonNumber, episodeNumber })
	return filterUnit3d(tracker, log, { ...base, name: coordinateFallback }, match, reference)
}

function searchUnit3dMedia(
	tracker: TrackerConfig,
	log: SearchLog,
	target: TrackerSearchTarget,
	query: string,
	reference?: Unit3dMediaReference
): Promise<TrackerPage> {
	const title = mediaQuery(target)
	const hasProvider = target.kind === 'movie' ? target.tmdbId : target.tvdbId
	const name = query || (hasProvider ? undefined : title)
	const fallback = target.kind === 'movie' ? undefined : query || title
	const searchByProvider = () => filterByMatch(tracker, log, target, name, fallback, reference)
	if (target.kind === 'movie' || !target.tvdbId || !title) {
		return searchByProvider()
	}
	// A tracker can list valid releases for a show without attaching a TVDB ID to every release.
	const titleQuery = query ? [...new Set(`${title} ${query}`.split(' '))].join(' ') : title
	return mergeTrackerQueries([searchByProvider, () => filterUnit3dTvTitle(tracker, log, titleQuery, target)])
}

function searchMedia(
	tracker: SearchTracker,
	log: SearchLog,
	target: TrackerSearchTarget,
	override?: string,
	reference?: Unit3dMediaReference
): Promise<TrackerPage> {
	const query = normalizeTrackerQuery(override ?? '')
	if (tracker.kind === 'animez') {
		return filterAnimeZ(tracker, log, query || normalizeTrackerQuery(target.title), target, query)
	}
	if (tracker.kind === 'c411') {
		const title = target.kind === 'episode' ? normalizeTrackerQuery(target.title) : mediaQuery(target)
		const name = query || (target.kind === 'movie' && target.tmdbId ? undefined : title)
		return filterC411(tracker, log, c411Filters(target, name), target)
	}
	return searchUnit3dMedia(tracker, log, target, query, reference)
}

export function orderReleases(releases: IndexedRelease[]): IndexedRelease[] {
	const seen = new Set<string>()
	return releases
		.sort(
			(a, b) =>
				Math.abs(a.sizeDifference ?? Number.MAX_SAFE_INTEGER) - Math.abs(b.sizeDifference ?? Number.MAX_SAFE_INTEGER) ||
				(b.completed ?? -1) - (a.completed ?? -1) ||
				(b.seeders ?? -1) - (a.seeders ?? -1) ||
				a.name.localeCompare(b.name)
		)
		.filter((release) => {
			const key = trackerReleaseKey(release)
			if (seen.has(key)) {
				return false
			}
			seen.add(key)
			return true
		})
}

export function trackerReleaseKey(release: IndexedRelease) {
	return `${release.tracker}\0${release.infoHash ?? release.downloadUrl}`
}

function trackerHost(value: string): string {
	const host = URL.parse(value.includes('://') ? value : `https://${value}`)?.hostname ?? ''
	const normalized = host.toLowerCase()
	const bare = normalized.startsWith('www.') ? normalized.slice(4) : normalized
	return bare.endsWith('.') ? bare.slice(0, -1) : bare
}

function ownsTrackerHost({ base, aliases }: TrackerIdentity, host: string): boolean {
	return [trackerHost(base.hostname), ...(aliases ?? [])].some((domain) => host === domain || host.endsWith(`.${domain}`))
}

function positiveInteger(value: unknown): number | undefined {
	if (typeof value !== 'number' && !digits.test(text(value))) {
		return
	}
	return nonnegativeInteger(value) || undefined
}

function unit3dReleaseFingerprint(attributes: JsonRecord, result: JsonRecord): MovieReleaseFingerprint | undefined {
	const releaseName = text(attributes.name)
	const name = normalizeReleaseName(releaseName)
	const size = positiveInteger(attributes.size)
	if (!(name && size)) {
		return
	}
	const hashFields = [attributes.info_hash, attributes.infoHash, result.info_hash, result.infoHash, attributes.magnet_link]
	return {
		name,
		size,
		fileCount: positiveInteger(attributes.num_file),
		releaseId: positiveInteger(result.id),
		hasHash: hashFields.some((value) => (typeof value === 'string' ? Boolean(text(value)) : value != null)),
		identity: movieReleaseIdentity(releaseName),
	}
}

function unit3dMovieEvidence(items: unknown[]): MovieLookupEvidence[] {
	return items.flatMap((item) => {
		const result = record(item)
		const attributes = record(result?.attributes)
		if (!(result && attributes)) {
			return []
		}
		const category = text(attributes.category)
		const movieId = positiveInteger(attributes.tmdb_movie_id)
		const tvId = positiveInteger(attributes.tmdb_tv_id)
		const tmdbId = positiveInteger(attributes.tmdb_id)
		const movie = !(tvId || televisionCategory.test(category)) && (movieId !== undefined || movieCategory.test(category))
		return [
			{
				hash: releaseInfoHash(attributes, result),
				tmdbId: movieId ?? tmdbId,
				movie,
				idConflict: Boolean(movieId && tmdbId && movieId !== tmdbId),
				fingerprint: unit3dReleaseFingerprint(attributes, result),
			},
		]
	})
}

function c411MovieEvidence(items: C411Item[]): MovieLookupEvidence[] {
	return items.map((item) => {
		const category = nonnegativeInteger(item.category)
		return {
			hash: canonicalInfoHash(item.infoHash ?? ''),
			tmdbId: positiveInteger(item.tmdbId),
			movie: category !== null && category >= 2000 && category < 3000,
		}
	})
}

function movieLookupResult(matching: MovieLookupEvidence[], outcome: string): { tmdbId?: number; outcome: string } {
	const movies = matching.filter(({ movie }) => movie)
	if (movies.length === 0) {
		return { outcome: 'not-movie' }
	}
	const ids = new Set(movies.flatMap(({ tmdbId }) => (tmdbId ? [tmdbId] : [])))
	if (ids.size > 1 || matching.length !== movies.length || movies.some(({ idConflict }) => idConflict)) {
		return { outcome: 'conflict' }
	}
	if (ids.size === 0) {
		return { outcome: 'no-id' }
	}
	return { outcome, tmdbId: ids.values().next().value }
}

function matchesReleaseFingerprint(fingerprint: MovieReleaseFingerprint | undefined, source: PreparedMovieLookupSource): boolean {
	if (!fingerprint || fingerprint.size !== source.size) {
		return false
	}
	const { fileCount } = fingerprint
	if (fileCount !== undefined && source.fileCount !== undefined && fileCount !== source.fileCount) {
		return false
	}
	return (
		fingerprint.name === source.name ||
		(fileCount !== undefined && fileCount === source.fileCount && sameMovieReleaseIdentity(fingerprint.identity, source.identity))
	)
}

function resolveMovieEvidence(evidence: MovieLookupEvidence[], source: PreparedMovieLookupSource, complete: boolean) {
	const verified = evidence.filter(({ hash }) => hash === source.hash)
	if (verified.length > 0) {
		return movieLookupResult(verified, 'matched')
	}
	const matching =
		complete && source.size !== undefined ? evidence.filter(({ fingerprint }) => matchesReleaseFingerprint(fingerprint, source)) : []
	if (matching.length === 0) {
		return { outcome: evidence.length > 0 ? 'unverified' : 'no-results' }
	}
	if (matching.some(({ fingerprint }) => fingerprint?.hasHash)) {
		return { outcome: 'unverified' }
	}
	const firstId = matching[0].fingerprint?.releaseId
	if (matching.length > 1 && (!firstId || matching.some(({ fingerprint }) => fingerprint?.releaseId !== firstId))) {
		return { outcome: 'conflict' }
	}
	const exactName = matching.some(({ fingerprint }) => fingerprint?.name === source.name)
	return movieLookupResult(matching, exactName ? 'matched-release' : 'matched-release-variant')
}

function trackerSearchError(error: unknown): string {
	return error instanceof Error ? error.message : 'Tracker search failed.'
}

async function searchTrackers(trackers: SearchTracker[], search: (tracker: SearchTracker) => Promise<TrackerPage>) {
	const responses = await Promise.allSettled(trackers.map(search))
	const releases: IndexedRelease[] = []
	const pages: { tracker: string; next: TrackerContinuation }[] = []
	const errors: { tracker: string; message: string }[] = []
	responses.forEach((result, index) => {
		if (result.status === 'fulfilled') {
			releases.push(...result.value.releases)
			if (result.value.next) {
				pages.push({ tracker: trackers[index].name, next: result.value.next })
			}
			if (result.value.error) {
				errors.push({ tracker: trackers[index].name, message: result.value.error })
			}
		} else {
			errors.push({
				tracker: trackers[index].name,
				message: trackerSearchError(result.reason),
			})
		}
	})
	return { releases: orderReleases(releases), errors, pages }
}

function crossSeedSearch(
	source: CrossSeedSource,
	log: SearchLog,
	query?: string,
	match?: TrackerMetadataMatch,
	resolveReference?: (tracker: SearchTracker) => Promise<Unit3dMediaReference | undefined>
) {
	const override = normalizeTrackerQuery(query ?? '')
	const traits = override ? undefined : releaseTraits(source.name)
	const name =
		override ||
		(traits
			? [traits.title, traits.year, ...traits.traits, traits.group].join(' ')
			: normalizeTrackerQuery(source.name.replace(releaseExtension, '')))
	const fallback = traits && [traits.title, traits.year, traits.group].join(' ')
	const knownHashes = new Set([source.hash, ...(source.relatedHashes ?? [])].map((hash) => hash.toLowerCase()))

	const size = nonnegativeInteger(source.size)
	function project(page: TrackerPage): TrackerPage {
		const releases = page.releases
			.filter(({ infoHash, name }) => !knownHashes.has(infoHash ?? '') && (!traits || matchesReleaseTraits(name, traits)))
			.map((release) => (size === null || release.size === null ? release : { ...release, sizeDifference: release.size - size }))
		const next = page.next
		return { releases, next: next && (async () => project(await next())) }
	}

	return async (tracker: SearchTracker) => {
		if (!(name || match)) {
			return { releases: [] }
		}
		const reference = await resolveReference?.(tracker)
		const page = project(await filterByMatch(tracker, log, match, name || undefined, name, reference))
		if (page.releases.length === 0 && !page.next && fallback && fallback !== name) {
			log('retrying with broader release name', { tracker: tracker.name, ...providerFilters(match) })
			return project(await filterByMatch(tracker, log, match, fallback, fallback, reference))
		}
		return page
	}
}

async function responseBytes(response: Response, maxBytes: number, limitMessage: string): Promise<Uint8Array> {
	if (!response.body) {
		return new Uint8Array()
	}
	const contentLength = nonnegativeInteger(response.headers.get('Content-Length'))
	if (contentLength !== null && contentLength > maxBytes) {
		await response.body.cancel()
		throw new Error(limitMessage)
	}
	const reader = response.body.getReader()
	const chunks: Uint8Array[] = []
	let size = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) {
				break
			}
			size += value.byteLength
			if (size > maxBytes) {
				await reader.cancel()
				throw new Error(limitMessage)
			}
			chunks.push(value)
		}
	} finally {
		reader.releaseLock()
	}
	const result = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		result.set(chunk, offset)
		offset += chunk.byteLength
	}
	return result
}

async function readC411Feed(response: Response) {
	try {
		const bytes = await responseBytes(response, maxFeedBytes, 'The tracker result list exceeded the size limit.')
		return parseC411Feed(new TextDecoder().decode(bytes))
	} catch {
		throw new TrackerRequestError('invalid-results', 'The tracker returned an invalid result list.')
	}
}

async function torrentBytes(response: Response): Promise<Uint8Array> {
	if (!(response.ok && response.body)) {
		await response.body?.cancel()
		throw new Error(`The torrent download returned HTTP ${response.status}.`)
	}
	const result = await responseBytes(response, maxTorrentBytes, 'The torrent file exceeds the download size limit.')
	if (result[0] !== 100 || result[result.length - 1] !== 101) {
		throw new Error('The tracker returned an invalid torrent file.')
	}
	return result
}

async function downloadAnimeZ(tracker: AnimeZTracker, url: URL, signal: AbortSignal) {
	const id = nonnegativeInteger(animeZDownloadPath.exec(url.pathname)?.[1])
	if (!id || url.search) {
		throw new Error('The AnimeZ torrent download path is invalid.')
	}
	return torrentBytes(await tracker.client.download(id, signal))
}

export function createTrackerSearch(
	env: NodeJS.ProcessEnv = process.env,
	media?: { database: DatabaseSync; findSeriesTmdbId?: (tvdbId: number) => Promise<number | undefined> }
) {
	const trackers = readTrackers(env)
	const unit3d = trackers.filter((tracker): tracker is TrackerConfig => tracker.kind === 'unit3d')
	const mediaMatches = media && unit3d.length > 0 ? createUnit3dMediaMatches(media.database, unit3d, findTrackerMedia) : undefined
	const movieLookups = new Map<string, Promise<number | undefined>>()
	const nextMovieRequestAt = new Map<string, number>()

	async function findTrackerMedia(tracker: TrackerConfig, target: Unit3dMediaTarget) {
		const traceId = randomUUID()
		const log: SearchLog = (event, fields, level) => logTrackerSearch(traceId, event, fields, level)
		const byTmdb = (tmdbId: number) =>
			projectUnit3d(tracker, log, { tmdbId, perPage: 100 }, (items) => unit3dMediaEvidence(items, target, tmdbId))
		const known = target.kind === 'movie' ? target.id : target.tmdbId
		if (known) {
			return (await byTmdb(known)).releases[0]
		}
		const byTvdb = await projectUnit3d(tracker, log, { tvdbId: target.id, perPage: 100 }, (items) => unit3dMediaEvidence(items, target))
		if (byTvdb.releases[0]) {
			return byTvdb.releases[0]
		}
		const tmdbId = await media?.findSeriesTmdbId?.(target.id)
		return tmdbId ? (await byTmdb(tmdbId)).releases[0] : undefined
	}

	function mediaReference(tracker: SearchTracker, match?: TrackerMetadataMatch | TrackerSearchTarget, tmdbId?: number) {
		if (tracker.kind !== 'unit3d' || !mediaMatches || !match) {
			return
		}
		if (match.kind === 'movie') {
			return match.tmdbId ? mediaMatches.cached(tracker, { kind: 'movie', id: match.tmdbId }) : undefined
		}
		return match.tvdbId ? mediaMatches.resolve(tracker, { kind: 'show', id: match.tvdbId, tmdbId }) : undefined
	}

	function cachedMediaReference(tracker: SearchTracker, match?: SearchMatch) {
		if (tracker.kind === 'unit3d' && match) {
			const id = match.kind === 'movie' ? match.tmdbId : match.tvdbId
			return id ? mediaMatches?.cached(tracker, { kind: match.kind === 'movie' ? 'movie' : 'show', id }) : undefined
		}
	}

	function searchOptions(match?: SearchMatch, linkedTmdbId?: number, imdbId?: string): TrackerSearchOptions {
		return {
			trackers: trackers.map(({ name }) => name),
			criteria: librarySearchCriteria(match, linkedTmdbId, imdbId),
			trackerCriteria: trackers.map((tracker) => ({
				tracker: tracker.name,
				criteria: automaticTrackerCriteria(tracker, match, cachedMediaReference(tracker, match)),
			})),
		}
	}

	function eligibleTrackers(hosts: string[]) {
		const existingHosts = hosts.map(trackerHost).filter(Boolean)
		return trackers.filter((tracker) => !existingHosts.some((host) => ownsTrackerHost(tracker, host)))
	}

	async function paceMovieLookup(tracker: TrackerConfig) {
		if (tracker.kind === 'c411') {
			return // The shared C411 transport already paces its requests.
		}
		const now = Date.now()
		const slot = Math.max(now, nextMovieRequestAt.get(tracker.name) ?? now)
		const spacing = tracker.base.hostname === 'aither.cc' ? aitherMovieLookupSpacingMs : movieLookupSpacingMs
		nextMovieRequestAt.set(tracker.name, slot + spacing)
		if (slot > now) {
			await delay(slot - now)
		}
	}

	async function runMovieLookup(tracker: TrackerConfig, source: PreparedMovieLookupSource, name: string) {
		const traceId = randomUUID()
		const log: SearchLog = (event, fields, level) => logTrackerSearch(traceId, event, fields, level)
		const evidence: MovieLookupEvidence[] = []
		let next: (() => Promise<TrackerPage<MovieLookupEvidence>>) | undefined =
			tracker.kind === 'unit3d'
				? () => projectUnit3d(tracker, log, { name }, unit3dMovieEvidence)
				: () => projectC411(tracker, log, { name, kind: 'movie' }, c411MovieEvidence)
		log('movie metadata lookup started', { tracker: tracker.name })
		try {
			let incomplete = false
			for (let page = 0; next && page < movieLookupPages; page++) {
				await paceMovieLookup(tracker)
				const result: TrackerPage<MovieLookupEvidence> = await next()
				evidence.push(...result.releases)
				next = result.next
				incomplete = result.incomplete === true
			}
			const { tmdbId, outcome } = resolveMovieEvidence(evidence, source, !(next || incomplete))
			log('movie metadata lookup finished', { tracker: tracker.name, outcome, candidates: evidence.length })
			return tmdbId
		} catch (error) {
			log('movie metadata lookup finished', { tracker: tracker.name, outcome: 'provider-failure', ...logFailure(error) }, 'warn')
			throw error
		}
	}

	function lookupMovieTmdbId(source: MovieLookupSource): Promise<number | undefined> {
		const hash = canonicalInfoHash(text(source.hash))
		const host = trackerHost(source.tracker)
		const name = normalizeTrackerQuery(text(source.name).replace(releaseExtension, ''))
		const matching = trackers.filter((tracker): tracker is TrackerConfig => tracker.kind !== 'animez' && ownsTrackerHost(tracker, host))
		if (!(hash && name) || matching.length !== 1) {
			return Promise.resolve(undefined)
		}
		const [tracker] = matching
		const identity = movieReleaseIdentity(source.name)
		const preparedSource: PreparedMovieLookupSource = {
			...source,
			hash,
			name: normalizeReleaseName(source.name),
			size: positiveInteger(source.size),
			fileCount: positiveInteger(source.fileCount),
			identity,
		}
		const query =
			tracker.kind === 'unit3d' && identity
				? [identity.titles[0], identity.year, identity.resolution, identity.group].join(' ')
				: name
		const key = JSON.stringify([tracker.name, hash, preparedSource.name, preparedSource.size, preparedSource.fileCount, identity])
		const pending = movieLookups.get(key)
		if (pending) {
			return pending
		}
		const lookup = runMovieLookup(tracker, preparedSource, query).finally(() => movieLookups.delete(key))
		movieLookups.set(key, lookup)
		return lookup
	}

	async function runSearch(
		kind: TrackerSearchTarget['kind'] | 'cross-seed' | 'torrent' | 'folder' | 'file',
		available: SearchTracker[],
		requested: readonly string[] | undefined,
		match: SearchMatch | undefined,
		search: (log: SearchLog, recordCriteria: RecordTrackerCriteria) => (tracker: SearchTracker) => Promise<TrackerPage>,
		criteria?: TrackerSearchCriteria
	) {
		const selected = requested ? available.filter(({ name }) => requested.includes(name)) : available
		const traceId = randomUUID()
		const started = performance.now()
		const log: SearchLog = (event, fields, level) => logTrackerSearch(traceId, event, fields, level)
		log('search started', {
			kind,
			...(criteria ?? providerFilters(match)),
			trackers: selected.map(({ name }) => name),
			skippedTrackers: trackers.filter((tracker) => !selected.includes(tracker)).map(({ name }) => name),
		})
		const reports = new Map<string, TrackerSearchCriteriaByTracker>()
		const result = await searchTrackers(
			selected,
			search(log, (entry) => reports.set(entry.tracker, entry))
		)
		log('search finished', {
			results: result.releases.length,
			failures: result.errors.length,
			durationMs: Math.round(performance.now() - started),
		})
		return {
			...result,
			traceId,
			criteria,
			trackerCriteria: selected.flatMap(({ name }) => reports.get(name) ?? []),
			availableTrackers: available.map(({ name }) => name),
		}
	}

	function searchAdvanced(
		kind: AdvancedSearchKind,
		criteria: TrackerSearchCriteria,
		query: string | undefined,
		fallbackName: string,
		requested?: readonly string[],
		mediaKind?: SearchMediaKind
	) {
		const fallback = kind === 'torrent' ? normalizeTorrentSearchPrefill(fallbackName) : fallbackName.replace(releaseExtension, '')
		const name = normalizeTrackerQuery(query || (hasSearchId(criteria) ? '' : fallback)) || undefined
		const category = advancedMediaKind(criteria, mediaKind)
		const hasCriteria = criteriaKeys.some((key) => criteria[key] !== undefined)
		return runSearch(
			kind,
			trackers,
			name || hasCriteria ? requested : [],
			undefined,
			(log, recordCriteria) => async (tracker) => {
				const entry = advancedTrackerCriteria(tracker, criteria)
				recordCriteria(entry)
				if (entry.unsupported) {
					const fields = entry.unsupported.map((key) => criterionLabels[key]).join(', ')
					return { releases: [], error: `This tracker does not support the selected search criteria (${fields}).` }
				}
				return searchAdvancedTracker(tracker, log, criteria, name, category)
			},
			criteria
		)
	}

	return {
		trackers: trackers.map(({ name }) => name),
		lookupMovieTmdbId,
		mediaLinks: (target: Unit3dMediaTarget) => mediaMatches?.links(target) ?? Promise.resolve([]),
		closeMediaMatches: () => mediaMatches?.close(),
		canCrossSeedTo(name: string, hosts: string[]) {
			return eligibleTrackers(hosts).some((tracker) => tracker.name === name)
		},
		searchOptions,
		searchAdvanced,
		search(target: TrackerSearchTarget, query?: string, requested?: readonly string[], tmdbId?: number) {
			return runSearch(
				target.kind,
				trackers,
				requested,
				target,
				(log, recordCriteria) => async (tracker) => {
					const reference = await mediaReference(tracker, target, tmdbId)
					recordCriteria({ tracker: tracker.name, criteria: automaticTrackerCriteria(tracker, target, reference) })
					return searchMedia(tracker, log, target, query, reference)
				},
				librarySearchCriteria(target, tmdbId, target.imdbId)
			)
		},
		searchInventoryName(kind: 'file' | 'folder', title: string, requested?: readonly string[]) {
			const name = normalizeTrackerQuery(title.replace(releaseExtension, ''))
			return runSearch(
				kind,
				trackers,
				name ? requested : [],
				undefined,
				(log) => (tracker) => filterByMatch(tracker, log, undefined, name)
			)
		},
		searchTorrent(title: string, query?: string, match?: TrackerMetadataMatch, requested?: readonly string[]) {
			const source = title.trim()
			const initial = query === undefined || query === source || query === normalizeTorrentSearchPrefill(source)
			const name = normalizeTrackerQuery(
				initial ? normalizeTorrentSearchPrefill(source.replace(releaseExtension, '')) : query.replace(releaseExtension, '')
			)
			return runSearch(
				'torrent',
				trackers,
				name || match ? requested : [],
				match,
				(log, recordCriteria) => async (tracker) => {
					const supportsId = tracker.kind === 'unit3d' || (tracker.kind === 'c411' && match?.kind === 'movie')
					const byId = match && initial && supportsId
					const reference = await mediaReference(tracker, match)
					recordCriteria({ tracker: tracker.name, criteria: automaticTrackerCriteria(tracker, match, reference) })
					return filterByMatch(
						tracker,
						log,
						match,
						byId ? undefined : name,
						tracker.kind === 'unit3d' ? name : undefined,
						reference
					)
				},
				librarySearchCriteria(match)
			)
		},
		searchCrossSeed(source: CrossSeedSource, query?: string, match?: TrackerMetadataMatch, requested?: readonly string[]) {
			return runSearch('cross-seed', eligibleTrackers(source.trackerHosts), requested, match, (log) =>
				crossSeedSearch(source, log, query, match, (tracker) => Promise.resolve(mediaReference(tracker, match)))
			)
		},
		async download(release: IndexedRelease): Promise<Uint8Array> {
			const tracker = trackers.find(({ name }) => name === release.tracker)
			if (!tracker) {
				throw new Error('The tracker is no longer configured.')
			}
			let url = trackerUrl(tracker, release.downloadUrl)
			if (!url) {
				throw new Error('The torrent download is outside the configured tracker.')
			}
			const signal = AbortSignal.timeout(requestTimeout)
			if (tracker.kind === 'animez') {
				return downloadAnimeZ(tracker, url, signal)
			}
			for (let count = 0; count <= maxRedirects; count++) {
				const response = await trackerFetch(tracker, url, 'application/x-bittorrent', signal)
				if (![301, 302, 303, 307, 308].includes(response.status)) {
					return torrentBytes(response)
				}

				await response.body?.cancel()
				url = trackerUrl(tracker, response.headers.get('Location') ?? '', url)
				if (!url) {
					throw new Error('The torrent download redirected outside the configured tracker.')
				}
			}
			throw new Error('The torrent download redirected too many times.')
		},
	}
}
