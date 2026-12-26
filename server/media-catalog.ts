import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { indexedFileSize } from '../src/lib/libraryFileSize.ts'
import type { GlobalSearchTitle } from '../src/types/global-search.ts'
import type { TrackerMetadataMatch } from '../src/types/library-acquisition.ts'
import type { LibraryShowDeleteResult } from '../src/types/library-folder-actions.ts'
import type { LibraryFile, LibraryRefreshStatus, LibraryRootId, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type {
	MediaCalendarEpisode,
	MediaCalendarResponse,
	MediaCandidate,
	MediaCatalogState,
	MediaKind,
	MediaMatchReview,
	MediaTitle,
	MediaTitleDetail,
	MediaTitlesResponse,
	MediaTrackerLink,
	ProviderEpisode,
	TvShowHeader,
	TvdbLanguageChangeResult,
	TvdbLanguageSettings,
} from '../src/types/library-media.ts'
import { searchEntry } from './global-search.ts'
import { libraryFileDirectory, libraryFolderContainsFile } from './library-folder-path.ts'
import { createMediaIdentities, mediaIdentityKey, observedMediaKind } from './media-identities.ts'
import {
	type MediaGroup,
	type MediaTorrentFile,
	buildEpisodes,
	chooseMatch,
	collectMediaGroups,
	episodeNameAmbiguity,
	getTorrentStatus,
	indexMediaCandidates,
	indexMediaTorrentFiles,
	isMediaVideo,
	labeledEpisodeRelease,
	legacyShowFolder,
	localFileEvidence,
	movieFolderObservationKey,
	movieMatchCandidates,
	movieMembers,
	movieTorrentEvidence,
	normalizedTitle,
	parseEpisode,
	parseMovieRelease,
	rankMovieCandidates,
} from './media-matching.ts'
import type { MediaProvider, createMediaProviders } from './media-providers.ts'
import { type MovieTrackerSource, indexMovieTrackerSources } from './movie-tracker-sources.ts'
import { createTvShowHeaders } from './tv-show-headers.ts'
import type { Unit3dMediaTarget } from './unit3d-media-matches.ts'

type Providers = ReturnType<typeof createMediaProviders>
type ProviderName = keyof Providers
type MovieTrackerLookup = (source: MovieTrackerSource) => Promise<number | undefined>

interface Match {
	metadata: MediaCandidate | null
	candidates: MediaCandidate[]
	episodes: ProviderEpisode[]
	checkedAt: number
	tvdbLanguage?: string | null
	matchReview?: MediaMatchReview
	reviewCandidateId?: number
}

interface MatchSaveOptions {
	restoredShow?: string
	titleRefresh?: { header?: TvShowHeader }
	deferRebuild?: boolean
}

interface MediaInventory {
	files: LibraryFile[]
	torrentFiles: MediaTorrentFile[]
	readyRoots: ReadonlySet<LibraryRootId>
	torrentHealthy: boolean
	torrentStale?: boolean
	resetTorrentEvidence?: boolean
	removedTorrentHashes?: ReadonlySet<string>
	refreshMetadata?: boolean
	unreadablePaths?: Partial<Record<LibraryRootId, string[]>>
}

export interface MetadataRefreshResult {
	checked: boolean
	error?: string
}

type MetadataRefreshWork = (force: boolean, maximumAge: number | null) => Promise<MetadataRefreshResult>
type MetadataRefreshMode = 'due' | 'scheduled' | 'force'
const METADATA_PROVIDERS = ['tmdb', 'tvdb'] as const
type MetadataRefreshSource = ProviderName | 'watchlist'
type MetadataErrors = Partial<Record<MetadataRefreshSource, string>>
type ProviderRefreshTimes = Record<ProviderName, number | null>

interface MetadataSnapshot {
	lastRefreshedAt: number | null
	errors: MetadataErrors
	providerRefreshedAt?: ProviderRefreshTimes
}

interface TitleRefresh {
	provider: ProviderName
	requests: Map<number | undefined, Promise<MediaTitleDetail>>
	last: Promise<MediaTitleDetail>
}

interface TrackerGroupEvidence {
	files: LibraryFile[]
	members: MediaTorrentFile[]
}

interface CatalogGroup extends MediaGroup {
	observationKeys: string[]
}

interface MatchedShowGroup {
	group: CatalogGroup
	episodes: ReadonlyMap<string, ProviderEpisode>
}

const PROVIDERS = { movie: 'tmdb', show: 'tvdb' } as const
const MEDIA_ROOTS = { movie: 'movies', show: 'tvshows' } as const
const MEDIA_LABELS = { movie: { title: 'movie', list: 'Movies' }, show: { title: 'TV show', list: 'TV Shows' } } as const
const METADATA_TTL = 6 * 60 * 60 * 1000
const ERROR_RETRY_DELAY = 5 * 60 * 1000
const CANDIDATE_LIMIT = 12
const INTERNAL_TITLE_HYPHEN = /(?<=\p{L})[-\u2010\u2011](?=\p{L})/gu

function metadataErrors(errors: MetadataErrors, provider?: ProviderName) {
	const messages = provider === 'tmdb' ? [errors.tmdb, errors.watchlist] : provider === 'tvdb' ? [errors.tvdb] : Object.values(errors)
	return [...new Set(messages.filter(Boolean))].join(' ') || null
}

function recordRefreshError(errors: MetadataErrors, source: MetadataRefreshSource, result: MetadataRefreshResult | undefined) {
	if (result?.checked) {
		if (result.error) {
			errors[source] = result.error
		} else {
			delete errors[source]
		}
	}
}

function metadataFreshness(checkedAt: number | null, maximumAge = METADATA_TTL) {
	return {
		lastRefreshedAt: checkedAt === null ? null : new Date(checkedAt).toISOString(),
		stale: checkedAt === null || Date.now() >= checkedAt + maximumAge,
	}
}

function torrentLinkKey(link: LibraryTorrentLink) {
	return `${link.hash.toLowerCase()}:${link.index}`
}

function mergeObservation(entry: CatalogGroup, observed?: MediaGroup) {
	if (!observed) {
		return
	}
	entry.files.push(...observed.files)
	entry.folders = [...new Set([...(entry.folders ?? []), ...(observed.folders ?? [])])].sort()
	entry.folder = entry.folders[0] ?? ''
	entry.knownTitles = [...new Set([...(entry.knownTitles ?? []), observed.title, ...(observed.knownTitles ?? [])])]
}

function catalogGroup(
	key: string,
	kind: MediaKind,
	observationKey: string,
	observed?: MediaGroup,
	metadata?: MediaCandidate | null
): CatalogGroup {
	const title = observed?.title ?? metadata?.title ?? ''
	const folders = observed?.folders ?? []
	return {
		key,
		kind,
		title,
		year: observed?.year ?? metadata?.year ?? null,
		folder: folders[0] ?? '',
		folders: [...folders],
		knownTitles: [...new Set([title, ...(observed?.knownTitles ?? [])])],
		files: [...(observed?.files ?? [])],
		observationKeys: [observationKey],
	}
}

export class MediaCatalogError extends Error {
	readonly status: number

	constructor(status: number, message: string) {
		super(message)
		this.status = status
	}
}

function upstreamStatus(error: unknown): number | undefined {
	if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
		return error.status
	}
}

function upstreamRetryDelay(error: unknown) {
	if (typeof error === 'object' && error !== null && 'retryAfterMs' in error && typeof error.retryAfterMs === 'number') {
		return Math.max(ERROR_RETRY_DELAY, error.retryAfterMs)
	}
	return ERROR_RETRY_DELAY
}

function providerError(name: ProviderName, error: unknown) {
	const label = name === 'tmdb' ? 'TMDB' : 'TVDB'
	if (error instanceof Error && error.name === 'TimeoutError') {
		return `${label} metadata lookup timed out.`
	}
	const status = upstreamStatus(error)
	return status ? `${label} returned HTTP ${status}.` : `${label} metadata is temporarily unavailable.`
}

function sameNames(previous: MediaCandidate | undefined, next: MediaCandidate) {
	return (
		previous?.title === next.title &&
		previous.year === next.year &&
		previous.aliases.length === next.aliases.length &&
		previous.aliases.every((alias, index) => alias === next.aliases[index])
	)
}

function sameEpisodeLabels(previous: ProviderEpisode[] | undefined, next: ProviderEpisode[]) {
	return (
		previous?.length === next.length &&
		previous.every(({ season, number, title, aliases = [] }, index) => {
			const episode = next[index]
			const nextAliases = episode.aliases ?? []
			return (
				season === episode.season &&
				number === episode.number &&
				title === episode.title &&
				aliases.length === nextAliases.length &&
				aliases.every((alias, aliasIndex) => alias === nextAliases[aliasIndex])
			)
		})
	)
}

function includesAirDate(date: string | null, from: string | null, to: string | null) {
	return date !== null && (from === null || date >= from) && (to === null || date <= to)
}

function needsPoster(match: Match | undefined): match is Match & { metadata: MediaCandidate } {
	return Boolean(match?.metadata && match.metadata.posterUrl === undefined)
}

function storedMediaMetadata(kind: MediaKind, { metadata, candidates }: Match, previous?: MediaCandidate): MediaCandidate | null {
	if (!metadata) {
		return null
	}
	// TVDB's series details can omit remote IDs already reported by a search record.
	const searchMatch = kind === 'show' ? candidates.find(({ id }) => id === metadata.id) : undefined
	const imdbId = metadata.imdbId ?? (kind === 'show' ? (previous?.imdbId ?? searchMatch?.imdbId) : undefined)
	const tmdbId = metadata.tmdbId ?? (kind === 'show' ? (previous?.tmdbId ?? searchMatch?.tmdbId) : undefined)
	return { ...metadata, posterUrl: metadata.posterUrl ?? null, ...(imdbId && { imdbId }), ...(tmdbId && { tmdbId }) }
}

function movieSearchTitles(title: string, knownTitles: string[] = []) {
	const unique = new Map<string, string>()
	for (const value of [title, ...knownTitles]) {
		const name = normalizedTitle(value)
		if (name && !unique.has(name)) {
			unique.set(name, value)
		}
	}
	return [...unique.values()]
}

function movieObservation(key: string) {
	try {
		const [kind, folder, title, year]: unknown[] = JSON.parse(Buffer.from(key, 'base64url').toString('utf8'))
		if (kind === 'movie' && typeof folder === 'string' && typeof title === 'string' && (year === null || typeof year === 'number')) {
			return { folder, title, year }
		}
	} catch {
		// Importing an older database can leave nonstandard observation keys.
	}
}

function compatibleYears(a: number | null, b: number | null) {
	return a === null || b === null || a === b
}

function compatibleMovieName(names: ReadonlySet<string>, metadata: MediaCandidate, sameYear: boolean) {
	return [metadata.title, ...metadata.aliases].some(
		(name) => names.has(normalizedTitle(name)) || (sameYear && names.has(normalizedTitle(name.replace(INTERNAL_TITLE_HYPHEN, ''))))
	)
}

async function searchMovieCandidates(group: MediaGroup, provider: MediaProvider, query?: string) {
	const lookup = query ? parseMovieRelease(query) : group
	const movie = { ...lookup, title: lookup.title || group.title, year: lookup.year ?? group.year }
	const titles = movieSearchTitles(movie.title, movie.knownTitles)
	if (query || titles.length !== 1) {
		const results = await Promise.all(titles.map((title) => provider.search(title)))
		return rankMovieCandidates(movie, results.flat())
	}
	const { year } = movie
	const results = await provider.search(titles[0], year ?? undefined)
	if (year !== null && !results.some((candidate) => candidate.year === year)) {
		return rankMovieCandidates(movie, [...results, ...(await provider.search(titles[0]))])
	}
	return rankMovieCandidates(movie, results)
}

