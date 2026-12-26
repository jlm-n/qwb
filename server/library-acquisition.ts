import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { posix } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

import type {
	CrossSeedSource,
	TrackerMediaTarget,
	TrackerMetadataMatch,
	TrackerRelease,
	TrackerSearchCriteria,
	TrackerSearchOptions,
	TrackerSearchResponse,
	TrackerSearchTarget,
	TrackerTargetRef,
} from '../src/types/library-acquisition.ts'
import { TRACKER_QUERY_MAX_LENGTH } from '../src/types/library-acquisition.ts'
import type { DiscoverKind, DiscoverMembership } from '../src/types/library-discover.ts'
import type { MediaEpisode } from '../src/types/library-media.ts'
import type { TorrentAddPlan } from './cross-seed-add.ts'
import { TORRENT_ID, createCrossSeedSources } from './cross-seed-sources.ts'
import type { LibraryRoot } from './library-files.ts'
import { isLibraryFolderPath, libraryFileDirectory } from './library-folder-path.ts'
import { readDay, readJsonBody } from './media-api.ts'
import { MediaCatalogError, type createMediaCatalog } from './media-catalog.ts'
import { mediaIdentityKey } from './media-identities.ts'
import type { createMediaProviders } from './media-providers.ts'
import { createMovieWatchlist } from './movie-watchlist.ts'
import { createQbittorrentAcquisition, safeMediaFolderName } from './qbittorrent-acquisition.ts'
import { createShowWatchlist } from './show-watchlist.ts'
import { createTorrentAddService } from './torrent-add-service.ts'
import {
	type IndexedRelease,
	type TrackerContinuation,
	type createTrackerSearch,
	logTrackerSearch,
	normalizeTrackerImdbId,
	orderReleases,
	trackerReleaseKey,
} from './tracker-search.ts'

const ADD_JOB = /^\/media\/add-jobs\/([\da-f-]{36})(?:\/(check|retry|cancel))?$/
const MAX_MANUAL_BYTES = 8 * 1024 * 1024
const WATCHED_TITLE = /^\/media\/watchlist\/(?:(shows)\/)?(\d+)$/
const MEDIA_KEY = /^[A-Za-z0-9_-]{1,2048}$/
const OPAQUE_ID = /^[\da-f-]{36}$/
const RESULT_TTL = 30 * 60 * 1000
const MAX_STORED_RESULTS = 2_500
const MAX_TRACKER_PAGES = 20
const MAX_STORED_CONTINUATIONS = 750
const DISCOVER_SHOW_LOOKUP_WORKERS = 4
const NO_DISCOVER_MEMBERSHIP: DiscoverMembership = { libraryKey: null, watchlisted: false }
const advancedCriteriaKeys = new Set(['tmdbId', 'tvdbId', 'imdbId', 'season', 'episode'])
const ROUTES = new Set([
	'/media/watchlist',
	'/media/watchlist/movies',
	'/media/watchlist/shows',
	'/media/cross-seed-sources',
	'/media/tracker-search',
	'/media/tracker-search-options',
	'/media/add-previews',
	'/media/adds',
	'/media/add-jobs',
	'/media/manual-add-preview',
])

type CrossSeedRef = Extract<TrackerTargetRef, { kind: 'cross-seed' }>
type TorrentRef = Extract<TrackerTargetRef, { kind: 'torrent' }>
type ShowPackRef = Extract<TrackerTargetRef, { kind: 'show' | 'season' }>
type MediaTargetRef = Extract<TrackerTargetRef, { kind: TrackerMediaTarget['kind'] }>
type MovieRef = Extract<MediaTargetRef, { kind: 'movie' }>
export type InventorySearchRef = Extract<TrackerTargetRef, { kind: 'folder' | 'file' }>
type MediaSearchContext = { kind: 'media'; ref: MediaTargetRef; target: TrackerMediaTarget }
type TorrentSearchContext = TorrentRef & { sourceSize?: number }
type DirectSearchContext = MediaSearchContext | InventorySearchRef | TorrentSearchContext | (ShowPackRef & { tvdbId: number })
type DownloadLocation = { root: LibraryRoot['id']; path: string }
type SearchContext = (DirectSearchContext | CrossSeedRef) & {
	traceId: string
}

interface Result {
	expiresAt: number
	publicRelease: TrackerRelease
	release: IndexedRelease
	context: SearchContext
}

interface SearchSession {
	context: SearchContext
	targetLabel: string
	seen: Set<string>
	expiresAt: number
}

function withoutSourceTorrent(releases: IndexedRelease[], context: SearchContext) {
	return context.kind === 'torrent' ? releases.filter(({ infoHash }) => infoHash !== context.hash) : releases
}

interface MoreResults {
	session: SearchSession
	next: TrackerContinuation
	tracker: string
	page: number
	response?: Promise<TrackerSearchResponse>
}

async function manualFile(request: IncomingMessage) {
	if (request.headers['content-type'] !== 'application/x-bittorrent') {
		throw new MediaCatalogError(415, 'Send a .torrent file.')
	}
	const chunks: Buffer[] = []
	let size = 0
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		const buffer = Buffer.from(chunk)
		size += buffer.length
		if (size > MAX_MANUAL_BYTES) {
			request.resume()
			throw new MediaCatalogError(413, 'The .torrent file exceeds 8 MiB.')
		}
		chunks.push(buffer)
	}
	return Buffer.concat(chunks)
}

function seasonFolder(folder: string, season: number, episodes: MediaEpisode[]) {
	const prefix = `${folder}/`
	const directories = new Set(
		episodes
			.filter((episode) => episode.season === season)
			.flatMap(({ files }) =>
				files.filter((file) => !file.stale && file.path.startsWith(prefix)).map(({ path }) => posix.dirname(path))
			)
	)
	if (directories.size === 1) {
		const directory = [...directories][0]
		if (directory.startsWith(prefix)) {
			return directory
		}
	}
}

function validId(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function inventoryRef(value: object, kind: InventorySearchRef['kind']): InventorySearchRef {
	if (
		'root' in value &&
		(value.root === 'movies' || value.root === 'tvshows') &&
		'path' in value &&
		isLibraryFolderPath(value.path) &&
		(kind === 'folder' || value.path !== '')
	) {
		return { kind, root: value.root, path: value.path }
	}
	throw new MediaCatalogError(400, `Select a library ${kind} to search.`)
}

function tvSearchRef(value: object, kind: 'show' | 'episode' | 'season'): ShowPackRef | Extract<MediaTargetRef, { kind: 'episode' }> {
	if ('showKey' in value && typeof value.showKey === 'string' && MEDIA_KEY.test(value.showKey)) {
		if (kind === 'show') {
			return { kind, showKey: value.showKey }
		}
		if (kind === 'episode' && 'episodeId' in value && validId(value.episodeId)) {
			return { kind, showKey: value.showKey, episodeId: value.episodeId }
		}
		if (kind === 'season' && 'season' in value && (value.season === 0 || validId(value.season))) {
			return { kind, showKey: value.showKey, season: value.season }
		}
	}
	const label = kind === 'show' ? 'TV show' : `TV show ${kind}`
	throw new MediaCatalogError(400, `Select a ${label} to search.`)
}

function movieSearchRef(value: object): MovieRef {
	const movieKey = 'movieKey' in value ? value.movieKey : undefined
	if (
		'tmdbId' in value &&
		validId(value.tmdbId) &&
		(movieKey === undefined || (typeof movieKey === 'string' && MEDIA_KEY.test(movieKey)))
	) {
		return { kind: 'movie', tmdbId: value.tmdbId, movieKey }
	}
	throw new MediaCatalogError(400, 'Select a valid Library movie.')
}

function searchRef(value: unknown): TrackerTargetRef {
	if (value && typeof value === 'object' && 'kind' in value) {
		if (value.kind === 'folder' || value.kind === 'file') {
			return inventoryRef(value, value.kind)
		}
		if (value.kind === 'movie') {
			return movieSearchRef(value)
		}
		if (value.kind === 'show' || value.kind === 'episode' || value.kind === 'season') {
			return tvSearchRef(value, value.kind)
		}
		if (
			(value.kind === 'cross-seed' || value.kind === 'torrent') &&
			'hash' in value &&
			typeof value.hash === 'string' &&
			TORRENT_ID.test(value.hash)
		) {
			return { kind: value.kind, hash: value.hash.toLowerCase() }
		}
	}
	throw new MediaCatalogError(400, 'Select a movie, TV show, episode, season, torrent, or library file or folder.')
}

function readQuery(value: unknown) {
	if (value === undefined || value === null) {
		return
	}
	if (typeof value !== 'string' || value.length > TRACKER_QUERY_MAX_LENGTH) {
		throw new MediaCatalogError(400, `Enter a search query of up to ${TRACKER_QUERY_MAX_LENGTH} characters.`)
	}
	return value.trim() || undefined
}

function readTrackerSelection(value: unknown): string[] | undefined {
	if (value === undefined) {
		return
	}
	if (!Array.isArray(value) || value.length === 0 || !value.every((name) => typeof name === 'string' && name.trim())) {
		throw new MediaCatalogError(400, 'Select one or more trackers to search.')
	}
	return [...new Set(value.map((name: string) => name.trim()))]
}

function readCriterionNumber(value: unknown, label: string, allowZero = false) {
	if (value === undefined) {
		return
	}
	if (!(validId(value) || (allowZero && value === 0))) {
		throw new MediaCatalogError(400, `Enter a valid ${label}.`)
	}
	return value as number
}

function readSearchCriteria(value: unknown): TrackerSearchCriteria | undefined {
	if (value === undefined) {
		return
	}
	const input = objectBody(value)
	if (Object.keys(input).some((key) => !advancedCriteriaKeys.has(key))) {
		throw new MediaCatalogError(400, 'Unknown advanced search criterion.')
	}
	const imdbId = normalizeTrackerImdbId(input.imdbId)
	if (input.imdbId !== undefined && imdbId === undefined) {
		throw new MediaCatalogError(400, 'Enter a valid IMDb ID.')
	}
	return {
		tmdbId: readCriterionNumber(input.tmdbId, 'TMDB ID'),
		tvdbId: readCriterionNumber(input.tvdbId, 'TVDB ID'),
		imdbId,
		season: readCriterionNumber(input.season, 'season number', true),
		episode: readCriterionNumber(input.episode, 'episode number', true),
	}
}

function objectBody(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new MediaCatalogError(400, 'Send a JSON request object.')
	}
	return value as Record<string, unknown>
}