function movieMatchReview(year: number | null, candidates: MediaCandidate[], eligibleCount?: number): MediaMatchReview {
	if (year === null) {
		return { reason: 'missing-year' }
	}
	if (candidates.length === 0) {
		return { reason: 'no-candidates', sameYearCount: 0 }
	}
	const sameYearCount =
		eligibleCount ?? new Set(candidates.filter((candidate) => candidate.year === year).map((candidate) => candidate.id)).size
	if (sameYearCount === 0) {
		return { reason: 'no-same-year', sameYearCount }
	}
	// Legacy searches can have one same-year candidate and still have declined to select it.
	return { reason: sameYearCount === 1 ? 'title-conflict' : 'multiple-same-year', sameYearCount }
}

function savedMovieMatchReview(group: MediaGroup, match: Match | undefined, metadata: MediaCandidate | null): MediaMatchReview | undefined {
	if (group.kind !== 'movie' || !match || metadata) {
		return undefined
	}
	if (match.matchReview) {
		return match.matchReview
	}
	const review = movieMatchReview(group.year, match.candidates)
	return review.reason === 'multiple-same-year' && match.candidates.length >= CANDIDATE_LIMIT ? { reason: review.reason } : review
}

function selectRefreshedMatch(group: MediaGroup, candidates: MediaCandidate[], previous?: Match) {
	const candidate = previous?.metadata ?? chooseMatch(group, candidates) ?? null
	if (candidate && candidate.id === previous?.reviewCandidateId && previous.matchReview) {
		return { candidate: null, matchReview: previous.matchReview, reviewCandidateId: candidate.id }
	}
	const matchReview =
		group.kind === 'movie' && !candidate
			? movieMatchReview(group.year, candidates, movieMatchCandidates(group, candidates).length)
			: undefined
	return { candidate, matchReview }
}

function tvdbLanguageChanged(group: MediaGroup, match: Match | undefined, language: string | null) {
	return group.kind === 'show' && Boolean(match?.metadata) && (match?.tvdbLanguage ?? null) !== language
}

function providerTitleArgs(id: number, language: string | null): [id: number, language?: string] {
	return language === null ? [id] : [id, language]
}

function trackerGroupEvidence(
	group: MediaGroup,
	metadata: MediaCandidate | null | undefined,
	members: MediaTorrentFile[],
	hasHash: (link: LibraryTorrentLink) => boolean
): TrackerGroupEvidence {
	const files = group.files.filter((file) => !file.stale && file.torrents.some(hasHash))
	const inFolder = members.filter(
		(member) => group.folder !== '' && member.root === MEDIA_ROOTS[group.kind] && member.path.startsWith(`${group.folder}/`)
	)
	if (group.kind === 'movie' && metadata) {
		const matched = new Set(movieMembers(metadata, inFolder))
		return { files, members: inFolder.filter(({ torrent }) => matched.has(torrent)) }
	}
	return { files, members: inFolder }
}

function trackerEpisodeScope(
	paths: string[],
	members: MediaTorrentFile[],
	indexes: Set<number>,
	episodes: ProviderEpisode[]
): Pick<Extract<TrackerMetadataMatch, { kind: 'episode' }>, 'season' | 'episode'> {
	if (members.some(({ torrent }) => !indexes.has(torrent.index))) {
		return {}
	}
	const listed = new Set(episodes.map(({ season, number }) => `${season}:${number}`))
	const coordinates = paths.map((path) => parseEpisode(path).coordinates)
	if (coordinates.some((entries) => entries.length === 0 || entries.some(({ season, number }) => !listed.has(`${season}:${number}`)))) {
		return {}
	}
	const all = coordinates.flat()
	const first = all[0]
	if (!first || all.some(({ season }) => season !== first.season)) {
		return {}
	}
	return all.every(({ number }) => number === first.number) ? { season: first.season, episode: first.number } : { season: first.season }
}

export function createMediaCatalog(
	database: DatabaseSync,
	providers: Providers,
	lookupMovieTmdbId?: MovieTrackerLookup,
	refreshIntervals: Partial<Record<ProviderName, number>> = {},
	loadTrackerLinks?: (target: Unit3dMediaTarget) => Promise<MediaTrackerLink[]>
) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS media_matches (
			entry_key TEXT PRIMARY KEY,
			match_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS media_metadata_refresh (
			id INTEGER PRIMARY KEY CHECK(id = 1),
			status_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS media_removed_shows (
			entry_key TEXT PRIMARY KEY,
			show_key TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS media_tvdb_languages (
			tvdb_id INTEGER PRIMARY KEY,
			language TEXT NOT NULL
		);
	`)
	const select = database.prepare('SELECT entry_key, match_json FROM media_matches')
	const upsert = database.prepare(`
		INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)
		ON CONFLICT(entry_key) DO UPDATE SET match_json = excluded.match_json
	`)
	const matches = new Map(select.all().map((row) => [String(row.entry_key), JSON.parse(String(row.match_json)) as Match]))
	// Keep the original table so existing TV show removals are preserved.
	const removedRows = database.prepare('SELECT entry_key, show_key FROM media_removed_shows').all()
	const removedTitles = new Map(removedRows.map((row) => [String(row.entry_key), String(row.show_key)]))
	const recordRemoved = database.prepare(`
		INSERT INTO media_removed_shows (entry_key, show_key) VALUES (?, ?)
		ON CONFLICT(entry_key) DO UPDATE SET show_key = excluded.show_key
	`)
	const restoreRemoved = database.prepare('DELETE FROM media_removed_shows WHERE show_key = ?')
	const storedRefresh = database.prepare('SELECT status_json FROM media_metadata_refresh WHERE id = 1').get()
	const saveRefresh = database.prepare(`
		INSERT INTO media_metadata_refresh (id, status_json) VALUES (1, ?)
		ON CONFLICT(id) DO UPDATE SET status_json = excluded.status_json
	`)
	const legacyTimes: ProviderRefreshTimes = { tmdb: null, tvdb: null }
	let legacyRefresh = 0
	for (const [key, { checkedAt }] of matches) {
		const kind = observedMediaKind(key)
		legacyRefresh = Math.max(legacyRefresh, checkedAt || 0)
		if (kind && checkedAt) {
			const provider = PROVIDERS[kind]
			legacyTimes[provider] = Math.max(legacyTimes[provider] ?? 0, checkedAt)
		}
	}
	const snapshot: MetadataSnapshot = storedRefresh
		? (JSON.parse(String(storedRefresh.status_json)) as MetadataSnapshot)
		: { lastRefreshedAt: legacyRefresh || null, errors: {}, providerRefreshedAt: legacyTimes }
	let metadataSnapshot = {
		...snapshot,
		providerRefreshedAt: snapshot.providerRefreshedAt ?? { tmdb: snapshot.lastRefreshedAt, tvdb: snapshot.lastRefreshedAt },
	}
	const saveLanguage = database.prepare(`
		INSERT INTO media_tvdb_languages (tvdb_id, language) VALUES (?, ?)
		ON CONFLICT(tvdb_id) DO UPDATE SET language = excluded.language
	`)
	const clearLanguage = database.prepare('DELETE FROM media_tvdb_languages WHERE tvdb_id = ?')
	const storedLanguages = database.prepare('SELECT tvdb_id, language FROM media_tvdb_languages').all()
	const tvdbLanguages = new Map(storedLanguages.map((row) => [Number(row.tvdb_id), String(row.language)]))
	let languageRequest = 0
	const savedLanguageRequests = new Map<number, number>()
	const identities = createMediaIdentities(database)
	const showHeaders = createTvShowHeaders(database, providers.tvdb?.showHeader)
	const details = new Map<string, MediaTitleDetail>()
	const episodeLabels = new Map<string, ReturnType<typeof labeledEpisodeRelease> | null>()
	const episodeIndexes = new WeakMap<ProviderEpisode[], ReadonlyMap<string, ProviderEpisode>>()
	const manualChanges = new Map<string, symbol>()
	const titleRefreshes = new Map<string, TitleRefresh>()
	const addingShows = new Map<number, Promise<MediaTitleDetail>>()
	const retryAfter: Partial<Record<ProviderName, number>> = {}
	const retryGroupAfter = new Map<string, number>()
	let inventory: MediaInventory = { files: [], torrentFiles: [], readyRoots: new Set(), torrentHealthy: false }
	let observedGroups = new Map<string, MediaGroup>()
	let movieTrackerSources: ReturnType<typeof indexMovieTrackerSources> | undefined
	let groups = new Map<string, MediaGroup>()
	let catalogGroups = new Map<string, CatalogGroup>()
	let searchEntries: Promise<ReturnType<typeof searchEntry>[]> | undefined
	const observationKinds = new Map<string, MediaKind>()
	const primaryMovieKeys = new Set<string>()
	let movieObservationAliases = new Map<string, string>()
	let watchlist: readonly MediaCandidate[] = []
	let refreshMovieReleases: MetadataRefreshWork | undefined
	let torrentFiles = identities.evidence
	let torrentIndex: ReturnType<typeof indexMediaTorrentFiles> | undefined
	const candidateIndexes: Partial<Record<MediaKind, ReturnType<typeof indexMediaCandidates>>> = {}
	let staleTorrentLinks = new Set(identities.evidence.map(({ torrent }) => torrentLinkKey(torrent)))
	const refreshTasks = new Map<ProviderName, Promise<void>>()
	const queuedRefreshes = new Map<ProviderName, MetadataRefreshMode>()
	let removingTitle: string | undefined
	let closed = false

	function canonicalKey(kind: MediaKind, key: string) {
		const metadata = matches.get(key)?.metadata
		return metadata ? mediaIdentityKey(kind, metadata.id) : key
	}

	function visibleObservation(kind: MediaKind, key: string, canonical = canonicalKey(kind, key)) {
		return !(removedTitles.has(key) || removedTitles.has(canonical))
	}

	function visibleCatalogObservation(kind: MediaKind, key: string, canonical: string) {
		const supported = kind !== 'movie' || primaryMovieKeys.has(key) || observedGroups.get(key)?.kind === 'movie'
		return supported && visibleObservation(kind, key, canonical)
	}

	function titleObservationKey(key: string) {
		return movieObservationAliases.get(key) ?? key
	}

	function globalRefreshPending(provider?: ProviderName) {
		return provider ? refreshTasks.has(provider) || queuedRefreshes.has(provider) : refreshTasks.size > 0 || queuedRefreshes.size > 0
	}

	function refreshInterval(provider: ProviderName) {
		return refreshIntervals[provider] ?? METADATA_TTL
	}

	function refreshStatus(provider?: ProviderName): LibraryRefreshStatus {
		const { lastRefreshedAt, errors, providerRefreshedAt } = metadataSnapshot
		const freshness = provider
			? metadataFreshness(providerRefreshedAt[provider], refreshInterval(provider))
			: metadataFreshness(lastRefreshedAt)
		const error = metadataErrors(errors, provider)
		const hasUnprocessedTitles = [...groups.values()].some(({ key, kind }) => {
			const source = PROVIDERS[kind]
			return (!provider || provider === source) && providers[source] && !matches.has(key) && visibleObservation(kind, key)
		})
		return {
			running: globalRefreshPending(provider),
			lastRefreshedAt: freshness.lastRefreshedAt,
			stale: Boolean(error) || freshness.stale || hasUnprocessedTitles,
			error,
		}
	}

	function state(provider?: ProviderName): MediaCatalogState {
		const { tmdb, tvdb, watchlist } = metadataSnapshot.errors
		const errors = { tmdb: [tmdb, watchlist].filter(Boolean).join(' ') || undefined, tvdb }
		return {
			refreshing: globalRefreshPending(provider),
			providers: { tmdb: Boolean(providers.tmdb), tvdb: Boolean(providers.tvdb) },
			errors,
		}
	}

	function migrateMatch(key: string, kind: MediaKind, match?: Match) {
		observationKinds.set(key, kind)
		if (kind === 'movie' && !primaryMovieKeys.has(key)) {
			const folder = movieObservation(key)?.folder
			if (!folder || folder.includes('/') || movieFolderObservationKey(folder) !== key) {
				return
			}
			primaryMovieKeys.add(key)
		}
		if (!match?.metadata) {
			return
		}
		const identityKey = mediaIdentityKey(kind, match.metadata.id)
		const existing = identities.get(identityKey)
		if (!existing || existing.checkedAt < match.checkedAt) {
			const { metadata, episodes, checkedAt, tvdbLanguage } = match
			identities.save(identityKey, { metadata, episodes, checkedAt, tvdbLanguage })
		}
	}

	for (const [key, match] of matches) {
		const kind = observedMediaKind(key)
		if (kind) {
			migrateMatch(key, kind, match)
		}
	}

	function movieAliasObservation(group: MediaGroup, key: string) {
		const observation = movieObservation(key)
		if (!(removedTitles.has(key) || observedGroups.has(key)) && observation?.folder.split('/')[0] === group.folder) {
			return observation
		}
	}

	function compatibleLegacyMovieMatch(group: MediaGroup, names: ReadonlySet<string>) {
		const byId = new Map<number, Match>()
		for (const key of group.legacyMovieKeys ?? []) {
			const match = matches.get(key)
			const metadata = match?.metadata
			if (
				!(match && metadata && movieAliasObservation(group, key)) ||
				removedTitles.has(mediaIdentityKey('movie', metadata.id)) ||
				!compatibleYears(group.year, metadata.year) ||
				!compatibleMovieName(names, metadata, group.year !== null && group.year === metadata.year)
			) {
				continue
			}
			const previous = byId.get(metadata.id)
			if (!previous || match.checkedAt > previous.checkedAt) {
				byId.set(metadata.id, match)
			}
		}
		return byId.size === 1 ? byId.values().next().value : undefined
	}

	function recoverMovieMatch(group: MediaGroup, names: ReadonlySet<string>) {
		if (matches.has(group.key) || manualChanges.has(group.key)) {
			return
		}
		const recovered = compatibleLegacyMovieMatch(group, names)
		if (!recovered?.metadata) {
			return
		}
		const canonical = identities.get(mediaIdentityKey('movie', recovered.metadata.id))
		const match = canonical && canonical.checkedAt > recovered.checkedAt ? { ...recovered, ...canonical } : recovered
		save([group.key], 'movie', match, { deferRebuild: true })
	}

	function migrateMovieObservations() {
		movieObservationAliases = new Map()
		for (const group of observedGroups.values()) {
			const keys = group.legacyMovieKeys
			if (!keys || group.kind !== 'movie' || !visibleObservation('movie', group.key)) {
				continue
			}
			const names = new Set([group.title, ...(group.knownTitles ?? [])].map(normalizedTitle))
			recoverMovieMatch(group, names)
			for (const key of keys) {
				if (redirectsMovieAlias(group, names, key)) {
					movieObservationAliases.set(key, group.key)
				}
			}
		}
	}

	function redirectsMovieAlias(group: MediaGroup, names: ReadonlySet<string>, key: string) {
		const observation = movieAliasObservation(group, key)
		if (!observation) {
			return false
		}
		const matched = matches.get(key)?.metadata
		return matched
			? matched.id === matches.get(group.key)?.metadata?.id
			: names.has(observation.title) && compatibleYears(observation.year, group.year)
	}

	function confirmedFolderOwner(group: MediaGroup, file: LibraryFile) {
		const owner = legacyShowFolder(file.path)
		const metadata = owner && matches.get(owner.key)?.metadata
		if (!(owner && owner.key !== group.key && metadata && chooseMatch(group, [metadata]))) {
			return
		}
		const { taggedTitle } = parseEpisode(file.path)
		if (!taggedTitle || chooseMatch({ ...group, ...taggedTitle }, [metadata])) {
			return owner
		}
	}

	function consolidateNestedShows() {
		const merged = new Map(observedGroups)
		const changed = new Set<string>()
		for (const group of observedGroups.values()) {
			if (group.kind !== 'show' || matches.get(group.key)?.metadata || removedTitles.has(group.key) || manualChanges.has(group.key)) {
				continue
			}
			const remaining = group.files.filter((file) => {
				const owner = confirmedFolderOwner(group, file)
				if (!owner) {
					return true
				}
				let combined = merged.get(owner.key)
				if (!(combined && changed.has(owner.key))) {
					combined = { ...(combined ?? owner), files: [...(combined?.files ?? [])] }
					merged.set(owner.key, combined)
					changed.add(owner.key)
				}
				combined.files.push(file)
				combined.folders = [...new Set([...(combined.folders ?? []), owner.folder])]
				return false
			})
			if (remaining.length === group.files.length) {
				continue
			}
			if (remaining.length === 0) {
				merged.delete(group.key)
				continue
			}
			const folders = (group.folders ?? []).filter((folder) => remaining.some(({ path }) => path.startsWith(`${folder}/`)))
			merged.set(group.key, { ...group, folder: folders[0] ?? '', folders, files: remaining })
		}
		return merged
	}

	function episodeRelease(path: string) {
		const previous = episodeLabels.get(path)
		if (previous !== undefined) {
			return previous
		}
		const release = labeledEpisodeRelease(path) ?? null
		episodeLabels.set(path, release)
		return release
	}

	function episodeIndex(episodes: ProviderEpisode[]) {
		const existing = episodeIndexes.get(episodes)
		if (existing) {
			return existing
		}
		const indexed = new Map(episodes.map((episode) => [`${episode.season}:${episode.number}`, episode]))
		episodeIndexes.set(episodes, indexed)
		return indexed
	}

	function allConfirmedShows() {
		const confirmed = new Map<number, MediaCandidate>()
		for (const [key, kind] of observationKinds) {
			const metadata = matches.get(key)?.metadata
			if (kind === 'show' && metadata && !confirmed.has(metadata.id)) {
				const canonical = identities.get(mediaIdentityKey(kind, metadata.id))?.metadata ?? metadata
				confirmed.set(metadata.id, canonical)
			}
		}
		return indexMediaCandidates([...confirmed.values()]).byName
	}

	function conflictsWithTorrentMatch(file: LibraryFile, id: number, episode: ProviderEpisode) {
		return file.torrents.some(({ hash }) => {
			const match = identities.getTorrentMatch(hash)
			return (
				match &&
				(match.kind !== 'episode' ||
					match.tvdbId !== id ||
					(match.season !== undefined && match.season !== episode.season) ||
					(match.episode !== undefined && match.episode !== episode.number))
			)
		})
	}

	function misfiledEpisodeTarget(
		file: LibraryFile,
		source: MatchedShowGroup,
		shows: ReadonlyMap<number, MatchedShowGroup>,
		byName: ReturnType<typeof allConfirmedShows>
	) {
		const release = episodeRelease(file.path)
		if (!release || source.episodes.has(release.coordinate)) {
			return
		}
		const named = byName.get(release.show)
		const fits = [...(named ?? [])].filter(([, year]) => release.year === null || release.year === year)
		if (fits.length !== 1) {
			return
		}
		const [[id]] = fits
		const target = shows.get(id)
		const episode = target?.episodes.get(release.coordinate)
		if (
			episode &&
			[episode.title, ...(episode.aliases ?? [])].some((label) => release.label === normalizedTitle(label)) &&
			!conflictsWithTorrentMatch(file, id, episode)
		) {
			return target?.group
		}
	}

	function reassignMisfiledEpisodes(next: Map<string, CatalogGroup>) {
		const shows = new Map<number, MatchedShowGroup>()
		for (const group of next.values()) {
			const identity = group.kind === 'show' && identities.get(group.key)
			if (identity) {
				shows.set(identity.metadata.id, { group, episodes: episodeIndex(identity.episodes) })
			}
		}
		const byName = allConfirmedShows()
		const reassigned = new Map<CatalogGroup, LibraryFile[]>()
		for (const source of shows.values()) {
			source.group.files = source.group.files.filter((file) => {
				const target = misfiledEpisodeTarget(file, source, shows, byName)
				if (!target) {
					return true
				}
				const moved = reassigned.get(target) ?? []
				moved.push(file)
				reassigned.set(target, moved)
				return false
			})
		}
		for (const [target, moved] of reassigned) {
			target.files.push(...moved)
		}
	}

	function preferredFolderForFile(path: string, folders: Map<string, CatalogGroup | null>): string {
		let folder = libraryFileDirectory(path)
		while (folder && !folders.has(folder)) {
			folder = libraryFileDirectory(folder)
		}
		return folder
	}

	function acceptsPreferredFolderFile(group: CatalogGroup, owner: CatalogGroup, file: LibraryFile) {
		const { taggedTitle } = parseEpisode(file.path)
		const metadata = identities.get(owner.key)?.metadata
		return !taggedTitle || Boolean(metadata && chooseMatch({ ...group, ...taggedTitle }, [metadata]))
	}

	function assignGroupFilesToPreferredFolders(
		group: CatalogGroup,
		byFolder: Map<string, CatalogGroup | null>,
		claimed: Map<CatalogGroup, LibraryFile[]>
	) {
		const matched = identities.get(group.key)
		const previousCount = group.files.length
		group.files = group.files.filter((file) => {
			const folder = preferredFolderForFile(file.path, byFolder)
			const owner = byFolder.get(folder)
			if (!owner || (owner !== group && (matched || !acceptsPreferredFolderFile(group, owner, file)))) {
				return true
			}
			owner.folders = [...new Set([...(owner.folders ?? []), folder])]
			owner.folder ||= folder
			if (owner === group) {
				return true
			}
			const files = claimed.get(owner) ?? []
			files.push(file)
			claimed.set(owner, files)
			return false
		})
		return !matched && group.files.length < previousCount
	}

	function preferredShowFolders(shows: Iterable<CatalogGroup>) {
		const byFolder = new Map<string, CatalogGroup | null>()
		for (const group of shows) {
			const folder = group.kind === 'show' && identities.preferredFolder(group.key)
			if (folder) {
				byFolder.set(folder, byFolder.has(folder) ? null : group)
			}
		}
		return byFolder
	}

	function assignPreferredShowFolders(next: Map<string, CatalogGroup>) {
		const byFolder = preferredShowFolders(next.values())
		if (byFolder.size === 0) {
			return
		}
		const claimed = new Map<CatalogGroup, LibraryFile[]>()
		for (const group of next.values()) {
			if (group.kind !== 'show' || !assignGroupFilesToPreferredFolders(group, byFolder, claimed)) {
				continue
			}
			if (group.files.length === 0) {
				next.delete(group.key)
				continue
			}
			group.folders = group.folders?.filter((folder) => group.files.some(({ path }) => libraryFolderContainsFile(folder, path)))
			group.folder = group.folders?.[0] ?? ''
		}
		for (const [owner, files] of claimed) {
			owner.files.push(...files)
		}
	}

	function ensureShowFolderAvailable(key: string, folder: string) {
		for (const other of catalogGroups.values()) {
			if (
				other.kind === 'show' &&
				other.key !== key &&
				(identities.preferredFolder(other.key) === folder || (identities.get(other.key) && other.folders?.includes(folder)))
			) {
				throw new MediaCatalogError(409, 'This folder is already assigned to another TV show.')
			}
		}
	}

	function validatePreferredFolder(group: CatalogGroup, folder: string | null, allowNewShowFolder: boolean) {
		if (!identities.get(group.key)) {
			throw new MediaCatalogError(409, 'Match this title before choosing a preferred folder.')
		}
		if (folder !== null && !(allowNewShowFolder && group.kind === 'show') && !group.folders?.includes(folder)) {
			throw new MediaCatalogError(400, 'Choose a folder observed for this title.')
		}
		if (folder && group.kind === 'show') {
			ensureShowFolderAvailable(group.key, folder)
		}
	}

	function rebuildGroups() {
		groups = consolidateNestedShows()
		const next = new Map<string, CatalogGroup>()
		for (const [key, kind] of observationKinds) {
			const observed = groups.get(key)
			const metadata = matches.get(key)?.metadata
			const id = metadata ? mediaIdentityKey(kind, metadata.id) : key
			if (!((observed || metadata) && visibleCatalogObservation(kind, key, id))) {
				continue
			}
			const existing = next.get(id)
			if (existing) {
				existing.observationKeys.push(key)
				mergeObservation(existing, observed)
				continue
			}
			next.set(id, catalogGroup(id, kind, key, observed, metadata))
		}
		reassignMisfiledEpisodes(next)
		assignPreferredShowFolders(next)
		catalogGroups = next
		searchEntries = undefined
		candidateIndexes.movie = undefined
		candidateIndexes.show = undefined
		details.clear()
	}

	function persistMatch(keys: string[], identityKey: string | null, match: Match, { restoredShow, titleRefresh }: MatchSaveOptions) {
		const { metadata, episodes, checkedAt, tvdbLanguage } = match
		const encoded = JSON.stringify(match)
		database.exec('SAVEPOINT save_media_match')
		try {
			for (const key of keys) {
				upsert.run(key, encoded)
			}
			if (restoredShow) {
				restoreRemoved.run(restoredShow)
			}
			if (titleRefresh && !storedRefresh) {
				// Preserve the legacy global timestamp before changing a title's checkedAt.
				saveRefresh.run(JSON.stringify(metadataSnapshot))
			}
			if (identityKey && metadata) {
				if (titleRefresh?.header) {
					showHeaders.save(metadata.id, titleRefresh.header)
				}
				identities.save(identityKey, { metadata, episodes, checkedAt, tvdbLanguage })
			}
			database.exec('RELEASE save_media_match')
		} catch (error) {
			database.exec('ROLLBACK TO save_media_match; RELEASE save_media_match')
			throw error
		}
	}

	function save(keys: string[], kind: MediaKind, match: Match, options: MatchSaveOptions = {}) {
		const { restoredShow } = options
		const identityKey = match.metadata && mediaIdentityKey(kind, match.metadata.id)
		const previous = identityKey ? identities.get(identityKey) : undefined
		const metadata = storedMediaMetadata(kind, match, previous?.metadata)
		const groupChanged = keys.some((key) => matches.get(key)?.metadata?.id !== metadata?.id)
		const namesChanged = metadata && !sameNames(previous?.metadata, metadata)
		const episodeLabelsChanged = metadata && kind === 'show' && !sameEpisodeLabels(previous?.episodes, match.episodes)
		const updated = { ...match, metadata }
		persistMatch(keys, identityKey, updated, options)
		searchEntries = undefined
		for (const key of keys) {
			observationKinds.set(key, kind)
			matches.set(key, updated)
			details.delete(identityKey ?? key)
		}
		if (restoredShow) {
			clearRemovalMarkers(restoredShow)
		}
		if (!options.deferRebuild && (groupChanged || namesChanged || episodeLabelsChanged || restoredShow)) {
			rebuildGroups()
		}
	}

	function trackerLinks(kind: MediaKind, metadata: MediaCandidate | null) {
		return (metadata && loadTrackerLinks?.({ kind, id: metadata.id, tmdbId: metadata.tmdbId })) || Promise.resolve([])
	}

	function refreshTrackerLinks(kind: MediaKind, metadata: MediaCandidate | null) {
		trackerLinks(kind, metadata).catch(() => {
			process.stderr.write('[library metadata] Could not store tracker links for the matched title.\n')
		})
	}

	function observedMatch(group: MediaGroup) {
		const match = matches.get(group.key)
		const canonical = match?.metadata && identities.get(mediaIdentityKey(group.kind, match.metadata.id))
		return match && canonical ? { ...match, ...canonical, tvdbLanguage: canonical.tvdbLanguage } : match
	}

	function* episodeSearchEntries(show: GlobalSearchTitle, episodes: ProviderEpisode[], names: string[]) {
		const { key: showKey, title: showTitle, posterUrl } = show
		for (const { id, title, season, number, airDate, aliases } of episodes) {
			const code = `S${String(season).padStart(2, '0')}E${String(number).padStart(2, '0')}`
			yield searchEntry({ kind: 'episode', showKey, showTitle, episodeId: id, title, season, number, airDate, posterUrl }, [
				code,
				`${showTitle} ${code}`,
				`${season}x${String(number).padStart(2, '0')}`,
				...names,
				...(aliases ?? []),
			])
		}
	}

	function* watchlistSearchEntries(groups: ReadonlyMap<string, CatalogGroup>, movies: readonly MediaCandidate[]) {
		for (const { id, title, year, posterUrl, aliases } of movies) {
			if (!groups.has(mediaIdentityKey('movie', id))) {
				yield searchEntry({ kind: 'movie', watchlistId: id, title, year, posterUrl: posterUrl ?? null }, [
					...(aliases ?? []),
					year?.toString() ?? '',
				])
			}
		}
	}

	function* catalogSearchEntries() {
		const currentGroups = catalogGroups
		const currentWatchlist = watchlist
		for (const group of currentGroups.values()) {
			const { key, kind } = group
			const identity = identities.get(key)
			const metadata = identity?.metadata ?? matches.get(group.observationKeys[0])?.metadata
			const title = metadata?.title ?? group.title
			const year = metadata?.year ?? group.year
			const posterUrl = metadata?.posterUrl ?? null
			const names = [...new Set([...(metadata?.aliases ?? []), group.title, ...(group.knownTitles ?? [])])]
			const result = { kind, key, title, year, posterUrl }
			yield searchEntry(result, [...names, year?.toString() ?? ''])
			if (kind === 'show' && identity) {
				yield* episodeSearchEntries(result, identity.episodes, names)
			}
		}
		yield* watchlistSearchEntries(currentGroups, currentWatchlist)
	}

	async function collectSearchEntries() {
		const entries: ReturnType<typeof searchEntry>[] = []
		for (const entry of catalogSearchEntries()) {
			entries.push(entry)
			if (entries.length % 2048 === 0) {
				await setImmediate()
			}
		}
		return entries
	}

	function torrentStatus(links: LibraryTorrentLink[], files: LibraryFile[], unambiguous = true) {
		const healthy = unambiguous && inventory.torrentHealthy && files.every((file) => file.association !== 'unknown')
		const status = getTorrentStatus(links, healthy)
		const fresh = links.filter((link) => !staleTorrentLinks.has(torrentLinkKey(link)))
		return {
			torrentStatus: status,
			torrentEvidenceStale: (inventory.torrentStale === true && status !== 'unknown') || getTorrentStatus(fresh, healthy) !== status,
		}
	}

	function matchedCandidates(kind: MediaKind) {
		return [...catalogGroups.values()].flatMap((group) => {
			const identity = group.kind === kind && identities.get(group.key)
			return identity ? [identity.metadata] : []
		})
	}

	function discoverLibraryKey(kind: MediaKind, providerId: number) {
		const group = catalogGroups.get(mediaIdentityKey(kind, providerId))
		return group && (group.files.length > 0 ? group.key : null)
	}

	function* discoverShows() {
		for (const group of catalogGroups.values()) {
			if (group.kind !== 'show') {
				continue
			}
			const metadata = identities.get(group.key)?.metadata
			if (metadata) {
				yield { tvdbId: metadata.id, tmdbId: metadata.tmdbId, libraryKey: group.files.length > 0 ? group.key : null }
			}
		}
	}

	function rememberDiscoverShow(tvdbId: number, tmdbId: number) {
		const key = mediaIdentityKey('show', tvdbId)
		const identity = identities.get(key)
		if (!identity || identity.metadata.tmdbId === tmdbId) {
			return
		}
		identities.save(key, { ...identity, metadata: { ...identity.metadata, tmdbId } })
		details.delete(key)
		candidateIndexes.show = undefined
	}

	function torrentEvidenceIndex() {
		torrentIndex ??= indexMediaTorrentFiles(torrentFiles, identities.getTorrentMatch)
		return torrentIndex
	}

	function candidateIndex(kind: MediaKind) {
		candidateIndexes[kind] ??= indexMediaCandidates(
			kind === 'movie' ? [...matchedCandidates(kind), ...watchlist] : matchedCandidates(kind)
		)
		return candidateIndexes[kind]
	}

	function movieStatus(movie: MediaCandidate, peers: readonly MediaCandidate[] = []) {
		const group = catalogGroups.get(mediaIdentityKey('movie', movie.id))
		const files = group?.files ?? []
		const readable = group
			? filesystemHealthy(group)
			: inventory.readyRoots.has('movies') && (inventory.unreadablePaths?.movies?.length ?? 0) === 0
		const candidates =
			peers.length > 0 ? indexMediaCandidates([...matchedCandidates('movie'), ...watchlist, ...peers]) : candidateIndex('movie')
		const { explicit, members } = torrentEvidenceIndex().movie(movie, candidates)
		const { links, ambiguous } = movieTorrentEvidence(movie, members, candidates)
		const evidence = [...files.flatMap((file) => file.torrents), ...explicit, ...links]
		return { ...localFileEvidence(files, readable), ...torrentStatus(evidence, files, !ambiguous), libraryTitleKey: group?.key }
	}

	function summaryShowStatus(
		key: string,
		metadata: MediaCandidate,
		headers: ReturnType<typeof showHeaders.cachedStatuses>
	): Pick<MediaTitle, 'showStatus' | 'showStatusStale'> {
		const cached = headers.get(metadata.id)
		const { showStatus } = metadata
		const checkedAt = identities.get(key)?.checkedAt ?? null
		const known = showStatus && showStatus !== 'unknown'
		if (cached && (!known || cached.checkedAt >= (checkedAt ?? 0))) {
			return { showStatus: cached.status, showStatusStale: metadataFreshness(cached.checkedAt).stale }
		}
		if (known) {
			return { showStatus, showStatusStale: metadataFreshness(checkedAt, refreshInterval('tvdb') || METADATA_TTL).stale }
		}
		return { showStatus: 'unknown' }
	}

	function titleSummary({ title, episodes }: MediaTitleDetail, today = new Date().toISOString().slice(0, 10)): MediaTitle {
		if (title.kind !== 'show' || !title.metadata) {
			return title
		}
		const missingEpisodeCount = episodes.filter(
			({ season, airDate, localStatus }) => season >= 1 && airDate !== null && airDate < today && localStatus === 'absent'
		).length
		let nextAirDate: string | null = null
		for (const { season, airDate } of episodes) {
			if (season >= 1 && airDate !== null && airDate >= today && (nextAirDate === null || airDate < nextAirDate)) {
				nextAirDate = airDate
			}
		}
		return { ...title, episodeCount: episodes.length, missingEpisodeCount, nextAirDate }
	}

	function downloadFolder(kind: MediaKind, id: number): string | undefined {
		const key = mediaIdentityKey(kind, id)
		const preferred = identities.preferredFolder(key)
		if (preferred) {
			return preferred
		}
		const folders = catalogGroups.get(key)?.folders ?? []
		if (folders.length > 1) {
			throw new MediaCatalogError(409, 'Choose a preferred download folder in the Library title details.')
		}
		return folders[0]
	}

	function filesystemHealthy(group: MediaGroup) {
		const root = MEDIA_ROOTS[group.kind]
		if (!inventory.readyRoots.has(root) || group.files.some((file) => file.stale)) {
			return false
		}
		const unreadable = inventory.unreadablePaths?.[root] ?? []
		const folders = group.folders && group.folders.length > 0 ? group.folders : [group.folder]
		return !unreadable.some((path) =>
			folders.some((folder) => !folder || path === folder || path.startsWith(`${folder}/`) || folder.startsWith(`${path}/`))
		)
	}

	function summary(group: CatalogGroup, episodes: MediaTitleDetail['episodes']): MediaTitle {
		const match = matches.get(group.observationKeys[0])
		const metadata = (identities.get(group.key) ?? match)?.metadata ?? null
		const matchReview = savedMovieMatchReview(group, match, metadata)
		const statuses =
			metadata && group.kind === 'movie'
				? movieStatus(metadata)
				: {
						...localFileEvidence(group.files, filesystemHealthy(group)),
						...torrentStatus(
							[...group.files.flatMap((file) => file.torrents), ...episodes.flatMap((episode) => episode.torrents)],
							group.files
						),
					}
		return {
			key: group.key,
			kind: group.kind,
			title: metadata?.title ?? group.title,
			year: metadata?.year ?? group.year,
			folder: group.folder,
			observedFolders: group.folders ?? [],
			preferredFolder: identities.preferredFolder(group.key),
			matchStatus: metadata ? 'matched' : matchReview || (match?.candidates.length ?? 0) > 0 ? 'needs-review' : 'unmatched',
			matchReview,
			metadata,
			localStatus: statuses.localStatus,
			localEvidenceStale: statuses.localEvidenceStale,
			torrentStatus: statuses.torrentStatus,
			torrentEvidenceStale: statuses.torrentEvidenceStale,
			fileCount: group.files.length,
			totalFileSize: indexedFileSize(group.files),
		}
	}

	function detail(key: string): MediaTitleDetail {
		const group = getGroup(key)
		const cached = details.get(group.key)
		if (cached) {
			return cached
		}
		const match = identities.get(group.key)
		const episodeGroup = match && { ...group, title: match.metadata.title, year: match.metadata.year }
		const episodes =
			group.kind === 'show' && match && episodeGroup
				? buildEpisodes(
						episodeGroup,
						match.metadata,
						match.episodes,
						torrentEvidenceIndex().show(episodeGroup, match.metadata),
						{ filesystemHealthy: filesystemHealthy(group), torrentHealthy: inventory.torrentHealthy },
						{
							identity: ({ torrent }) => {
								const explicit = identities.getTorrentMatch(torrent.hash)
								return explicit && explicit.kind === 'episode' && explicit.tvdbId === match.metadata.id
							},
							ambiguousTitle: episodeNameAmbiguity(match.metadata, candidateIndex('show')),
						}
					)
				: []
		const result = {
			providers: state().providers,
			title: summary(group, episodes),
			files: group.files,
			episodes: episodes.map((entry) => ({
				...entry,
				...torrentStatus(entry.torrents, entry.files, entry.torrentStatus !== 'unknown'),
			})),
		}
		details.set(group.key, result)
		return result
	}

	function deletionTorrentHashes({ title, files, episodes }: MediaTitleDetail) {
		const links = [...files, ...episodes].flatMap(({ torrents }) => torrents)
		if (title.kind === 'movie' && title.metadata) {
			// A name match alone does not establish a link for deletion.
			links.push(...torrentEvidenceIndex().movie(title.metadata, candidateIndex('movie')).explicit)
		}
		return [...new Set(links.map(({ hash }) => hash.toLowerCase()))]
	}

	function showRelocationTorrents({ title, files, episodes }: MediaTitleDetail) {
		const torrents = new Map<string, { hash: string; name: string; indexes: Set<number>; explicit: boolean }>()
		function add({ hash, name, index }: LibraryTorrentLink) {
			hash = hash.toLowerCase()
			const match = identities.getTorrentMatch(hash)
			const explicit = match?.kind === 'episode' && match.tvdbId === title.metadata?.id
			if (match && !explicit) {
				return
			}
			let torrent = torrents.get(hash)
			if (!torrent) {
				torrent = { hash, name, indexes: new Set(), explicit }
				torrents.set(hash, torrent)
			}
			torrent.indexes.add(index)
		}
		for (const { torrents } of [...files, ...episodes]) {
			for (const link of torrents) {
				add(link)
			}
		}
		for (const { torrent } of torrentFiles) {
			const match = identities.getTorrentMatch(torrent.hash)
			if (match?.kind === 'episode' && match.tvdbId === title.metadata?.id) {
				add(torrent)
			}
		}
		return [...torrents.values()]
	}

	function trackerMatch(hash: string): TrackerMetadataMatch | undefined {
		const normalizedHash = hash.toLowerCase()
		const explicit = identities.getTorrentMatch(normalizedHash)
		if (explicit) {
			return explicit
		}
		const hasHash = (link: LibraryTorrentLink) => link.hash.toLowerCase() === normalizedHash
		const members = inventory.torrentFiles.filter(({ path, torrent }) => hasHash(torrent) && isMediaVideo(path))
		const evidence = [...groups.values()].flatMap((group) => {
			const match = matches.get(group.key)
			const links = trackerGroupEvidence(group, match?.metadata, members, hasHash)
			return links.files.length > 0 || links.members.length > 0 ? [{ kind: group.kind, match, ...links }] : []
		})
		const first = evidence[0]
		const id = first?.match?.metadata?.id
		if (!id || evidence.some(({ kind, match }) => kind !== first.kind || match?.metadata?.id !== id)) {
			return
		}
		const files = evidence.flatMap((entry) => entry.files)
		const scopedMembers = evidence.flatMap((entry) => entry.members)
		const links = [...files.flatMap(({ torrents }) => torrents.filter(hasHash)), ...scopedMembers.map(({ torrent }) => torrent)]
		const indexes = new Set(links.map(({ index }) => index))
		if (first.kind === 'movie') {
			return members.every(({ torrent }) => indexes.has(torrent.index)) ? { kind: 'movie', tmdbId: id } : undefined
		}
		const paths = [...new Set([...files, ...scopedMembers].map(({ path }) => path))]
		const episodes = evidence.flatMap(({ match }) => match?.episodes ?? [])
		return { kind: 'episode', tvdbId: id, ...trackerEpisodeScope(paths, members, indexes, episodes) }
	}

	function getGroup(key: string): CatalogGroup {
		const observation = titleObservationKey(key)
		const kind = observationKinds.get(observation)
		const canonical = kind ? canonicalKey(kind, observation) : observation
		const unavailable = removedTitles.has(key) || (kind && !visibleCatalogObservation(kind, observation, canonical))
		const group = unavailable ? undefined : catalogGroups.get(canonical)
		if (!group) {
			throw new MediaCatalogError(404, 'This title is no longer in the library.')
		}
		return group
	}

	function getProvider(kind: MediaKind): MediaProvider {
		const provider = providers[PROVIDERS[kind]]
		if (!provider) {
			throw new MediaCatalogError(503, `Configure ${kind === 'movie' ? 'TMDB' : 'TVDB'} on the library server.`)
		}
		return provider
	}

	async function readTvdbLanguages() {
		const provider = getProvider('show')
		if (!provider.languages) {
			throw new MediaCatalogError(503, 'TVDB languages are unavailable on the library server.')
		}
		try {
			return await provider.languages()
		} catch (error) {
			throw new MediaCatalogError(502, providerError('tvdb', error))
		}
	}

	function matchedTvdbId(key: string) {
		const group = getGroup(key)
		if (group.kind !== 'show') {
			throw new MediaCatalogError(404, 'TVDB languages are available for TV shows.')
		}
		const id = identities.get(group.key)?.metadata.id
		if (id === undefined) {
			throw new MediaCatalogError(409, 'Match this TV show before choosing its metadata language.')
		}
		return id
	}

	async function setTvdbLanguage(key: string, language: string | null, refresh = false): Promise<TvdbLanguageChangeResult> {
		const id = matchedTvdbId(key)
		const request = ++languageRequest
		if (language !== null && !(await readTvdbLanguages()).some(({ id }) => id === language)) {
			throw new MediaCatalogError(400, 'Choose a language supported by TVDB.')
		}
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		if (id !== matchedTvdbId(key)) {
			throw new MediaCatalogError(409, 'The TVDB match changed during this request. Try again.')
		}
		if (request < (savedLanguageRequests.get(id) ?? 0)) {
			throw new MediaCatalogError(409, 'A newer TVDB language setting has already been saved.')
		}
		if (language === null) {
			clearLanguage.run(id)
			tvdbLanguages.delete(id)
		} else {
			saveLanguage.run(id, language)
			tvdbLanguages.set(id, language)
		}
		savedLanguageRequests.set(id, request)
		return refresh ? refreshSavedTvdbLanguage(id, language) : { language }
	}

	function languageFor(kind: MediaKind, id?: number) {
		return kind === 'show' && id !== undefined ? (tvdbLanguages.get(id) ?? null) : null
	}

	function ensureCurrentLanguage(kind: MediaKind, id: number, language: string | null) {
		if (languageFor(kind, id) !== language) {
			throw new MediaCatalogError(409, 'The TVDB language changed during this request. Try again.')
		}
	}

	async function refreshSavedTvdbLanguage(id: number, language: string | null): Promise<TvdbLanguageChangeResult> {
		const key = mediaIdentityKey('show', id)
		try {
			const pending = titleRefreshes.get(key)?.requests.get(undefined)
			const refreshed = await pending?.then(
				() => (identities.get(key)?.tvdbLanguage ?? null) === language,
				() => false
			)
			ensureCurrentLanguage('show', id, language)
			if (!refreshed) {
				await refreshTitleMetadata(key)
			}
			return { language, refreshed: true }
		} catch (error) {
			const refreshError = error instanceof MediaCatalogError ? error.message : 'Could not refresh this TV show’s metadata.'
			return { language, refreshed: false, refreshError }
		}
	}

	function searchCandidates(group: MediaGroup, provider: MediaProvider, query?: string) {
		return group.kind === 'movie'
			? searchMovieCandidates(group, provider, query)
			: provider.search(query || group.title, query ? undefined : (group.year ?? undefined))
	}

	async function readSelectedMatch(
		provider: MediaProvider,
		id: number,
		language: string | null
	): Promise<Match & { metadata: MediaCandidate }> {
		const args = providerTitleArgs(id, language)
		const metadata = await provider.title(...args)
		const episodes = (await provider.episodes?.(...args)) ?? []
		return { metadata, episodes, candidates: [], checkedAt: Date.now(), tvdbLanguage: language ?? undefined }
	}

	function clearRemovalMarkers(key: string) {
		for (const [alias, removedFor] of removedTitles) {
			if (removedFor === key) {
				removedTitles.delete(alias)
			}
		}
	}

	async function performAddShow(id: number) {
		const key = mediaIdentityKey('show', id)
		if (catalogGroups.has(key)) {
			return detail(key)
		}
		const provider = getProvider('show')
		const language = languageFor('show', id)
		const previousRemoval = removedTitles.get(key)
		let match: Awaited<ReturnType<typeof readSelectedMatch>>
		try {
			match = await readSelectedMatch(provider, id, language)
		} catch (error) {
			throw new MediaCatalogError(502, providerError('tvdb', error))
		}
		ensureCurrentLanguage('show', id, language)
		if (match.metadata.id !== id) {
			throw new MediaCatalogError(502, 'TVDB returned a different show than requested.')
		}
		if (catalogGroups.has(key)) {
			return detail(key)
		}
		if (removedTitles.get(key) !== previousRemoval) {
			throw new MediaCatalogError(409, 'This TV show was removed while it was being added. Try adding it again.')
		}
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}

		const existing = [...observationKinds].find(([entry, kind]) => {
			const removedFor = removedTitles.get(entry)
			return kind === 'show' && canonicalKey(kind, entry) === key && (removedFor === undefined || removedFor === key)
		})
		// A virtual observation follows the same persisted match and refresh path as a show with indexed files.
		const entry = existing?.[0] ?? Buffer.from(JSON.stringify(['show', 'manual', randomUUID()])).toString('base64url')
		save([entry], 'show', match, { restoredShow: key })
		refreshTrackerLinks('show', match.metadata)
		return detail(key)
	}

	function addShow(id: number) {
		const active = addingShows.get(id)
		if (active) {
			return active
		}
		const add = performAddShow(id).finally(() => addingShows.delete(id))
		addingShows.set(id, add)
		return add
	}

	function titleToRemove(key: string) {
		const group = getGroup(key)
		if (group.key === removingTitle) {
			throw new MediaCatalogError(409, 'Wait for this title’s deletion to finish.')
		}
		if (titleRefreshes.has(group.key)) {
			throw new MediaCatalogError(409, 'Wait for this title’s metadata refresh to finish.')
		}
		return group
	}

	function hideTitle(group: CatalogGroup) {
		// Record movie observations so another folder can later contribute a new copy of the movie.
		const keys = group.kind === 'show' ? new Set([group.key, ...group.observationKeys]) : new Set(group.observationKeys)
		database.exec('SAVEPOINT remove_media_title')
		try {
			for (const entry of keys) {
				recordRemoved.run(entry, group.key)
			}
			database.exec('RELEASE remove_media_title')
		} catch (error) {
			database.exec('ROLLBACK TO remove_media_title; RELEASE remove_media_title')
			throw error
		}
		for (const entry of keys) {
			removedTitles.set(entry, group.key)
			manualChanges.delete(entry)
		}
		rebuildGroups()
		return { deleted: true as const }
	}

	function removeTitle(key: string) {
		return hideTitle(titleToRemove(key))
	}

	function releaseManualChanges(keys: string[], operation: symbol) {
		for (const key of keys) {
			if (manualChanges.get(key) === operation) {
				manualChanges.delete(key)
			}
		}
	}

	async function removeTitleWithFiles(
		key: string,
		deleteFiles: () => Promise<Omit<LibraryShowDeleteResult, 'deleted'>>
	): Promise<LibraryShowDeleteResult> {
		const group = titleToRemove(key)
		const operation = Symbol()
		removingTitle = group.key
		for (const entry of group.observationKeys) {
			manualChanges.set(entry, operation)
		}
		try {
			const result = await deleteFiles()
			const deleted = result.errors.length === 0 && (result.torrentErrors?.length ?? 0) === 0 && hideTitle(group).deleted
			return { ...result, deleted }
		} finally {
			removingTitle = undefined
			releaseManualChanges(group.observationKeys, operation)
		}
	}

	function saveManualMatch(key: string, kind: MediaKind, keys: string[], operation: symbol, match: Match & { metadata: MediaCandidate }) {
		getGroup(key)
		if (keys.some((entry) => manualChanges.get(entry) !== operation)) {
			throw new MediaCatalogError(409, 'This title was removed while its match was being saved.')
		}
		const target = mediaIdentityKey(kind, match.metadata.id)
		if (target === removingTitle) {
			throw new MediaCatalogError(409, 'Wait for this title’s deletion to finish.')
		}
		if (removedTitles.has(target)) {
			throw new MediaCatalogError(409, 'Add this TV show back to the library before matching it.')
		}
		save(keys, kind, match)
		refreshTrackerLinks(kind, match.metadata)
		return detail(target)
	}

	async function readMatch(group: MediaGroup, provider: MediaProvider, previous: Match | undefined, force: boolean): Promise<Match> {
		const candidates = previous?.metadata ? previous.candidates : await searchCandidates(group, provider)
		const { candidate, matchReview, reviewCandidateId } = selectRefreshedMatch(group, candidates, previous)
		const language = languageFor(group.kind, candidate?.id)
		const metadata =
			candidate && (previous?.metadata || group.kind === 'show')
				? await provider.title(...providerTitleArgs(candidate.id, language))
				: candidate
		if (
			!force &&
			needsPoster(previous) &&
			!tvdbLanguageChanged(group, previous, language) &&
			Date.now() < previous.checkedAt + refreshInterval(PROVIDERS[group.kind])
		) {
			return { ...previous, metadata }
		}
		const episodes = await readEpisodes(group.kind, provider, metadata, !previous?.metadata, language)
		return {
			metadata,
			candidates: candidates.slice(0, CANDIDATE_LIMIT),
			matchReview,
			reviewCandidateId,
			episodes,
			checkedAt: Date.now(),
			tvdbLanguage: language ?? undefined,
		}
	}

	function trackerSourcesFor(group: MediaGroup) {
		if (group.kind !== 'movie' || !lookupMovieTmdbId || !inventory.torrentHealthy || !inventory.readyRoots.has('movies')) {
			return []
		}
		movieTrackerSources ??= indexMovieTrackerSources(observedGroups.values(), inventory.torrentFiles)
		return movieTrackerSources.get(group.key) ?? []
	}

	async function readTrackerMovieMatch(sources: MovieTrackerSource[], provider: MediaProvider) {
		const lookup = lookupMovieTmdbId
		if (!lookup || sources.length === 0) {
			return { unavailable: false }
		}
		const checks = await Promise.allSettled(sources.map((source) => lookup(source)))
		const unavailable = checks.some(({ status }) => status === 'rejected')
		const ids = [...new Set(checks.flatMap((check) => (check.status === 'fulfilled' && check.value ? [check.value] : [])))]
		if (ids.length === 0) {
			return { unavailable }
		}
		const candidates = (await Promise.all(ids.map((id) => trackerMovieTitle(provider, id)))).filter(
			(candidate) => candidate !== undefined
		)
		if (candidates.length === 0) {
			return { unavailable }
		}
		const match: Match = {
			metadata: candidates.length === 1 ? candidates[0] : null,
			candidates: candidates.slice(0, CANDIDATE_LIMIT),
			checkedAt: Date.now(),
			episodes: [],
			matchReview: candidates.length > 1 ? { reason: 'tracker-id-conflict' } : undefined,
		}
		return { match, unavailable }
	}

	async function trackerMovieTitle(provider: MediaProvider, id: number) {
		try {
			const title = await provider.title(id)
			if (title.id !== id) {
				throw new MediaCatalogError(502, 'TMDB returned a different movie than the tracker reported.')
			}
			return title
		} catch (error) {
			if (upstreamStatus(error) !== 404) {
				throw error
			}
		}
	}

	function publishTrackerMovieMatch(observed: MediaGroup, match: Match) {
		const target = match.metadata ? mediaIdentityKey('movie', match.metadata.id) : observed.key
		if (
			closed ||
			groups.get(observed.key) !== observed ||
			!visibleObservation('movie', observed.key, target) ||
			target === removingTitle
		) {
			throw new MediaCatalogError(409, 'The library changed while the tracker was being checked. Try again.')
		}
		save([observed.key], 'movie', match)
		refreshTrackerLinks('movie', match.metadata)
		return { status: match.metadata ? ('matched' as const) : ('needs-review' as const), title: detail(observed.key).title }
	}

	function matchMovieFromTrackers(key: string) {
		const group = getGroup(key)
		if (group.kind !== 'movie') {
			throw new MediaCatalogError(404, 'Tracker TMDB matching is available for movies.')
		}
		if (identities.get(group.key)?.metadata) {
			return { status: 'already-matched' as const }
		}
		const observed = groups.get(group.observationKeys[0])
		const sources = observed ? trackerSourcesFor(observed) : []
		if (!observed || sources.length === 0) {
			return { status: 'no-eligible-torrents' as const }
		}
		return matchObservedMovieFromTrackers(observed, sources)
	}

	async function matchObservedMovieFromTrackers(observed: MediaGroup, sources: MovieTrackerSource[]) {
		if (closed || manualChanges.has(observed.key)) {
			throw new MediaCatalogError(409, 'Wait for the current movie operation to finish.')
		}
		const operation = Symbol()
		manualChanges.set(observed.key, operation)
		try {
			const provider = getProvider('movie')
			const { match, unavailable } = await readTrackerMovieMatch(sources, provider).catch((error: unknown) => {
				throw new MediaCatalogError(502, providerError('tmdb', error))
			})
			return match
				? publishTrackerMovieMatch(observed, match)
				: { status: unavailable ? ('tracker-unavailable' as const) : ('no-verified-id' as const) }
		} finally {
			releaseManualChanges([observed.key], operation)
		}
	}

	function readEpisodes(
		kind: MediaKind,
		provider: MediaProvider,
		metadata: MediaCandidate | null,
		reuse: boolean,
		language: string | null
	) {
		if (!(metadata && provider.episodes)) {
			return []
		}
		const canonical = reuse && identities.get(mediaIdentityKey(kind, metadata.id))
		if (
			canonical &&
			(canonical.tvdbLanguage ?? null) === language &&
			Date.now() < canonical.checkedAt + refreshInterval(PROVIDERS[kind])
		) {
			return canonical.episodes
		}
		return provider.episodes(...providerTitleArgs(metadata.id, language))
	}

	async function readAutomaticMatch(group: MediaGroup, provider: MediaProvider, observed: Match | undefined, force: boolean) {
		const sources = observed?.metadata ? [] : trackerSourcesFor(group)
		const trackerMatch = sources.length > 0 ? (await readTrackerMovieMatch(sources, provider)).match : undefined
		if (trackerMatch && groups.get(group.key) !== group) {
			return
		}
		if (!trackerMatch && observed?.matchReview?.reason === 'tracker-id-conflict') {
			return
		}
		return trackerMatch ?? readMatch(group, provider, observed, force)
	}

	function titleAfterRescan({ title, files }: MediaTitleDetail, folders: readonly string[]) {
		const { kind } = title
		const { title: label, list } = MEDIA_LABELS[kind]
		const inScope = (path: string) => folders.some((folder) => libraryFolderContainsFile(folder, path))
		if (!visibleObservation(kind, title.key)) {
			throw new MediaCatalogError(409, `This ${label} was removed while its folders were being rescanned.`)
		}
		const current = catalogGroups.get(canonicalKey(kind, title.key))
		const hasCurrentFiles =
			current && (kind === 'movie' ? current.files.length > 0 : current.files.some(({ path, stale }) => !stale && inScope(path)))
		if (current && (title.metadata || hasCurrentFiles)) {
			return current
		}
		if (title.metadata) {
			throw new MediaCatalogError(
				409,
				`This ${label}’s match changed while its folders were being rescanned. Reopen it from the ${list} list.`
			)
		}
		const previousPaths = new Set(files.map(({ path }) => path))
		const previousName = normalizedTitle(title.title)
		const candidates = [...catalogGroups.values()].filter((group) => {
			if (group.kind !== kind) {
				return false
			}
			const compatibleYear = compatibleYears(title.year, group.year)
			const compatibleName = group.knownTitles?.some((name) => normalizedTitle(name) === previousName)
			return group.files.some(
				({ path, stale }) => !stale && inScope(path) && (previousPaths.has(path) || (compatibleYear && compatibleName))
			)
		})
		if (candidates.length !== 1) {
			throw new MediaCatalogError(409, `Could not identify the selected ${label} after rescanning. Reopen it from the ${list} list.`)
		}
		return candidates[0]
	}

	function ensureAutomaticMatchCurrent(observed: MediaGroup, prior: Match | undefined, operation: symbol, match: Match | undefined) {
		const { kind, key } = observed
		const id = match?.metadata?.id
		const target = id === undefined ? key : mediaIdentityKey(kind, id)
		if (
			closed ||
			groups.get(key) !== observed ||
			matches.get(key) !== prior ||
			manualChanges.get(key) !== operation ||
			(target !== key && manualChanges.has(target)) ||
			titleRefreshes.has(target) ||
			target === removingTitle ||
			!visibleObservation(kind, key, target)
		) {
			throw new MediaCatalogError(409, `The library changed while the ${MEDIA_LABELS[kind].title} was being matched. Try again.`)
		}
		if (id !== undefined) {
			ensureCurrentLanguage(kind, id, match?.tvdbLanguage ?? null)
		}
	}

	async function autoMatchTitleGroup(group: CatalogGroup) {
		const title = detail(group.key).title
		if (title.metadata) {
			return title
		}
		const { kind } = group
		const observed = groups.get(group.observationKeys[0])
		if (!observed || manualChanges.has(observed.key) || observed.key === removingTitle) {
			throw new MediaCatalogError(409, `Wait for the current ${MEDIA_LABELS[kind].title} operation to finish.`)
		}
		const provider = getProvider(kind)
		const operation = Symbol()
		const prior = matches.get(observed.key)
		manualChanges.set(observed.key, operation)
		try {
			const match = await readAutomaticMatch(observed, provider, prior, true).catch((error: unknown) => {
				throw new MediaCatalogError(502, providerError(PROVIDERS[kind], error))
			})
			ensureAutomaticMatchCurrent(observed, prior, operation, match)
			if (match) {
				save([observed.key], kind, match, { titleRefresh: {} })
				refreshTrackerLinks(kind, match.metadata)
			}
			return detail(observed.key).title
		} finally {
			releaseManualChanges([observed.key], operation)
		}
	}

	async function refreshGroup(group: MediaGroup, provider: MediaProvider, force: boolean) {
		const previous = matches.get(group.key)
		const updated = await readAutomaticMatch(group, provider, observedMatch(group), force)
		if (
			updated &&
			languageFor(group.kind, updated.metadata?.id) === (updated.tvdbLanguage ?? null) &&
			canSaveGroupRefresh(group, previous, updated)
		) {
			save([group.key], group.kind, updated)
		}
	}

	function canSaveGroupRefresh(group: MediaGroup, previous: Match | undefined, updated: Match) {
		const target = updated.metadata && mediaIdentityKey(group.kind, updated.metadata.id)
		const consolidated = observedGroups.has(group.key) && !groups.has(group.key)
		return (
			!closed &&
			observationKinds.has(group.key) &&
			matches.get(group.key) === previous &&
			!consolidated &&
			target !== removingTitle &&
			!manualChanges.has(group.key) &&
			visibleObservation(group.kind, group.key, target ?? group.key)
		)
	}

	function refreshDue(group: MediaGroup, mode: MetadataRefreshMode) {
		const match = observedMatch(group)
		const language = languageFor(group.kind, match?.metadata?.id)
		const hasUsableCache = match && !needsPoster(match) && !tvdbLanguageChanged(group, match, language)
		const freshUntil = mode === 'due' && hasUsableCache ? match.checkedAt + refreshInterval(PROVIDERS[group.kind]) : 0
		const nextCheck = Math.max(freshUntil, retryGroupAfter.get(group.key) ?? 0)
		return (
			!manualChanges.has(group.key) &&
			visibleObservation(group.kind, group.key) &&
			(mode === 'force' || Date.now() >= nextCheck) &&
			(Boolean(match?.metadata) || inventory.readyRoots.has(MEDIA_ROOTS[group.kind]))
		)
	}

	function recordRefreshFailure(group: MediaGroup, error: unknown): boolean {
		if (upstreamStatus(error) === 404) {
			retryGroupAfter.set(group.key, Date.now() + METADATA_TTL)
			return false
		}
		const name = PROVIDERS[group.kind]
		const message = providerError(name, error)
		retryAfter[name] = Date.now() + upstreamRetryDelay(error)
		process.stderr.write(`[library metadata] ${message}\n`)
		return true
	}

	async function refreshOne(group: MediaGroup, provider: MediaProvider, force: boolean) {
		const name = PROVIDERS[group.kind]
		const id = matches.get(group.key)?.metadata?.id
		const language = languageFor(group.kind, id)
		try {
			await refreshGroup(group, provider, force)
			delete retryAfter[name]
			retryGroupAfter.delete(group.key)
			return { stop: false }
		} catch (error) {
			if (languageFor(group.kind, id) !== language) {
				return { stop: false }
			}
			return { error: providerError(name, error), stop: recordRefreshFailure(group, error) }
		}
	}

	function refreshGroups(kind: MediaKind) {
		const observed = [...groups.values()].filter((group) => group.kind === kind)
		const unavailable = [...catalogGroups.values()]
			.filter((group) => group.kind === kind && group.files.length === 0 && identities.get(group.key))
			.map((group) => ({ ...group, key: group.observationKeys[0] }))
		return [...observed, ...unavailable]
	}

	function enabledRefreshProvider(kind: MediaKind, force: boolean) {
		const name = PROVIDERS[kind]
		return force || Date.now() >= (retryAfter[name] ?? 0) ? providers[name] : undefined
	}

	function eligibleGroup(group: MediaGroup, checked: Set<number>, mode: MetadataRefreshMode) {
		const id = matches.get(group.key)?.metadata?.id
		return !closed && (id === undefined || !checked.has(id)) && refreshDue(group, mode)
	}

	async function refreshProvider(kind: MediaKind, mode: MetadataRefreshMode): Promise<MetadataRefreshResult | undefined> {
		const provider = enabledRefreshProvider(kind, mode === 'force')
		if (!provider) {
			return
		}
		const result: MetadataRefreshResult = { checked: mode === 'force' }
		const checked = new Set<number>()
		for (const group of refreshGroups(kind)) {
			if (!eligibleGroup(group, checked, mode)) {
				continue
			}
			const refreshed = await refreshOne(group, provider, mode !== 'due')
			result.checked = true
			result.error ??= refreshed.error
			if (refreshed.stop || closed) {
				break
			}
			const updated = matches.get(group.key)?.metadata
			if (updated) {
				checked.add(updated.id)
			}
			// Cached provider responses can resolve in a microtask without giving HTTP requests a turn.
			await setImmediate()
		}
		return result
	}

	function recordRefresh(
		provider: ProviderName,
		result: MetadataRefreshResult | undefined,
		watchlist: MetadataRefreshResult | undefined
	) {
		if (closed || !(result?.checked || watchlist?.checked)) {
			return
		}
		const errors = { ...metadataSnapshot.errors }
		recordRefreshError(errors, provider, result)
		recordRefreshError(errors, 'watchlist', watchlist)
		const providerRefreshedAt = { ...metadataSnapshot.providerRefreshedAt }
		if (!metadataErrors(errors, provider)) {
			providerRefreshedAt[provider] = Date.now()
		}
		const enabledTimes = METADATA_PROVIDERS.filter((name) => providers[name])
			.map((name) => providerRefreshedAt[name])
			.filter((time) => time !== null)
		const lastRefreshedAt =
			enabledTimes.length > 0 && Object.keys(errors).length === 0 ? Math.min(...enabledTimes) : metadataSnapshot.lastRefreshedAt
		const status = { lastRefreshedAt, errors, providerRefreshedAt }
		saveRefresh.run(JSON.stringify(status))
		metadataSnapshot = status
	}

	function titleRefreshPending(provider: ProviderName) {
		return [...titleRefreshes.values()].some((entry) => entry.provider === provider)
	}

	function resumeQueuedRefresh(provider: ProviderName) {
		const mode = queuedRefreshes.get(provider)
		if (mode && !refreshTasks.has(provider) && !titleRefreshPending(provider)) {
			queuedRefreshes.delete(provider)
			startProviderRefresh(provider, mode)
		}
	}

	async function refreshSelectedMetadata(group: CatalogGroup, provider: MediaProvider, id: number) {
		const language = languageFor(group.kind, id)
		const [selected, header] = await Promise.all([
			readSelectedMatch(provider, id, language),
			group.kind === 'show' ? showHeaders.reload(id) : undefined,
		]).catch((error: unknown) => {
			throw new MediaCatalogError(502, providerError(PROVIDERS[group.kind], error))
		})
		ensureCurrentLanguage(group.kind, id, language)
		if (selected.metadata.id !== id) {
			throw new MediaCatalogError(502, 'The metadata provider returned a different title than requested.')
		}
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		const { observationKeys } = getGroup(group.key)
		const candidates = matches.get(observationKeys[0])?.candidates ?? []
		save(observationKeys, group.kind, { ...selected, candidates }, { titleRefresh: { header } })
		refreshTrackerLinks(group.kind, selected.metadata)
		return detail(group.key)
	}

	async function refreshSelectedSeason(group: CatalogGroup, provider: MediaProvider, id: number, season: number) {
		if (!provider.episodes) {
			throw new MediaCatalogError(503, 'TVDB episodes are unavailable on the library server.')
		}
		const language = languageFor('show', id)
		const episodes = await provider.episodes(id, language ?? undefined, season).catch((error: unknown) => {
			throw new MediaCatalogError(502, providerError('tvdb', error))
		})
		ensureCurrentLanguage('show', id, language)
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		const { observationKeys } = getGroup(group.key)
		const current = identities.get(group.key)
		if (!current || current.metadata.id !== id) {
			throw new MediaCatalogError(409, 'The TVDB match changed during this request. Try again.')
		}
		if (episodes.some((episode) => episode.season !== season)) {
			throw new MediaCatalogError(502, 'TVDB returned an episode outside the requested season.')
		}
		const candidates = matches.get(observationKeys[0])?.candidates ?? []
		const updatedIds = new Set(episodes.map((episode) => episode.id))
		const updatedEpisodes = [
			...current.episodes.filter((episode) => episode.season !== season && !updatedIds.has(episode.id)),
			...episodes,
		].sort((a, b) => a.season - b.season || a.number - b.number || a.id - b.id)
		save(observationKeys, 'show', { ...current, candidates, episodes: updatedEpisodes }, { titleRefresh: {} })
		return detail(group.key)
	}

	function queueTitleRefresh(group: CatalogGroup, season: number | undefined, run: () => Promise<MediaTitleDetail>) {
		const active = titleRefreshes.get(group.key)
		const provider = PROVIDERS[group.kind]
		const requests = active?.requests ?? new Map<number | undefined, Promise<MediaTitleDetail>>()
		const request = (active ? active.last.then(run, run) : run()).finally(() => {
			requests.delete(season)
			if (requests.size === 0) {
				titleRefreshes.delete(group.key)
				resumeQueuedRefresh(provider)
			}
		})
		requests.set(season, request)
		titleRefreshes.set(group.key, { provider, requests, last: request })
		return request
	}

	function refreshTitleMetadata(key: string, season?: number) {
		const group = getGroup(key)
		if (season !== undefined && (group.kind !== 'show' || !Number.isSafeInteger(season) || season < 0)) {
			throw new MediaCatalogError(400, 'Choose a valid TV season to refresh.')
		}
		const sameScope = titleRefreshes.get(group.key)?.requests.get(season)
		if (sameScope) {
			return sameScope
		}
		const metadata = identities.get(group.key)?.metadata
		if (!metadata) {
			throw new MediaCatalogError(409, 'Match this title before refreshing its metadata.')
		}
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		const provider = PROVIDERS[group.kind]
		if (refreshTasks.has(provider)) {
			throw new MediaCatalogError(409, 'Wait for the library metadata refresh to finish.')
		}
		if (
			group.key === removingTitle ||
			manualChanges.has(group.key) ||
			group.observationKeys.some((entry) => manualChanges.has(entry))
		) {
			throw new MediaCatalogError(409, 'Wait for this title’s match or deletion to finish.')
		}
		const source = getProvider(group.kind)
		return queueTitleRefresh(group, season, () => {
			if (closed) {
				return Promise.reject(new MediaCatalogError(503, 'The library server is shutting down.'))
			}
			return season === undefined
				? refreshSelectedMetadata(group, source, metadata.id)
				: refreshSelectedSeason(group, source, metadata.id, season)
		})
	}

	async function refreshMetadata(provider: ProviderName, mode: MetadataRefreshMode) {
		const kind = provider === 'tmdb' ? 'movie' : 'show'
		const maximumAge = mode === 'scheduled' ? null : refreshInterval(provider)
		const [result, watchlist] = await Promise.all([
			refreshProvider(kind, mode),
			provider === 'tmdb' ? refreshMovieReleases?.(mode === 'force', maximumAge) : undefined,
		])
		recordRefresh(provider, result, watchlist)
	}

	function startProviderRefresh(provider: ProviderName, mode: MetadataRefreshMode) {
		if (closed || !providers[provider]) {
			return
		}
		if (refreshTasks.has(provider) || titleRefreshPending(provider)) {
			const queued = queuedRefreshes.get(provider)
			if (!queued || mode === 'force' || (mode === 'scheduled' && queued === 'due')) {
				queuedRefreshes.set(provider, mode)
			}
			return
		}
		const request = refreshMetadata(provider, mode)
			.catch((error: unknown) => {
				process.stderr.write(`[library metadata] Could not publish ${provider.toUpperCase()} refresh: ${String(error)}\n`)
			})
			.finally(() => {
				refreshTasks.delete(provider)
				resumeQueuedRefresh(provider)
			})
		refreshTasks.set(provider, request)
	}

	function refresh(force = false, provider?: ProviderName) {
		for (const name of provider ? [provider] : METADATA_PROVIDERS) {
			startProviderRefresh(name, force ? 'force' : 'due')
		}
	}

	function refreshScheduled(provider: ProviderName) {
		if (!refreshTasks.has(provider)) {
			startProviderRefresh(provider, refreshIntervals[provider] === undefined ? 'due' : 'scheduled')
		}
	}

	function updateEvidence(next: MediaInventory) {
		const current = new Map(next.torrentFiles.map((member) => [torrentLinkKey(member.torrent), member]))
		const replacesEvidence = next.torrentHealthy || next.resetTorrentEvidence
		staleTorrentLinks = new Set()
		if (!replacesEvidence) {
			for (const member of torrentFiles.filter(({ torrent }) => !next.removedTorrentHashes?.has(torrent.hash.toLowerCase()))) {
				const key = torrentLinkKey(member.torrent)
				if (!current.has(key)) {
					staleTorrentLinks.add(key)
					current.set(key, member)
				}
			}
		}
		torrentFiles = [...current.values()]
		torrentIndex = undefined
		if (replacesEvidence || next.torrentFiles.length > 0 || (next.removedTorrentHashes?.size ?? 0) > 0) {
			identities.saveEvidence(torrentFiles)
		}
	}

	return {
		discoverLibraryKey,
		discoverShows,
		rememberDiscoverShow,
		searchEntries() {
			searchEntries ??= collectSearchEntries()
			return searchEntries
		},
		update(next: MediaInventory) {
			inventory = next
			movieTrackerSources = undefined
			episodeLabels.clear()
			observedGroups = new Map(collectMediaGroups(inventory.files).map((group) => [group.key, group]))
			for (const [key, { kind }] of observedGroups) {
				migrateMatch(key, kind, matches.get(key))
			}
			migrateMovieObservations()
			updateEvidence(next)
			rebuildGroups()
			if (next.refreshMetadata !== false) {
				refresh()
			}
		},
		state,
		refreshStatus,
		setMovieReleaseRefresh(refreshWatchlist: MetadataRefreshWork) {
			refreshMovieReleases = refreshWatchlist
		},
		trackerMatch,
		trackerLinks(key: string) {
			const { kind, metadata } = detail(key).title
			return trackerLinks(kind, metadata)
		},
		movieStatus,
		setWatchlistMovies(movies: readonly MediaCandidate[]) {
			watchlist = movies
			searchEntries = undefined
			candidateIndexes.movie = undefined
			details.clear()
		},
		downloadFolder,
		recordTorrentMatch(hash: string, match: TrackerMetadataMatch) {
			identities.recordTorrentMatch(hash, match)
			torrentIndex = undefined
			rebuildGroups()
		},
		validatePreferredFolder(key: string, folder: string | null, allowNewShowFolder = false) {
			validatePreferredFolder(getGroup(key), folder, allowNewShowFolder)
		},
		setPreferredFolder(key: string, folder: string | null, allowNewShowFolder = false) {
			const group = getGroup(key)
			validatePreferredFolder(group, folder, allowNewShowFolder)
			identities.setPreferredFolder(group.key, folder)
			if (group.kind === 'show') {
				rebuildGroups()
			} else {
				details.delete(group.key)
			}
			return detail(group.key)
		},
		addTorrentMembers(members: MediaTorrentFile[]) {
			const hashes = new Set(members.map(({ torrent }) => torrent.hash))
			inventory.torrentFiles = [...inventory.torrentFiles.filter(({ torrent }) => !hashes.has(torrent.hash)), ...members]
			torrentFiles = [...torrentFiles.filter(({ torrent }) => !hashes.has(torrent.hash)), ...members]
			torrentIndex = undefined
			for (const { torrent } of members) {
				staleTorrentLinks.delete(torrentLinkKey(torrent))
			}
			identities.saveEvidence(torrentFiles)
			details.clear()
		},
		refresh,
		refreshScheduled,
		refreshTitleMetadata,
		autoMatchMovie(key: string) {
			const movie = getGroup(key)
			if (movie.kind !== 'movie') {
				throw new MediaCatalogError(400, 'Automatic title matching is available for movies.')
			}
			return autoMatchTitleGroup(movie)
		},
		matchRescannedTitle(previous: MediaTitleDetail, folders: readonly string[]) {
			return autoMatchTitleGroup(titleAfterRescan(previous, folders))
		},
		matchMovieFromTrackers,
		async tvdbLanguages(key: string): Promise<TvdbLanguageSettings> {
			const id = matchedTvdbId(key)
			const languages = await readTvdbLanguages()
			return { language: languageFor('show', id), languages }
		},
		setTvdbLanguage,
		async close() {
			closed = true
			await Promise.all([
				...refreshTasks.values(),
				Promise.allSettled([...titleRefreshes.values()].flatMap(({ requests }) => [...requests.values()])),
				showHeaders.close(),
			])
		},
		titles(kind: MediaKind, today = new Date().toISOString().slice(0, 10)): MediaTitlesResponse {
			const headers = kind === 'show' ? showHeaders.cachedStatuses() : undefined
			return {
				...state(PROVIDERS[kind]),
				titles: [...catalogGroups.values()]
					.filter((group) => group.kind === kind)
					.map((group) => {
						const title = titleSummary(detail(group.key), today)
						return headers && title.metadata ? { ...title, ...summaryShowStatus(title.key, title.metadata, headers) } : title
					}),
			}
		},
		titleSummary,
		detail,
		showHeader(key: string): TvShowHeader | Promise<TvShowHeader> {
			const group = getGroup(key)
			if (group.kind !== 'show') {
				throw new MediaCatalogError(404, 'Show headers are available for TV shows.')
			}
			const metadata = identities.get(group.key)?.metadata
			if (!metadata) {
				return { posterUrl: null, startYear: group.year, endYear: null, status: 'unknown' }
			}
			return showHeaders.get(metadata.id, metadata.year ?? group.year, { cachedOnly: titleRefreshes.has(group.key) })
		},
		async searchShows(query: string) {
			const provider = getProvider('show')
			try {
				return { candidates: (await provider.search(query)).slice(0, CANDIDATE_LIMIT) }
			} catch (error) {
				throw new MediaCatalogError(502, providerError('tvdb', error))
			}
		},
		addShow,
		deletionTorrentHashes,
		showRelocationTorrents,
		removeTitle,
		removeTitleWithFiles,
		calendar(from: string | null, to: string | null): MediaCalendarResponse {
			const episodes: MediaCalendarEpisode[] = []
			for (const group of catalogGroups.values()) {
				if (group.kind !== 'show' || !identities.get(group.key)) {
					continue
				}
				const show = detail(group.key)
				for (const episode of show.episodes) {
					if (episode.season !== 0 && includesAirDate(episode.airDate, from, to)) {
						episodes.push({ ...episode, showKey: group.key, showTitle: show.title.title })
					}
				}
			}
			return { ...state('tvdb'), episodes }
		},
		async candidates(key: string, query?: string) {
			const group = getGroup(key)
			const provider = getProvider(group.kind)
			const previous = matches.get(group.observationKeys[0])
			const hasAlternateMovieTitle = group.kind === 'movie' && movieSearchTitles(group.title, group.knownTitles).length > 1
			if (!(query || hasAlternateMovieTitle) && previous && previous.candidates.length > 0) {
				return { candidates: group.kind === 'movie' ? rankMovieCandidates(group, previous.candidates) : previous.candidates }
			}
			try {
				const candidates = (await searchCandidates(group, provider, query)).slice(0, CANDIDATE_LIMIT)
				return { candidates }
			} catch (error) {
				throw new MediaCatalogError(502, providerError(PROVIDERS[group.kind], error))
			}
		},
		async match(key: string, id: number) {
			const group = getGroup(key)
			const provider = getProvider(group.kind)
			const language = languageFor(group.kind, id)
			const observation = titleObservationKey(key)
			const keys = observationKinds.has(observation) ? [observation] : group.observationKeys
			const target = mediaIdentityKey(group.kind, id)
			if (titleRefreshes.has(group.key) || titleRefreshes.has(target)) {
				throw new MediaCatalogError(409, 'Wait for this title’s metadata refresh to finish.')
			}
			const locked = [...new Set([...keys, target])]
			if (locked.some((entry) => manualChanges.has(entry))) {
				throw new MediaCatalogError(409, 'A match for this title is already being saved.')
			}
			const operation = Symbol()
			for (const entry of locked) {
				manualChanges.set(entry, operation)
			}
			try {
				const match = await readSelectedMatch(provider, id, language)
				ensureCurrentLanguage(group.kind, id, language)
				return saveManualMatch(key, group.kind, keys, operation, match)
			} catch (error) {
				if (error instanceof MediaCatalogError) {
					throw error
				}
				throw new MediaCatalogError(502, providerError(PROVIDERS[group.kind], error))
			} finally {
				releaseManualChanges(locked, operation)
			}
		},
	}
}