function requestId(value: unknown) {
	if (typeof value !== 'string' || !OPAQUE_ID.test(value)) {
		throw new MediaCatalogError(400, 'Select a tracker release or download preview.')
	}
	return value
}

function publicRelease(
	{ tracker, name, size, seeders, completed, detailsUrl, sizeDifference }: IndexedRelease,
	context: SearchContext
): TrackerRelease {
	const sourceSize = context.kind === 'torrent' ? context.sourceSize : undefined
	const difference = sourceSize !== undefined && size !== null && size > 0 ? size - sourceSize : sizeDifference
	return { id: randomUUID(), tracker, name, size, seeders, completed, detailsUrl, sizeDifference: difference }
}

function label(target: TrackerSearchTarget) {
	if (target.kind === 'episode') {
		return `${target.title} S${String(target.season).padStart(2, '0')}E${String(target.episode).padStart(2, '0')}`
	}
	if (target.kind === 'season') {
		return `${target.title} ${target.season === 0 ? 'Specials' : `S${String(target.season).padStart(2, '0')}`}`
	}
	if (target.kind === 'show') {
		return `${target.title} (all seasons)`
	}
	return target.year ? `${target.title} (${target.year})` : target.title
}

function sameMedia(previous: TrackerMediaTarget, current: TrackerMediaTarget) {
	if (previous.kind === 'episode' && current.kind === 'episode') {
		return previous.tvdbId === current.tvdbId && previous.season === current.season && previous.episode === current.episode
	}
	return previous.kind === 'movie' && current.kind === 'movie' && previous.tmdbId === current.tmdbId
}

export function createLibraryAcquisition(
	database: DatabaseSync,
	catalog: ReturnType<typeof createMediaCatalog>,
	providers: ReturnType<typeof createMediaProviders>,
	roots: LibraryRoot[],
	qbUrl: URL,
	apiKey: string,
	trackerSearch: ReturnType<typeof createTrackerSearch>,
	onAdded: (plan: TorrentAddPlan, releaseName: string, verified?: boolean) => void,
	isOccupied: (plan: Pick<TorrentAddPlan, 'hash' | 'paths'>) => boolean | Promise<boolean>,
	findInventoryTitle: (target: InventorySearchRef) => string | undefined
) {
	const watchlist = createMovieWatchlist(database, providers.tmdb, catalog)
	const showWatchlist = createShowWatchlist(database, catalog)
	const sources = createCrossSeedSources(qbUrl, apiKey)
	const qb = createQbittorrentAcquisition(qbUrl, apiKey)
	const adds = createTorrentAddService(
		database,
		qb,
		roots,
		onAdded,
		isOccupied,
		async (hash, tracker) => {
			const source = await sources.get(hash)
			if (!trackerSearch.canCrossSeedTo(tracker, source.trackerHosts)) {
				throw new MediaCatalogError(409, 'The source torrent already uses this tracker or the tracker is no longer configured.')
			}
		},
		{ onMediaAdded: (hash, metadata) => catalog.recordTorrentMatch(hash, metadata) }
	)
	const results = new Map<string, Result>()
	const continuations = new Map<string, MoreResults>()

	function discoverMovieMembership(id: number): DiscoverMembership {
		return { libraryKey: catalog.discoverLibraryKey('movie', id) ?? null, watchlisted: Boolean(watchlist.get(id)) }
	}

	function discoverShowMembership(tvdbId: number | undefined): DiscoverMembership {
		if (!validId(tvdbId)) {
			return NO_DISCOVER_MEMBERSHIP
		}
		const libraryKey = catalog.discoverLibraryKey('show', tvdbId)
		return { libraryKey: libraryKey ?? null, watchlisted: libraryKey !== undefined && showWatchlist.has(tvdbId) }
	}

	function knownDiscoverShows() {
		const watched = showWatchlist.ids()
		const tvdbIds = new Map<number, number | null>()
		let hasUnmappedShows = false
		for (const { tvdbId, tmdbId, libraryKey } of catalog.discoverShows()) {
			if (validId(tmdbId)) {
				// Resolve conflicting mappings from TMDB itself when a lookup is available.
				tvdbIds.set(tmdbId, tvdbIds.has(tmdbId) ? null : tvdbId)
			} else if (libraryKey || watched.has(tvdbId)) {
				hasUnmappedShows = true
			}
		}
		return { tvdbIds, hasUnmappedShows }
	}

	async function discoverMembership(
		kind: DiscoverKind,
		ids: readonly number[],
		signal?: AbortSignal
	): Promise<ReadonlyMap<number, DiscoverMembership>> {
		if (kind === 'movie') {
			return new Map(ids.map((id) => [id, discoverMovieMembership(id)]))
		}
		const { tvdbIds, hasUnmappedShows } = knownDiscoverShows()
		const memberships = new Map<number, DiscoverMembership>()
		const pending = new Set<number>()
		for (const id of ids) {
			const tvdbId = tvdbIds.get(id)
			if (validId(tvdbId)) {
				memberships.set(id, discoverShowMembership(tvdbId))
			} else if (tvdbId === null || hasUnmappedShows) {
				pending.add(id)
			} else {
				memberships.set(id, NO_DISCOVER_MEMBERSHIP)
			}
		}
		const lookup = providers.tmdb?.seriesTvdbId
		if (lookup) {
			const queue = pending.values()
			const resolveMembership = async () => {
				for (const id of queue) {
					if (signal?.aborted) {
						return
					}
					try {
						memberships.set(id, discoverShowMembership(await lookup(id)))
					} catch {
						// Leave this status unresolved when TMDB is unavailable.
					}
				}
			}
			await Promise.all(Array.from({ length: Math.min(DISCOVER_SHOW_LOOKUP_WORKERS, pending.size) }, resolveMembership))
		}
		return memberships
	}

	function discoverWatchlistAvailable(kind: DiscoverKind) {
		return kind === 'movie' ? Boolean(providers.tmdb) : Boolean(providers.tvdb && providers.tmdb?.seriesTvdbId)
	}

	async function discoverTvdbId(tmdbId: number) {
		const known = knownDiscoverShows().tvdbIds.get(tmdbId)
		if (validId(known)) {
			return known
		}
		const lookup = providers.tmdb?.seriesTvdbId
		if (!lookup) {
			throw new MediaCatalogError(503, 'Configure TMDB to identify TV shows from Discover.')
		}
		let id: number | undefined
		try {
			id = await lookup(tmdbId)
		} catch {
			throw new MediaCatalogError(502, 'Could not verify this series on TMDB.')
		}
		if (!validId(id)) {
			throw new MediaCatalogError(404, 'TMDB has no TVDB match for this series.')
		}
		return id
	}

	async function addDiscoverToWatchlist(kind: DiscoverKind, id: number): Promise<DiscoverMembership> {
		if (!validId(id)) {
			throw new MediaCatalogError(400, 'Select a valid TMDB title.')
		}
		if (kind === 'movie') {
			if (!watchlist.get(id)) {
				await watchlist.add(id)
			}
			return discoverMovieMembership(id)
		}
		if (!providers.tvdb) {
			throw new MediaCatalogError(503, 'Configure TVDB to add shows from Discover.')
		}
		const tvdbId = await discoverTvdbId(id)
		if (!showWatchlist.has(tvdbId) || catalog.discoverLibraryKey('show', tvdbId) === undefined) {
			await showWatchlist.add(tvdbId)
		}
		catalog.rememberDiscoverShow(tvdbId, id)
		return discoverShowMembership(tvdbId)
	}

	function detailMovie(key: string, tmdbId: number) {
		const { kind, metadata } = catalog.detail(key).title
		if (kind !== 'movie' || metadata?.id !== tmdbId) {
			throw new MediaCatalogError(404, 'This movie is no longer available for the matched title.')
		}
		return metadata
	}

	function movieMetadata({ tmdbId, movieKey }: MovieRef) {
		if (movieKey !== undefined) {
			return detailMovie(movieKey, tmdbId)
		}
		const match = catalog.titles('movie').titles.find(({ metadata }) => metadata?.id === tmdbId)
		const metadata = watchlist.get(tmdbId)?.metadata ?? match?.metadata
		if (!metadata) {
			throw new MediaCatalogError(404, 'Add this movie to the watchlist or match it in the library first.')
		}
		return metadata
	}

	function resolveTarget(ref: MediaTargetRef, forDownload = false): TrackerMediaTarget {
		if (ref.kind === 'episode') {
			return resolveEpisode(ref, forDownload)
		}
		const metadata = movieMetadata(ref)
		return {
			kind: 'movie',
			title: metadata.title,
			aliases: metadata.aliases,
			imdbId: metadata.imdbId,
			year: metadata.year,
			tmdbId: metadata.id,
			folder: '',
			metadata: { kind: 'movie', tmdbId: metadata.id },
		}
	}

	function resolveEpisode(ref: Extract<MediaTargetRef, { kind: 'episode' }>, forDownload: boolean): TrackerMediaTarget {
		const { title, episodes } = catalog.detail(ref.showKey)
		const episode = episodes.find(({ id }) => id === ref.episodeId)
		if (!(title.kind === 'show' && title.metadata && episode)) {
			throw new MediaCatalogError(404, 'This episode is no longer available for the matched show.')
		}
		const tvdbId = title.metadata.id
		const folder = forDownload ? catalog.downloadFolder('show', tvdbId) : undefined
		const absoluteNumber = episode.absoluteNumber ?? (episode.season === 1 ? episode.number : undefined)
		return {
			kind: 'episode',
			title: title.metadata.title,
			aliases: title.metadata.aliases,
			imdbId: title.metadata.imdbId,
			year: title.metadata.year,
			tvdbId,
			season: episode.season,
			episode: episode.number,
			absoluteEpisodes: absoluteNumber === undefined ? undefined : [absoluteNumber],
			folder: folder ?? '',
			seasonFolder: folder ? seasonFolder(folder, episode.season, episodes) : undefined,
			metadata: { kind: 'episode', tvdbId, season: episode.season, episode: episode.number },
		}
	}

	function resolveSeason(ref: Extract<ShowPackRef, { kind: 'season' }>): Extract<TrackerSearchTarget, { kind: 'season' }> {
		const { title, episodes } = catalog.detail(ref.showKey)
		const seasonEpisodes = episodes.filter(({ season }) => season === ref.season)
		if (!(title.kind === 'show' && title.metadata && seasonEpisodes.length > 0)) {
			throw new MediaCatalogError(404, 'This season is no longer available for the matched show.')
		}
		return {
			kind: 'season',
			title: title.metadata.title,
			aliases: title.metadata.aliases,
			imdbId: title.metadata.imdbId,
			year: title.metadata.year,
			tvdbId: title.metadata.id,
			season: ref.season,
			absoluteEpisodes: seasonEpisodes.flatMap(({ absoluteNumber, number }) => absoluteNumber ?? (ref.season === 1 ? [number] : [])),
		}
	}

	function resolveShow(ref: Extract<ShowPackRef, { kind: 'show' }>): Extract<TrackerSearchTarget, { kind: 'show' }> {
		const { title, episodes } = catalog.detail(ref.showKey)
		if (!(title.kind === 'show' && title.metadata)) {
			throw new MediaCatalogError(404, 'This TV show is no longer available with a TVDB match.')
		}
		const today = new Date().toISOString().slice(0, 10)
		const regularEpisodes = episodes.filter(({ season, airDate }) => season > 0 && (airDate === null || airDate <= today))
		const seasons = [...new Set(regularEpisodes.map(({ season }) => season))].sort((a, b) => a - b)
		const absoluteEpisodes = regularEpisodes.map(
			({ season, absoluteNumber, number }) => absoluteNumber ?? (season === 1 ? number : undefined)
		)
		return {
			kind: 'show',
			title: title.metadata.title,
			aliases: title.metadata.aliases,
			imdbId: title.metadata.imdbId,
			year: title.metadata.year,
			tvdbId: title.metadata.id,
			seasons,
			absoluteEpisodes: absoluteEpisodes.length > 0 && absoluteEpisodes.every(validId) ? absoluteEpisodes : undefined,
		}
	}

	function resolveShowPack(ref: ShowPackRef) {
		return ref.kind === 'show' ? resolveShow(ref) : resolveSeason(ref)
	}

	function cacheReleases(releases: IndexedRelease[], session: SearchSession) {
		const now = Date.now()
		for (const [id, result] of results) {
			if (result.expiresAt <= now) {
				results.delete(id)
			}
		}
		const projected: TrackerRelease[] = []
		for (const release of withoutSourceTorrent(releases, session.context)) {
			const key = trackerReleaseKey(release)
			if (session.seen.has(key)) {
				continue
			}
			session.seen.add(key)
			const entry = publicRelease(release, session.context)
			const oldestId = results.keys().next().value
			if (oldestId && results.size >= MAX_STORED_RESULTS) {
				results.delete(oldestId)
			}
			results.set(entry.id, { expiresAt: session.expiresAt, publicRelease: entry, release, context: session.context })
			projected.push(entry)
		}
		return projected
	}

	function storeContinuation(session: SearchSession, tracker: string, page: number, next: TrackerContinuation) {
		for (const [id, entry] of continuations) {
			if (entry.session.expiresAt <= Date.now()) {
				continuations.delete(id)
			}
		}
		while (continuations.size >= MAX_STORED_CONTINUATIONS) {
			const oldest = continuations.keys().next()
			if (oldest.done) {
				break
			}
			continuations.delete(oldest.value)
		}
		const id = randomUUID()
		continuations.set(id, { session, tracker, next, page })
		return { tracker, id }
	}

	function moreResults(id: string) {
		const entry = continuations.get(id)
		if (!entry || entry.session.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This search has expired. Run the tracker search again.')
		}
		const { session, tracker, page } = entry
		entry.response ??= entry
			.next()
			.then(({ releases, next, error }) => ({
				targetLabel: session.targetLabel,
				traceId: session.context.traceId,
				releases: cacheReleases(orderReleases(releases), session),
				errors: error ? [{ tracker, message: error }] : [],
				more: next && page < MAX_TRACKER_PAGES ? [storeContinuation(session, tracker, page + 1, next)] : [],
			}))
			.catch((error: unknown) => {
				entry.response = undefined
				throw new MediaCatalogError(502, error instanceof Error ? error.message : 'Could not load more releases for this tracker.')
			})
		return entry.response
	}

	function crossSeedMatch(source: CrossSeedSource): TrackerMetadataMatch | undefined {
		const matches = [source.hash, ...(source.relatedHashes ?? [])].flatMap((hash) => catalog.trackerMatch(hash) ?? [])
		const [first, ...others] = matches
		if (!first) {
			return
		}
		if (first.kind === 'movie') {
			return others.every((match) => match.kind === 'movie' && match.tmdbId === first.tmdbId) ? first : undefined
		}
		const episodes = others.filter((match) => match.kind === 'episode')
		if (episodes.length !== others.length || episodes.some(({ tvdbId }) => tvdbId !== first.tvdbId)) {
			return
		}
		if (episodes.some(({ season }) => season !== first.season)) {
			return { kind: 'episode', tvdbId: first.tvdbId }
		}
		return { ...first, episode: episodes.every(({ episode }) => episode === first.episode) ? first.episode : undefined }
	}

	function inventoryTitle(ref: InventorySearchRef) {
		const title = findInventoryTitle(ref)
		if (!title) {
			throw new MediaCatalogError(404, `This ${ref.kind} is no longer available in the library inventory.`)
		}
		return title
	}

	function torrentMatchMetadata(match?: TrackerMetadataMatch) {
		if (!match) {
			return
		}
		const key = match.kind === 'movie' ? mediaIdentityKey('movie', match.tmdbId) : mediaIdentityKey('show', match.tvdbId)
		try {
			return catalog.detail(key).title.metadata ?? undefined
		} catch (error) {
			if (!(error instanceof MediaCatalogError) || error.status !== 404) {
				throw error
			}
		}
	}

	function searchOptions(ref: TrackerTargetRef): TrackerSearchOptions {
		if (ref.kind === 'torrent') {
			const match = catalog.trackerMatch(ref.hash)
			const metadata = torrentMatchMetadata(match)
			return trackerSearch.searchOptions(match, metadata?.tmdbId, metadata?.imdbId)
		}
		if (ref.kind === 'folder' || ref.kind === 'file' || ref.kind === 'cross-seed') {
			return trackerSearch.searchOptions()
		}
		if (ref.kind === 'movie') {
			return trackerSearch.searchOptions({ kind: 'movie', tmdbId: ref.tmdbId }, undefined, movieMetadata(ref).imdbId)
		}
		const { metadata } = catalog.detail(ref.showKey).title
		const target = ref.kind === 'episode' ? resolveTarget(ref) : resolveShowPack(ref)
		return trackerSearch.searchOptions(target, metadata?.tmdbId, metadata?.imdbId)
	}

	async function searchTorrent(ref: TorrentRef, query?: string, trackers?: string[], criteria?: TrackerSearchCriteria) {
		const [source] = await qb.listTorrentEntries([ref.hash], { includeTotalSize: true }).catch(() => {
			throw new MediaCatalogError(502, 'Could not load the selected torrent from qBittorrent.')
		})
		if (!source) {
			throw new MediaCatalogError(404, 'The selected torrent is no longer in qBittorrent.')
		}
		const match = catalog.trackerMatch(ref.hash)
		const result = criteria
			? await trackerSearch.searchAdvanced(
					'torrent',
					criteria,
					query,
					source.name,
					trackers,
					match && (match.kind === 'movie' ? 'movie' : 'tv')
				)
			: await trackerSearch.searchTorrent(source.name, query, match, trackers)
		return searchResponse(result, { ...ref, sourceSize: source.totalSize, traceId: result.traceId }, source.name)
	}

	function searchMediaTarget(
		target: TrackerSearchTarget,
		tmdbId?: number,
		query?: string,
		trackers?: string[],
		criteria?: TrackerSearchCriteria
	) {
		return criteria
			? trackerSearch.searchAdvanced(target.kind, criteria, query, target.title, trackers, target.kind === 'movie' ? 'movie' : 'tv')
			: trackerSearch.search(target, query, trackers, tmdbId)
	}

	async function searchIndexed(ref: InventorySearchRef, query?: string, trackers?: string[], criteria?: TrackerSearchCriteria) {
		const title = inventoryTitle(ref)
		const result = criteria
			? await trackerSearch.searchAdvanced(ref.kind, criteria, query, title, trackers)
			: await trackerSearch.searchInventoryName(ref.kind, query ?? title, trackers)
		return searchResponse(result, { ...ref, traceId: result.traceId }, title)
	}

	async function searchForCrossSeed(ref: CrossSeedRef, query?: string, trackers?: string[], criteria?: TrackerSearchCriteria) {
		if (criteria) {
			throw new MediaCatalogError(400, 'Advanced criteria are available in Find torrents and Find alternatives.')
		}
		const source = await sources.get(ref.hash)
		const result = await trackerSearch.searchCrossSeed(source, query, crossSeedMatch(source), trackers)
		return searchResponse(result, { ...ref, traceId: result.traceId }, source.name)
	}

	async function search(
		ref: TrackerTargetRef,
		query?: string,
		trackers?: string[],
		criteria?: TrackerSearchCriteria
	): Promise<TrackerSearchResponse> {
		if (trackerSearch.trackers.length === 0) {
			throw new MediaCatalogError(503, 'Configure tracker credentials on the server to find torrents.')
		}
		if (ref.kind === 'cross-seed') {
			return searchForCrossSeed(ref, query, trackers, criteria)
		}
		if (ref.kind === 'torrent') {
			return searchTorrent(ref, query, trackers, criteria)
		}
		if (ref.kind === 'folder' || ref.kind === 'file') {
			return searchIndexed(ref, query, trackers, criteria)
		}
		const tmdbId = 'showKey' in ref ? catalog.detail(ref.showKey).title.metadata?.tmdbId : undefined
		if (ref.kind === 'season' || ref.kind === 'show') {
			const target = resolveShowPack(ref)
			const result = await searchMediaTarget(target, tmdbId, query, trackers, criteria)
			return searchResponse(result, { ...ref, tvdbId: target.tvdbId, traceId: result.traceId }, label(target))
		}
		const target = resolveTarget(ref)
		const result = await searchMediaTarget(target, tmdbId, query, trackers, criteria)
		return searchResponse(result, { kind: 'media', ref, target, traceId: result.traceId }, label(target))
	}

	function searchResponse(result: Awaited<ReturnType<typeof trackerSearch.search>>, context: SearchContext, targetLabel: string) {
		const session: SearchSession = { context, targetLabel, seen: new Set(), expiresAt: Date.now() + RESULT_TTL }
		return {
			targetLabel,
			traceId: result.traceId,
			trackers: result.availableTrackers,
			criteria: result.criteria,
			trackerCriteria: result.trackerCriteria,
			releases: cacheReleases(result.releases, session),
			errors: result.errors,
			more: result.pages.map(({ tracker, next }) => storeContinuation(session, tracker, 2, next)),
		}
	}

	function download(release: IndexedRelease) {
		return trackerSearch.download(release).catch(() => {
			throw new MediaCatalogError(502, 'Could not download the torrent file from this tracker.')
		})
	}

	function matchedTarget({ ref, target }: MediaSearchContext, forDownload: boolean) {
		const current = resolveTarget(ref, forDownload)
		if (!sameMedia(target, current)) {
			throw new MediaCatalogError(409, 'The library match changed. Search for this title again.')
		}
		return current
	}

	function showDownloadLocation(tvdbId: number, title: string): DownloadLocation {
		return { root: 'tvshows', path: catalog.downloadFolder('show', tvdbId) ?? safeMediaFolderName(title) }
	}

	function mediaDownloadTarget(context: MediaSearchContext): { metadata?: TrackerMetadataMatch; location?: DownloadLocation } {
		const { metadata, title } = matchedTarget(context, false)
		const location = metadata?.kind === 'episode' ? showDownloadLocation(metadata.tvdbId, title) : undefined
		return { metadata, location }
	}

	function directDownloadTarget(context: DirectSearchContext): {
		metadata?: TrackerMetadataMatch
		location?: DownloadLocation | 'normalize'
	} {
		if (context.kind === 'torrent') {
			return { location: 'normalize' }
		}
		if (context.kind === 'folder' || context.kind === 'file') {
			inventoryTitle(context)
			const path = context.kind === 'file' ? libraryFileDirectory(context.path) : context.path
			return { location: { root: context.root, path } }
		}
		if (context.kind === 'season' || context.kind === 'show') {
			const { tvdbId, season, title } = resolveShowPack(context)
			if (tvdbId !== context.tvdbId) {
				throw new MediaCatalogError(409, `The library match changed. Search for this ${context.kind} again.`)
			}
			return { metadata: { kind: 'episode', tvdbId, season }, location: showDownloadLocation(tvdbId, title) }
		}
		return mediaDownloadTarget(context)
	}

	async function prepareDestination({ context, publicRelease, release }: Result, confirmationId?: string) {
		if (context.kind === 'cross-seed') {
			return adds.prepareCrossSeed(publicRelease, context.hash, await download(release), context.traceId)
		}
		if (confirmationId) {
			const { metadata, location } = directDownloadTarget(context)
			return adds.prepareDefault(publicRelease, await download(release), context.traceId, confirmationId, metadata, location)
		}
		if (context.kind !== 'media' || context.ref.kind === 'movie') {
			throw new MediaCatalogError(409, 'Use Add stopped to add this release.')
		}
		const target = matchedTarget(context, true)
		return adds.prepare(publicRelease, target, await download(release), context.traceId)
	}

	async function prepare(id: string, direct = false) {
		const result = results.get(id)
		if (!result || result.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This release is unavailable. Run the tracker search again.')
		}
		const { context, release } = result
		if (direct && context.kind === 'cross-seed') {
			throw new MediaCatalogError(409, 'Preview the cross-seed to verify its source files before adding it.')
		}
		const { traceId } = context
		const fields = { tracker: release.tracker, kind: context.kind, resultId: id }
		const action = direct ? 'download' : 'preview'
		logTrackerSearch(traceId, `${action} requested`, fields)
		try {
			const preview = await prepareDestination(result, direct ? id : undefined)
			logTrackerSearch(traceId, `${action} destination ready`, { ...fields, previewId: preview.id, existing: preview.existing })
			return preview
		} catch (error) {
			logTrackerSearch(
				traceId,
				`${action} preparation failed`,
				{ ...fields, status: error instanceof MediaCatalogError ? error.status : 500 },
				'warn'
			)
			throw error
		}
	}

	function changeWatchlist(method: string | undefined, [, kind, rawId]: RegExpExecArray) {
		const id = Number(rawId)
		const watched = kind === 'shows' ? showWatchlist : watchlist
		if (!validId(id)) {
			throw new MediaCatalogError(400, kind === 'shows' ? 'Select a valid TVDB series.' : 'Select a valid TMDB movie.')
		}
		if (method === 'PUT') {
			return watched.add(id)
		}
		if (method === 'DELETE') {
			return watched.remove(id)
		}
		throw new MediaCatalogError(405, 'Method not allowed for this media endpoint.')
	}

	function handleJob(method: string | undefined, [, id, action]: RegExpExecArray) {
		if (method === 'GET' && !action) {
			return adds.job(id)
		}
		if (method === 'POST' && (action === 'check' || action === 'retry' || action === 'cancel')) {
			return adds.recover(id, action)
		}
		throw new MediaCatalogError(405, 'Method not allowed for this media endpoint.')
	}

	async function prepareManual(request: IncomingMessage, query: URLSearchParams) {
		const name = query.get('name') ?? ''
		const savePath = query.get('savePath') ?? ''
		const layout = query.get('layout')
		const start = query.get('start')
		if (
			!name ||
			name.length > 255 ||
			savePath.length > 4096 ||
			(layout !== 'Original' && layout !== 'Subfolder' && layout !== 'NoSubfolder') ||
			(start !== '0' && start !== '1')
		) {
			throw new MediaCatalogError(400, 'Enter a destination and layout for the .torrent file.')
		}
		return adds.prepareManual(await manualFile(request), { name, savePath, layout, start: start === '1' })
	}

	async function handle(request: IncomingMessage, url: URL) {
		const job = ADD_JOB.exec(url.pathname)
		if (job) {
			return handleJob(request.method, job)
		}
		const watched = WATCHED_TITLE.exec(url.pathname)
		if (watched) {
			return changeWatchlist(request.method, watched)
		}
		switch (`${request.method} ${url.pathname}`) {
			case 'GET /media/add-jobs':
				return adds.listJobs()
			case 'POST /media/manual-add-preview':
				return prepareManual(request, url.searchParams)
			case 'GET /media/watchlist':
				return watchlist.list(trackerSearch.trackers)
			case 'GET /media/watchlist/shows':
				return showWatchlist.list(trackerSearch.trackers, readDay(url.searchParams.get('today')))
			case 'GET /media/watchlist/movies': {
				const query = readQuery(url.searchParams.get('q'))
				if (!query) {
					throw new MediaCatalogError(400, 'Enter a movie title to search TMDB.')
				}
				return watchlist.search(query)
			}
			case 'GET /media/cross-seed-sources':
				return { sources: await sources.list(), trackers: trackerSearch.trackers }
			case 'POST /media/tracker-search-options': {
				const body = objectBody(await readJsonBody(request))
				return searchOptions(searchRef(body.target))
			}
			case 'POST /media/tracker-search': {
				const body = objectBody(await readJsonBody(request))
				return body.continuationId !== undefined
					? moreResults(requestId(body.continuationId))
					: search(
							searchRef(body.target),
							readQuery(body.query),
							readTrackerSelection(body.trackers),
							readSearchCriteria(body.criteria)
						)
			}
			case 'POST /media/add-previews': {
				const body = objectBody(await readJsonBody(request))
				return prepare(requestId(body.resultId))
			}
			case 'POST /media/adds': {
				const body = objectBody(await readJsonBody(request))
				if (body.resultId !== undefined) {
					const id = requestId(body.resultId)
					return adds.addRelease(id, () => prepare(id, true))
				}
				return adds.add(requestId(body.previewId))
			}
			default:
				throw new MediaCatalogError(405, 'Method not allowed for this media endpoint.')
		}
	}

	return {
		crossSeedAvailable: trackerSearch.trackers.length > 0,
		discoverMembership,
		discoverWatchlistAvailable,
		addDiscoverToWatchlist,
		start: adds.resumeJobs,
		forgetWatchedShow(id: number) {
			showWatchlist.forget(id)
		},
		async close() {
			await Promise.all([adds.close(), watchlist.close(), showWatchlist.close()])
		},
		matches: (pathname: string) => ROUTES.has(pathname) || WATCHED_TITLE.test(pathname) || ADD_JOB.test(pathname),
		async respond(request: IncomingMessage, url: URL) {
			try {
				return { status: 200, body: await handle(request, url) }
			} catch (error) {
				if (error instanceof MediaCatalogError) {
					return { status: error.status, body: { error: error.message } }
				}
				process.stderr.write('[library acquisition] Unexpected request error\n')
				return { status: 500, body: { error: 'Could not complete the media request.' } }
			}
		},
	}
}
