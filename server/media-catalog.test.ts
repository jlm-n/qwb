// @vitest-environment node

import { mkdtempSync, rmSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryFile, LibraryRootId, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { MediaCandidate, ProviderEpisode, TvShowHeader } from '../src/types/library-media.ts'
import { mediaResponse } from './media-api.ts'
import { createMediaCatalog } from './media-catalog.ts'
import { collectMediaGroups, movieFolderObservationKey } from './media-matching.ts'
import { MediaProviderError, type createMediaProviders } from './media-providers.ts'
import type { MovieTrackerSource } from './movie-tracker-sources.ts'
import { createMovieWatchlist } from './movie-watchlist.ts'

const movie = { id: 21, title: 'The Arrival', year: 2021, slug: null, aliases: [] }
const movieCorrection = { id: 52, title: 'Arrival Remastered', year: 2021, slug: null, aliases: ['The Arrival'] }
const akaRelease = 'Aku.wa.sonzai.shinai.2023.AKA.Evil.Does.Not.Exist.1080p.BluRay.DDP5.1.x264BV.mkv'
const akaMovie: MediaCandidate = { id: 1064188, title: 'Evil Does Not Exist', year: 2023, slug: null, aliases: [] }
const nearbyMovie: MediaCandidate = { ...akaMovie, id: 1064189, year: 2024 }
const show = { id: 67, title: 'Harbor Lights', year: 2025, slug: 'harbor-lights', aliases: [] }
const showHeader: TvShowHeader = {
	posterUrl: 'https://artworks.thetvdb.com/banners/v4/series/67/posters/harbor-lights.jpg',
	startYear: 2025,
	endYear: 2026,
	status: 'ended',
}
const showHeaderPath = '/media/titles/tvdb_67/show-header'
const tvdbLanguages = [
	{ id: 'eng', name: 'English' },
	{ id: 'fra', name: 'French' },
]
const tvdbLanguagePath = '/media/titles/tvdb_67/tvdb-language'
const episodes: ProviderEpisode[] = [
	{ id: 101, season: 1, number: 1, title: 'The Departure', airDate: '2026-12-02' },
	{ id: 102, season: 1, number: 2, title: 'The Return', airDate: '2026-12-05' },
	{ id: 103, season: 1, number: 3, title: 'Unscheduled', airDate: null },
]
const completed: LibraryTorrentLink = {
	hash: 'completed',
	index: 0,
	name: 'Harbor.Lights.S01E01',
	progress: 1,
	priority: 1,
	evidence: 'path',
}
const queued: LibraryTorrentLink = { hash: 'queued', index: 0, name: 'Harbor.Lights.S01E02', progress: 0, priority: 1, evidence: 'path' }

function file(root: LibraryRootId, path: string, torrents: LibraryTorrentLink[] = []): LibraryFile {
	return {
		root,
		path,
		size: 4096,
		modifiedAt: '2026-12-03T08:00:00Z',
		stale: false,
		association: torrents.length > 0 ? 'linked' : 'unassociated',
		torrents,
	}
}

function movieReleasePath(release: string) {
	return `${release.slice(0, -4)}/${release}`
}

function oldMovieKey(folder: string, title: string, year: number | null) {
	return Buffer.from(JSON.stringify(['movie', folder, title, year])).toString('base64url')
}

function data() {
	const path = 'Harbor Lights (2025)/Season 1/Harbor.Lights.S01E02.mkv'
	return {
		files: [
			file('movies', 'The Arrival (2021)/The.Arrival.2021.1080p.mkv'),
			file('tvshows', 'Harbor Lights (2025)/Season 1/Harbor.Lights.S01E01.mkv', [completed]),
		],
		torrentFiles: [{ root: 'tvshows' as const, path, torrent: queued }],
		readyRoots: new Set<LibraryRootId>(['movies', 'tvshows']),
		torrentHealthy: true,
	}
}

function akaInventory() {
	return { ...data(), files: [file('movies', movieReleasePath(akaRelease))], torrentFiles: [] }
}

const linkedMovieTorrent: LibraryTorrentLink = {
	hash: 'a'.repeat(40),
	name: 'The.Arrival.1080p',
	tracker: 'aither.cc',
	index: 0,
	progress: 1,
	priority: 1,
	evidence: 'path',
}

function linkedMovieInventory(release: string, torrents = [linkedMovieTorrent]) {
	const path = release.includes('/') ? release : movieReleasePath(release)
	return {
		files: [file('movies', path, torrents)],
		torrentFiles: torrents.map((torrent) => ({ root: 'movies' as const, path, torrent })),
		readyRoots: new Set<LibraryRootId>(['movies']),
		torrentHealthy: true,
	}
}

function providers() {
	return {
		tmdb: {
			search: vi.fn<(query: string, year?: number) => Promise<MediaCandidate[]>>().mockResolvedValue([movie]),
			title: vi
				.fn<(id: number) => Promise<MediaCandidate>>()
				.mockImplementation((id) => Promise.resolve(id === movie.id ? movie : movieCorrection)),
		},
		tvdb: {
			search: vi.fn<(query: string, year?: number) => Promise<MediaCandidate[]>>().mockResolvedValue([show]),
			title: vi.fn<(id: number, language?: string) => Promise<MediaCandidate>>().mockResolvedValue(show),
			episodes: vi.fn<(id: number, language?: string, season?: number) => Promise<ProviderEpisode[]>>().mockResolvedValue(episodes),
			languages: vi.fn<() => Promise<typeof tvdbLanguages>>().mockResolvedValue(tvdbLanguages),
		},
	}
}

const databases: DatabaseSync[] = []
const catalogs: ReturnType<typeof createMediaCatalog>[] = []
const temporaryDirectories: string[] = []

function open(
	catalogProviders: ReturnType<typeof createMediaProviders>,
	path = ':memory:',
	lookupMovieTmdbId?: (source: MovieTrackerSource) => Promise<number | undefined>,
	refreshIntervals?: Parameters<typeof createMediaCatalog>[3]
) {
	const database = new DatabaseSync(path)
	const catalog = createMediaCatalog(database, catalogProviders, lookupMovieTmdbId, refreshIntervals)
	databases.push(database)
	catalogs.push(catalog)
	return { database, catalog }
}

function settle(catalog: ReturnType<typeof createMediaCatalog>) {
	return vi.waitUntil(() => !catalog.state().refreshing)
}

function mediaRequest(catalog: ReturnType<typeof createMediaCatalog>, path: string, method = 'GET', body?: object) {
	const input = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method }) as IncomingMessage
	return mediaResponse(catalog, input, new URL(path, 'http://localhost'))
}

async function reopenMovieHistory(
	mock: ReturnType<typeof providers>,
	matches: ReadonlyMap<string, MediaCandidate>,
	removed: string[] = []
) {
	const directory = mkdtempSync(join(tmpdir(), 'qwb-movie-folder-history-'))
	temporaryDirectories.push(directory)
	const path = join(directory, 'library.sqlite')
	const { database, catalog } = open(mock, path)
	const saveMatch = database.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)')
	for (const [key, metadata] of matches) {
		saveMatch.run(key, JSON.stringify({ metadata, candidates: [], episodes: [], checkedAt: Date.now() }))
	}
	const remove = database.prepare('INSERT INTO media_removed_shows (entry_key, show_key) VALUES (?, ?)')
	for (const key of removed) {
		remove.run(key, `tmdb_${matches.get(key)?.id}`)
	}
	await catalog.close()
	database.close()
	return open(mock, path)
}

afterEach(async () => {
	await Promise.all(catalogs.splice(0).map((catalog) => catalog.close()))
	for (const database of databases.splice(0)) {
		if (database.isOpen) {
			database.close()
		}
	}
	for (const path of temporaryDirectories.splice(0)) {
		rmSync(path, { recursive: true, force: true })
	}
	vi.useRealTimers()
})

describe('media catalog', () => {
	it('recovers one compatible legacy match while hiding old nested, flat, and superseded movie rows', async () => {
		const mock = providers()
		const folder = 'Wallace and Gromit The Curse of the WereRabbit (2005)'
		const nested = `${folder}/Wallace & Gromit The Curse of the Were-Rabbit (2005)`
		const oldKey = oldMovieKey(nested, 'wallace and gromit the curse of the were rabbit', 2005)
		const compatible = { ...movie, id: 105, title: 'Wallace & Gromit: The Curse of the Were-Rabbit', year: 2005 }
		const unrelated = { ...movie, id: 106, title: 'Other Movie', year: 2024 }
		const flat = { ...movie, id: 107, title: 'Flat Movie' }
		const absent = { ...movie, id: 108, title: 'Past Movie', year: 2022 }
		const sameFolderOldKey = oldMovieKey(folder, 'superseded release', 2005)
		const { database, catalog } = await reopenMovieHistory(
			mock,
			new Map([
				[oldKey, compatible],
				[oldMovieKey(`${folder}/Other Movie (2024)`, 'other movie', 2024), unrelated],
				[oldMovieKey('', 'flat movie', 2021), flat],
				[movieFolderObservationKey('Past Movie (2022)'), absent],
				[sameFolderOldKey, { ...movie, id: 109 }],
			])
		)
		const files = [
			file('movies', `${nested}/Wallace.and.Gromit.The.Curse.of.the.Were-Rabbit.2005.mkv`),
			file('movies', `${folder}/Other Movie (2024)/Other.Movie.2024.mkv`),
			file('movies', 'Flat.Movie.2021.mkv'),
		]
		catalog.update({ ...data(), files, torrentFiles: [], refreshMetadata: false })

		const titles = catalog.titles('movie').titles
		expect(titles).toHaveLength(2)
		expect(catalog.detail(oldKey)).toMatchObject({ title: { key: 'tmdb_105', metadata: compatible }, files: files.slice(0, 2) })
		expect(catalog.detail('tmdb_108').title).toMatchObject({ fileCount: 0, metadata: absent })
		expect(
			JSON.parse(
				String(
					database.prepare('SELECT match_json FROM media_matches WHERE entry_key = ?').get(movieFolderObservationKey(folder))
						?.match_json
				)
			).metadata
		).toMatchObject({ id: 105 })
		expect(() => catalog.detail('tmdb_106')).toThrow('This title is no longer in the library.')
		expect(() => catalog.detail(oldMovieKey('', 'flat movie', 2021))).toThrow('This title is no longer in the library.')
		catalog.update({ ...data(), files: [], torrentFiles: [], refreshMetadata: false })
		expect(
			catalog
				.titles('movie')
				.titles.map(({ key }) => key)
				.sort()
		).toEqual(['tmdb_105', 'tmdb_108'])
		expect(() => catalog.detail(sameFolderOldKey)).toThrow('This title is no longer in the library.')
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tmdb.title).not.toHaveBeenCalled()
	})

	it('keeps canonical matches and removals authoritative while ignoring a child removal or conflicting legacy IDs', async () => {
		const mock = providers()
		const splitFolder = 'The Arrival (2021)'
		const firstCopy = `${splitFolder}/The.Arrival.2021.1080p`
		const secondCopy = `${splitFolder}/The.Arrival.2021.2160p`
		const childRemovalFolder = 'Another Movie (2024)'
		const removedCopy = `${childRemovalFolder}/Another.Movie.2024.1080p`
		const childRemoval = oldMovieKey(removedCopy, 'another movie', 2024)
		const confirmedFolder = 'Final Movie (2020)'
		const confirmedCopy = `${confirmedFolder}/Final.Movie.2020.1080p`
		const rootRemovalFolder = 'Removed Movie (2024)'
		const rootRemoval = movieFolderObservationKey(rootRemovalFolder)
		const confirmed = { ...movie, id: 110, title: 'Final Movie', year: 2020 }
		const { catalog } = await reopenMovieHistory(
			mock,
			new Map([
				[oldMovieKey(firstCopy, 'the arrival', 2021), movie],
				[oldMovieKey(secondCopy, 'the arrival', 2021), movieCorrection],
				[childRemoval, { ...movie, id: 109, title: 'Another Movie', year: 2024 }],
				[movieFolderObservationKey(confirmedFolder), confirmed],
				[oldMovieKey(confirmedCopy, 'final movie', 2020), { ...confirmed, id: 111 }],
				[rootRemoval, { ...movie, id: 112, title: 'Removed Movie', year: 2024 }],
			]),
			[childRemoval, rootRemoval]
		)
		const files = [
			file('movies', `${firstCopy}/The.Arrival.2021.1080p.mkv`),
			file('movies', `${secondCopy}/The.Arrival.2021.2160p.mkv`),
			file('movies', `${removedCopy}/Another.Movie.2024.1080p.mkv`),
			file('movies', `${confirmedCopy}/Final.Movie.2020.1080p.mkv`),
			file('movies', `${rootRemovalFolder}/Removed.Movie.2024.mkv`),
		]
		catalog.update({ ...data(), files, torrentFiles: [], refreshMetadata: false })

		expect(catalog.titles('movie').titles).toHaveLength(3)
		expect(catalog.detail(movieFolderObservationKey(splitFolder)).title).toMatchObject({ matchStatus: 'unmatched', fileCount: 2 })
		expect(catalog.detail(movieFolderObservationKey(childRemovalFolder)).title).toMatchObject({
			matchStatus: 'unmatched',
			fileCount: 1,
		})
		expect(catalog.detail(movieFolderObservationKey(confirmedFolder)).title).toMatchObject({ metadata: confirmed, key: 'tmdb_110' })
		expect(() => catalog.detail(childRemoval)).toThrow('This title is no longer in the library.')
		expect(() => catalog.detail(rootRemoval)).toThrow('This title is no longer in the library.')
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('validates and stores the TVDB language without refreshing saved data until the next sync', async () => {
		const mock = providers()
		const { catalog, database } = open(mock)
		catalog.update(data())
		await settle(catalog)
		const previous = catalog.detail('tvdb_67')
		const previousStatus = catalog.refreshStatus()
		vi.clearAllMocks()

		await expect(mediaRequest(catalog, tvdbLanguagePath)).resolves.toEqual({
			status: 200,
			body: { language: null, languages: tvdbLanguages },
		})
		await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 12 })).resolves.toMatchObject({ status: 400 })
		await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'unknown' })).resolves.toMatchObject({ status: 400 })
		await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'eng', refresh: 'true' })).resolves.toMatchObject({
			status: 400,
		})
		await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra' })).resolves.toEqual({
			status: 200,
			body: { language: 'fra' },
		})
		expect(mock.tvdb.title).not.toHaveBeenCalled()
		expect(mock.tvdb.episodes).not.toHaveBeenCalled()
		expect(catalog.detail('tvdb_67')).toEqual(previous)
		expect(catalog.refreshStatus()).toEqual(previousStatus)
		await catalog.close()

		const reopened = createMediaCatalog(database, mock)
		catalogs.push(reopened)
		reopened.update({ ...data(), refreshMetadata: false })
		await expect(mediaRequest(reopened, tvdbLanguagePath)).resolves.toEqual({
			status: 200,
			body: { language: 'fra', languages: tvdbLanguages },
		})
		const translatedShow = { ...show, title: 'Les lumières du port', aliases: [show.title] }
		const translatedEpisode = { ...episodes[0], title: 'Le départ', aliases: [episodes[0].title] }
		mock.tvdb.title.mockResolvedValueOnce(translatedShow)
		mock.tvdb.episodes.mockResolvedValueOnce([translatedEpisode, ...episodes.slice(1)])
		reopened.refresh()
		await settle(reopened)
		expect(reopened.detail('tvdb_67')).toMatchObject({
			title: { metadata: translatedShow },
			files: previous.files,
			episodes: [{ ...translatedEpisode, localStatus: 'present', torrentStatus: 'complete' }, ...episodes.slice(1)],
		})
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id, 'fra')
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id, 'fra')
		expect(mock.tmdb.title).not.toHaveBeenCalled()

		vi.clearAllMocks()
		await expect(mediaRequest(reopened, tvdbLanguagePath, 'PUT', { language: null, refresh: false })).resolves.toEqual({
			status: 200,
			body: { language: null },
		})
		reopened.refresh()
		await settle(reopened)
		expect(reopened.detail('tvdb_67').title.title).toBe(show.title)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)
	})

	it('ignores legacy global TVDB settings and applies each show language independently', async () => {
		const other = { ...show, id: 68, title: 'The Labyrinth', slug: 'the-labyrinth' }
		const mock = providers()
		mock.tvdb.search.mockImplementation(async (title) => [title === show.title ? show : other])
		mock.tvdb.title.mockImplementation(async (id) => (id === show.id ? show : other))
		const { catalog, database } = open(mock)
		database.exec(
			"CREATE TABLE media_tvdb_settings (id INTEGER PRIMARY KEY, language TEXT); INSERT INTO media_tvdb_settings VALUES (1, 'eng')"
		)
		await catalog.close()

		const reopened = createMediaCatalog(database, mock)
		catalogs.push(reopened)
		const inventory = data()
		inventory.files.push(file('tvshows', 'The Labyrinth (2025)/The.Labyrinth.S01E01.mkv'))
		reopened.update(inventory)
		await settle(reopened)
		expect(mock.tvdb.title).toHaveBeenCalledWith(show.id)
		expect(mock.tvdb.title).toHaveBeenCalledWith(other.id)
		await expect(reopened.tvdbLanguages('tvdb_67')).resolves.toMatchObject({ language: null })
		await expect(reopened.tvdbLanguages('tvdb_68')).resolves.toMatchObject({ language: null })
		await reopened.setTvdbLanguage('tvdb_67', 'fra')
		vi.clearAllMocks()

		reopened.refresh(true, 'tvdb')
		await settle(reopened)
		expect(mock.tvdb.title.mock.calls).toEqual(expect.arrayContaining([[show.id, 'fra'], [other.id]]))
		expect(mock.tvdb.episodes.mock.calls).toEqual(expect.arrayContaining([[show.id, 'fra'], [other.id]]))
		await expect(reopened.tvdbLanguages('tvdb_68')).resolves.toMatchObject({ language: null })
	})

	it.each(['manual match', 'restore show', 'title refresh'] as const)('uses the TVDB language for %s', async (action) => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update({ ...data(), refreshMetadata: false })
		const titleKey = catalog.titles('show').titles[0].key
		const showPath = '/media/titles/tvdb_67'
		if (action === 'title refresh') {
			await catalog.match(titleKey, show.id)
		} else {
			await catalog.addShow(show.id)
		}
		await mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra' })
		if (action === 'restore show') {
			catalog.removeTitle('tvdb_67')
		}
		vi.clearAllMocks()
		const translated = { ...show, title: 'Les lumières du port', aliases: [show.title] }
		mock.tvdb.title.mockResolvedValueOnce(translated)
		const requests = {
			'manual match': { path: `/media/titles/${titleKey}/match`, method: 'PUT', body: { id: show.id }, status: 200 },
			'restore show': { path: '/media/shows', method: 'POST', body: { id: show.id }, status: 200 },
			'title refresh': { path: `${showPath}/refresh-metadata`, method: 'POST', status: 200 },
		} satisfies Record<typeof action, { path: string; method: string; body?: object; status: number }>
		const request = requests[action]
		await expect(
			mediaRequest(catalog, request.path, request.method, 'body' in request ? request.body : undefined)
		).resolves.toMatchObject({
			status: request.status,
		})
		expect(catalog.detail('tvdb_67').title.metadata).toMatchObject(translated)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id, 'fra')
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id, 'fra')
	})

	it('keeps a newer TVDB language setting when earlier validation finishes later', async () => {
		const mock = providers()
		let finishValidation: ((value: typeof tvdbLanguages) => void) | undefined
		const validation = new Promise<typeof tvdbLanguages>((resolve) => {
			finishValidation = resolve
		})
		mock.tvdb.languages.mockReturnValueOnce(validation)
		const { catalog } = open(mock)
		await catalog.addShow(show.id)
		const earlier = mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra' })
		try {
			await vi.waitFor(() => expect(mock.tvdb.languages).toHaveBeenCalledTimes(1))
			await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'eng' })).resolves.toEqual({
				status: 200,
				body: { language: 'eng' },
			})
		} finally {
			finishValidation?.(tvdbLanguages)
		}
		await expect(earlier).resolves.toMatchObject({ status: 409 })
		await expect(mediaRequest(catalog, tvdbLanguagePath)).resolves.toEqual({
			status: 200,
			body: { language: 'eng', languages: tvdbLanguages },
		})
	})

	it('discards a title refresh when the TVDB language changes while its episodes are loading', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		const previous = catalog.detail('tvdb_67')
		vi.clearAllMocks()
		let resolveEpisodes: ((value: ProviderEpisode[]) => void) | undefined
		mock.tvdb.episodes.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveEpisodes = resolve
			})
		)
		mock.tvdb.title.mockResolvedValueOnce({ ...show, title: 'Uncommitted title' })
		const refresh = mediaRequest(catalog, '/media/titles/tvdb_67/refresh-metadata', 'POST')
		try {
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id))
			await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra' })).resolves.toMatchObject({ status: 200 })
		} finally {
			resolveEpisodes?.([])
		}
		await expect(refresh).resolves.toMatchObject({ status: 409 })
		expect(catalog.detail('tvdb_67')).toEqual(previous)

		await expect(mediaRequest(catalog, '/media/titles/tvdb_67/refresh-metadata', 'POST')).resolves.toMatchObject({ status: 200 })
		expect(mock.tvdb.title).toHaveBeenLastCalledWith(show.id, 'fra')
		expect(mock.tvdb.episodes).toHaveBeenLastCalledWith(show.id, 'fra')
	})

	it('refreshes only the saved TV show when the language request closes while waiting for TVDB', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		const other = { ...show, id: 68, title: 'The Labyrinth', slug: 'the-labyrinth' }
		mock.tvdb.title.mockResolvedValueOnce(other)
		const otherShow = await catalog.addShow(other.id)
		const status = catalog.refreshStatus()
		vi.clearAllMocks()
		const translatedShow = { ...show, title: 'Les lumières du port' }
		const translatedEpisodes = [{ ...episodes[0], title: 'Le départ' }, ...episodes.slice(1)]
		let resolveEpisodes: ((value: ProviderEpisode[]) => void) | undefined
		const pending = new Promise<ProviderEpisode[]>((resolve) => {
			resolveEpisodes = resolve
		})
		mock.tvdb.title.mockResolvedValueOnce(translatedShow)
		mock.tvdb.episodes.mockReturnValueOnce(pending)

		const input = Object.assign(
			Readable.from([Buffer.from(JSON.stringify({ language: 'fra', refresh: true }))], { autoDestroy: false }),
			{ method: 'PUT' }
		)
		const result = mediaResponse(catalog, input as IncomingMessage, new URL(tvdbLanguagePath, 'http://localhost'))
		try {
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id, 'fra'))
			input.destroy()
			await expect(catalog.tvdbLanguages('tvdb_67')).resolves.toMatchObject({ language: 'fra' })
		} finally {
			resolveEpisodes?.(translatedEpisodes)
		}

		await expect(result).resolves.toEqual({ status: 200, body: { language: 'fra', refreshed: true } })
		expect(catalog.detail('tvdb_67')).toMatchObject({
			title: { metadata: translatedShow },
			episodes: translatedEpisodes,
		})
		expect(catalog.detail('tvdb_68')).toEqual(otherShow)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id, 'fra')
		expect(mock.tvdb.search).not.toHaveBeenCalled()
		expect(mock.tmdb.title).not.toHaveBeenCalled()
		expect(catalog.refreshStatus()).toEqual(status)
	})

	it('reports a refresh failure while keeping the saved language and cached TV metadata', async () => {
		const mock = providers()
		const { catalog, database } = open(mock)
		catalog.update(data())
		await settle(catalog)
		const previous = catalog.detail('tvdb_67')
		mock.tvdb.title.mockResolvedValueOnce({ ...show, title: 'An unapplied title' })
		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))

		await expect(mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra', refresh: true })).resolves.toEqual({
			status: 200,
			body: { language: 'fra', refreshed: false, refreshError: 'TVDB returned HTTP 503.' },
		})
		await catalog.close()
		const reopened = createMediaCatalog(database, mock)
		catalogs.push(reopened)
		reopened.update({ ...data(), refreshMetadata: false })
		await expect(reopened.tvdbLanguages('tvdb_67')).resolves.toMatchObject({ language: 'fra' })
		expect(reopened.detail('tvdb_67')).toEqual(previous)
	})

	it('reruns a full refresh with the saved language when its in-flight request uses the old language', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		vi.clearAllMocks()
		let resolveEarlier: ((value: ProviderEpisode[]) => void) | undefined
		const earlier = new Promise<ProviderEpisode[]>((resolve) => {
			resolveEarlier = resolve
		})
		mock.tvdb.episodes.mockReturnValueOnce(earlier)
		const refresh = mediaRequest(catalog, '/media/titles/tvdb_67/refresh-metadata', 'POST')
		try {
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id))
			const save = mediaRequest(catalog, tvdbLanguagePath, 'PUT', { language: 'fra', refresh: true })
			await vi.waitFor(async () => expect(await catalog.tvdbLanguages('tvdb_67')).toMatchObject({ language: 'fra' }))
			expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)
			resolveEarlier?.(episodes)
			await expect(refresh).resolves.toMatchObject({ status: 409 })
			await expect(save).resolves.toEqual({ status: 200, body: { language: 'fra', refreshed: true } })
		} finally {
			resolveEarlier?.(episodes)
		}
		expect(mock.tvdb.episodes.mock.calls).toEqual([[show.id], [show.id, 'fra']])
	})

	it('refreshes only TVDB Specials and preserves the full metadata date and applied language across restart', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const mock = providers()
		const { catalog, database } = open(mock)
		const special = { id: 100, season: 0, number: 1, title: 'Season Preview', airDate: '2026-12-01' }
		const nextSeason = { id: 201, season: 2, number: 1, title: 'New Season', airDate: '2027-01-01' }
		mock.tvdb.episodes.mockResolvedValueOnce([special, ...episodes, nextSeason])
		catalog.update(data())
		await settle(catalog)
		const previous = catalog.detail('tvdb_67')
		const previousStatus = catalog.refreshStatus('tvdb')
		const storedIdentity = () =>
			database
				.prepare(
					"SELECT json_extract(identity_json, '$.checkedAt') AS checkedAt, json_extract(identity_json, '$.tvdbLanguage') AS applied FROM media_identities WHERE identity_key = 'tvdb_67'"
				)
				.get()
		const previousIdentity = storedIdentity()
		expect(previousIdentity).toEqual({ checkedAt: expect.any(Number), applied: null })
		await catalog.setTvdbLanguage('tvdb_67', 'fra')

		vi.clearAllMocks()
		vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
		const updated = { ...special, id: episodes[1].id, title: 'Avant-première' }
		mock.tvdb.episodes.mockResolvedValueOnce([updated])
		const refreshPath = '/media/titles/tvdb_67/refresh-metadata?season=0'
		await expect(mediaRequest(catalog, refreshPath, 'POST')).resolves.toMatchObject({ status: 200 })
		const detail = catalog.detail('tvdb_67')
		expect(detail.title).toEqual(previous.title)
		expect(detail.episodes[0]).toMatchObject(updated)
		expect(detail.episodes.slice(1)).toEqual(previous.episodes.slice(1).filter(({ id }) => id !== updated.id))
		expect(detail.episodes.filter(({ id }) => id === updated.id)).toHaveLength(1)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id, 'fra', 0)
		expect(mock.tvdb.title).not.toHaveBeenCalled()
		expect(mock.tvdb.search).not.toHaveBeenCalled()
		expect(storedIdentity()).toEqual(previousIdentity)
		expect(catalog.refreshStatus('tvdb')).toEqual(previousStatus)

		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		await expect(mediaRequest(catalog, refreshPath, 'POST')).resolves.toMatchObject({ status: 502 })
		mock.tvdb.episodes.mockResolvedValueOnce([nextSeason])
		await expect(mediaRequest(catalog, refreshPath, 'POST')).resolves.toMatchObject({ status: 502 })
		await expect(mediaRequest(catalog, '/media/titles/tmdb_21/refresh-metadata?season=1', 'POST')).resolves.toMatchObject({
			status: 400,
		})
		expect(catalog.detail('tvdb_67')).toEqual(detail)

		await catalog.close()
		const reopened = createMediaCatalog(database, mock)
		catalogs.push(reopened)
		reopened.update({ ...data(), refreshMetadata: false })
		expect(reopened.detail('tvdb_67')).toEqual(detail)
		expect(storedIdentity()).toEqual(previousIdentity)
		await expect(reopened.tvdbLanguages('tvdb_67')).resolves.toMatchObject({ language: 'fra' })
	})

	it('coalesces duplicate season requests and serializes season and full refreshes of the same show', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		vi.clearAllMocks()
		const lastSeason = { id: 201, season: 2, number: 1, title: 'Finale', airDate: '2027-01-01' }
		const lastSeasonRevised = { ...lastSeason, title: 'Finale Revised' }
		let resolveEarlier: ((value: ProviderEpisode[]) => void) | undefined
		const earlier = new Promise<ProviderEpisode[]>((resolve) => {
			resolveEarlier = resolve
		})
		mock.tvdb.episodes.mockReturnValueOnce(earlier)
		mock.tvdb.episodes.mockResolvedValueOnce([...episodes, lastSeason])
		mock.tvdb.episodes.mockResolvedValueOnce([lastSeasonRevised])
		const first = catalog.refreshTitleMetadata('tvdb_67', 1)
		const full = catalog.refreshTitleMetadata('tvdb_67')
		const last = catalog.refreshTitleMetadata('tvdb_67', 2)
		try {
			expect(catalog.refreshTitleMetadata('tvdb_67', 1)).toBe(first)
			expect(catalog.refreshTitleMetadata('tvdb_67', 2)).toBe(last)
			expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id, undefined, 1)
			expect(mock.tvdb.title).not.toHaveBeenCalled()
		} finally {
			resolveEarlier?.(episodes)
		}
		await Promise.all([first, full, last])
		expect(mock.tvdb.episodes.mock.calls).toEqual([[show.id, undefined, 1], [show.id], [show.id, undefined, 2]])
		expect(catalog.detail('tvdb_67').episodes).toMatchObject([...episodes, lastSeasonRevised])
	})

	it('fetches a show header only when requested, shares simultaneous lookups, and restores it from the database', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-show-header-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const fetchHeader = vi.fn<(id: number) => Promise<TvShowHeader>>().mockResolvedValue(showHeader)
		const { catalog, database } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } }, path)
		await catalog.addShow(show.id)
		await expect(mediaRequest(catalog, '/media/titles?kind=show')).resolves.toMatchObject({
			status: 200,
			body: { titles: [{ showStatus: 'unknown' }] },
		})
		expect(catalog.titles('show').titles[0]).not.toHaveProperty('showStatusStale')
		await mediaRequest(catalog, '/media/titles/tvdb_67')
		expect(fetchHeader).not.toHaveBeenCalled()

		const result = { status: 200, body: showHeader }
		await expect(Promise.all([mediaRequest(catalog, showHeaderPath), mediaRequest(catalog, showHeaderPath)])).resolves.toEqual([
			result,
			result,
		])
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual(result)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'ended' }])
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)

		await catalog.close()
		database.close()
		const { catalog: reopened } = open({ tmdb: undefined, tvdb: undefined }, path)
		reopened.update({ ...data(), refreshMetadata: false })
		expect(reopened.titles('show').titles.find(({ key }) => key === 'tvdb_67')).toMatchObject({ showStatus: 'ended' })
		await expect(mediaRequest(reopened, showHeaderPath)).resolves.toEqual(result)
	})

	it('uses the latest TVDB series status captured by matching, detail lookup and metadata sync', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-04T08:00:00Z'))
		const mock = providers()
		const fetchHeader = vi.fn<(id: number) => Promise<TvShowHeader>>().mockResolvedValue(showHeader)
		const { catalog, database } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } })
		const inventory = { ...data(), refreshMetadata: false }
		catalog.update(inventory)
		const [unmatched] = catalog.titles('show').titles
		expect(unmatched).not.toHaveProperty('showStatus')
		mock.tvdb.title.mockResolvedValueOnce({ ...show, showStatus: 'continuing' })
		await catalog.match(unmatched.key, show.id)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'continuing' }])
		expect(fetchHeader).not.toHaveBeenCalled()

		vi.setSystemTime(new Date('2026-12-04T08:05:00Z'))
		await mediaRequest(catalog, showHeaderPath)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'ended' }])
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)

		vi.setSystemTime(new Date('2026-12-04T08:10:00Z'))
		mock.tvdb.title.mockResolvedValueOnce({ ...show, showStatus: 'upcoming' })
		catalog.refresh(true, 'tvdb')
		await settle(catalog)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'upcoming' }])
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)

		vi.setSystemTime(new Date('2026-12-04T12:00:00Z'))
		mock.tvdb.title.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		catalog.refresh(true, 'tvdb')
		await settle(catalog)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'upcoming' }])
		await catalog.close()

		const reopened = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(reopened)
		reopened.update(inventory)
		expect(reopened.titles('show').titles).toMatchObject([{ showStatus: 'upcoming' }])
	})

	it.each([
		{ tvdbInterval: 60 * 60 * 1000, titleTtlHours: 1 },
		{ tvdbInterval: 0, titleTtlHours: 6 },
	])('ages the winning TVDB status using its own cache interval ($tvdbInterval)', async ({ tvdbInterval, titleTtlHours }) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const start = Date.parse('2026-12-04T08:00:00Z')
		vi.setSystemTime(start)
		const hour = 60 * 60 * 1000
		const mock = providers()
		mock.tvdb.title.mockResolvedValueOnce({ ...show, showStatus: 'continuing' })
		const fetchHeader = vi.fn<(id: number) => Promise<TvShowHeader>>().mockResolvedValue(showHeader)
		const { catalog } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } }, ':memory:', undefined, {
			tvdb: tvdbInterval,
		})
		await catalog.addShow(show.id)
		const headerCheckedAt = start + titleTtlHours * hour

		vi.setSystemTime(headerCheckedAt - 1)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'continuing', showStatusStale: false }])
		vi.setSystemTime(headerCheckedAt)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'continuing', showStatusStale: true }])
		expect(fetchHeader).not.toHaveBeenCalled()

		await mediaRequest(catalog, showHeaderPath)
		vi.setSystemTime(headerCheckedAt + 6 * hour - 1)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'ended', showStatusStale: false }])
		vi.setSystemTime(headerCheckedAt + 6 * hour)
		expect(catalog.titles('show').titles).toMatchObject([{ showStatus: 'ended', showStatusStale: true }])
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id)
	})

	it('suppresses repeat lookups after a TVDB failure and retains cached show artwork', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-04T00:00:00Z'))
		const mock = providers()
		const fetchHeader = vi
			.fn<(id: number) => Promise<TvShowHeader>>()
			.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
			.mockResolvedValueOnce(showHeader)
			.mockRejectedValue(new MediaProviderError('TVDB', 429, 10 * 60 * 1000))
		const { catalog } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } })
		await catalog.addShow(show.id)
		const fallback = { status: 200, body: { posterUrl: null, startYear: 2025, endYear: null, status: 'unknown' } }
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual(fallback)
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual(fallback)
		expect(fetchHeader).toHaveBeenCalledTimes(1)

		vi.setSystemTime(new Date('2026-12-04T00:06:00Z'))
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		vi.setSystemTime(new Date('2026-12-04T06:07:00Z'))
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		vi.setSystemTime(new Date('2026-12-04T06:13:00Z'))
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		expect(fetchHeader).toHaveBeenCalledTimes(3)
	})

	it('refreshes old banner caches on demand and retains the series years when TVDB is unavailable', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-04T00:00:00Z'))
		const mock = providers()
		const fetchHeader = vi
			.fn<(id: number) => Promise<TvShowHeader>>()
			.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
			.mockResolvedValueOnce(showHeader)
		const { catalog, database } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } })
		await catalog.addShow(show.id)
		const oldHeader = {
			bannerUrl: 'https://artworks.thetvdb.com/banners/graphical/harbor-lights.jpg',
			startYear: 2024,
			endYear: 2026,
			status: 'ended',
		}
		database
			.prepare('INSERT INTO media_tv_show_headers (tvdb_id, header_json, checked_at) VALUES (?, ?, ?)')
			.run(show.id, JSON.stringify(oldHeader), Date.now())

		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({
			status: 200,
			body: { posterUrl: null, startYear: 2024, endYear: 2026, status: 'ended' },
		})
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)

		vi.setSystemTime(new Date('2026-12-04T00:06:00Z'))
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		expect(fetchHeader).toHaveBeenCalledTimes(2)
	})

	it('automatically matches the dated TVDB country edition and marks its dotted release present', async () => {
		const french = { ...show, title: 'En thérapie (FR)', year: 2021, slug: 'en-therapie-fr' }
		const mock = providers()
		mock.tvdb.search.mockResolvedValue([{ ...show, id: 69, title: 'En thérapie', year: 2012 }, french])
		mock.tvdb.title.mockResolvedValue(french)
		const { catalog } = open(mock)
		const folder = 'En Therapie'
		const local = file('tvshows', `${folder}/Season 1/En.Therapie.2021.S01.E01.VOF.1080p.Bluray.Remux.AVC.DTS-HD.MA.5.1-FtLi.mkv`)
		catalog.update({ ...data(), files: [local], torrentFiles: [] })
		await settle(catalog)
		expect(mock.tvdb.search).toHaveBeenCalledWith('En Therapie', 2021)
		expect(catalog.detail('tvdb_67')).toMatchObject({
			title: { metadata: french, observedFolders: [folder] },
			episodes: [{ localStatus: 'present', files: [local] }, { localStatus: 'absent' }, { localStatus: 'absent' }],
		})
	})

	it('keeps a confirmed show folder when a nested release uses its correct edition name', async () => {
		const title = { ...show, title: 'Light & Magic', year: 2022 }
		const mock = providers()
		mock.tvdb.title.mockResolvedValue(title)
		const { catalog, database } = open(mock)
		const folder = 'Light.and.Magic.2023'
		const old = file('tvshows', `${folder}/Season 1/01.mkv`)
		const nested = file('tvshows', `${folder}/Light & Magic (2022) S01/Light & Magic (2022) S01E01.mkv`)
		const remake = file('tvshows', `${folder}/Light and Magic (2012) S01/Light and Magic (2012) S01E02.mkv`)
		const unrelated = file('tvshows', `${folder}/Other Show (2022) S01/Other Show (2022) S01E02.mkv`)
		const [owner] = collectMediaGroups([old])
		const options = { ...data(), refreshMetadata: false, torrentFiles: [] }
		catalog.update({ ...options, files: [old] })
		await catalog.match(owner.key, show.id)
		catalog.setPreferredFolder('tvdb_67', folder)

		const reopened = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(reopened)
		const saved = { ...options, files: [nested, remake, unrelated] }
		reopened.update(saved)
		expect(reopened.detail('tvdb_67')).toMatchObject({
			title: { observedFolders: [folder], preferredFolder: folder, fileCount: 1 },
			files: [nested],
			episodes: [{ files: [nested], localStatus: 'present' }, { files: [], localStatus: 'absent' }, { files: [] }],
		})
		expect(reopened.titles('show').titles.filter(({ matchStatus }) => matchStatus === 'unmatched')).toHaveLength(2)
		expect(mock.tvdb.search).not.toHaveBeenCalled()

		reopened.removeTitle('tvdb_67')
		reopened.update(saved)
		expect(reopened.titles('show').titles).toHaveLength(2)
		expect(reopened.titles('show').titles.map(({ folder }) => folder)).not.toContain(`${folder}/Light & Magic (2022) S01`)
	})

	it.each(['removed', 'matched'] as const)('respects a %s nested observation when the show folder is matched', async (state) => {
		const alternate = { ...show, id: 92, title: 'Harbor Lights Reissue' }
		const mock = providers()
		mock.tvdb.title.mockImplementation((id) => Promise.resolve(id === alternate.id ? alternate : show))
		const { catalog } = open(mock)
		const folder = 'Harbor.Lights.2024'
		const direct = file('tvshows', `${folder}/Season 1/01.mkv`)
		const nested = file('tvshows', `${folder}/Harbor Lights (2025) S01/Harbor Lights (2025) S01E02.mkv`)
		const [owner] = collectMediaGroups([direct])
		const [child] = collectMediaGroups([nested])
		const options = { ...data(), refreshMetadata: false, torrentFiles: [] }
		catalog.update({ ...options, files: [nested] })
		if (state === 'removed') {
			catalog.removeTitle(child.key)
		} else {
			await catalog.match(child.key, alternate.id)
		}
		catalog.update({ ...options, files: [direct, nested] })
		await catalog.match(owner.key, show.id)
		expect(catalog.detail('tvdb_67').files).toEqual([direct])
		if (state === 'removed') {
			expect(catalog.titles('show').titles).toHaveLength(1)
		} else {
			expect(catalog.detail('tvdb_92').files).toEqual([nested])
		}
	})

	it('assigns a misfiled episode using a confirmed show, coordinate, and original episode alias', async () => {
		const source = { ...show, title: 'Dispatches from Elsewhere', year: 2020 }
		const from = { ...show, id: 92, title: 'FROM', year: 2022 }
		const mock = providers()
		mock.tvdb.title.mockImplementation((id) => Promise.resolve(id === from.id ? from : source))
		mock.tvdb.episodes.mockImplementation((id) =>
			Promise.resolve(
				id === from.id
					? [
							...episodes,
							{ ...episodes[0], id: 301, season: 3, number: 1, title: 'Fracture', aliases: ['Shatter'] },
							{ ...episodes[0], id: 302, season: 3, number: 2, title: 'When We Go' },
							{ ...episodes[0], id: 303, season: 3, number: 3, title: 'Mouse Trap' },
						]
					: [...episodes, { ...episodes[0], id: 503, season: 3, number: 3 }]
			)
		)
		const { catalog, database } = open(mock)
		const sourceFolder = 'Dispatches.from.Elsewhere.2020'
		const targetFolder = 'From.2022'
		const sourceDirect = file('tvshows', `${sourceFolder}/Season.01/01.mkv`)
		const targetDirect = file('tvshows', `${targetFolder}/Season.01/01.mkv`)
		const positive = file('tvshows', `${sourceFolder}/Season.03/From.S03E01.Shatter.REPACK.1080p.AMZN.WEB-DL.mkv`)
		const wrongTitle = file('tvshows', `${sourceFolder}/Season.03/From.S03E02.When.We.Go.Extras.1080p.mkv`)
		const wrongYear = file('tvshows', `${sourceFolder}/Season.03/From.2024.S03E02.When.We.Go.1080p.mkv`)
		const coordinateExists = file('tvshows', `${sourceFolder}/Season.03/From.S03E03.Mouse.Trap.1080p.mkv`)
		const inventory = { ...data(), refreshMetadata: false, torrentFiles: [] }
		const [owner, target] = collectMediaGroups([sourceDirect, targetDirect])
		catalog.update({ ...inventory, files: [sourceDirect, targetDirect] })
		await catalog.match(owner.key, source.id)
		await catalog.match(target.key, from.id)
		await catalog.close()

		const reopened = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(reopened)
		reopened.update({ ...inventory, files: [sourceDirect, targetDirect, positive, wrongTitle, wrongYear, coordinateExists] })
		expect(reopened.detail('tvdb_92')).toMatchObject({
			title: { observedFolders: [targetFolder] },
			files: [targetDirect, positive],
			episodes: expect.arrayContaining([expect.objectContaining({ id: 301, files: [positive], localStatus: 'present' })]),
		})
		expect(reopened.downloadFolder('show', from.id)).toBe(targetFolder)
		expect(reopened.detail('tvdb_67')).toMatchObject({
			title: { observedFolders: [sourceFolder] },
			files: [sourceDirect, wrongTitle, wrongYear, coordinateExists],
		})
		reopened.removeTitle('tvdb_92')
		expect(reopened.detail('tvdb_67').files).toContain(positive)
	})

	it('lets other requests run during a refresh with immediately available provider responses', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		const inventory = data()
		catalog.update({
			...inventory,
			files: ['First', 'Second', 'Third'].map((title) => file('movies', `${title}/${title}.mkv`)),
			refreshMetadata: false,
		})

		catalog.refresh(true)
		await setImmediate()
		expect(catalog.titles('movie')).toMatchObject({ refreshing: true, titles: expect.any(Array) })
		await settle(catalog)
		expect(mock.tmdb.search).toHaveBeenCalledTimes(3)
	})

	it('preserves episode torrent evidence from observed folders, aliases, and explicit matches', async () => {
		const mock = providers()
		mock.tvdb.title.mockResolvedValue({ ...show, aliases: ['Harbor at Night'] })
		const { catalog } = open(mock)
		const inventory = data()
		const folderTorrent = { ...completed, name: 'Season Pack', hash: 'folder-pack' }
		const aliasTorrent = { ...queued, name: 'Episode Download', hash: 'alias' }
		const explicitTorrent = { ...completed, name: 'Unrelated', hash: 'explicit' }
		catalog.update({
			...inventory,
			refreshMetadata: false,
			torrentFiles: [
				{ root: 'tvshows', path: 'Harbor Lights (2025)/Season 1/02 - The Return.mkv', torrent: folderTorrent },
				{ root: null, path: 'Harbor.at.Night.S01E03.mkv', torrent: aliasTorrent },
				{ root: 'movies', path: 'Unrelated.S01E03.mkv', torrent: explicitTorrent },
			],
		})

		const key = catalog.titles('show').titles[0].key
		const matched = await catalog.match(key, show.id)
		expect(matched.episodes[1].torrents).toEqual([folderTorrent])
		expect(matched.episodes[2].torrents).toEqual([aliasTorrent])

		catalog.recordTorrentMatch(folderTorrent.hash, { kind: 'episode', tvdbId: show.id + 1 })
		catalog.recordTorrentMatch(explicitTorrent.hash, { kind: 'episode', tvdbId: show.id })
		const refreshed = catalog.detail(matched.title.key)
		expect(refreshed.episodes[1].torrents).toEqual([])
		expect(refreshed.episodes[2].torrents).toEqual([aliasTorrent, explicitTorrent])
	})

	it('fills posters once on existing cached matches and preserves a fresh episode catalog', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const inventory = data()
		const { database, catalog } = open({ tmdb: undefined, tvdb: undefined }, path)
		const insert = database.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)')
		const checkedAt = Date.now()
		for (const { key, kind } of collectMediaGroups(inventory.files)) {
			const metadata = kind === 'show' ? show : movieCorrection
			insert.run(key, JSON.stringify({ metadata, candidates: [], episodes: kind === 'show' ? episodes : [], checkedAt }))
		}
		await catalog.close()
		database.close()

		const mock = providers()
		const posterUrl = 'https://artworks.thetvdb.com/banners/posters/67.jpg'
		mock.tvdb.title.mockResolvedValue({ ...show, posterUrl })
		const reopened = open(mock, path).catalog
		reopened.update(inventory)
		await settle(reopened)
		const [series] = reopened.titles('show').titles
		expect(series.metadata).toMatchObject({ id: show.id, posterUrl })
		expect(reopened.detail(series.key).episodes.map(({ id }) => id)).toEqual(episodes.map(({ id }) => id))
		expect(reopened.titles('movie').titles[0].metadata).toMatchObject({ id: movieCorrection.id, posterUrl: null })
		expect(mock.tvdb.episodes).not.toHaveBeenCalled()
		expect(mock.tmdb.search).not.toHaveBeenCalled()

		reopened.update(inventory)
		await settle(reopened)
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movieCorrection.id)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id)
	})

	it('finds tracker metadata from direct links and matched movie and show folders', async () => {
		const { catalog } = open(providers())
		const inventory = data()
		inventory.files[0] = file('movies', 'The Arrival (2021)/The.Arrival.2021.1080p.mkv', [{ ...completed, hash: 'Movie' }])
		catalog.update(inventory)
		catalog.addTorrentMembers([
			{ root: 'movies', path: 'The Arrival (2021)/The.Arrival.2021.2160p.mkv', torrent: { ...queued, hash: 'MovieCopy' } },
			{
				root: 'tvshows',
				path: 'Harbor Lights (2025) Bonus/Season 1/Harbor.Lights.S01E02.mkv',
				torrent: { ...queued, hash: 'Other' },
			},
		])
		await settle(catalog)

		expect(catalog.trackerMatch('movie')).toEqual({ kind: 'movie', tmdbId: 21 })
		expect(catalog.trackerMatch('MOVIECOPY')).toEqual({ kind: 'movie', tmdbId: 21 })
		expect(catalog.trackerMatch('COMPLETED')).toEqual({ kind: 'episode', tvdbId: 67, season: 1, episode: 1 })
		expect(catalog.trackerMatch('queued')).toEqual({ kind: 'episode', tvdbId: 67, season: 1, episode: 2 })
		expect(catalog.trackerMatch('Other')).toBeUndefined()
	})

	it('retains the show ID for packs while using only unambiguous episode coordinates', async () => {
		const mock = providers()
		mock.tvdb.episodes.mockResolvedValue([...episodes, { ...episodes[0], id: 104, season: 2 }])
		const { catalog } = open(mock)
		catalog.update(data())
		const path = (coordinates: string) => `Harbor Lights (2025)/Harbor.Lights.${coordinates}.mkv`
		catalog.addTorrentMembers([
			{ root: 'tvshows', path: path('S01E01E02'), torrent: { ...queued, hash: 'one-season' } },
			{ root: 'tvshows', path: path('S01E01'), torrent: { ...queued, hash: 'two-seasons' } },
			{ root: 'tvshows', path: path('S02E01'), torrent: { ...queued, hash: 'two-seasons', index: 1 } },
			{ root: 'tvshows', path: path('S01E01E99'), torrent: { ...queued, hash: 'unknown-episode' } },
		])
		await settle(catalog)

		expect(catalog.trackerMatch('one-season')).toEqual({ kind: 'episode', tvdbId: 67, season: 1 })
		expect(catalog.trackerMatch('two-seasons')).toEqual({ kind: 'episode', tvdbId: 67 })
		expect(catalog.trackerMatch('unknown-episode')).toEqual({ kind: 'episode', tvdbId: 67 })
	})

	it('does not pick an ID from conflicting matches or a stale file link', async () => {
		const { catalog } = open(providers())
		const inventory = data()
		inventory.files[0] = file('movies', 'The Arrival (2021)/The.Arrival.2021.1080p.mkv', [completed])
		catalog.update(inventory)
		await settle(catalog)
		expect(catalog.trackerMatch('completed')).toBeUndefined()

		inventory.files[0] = { ...inventory.files[0], stale: true, torrents: [{ ...completed, hash: 'stale' }] }
		catalog.update(inventory)
		expect(catalog.trackerMatch('stale')).toBeUndefined()
		expect(catalog.trackerMatch('missing')).toBeUndefined()
	})

	it('automatically matches the stored library and shows only dated regular episodes on the Calendar', async () => {
		const mock = providers()
		const special = { id: 100, season: 0, number: 1, title: 'Special', airDate: '2026-12-03' }
		mock.tvdb.episodes.mockResolvedValue([...episodes, special])
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		expect(mock.tmdb.search).toHaveBeenCalledWith('The Arrival', 2021)
		expect(mock.tvdb.search).toHaveBeenCalledWith('Harbor Lights', 2025)
		expect(catalog.titles('movie').titles).toMatchObject([
			{ title: 'The Arrival', matchStatus: 'matched', localStatus: 'present', totalFileSize: 4096 },
		])
		const [matched] = catalog.titles('show').titles
		expect(matched).toMatchObject({ title: 'Harbor Lights', matchStatus: 'matched', totalFileSize: 4096 })
		expect(catalog.detail(matched.key).episodes).toMatchObject([...episodes, special])
		expect(catalog.calendar(null, '2026-12-03').episodes).toMatchObject([
			{ id: 101, showKey: matched.key, localStatus: 'present', torrentStatus: 'complete' },
		])
		expect(catalog.calendar('2026-12-04', null).episodes).toMatchObject([
			{ id: 102, showKey: matched.key, localStatus: 'absent', torrentStatus: 'queued' },
		])
		await expect(mediaRequest(catalog, '/media/calendar?from=2026-12-02&to=2026-12-05')).resolves.toMatchObject({
			status: 200,
			body: { episodes: [episodes[0], episodes[1]] },
		})

		catalog.update(data())
		await settle(catalog)
		expect(mock.tmdb.search).toHaveBeenCalledTimes(1)
		expect(mock.tvdb.search).toHaveBeenCalledTimes(1)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(67)
	})

	it.each([
		['The.Arrival.1080p.mkv', null],
		['The.Arrival.1995.1080p.mkv', 1995],
	])('matches %s by the linked tracker TMDB ID and uses the official movie details', async (path, localYear) => {
		const mock = providers()
		const official = { ...movieCorrection, posterUrl: 'https://image.tmdb.org/t/p/w185/arrival.jpg' }
		mock.tmdb.title.mockResolvedValue(official)
		const lookup = vi.fn<(source: MovieTrackerSource) => Promise<number | undefined>>().mockResolvedValue(official.id)
		const { catalog } = open(mock, ':memory:', lookup)
		const inventory = linkedMovieInventory(path)
		catalog.update({ ...inventory, refreshMetadata: false })
		const [local] = catalog.titles('movie').titles
		expect(local).toMatchObject({ year: localYear, matchStatus: 'unmatched' })
		const route = `/media/titles/${local.key}/match-from-trackers`

		await expect(mediaRequest(catalog, route)).resolves.toMatchObject({ status: 405 })
		expect(lookup).not.toHaveBeenCalled()
		await expect(mediaRequest(catalog, route, 'POST')).resolves.toMatchObject({
			status: 200,
			body: {
				status: 'matched',
				title: { key: `tmdb_${official.id}`, year: official.year, matchStatus: 'matched', metadata: official },
			},
		})
		await expect(mediaRequest(catalog, route, 'POST')).resolves.toMatchObject({ status: 200, body: { status: 'already-matched' } })
		expect(catalog.detail(local.key)).toMatchObject({ files: inventory.files, title: { metadata: official } })
		expect(lookup).toHaveBeenCalledOnce()
		expect(lookup.mock.calls[0][0]).toEqual({
			hash: linkedMovieTorrent.hash,
			name: linkedMovieTorrent.name,
			tracker: 'aither.cc',
			fileCount: 1,
		})
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(official.id)
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('auto-matches only the selected indexed movie and skips provider calls after it is matched', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		const inventory = data()
		inventory.files.push(file('movies', 'Another Movie (2024)/Another.Movie.2024.1080p.mkv'))
		catalog.update({ ...inventory, refreshMetadata: false })
		const movies = catalog.titles('movie').titles
		const local = movies.find(({ title }) => title === movie.title)
		const other = movies.find(({ title }) => title === 'Another Movie')
		const [show] = catalog.titles('show').titles
		if (!(local && other && show)) {
			throw new Error('Missing media fixture')
		}
		const route = `/media/titles/${local.key}/auto-match`

		await expect(mediaRequest(catalog, route)).resolves.toMatchObject({ status: 405 })
		await expect(mediaRequest(catalog, `/media/titles/${show.key}/auto-match`, 'POST')).resolves.toMatchObject({ status: 400 })
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tvdb.search).not.toHaveBeenCalled()

		await expect(mediaRequest(catalog, route, 'POST')).resolves.toMatchObject({
			status: 200,
			body: { title: { key: `tmdb_${movie.id}`, metadata: movie, matchStatus: 'matched' } },
		})
		expect(mock.tmdb.search).toHaveBeenCalledExactlyOnceWith(movie.title, movie.year)
		expect(catalog.detail(other.key).title).toMatchObject({ metadata: null, matchStatus: 'unmatched' })
		mock.tmdb.search.mockClear()

		await expect(mediaRequest(catalog, `/media/titles/tmdb_${movie.id}/auto-match`, 'POST')).resolves.toMatchObject({
			status: 200,
			body: { title: { metadata: movie, matchStatus: 'matched' } },
		})
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tmdb.title).not.toHaveBeenCalled()
	})

	it('uses a linked tracker TMDB ID when matching a rescanned movie', async () => {
		const mock = providers()
		const lookup = vi.fn<(source: MovieTrackerSource) => Promise<number | undefined>>().mockResolvedValue(movieCorrection.id)
		const { catalog } = open(mock, ':memory:', lookup)
		const folder = 'The Arrival'
		const inventory = { ...linkedMovieInventory(`${folder}/The.Arrival.1080p.mkv`), refreshMetadata: false }
		catalog.update(inventory)
		const [local] = catalog.titles('movie').titles
		const before = catalog.detail(local.key)
		catalog.update(inventory)

		await expect(catalog.matchRescannedTitle(before, [folder])).resolves.toMatchObject({
			key: `tmdb_${movieCorrection.id}`,
			matchStatus: 'matched',
			metadata: movieCorrection,
		})
		expect(lookup).toHaveBeenCalledTimes(1)
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movieCorrection.id)
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it.each(['movie', 'show'] as const)('does not publish an in-flight rescan match if the %s observation changes', async (kind) => {
		const mock = providers()
		const selected = kind === 'movie' ? movie : show
		const provider = kind === 'movie' ? mock.tmdb : mock.tvdb
		let finishSearch: (movies: MediaCandidate[]) => void = () => undefined
		const pendingSearch = new Promise<MediaCandidate[]>((resolve) => {
			finishSearch = resolve
		})
		provider.search.mockReturnValueOnce(pendingSearch)
		const { catalog } = open(mock)
		const inventory = { ...data(), refreshMetadata: false }
		catalog.update(inventory)
		const [{ key, folder }] = catalog.titles(kind).titles
		const request = catalog.matchRescannedTitle(catalog.detail(key), [folder])

		await expect(catalog.match(key, selected.id)).rejects.toMatchObject({ status: 409 })
		catalog.update(inventory)
		finishSearch([selected])
		await expect(request).rejects.toMatchObject({ status: 409 })
		expect(catalog.detail(key).title.metadata).toBeNull()
		await expect(catalog.matchRescannedTitle(catalog.detail(key), [folder])).resolves.toMatchObject({ metadata: selected })
	})

	it('keeps disagreeing TMDB IDs from linked trackers in review across a catalog restart', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const databasePath = join(directory, 'library.sqlite')
		const mock = providers()
		const otherTorrent = { ...linkedMovieTorrent, hash: 'b'.repeat(40), tracker: 'blutopia.cc' }
		const lookup = vi.fn(({ hash }: MovieTrackerSource) => Promise.resolve(hash === otherTorrent.hash ? movieCorrection.id : movie.id))
		const { catalog, database } = open(mock, databasePath, lookup)
		const inventory = {
			...linkedMovieInventory('The.Arrival.2021.1080p.mkv', [linkedMovieTorrent, otherTorrent]),
			refreshMetadata: false,
		}
		catalog.update(inventory)
		const [{ key }] = catalog.titles('movie').titles

		await expect(mediaRequest(catalog, `/media/titles/${key}/match-from-trackers`, 'POST')).resolves.toMatchObject({
			status: 200,
			body: {
				status: 'needs-review',
				title: { key, metadata: null, matchStatus: 'needs-review', matchReview: { reason: 'tracker-id-conflict' } },
			},
		})
		expect(lookup.mock.calls.map(([source]) => source.hash).sort()).toEqual([linkedMovieTorrent.hash, otherTorrent.hash])
		expect(mock.tmdb.title.mock.calls.map(([id]) => id).sort((a, b) => a - b)).toEqual([movie.id, movieCorrection.id])
		await catalog.close()
		database.close()
		const { catalog: reopened } = open(mock, databasePath, lookup)
		reopened.update(inventory)
		expect(reopened.detail(key).title).toMatchObject({
			metadata: null,
			matchStatus: 'needs-review',
			matchReview: { reason: 'tracker-id-conflict' },
		})
		await expect(mediaRequest(reopened, `/media/titles/${key}/matches`)).resolves.toMatchObject({
			status: 200,
			body: { candidates: expect.arrayContaining([movie, movieCorrection]) },
		})
		expect(lookup).toHaveBeenCalledTimes(2)
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('falls back to the normal movie search during metadata refresh when the tracker is unavailable', async () => {
		const mock = providers()
		const lookup = vi
			.fn<(source: MovieTrackerSource) => Promise<number | undefined>>()
			.mockRejectedValue(new Error('Tracker timed out'))
		const { catalog } = open(mock, ':memory:', lookup)

		catalog.update(linkedMovieInventory('The.Arrival.2021.1080p.mkv'))
		await settle(catalog)

		expect(lookup).toHaveBeenCalledOnce()
		expect(mock.tmdb.search).toHaveBeenCalledExactlyOnceWith('The Arrival', 2021)
		expect(lookup.mock.invocationCallOrder[0]).toBeLessThan(mock.tmdb.search.mock.invocationCallOrder[0])
		expect(mock.tmdb.title).not.toHaveBeenCalled()
		expect(catalog.detail(`tmdb_${movie.id}`).title).toMatchObject({ matchStatus: 'matched', metadata: movie })
	})

	it('falls back to title search when a tracker reports a deleted TMDB id', async () => {
		const mock = providers()
		mock.tmdb.title.mockRejectedValueOnce(new MediaProviderError('TMDB', 404))
		const lookup = vi.fn<(source: MovieTrackerSource) => Promise<number | undefined>>().mockResolvedValue(999)
		const { catalog } = open(mock, ':memory:', lookup)

		catalog.update(linkedMovieInventory('The.Arrival.2021.1080p.mkv'))
		await settle(catalog)

		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(999)
		expect(mock.tmdb.search).toHaveBeenCalledExactlyOnceWith('The Arrival', 2021)
		expect(catalog.titles('movie').titles).toMatchObject([{ metadata: movie, matchStatus: 'matched' }])
	})

	it('discards a tracker lookup if its saved torrent evidence is replaced before confirmation', async () => {
		const mock = providers()
		let complete: (id: number) => void = () => undefined
		const pending = new Promise<number>((resolve) => {
			complete = resolve
		})
		const lookup = vi.fn<(source: MovieTrackerSource) => Promise<number | undefined>>().mockReturnValue(pending)
		const { catalog } = open(mock, ':memory:', lookup)
		const inventory = { ...linkedMovieInventory('The.Arrival.2021.1080p.mkv'), refreshMetadata: false }
		catalog.update(inventory)
		const [{ key }] = catalog.titles('movie').titles
		const request = mediaRequest(catalog, `/media/titles/${key}/match-from-trackers`, 'POST')
		await vi.waitUntil(() => lookup.mock.calls.length === 1)
		catalog.update({ ...inventory, torrentHealthy: false })
		complete(movie.id)

		await expect(request).resolves.toMatchObject({ status: 409 })
		expect(catalog.detail(key).title).toMatchObject({ matchStatus: 'unmatched', metadata: null })
	})

	it('searches both titles in an AKA release and automatically saves its unique same-year candidate', async () => {
		const mock = providers()
		mock.tmdb.search.mockResolvedValueOnce([nearbyMovie, akaMovie]).mockResolvedValueOnce([akaMovie])
		const { catalog } = open(mock)

		catalog.update(akaInventory())
		await settle(catalog)

		expect(mock.tmdb.search.mock.calls.map(([title, year]) => [title, year])).toEqual([
			['Aku wa sonzai shinai', undefined],
			['Evil Does Not Exist', undefined],
		])
		expect(catalog.titles('movie').titles).toMatchObject([{ metadata: akaMovie, matchStatus: 'matched', localStatus: 'present' }])
		expect(catalog.titles('movie').titles[0].matchReview).toBeUndefined()
	})

	it('selects a repeated exact movie title and keeps lower-ranked TMDB suggestions available', async () => {
		const mock = providers()
		const exact = { ...movie, title: 'Bodies Bodies Bodies', year: 2022 }
		const loose = { ...exact, id: 2, title: 'Bodies' }
		const remake = { ...exact, id: 3, year: 2021 }
		mock.tmdb.search.mockResolvedValue([loose, remake, exact])
		const { catalog } = open(mock)
		const inventory = { ...akaInventory(), files: [file('movies', movieReleasePath('Bodies.Bodies.Bodies.2022.ENGLISH.1080p.mkv'))] }

		catalog.update(inventory)
		await settle(catalog)

		const [title] = catalog.titles('movie').titles
		expect(title).toMatchObject({ metadata: exact, matchStatus: 'matched' })
		await expect(mediaRequest(catalog, `/media/titles/${title.key}/matches`)).resolves.toMatchObject({
			status: 200,
			body: { candidates: [exact, loose, remake] },
		})
		expect(mock.tmdb.search).toHaveBeenCalledExactlyOnceWith('Bodies Bodies Bodies', 2022)
	})

	it.each([
		[
			'two loose same-year candidates',
			[
				{ ...movie, year: 2023 },
				{ ...movieCorrection, year: 2023 },
			],
			'multiple-same-year',
			2,
		],
		[
			'two exact same-year candidates and a loose alternative',
			[akaMovie, { ...movie, year: 2023, aliases: ['Aku wa sonzai shinai'] }, { ...movieCorrection, year: 2023 }],
			'multiple-same-year',
			2,
		],
		['a nearby-year candidate', [nearbyMovie], 'no-same-year', 0],
		['no results', [], 'no-candidates', 0],
	])('explains why an AKA release needs review with %s', async (_label, results, reason, sameYearCount) => {
		const mock = providers()
		mock.tmdb.search.mockResolvedValue(results)
		const { catalog } = open(mock)

		catalog.update(akaInventory())
		await settle(catalog)

		expect(catalog.titles('movie').titles).toMatchObject([
			{ metadata: null, matchStatus: 'needs-review', matchReview: { reason, sameYearCount } },
		])
	})

	it('explains the missing release year only after searching TMDB', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		const inventory = { ...akaInventory(), files: [file('movies', movieReleasePath('The.Arrival.1080p.mkv'))] }

		catalog.update({ ...inventory, refreshMetadata: false })
		expect(catalog.titles('movie').titles).toMatchObject([{ matchStatus: 'unmatched', matchReview: undefined }])

		catalog.update(inventory)
		await settle(catalog)

		expect(catalog.titles('movie').titles).toMatchObject([
			{ metadata: null, matchStatus: 'needs-review', matchReview: { reason: 'missing-year' } },
		])
	})

	it('retains the complete candidate count after restarting with a capped candidate list', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const results = Array.from({ length: 14 }, (_, index) => ({ ...akaMovie, id: index + 1 }))
		mock.tmdb.search.mockResolvedValue(results)
		const { database, catalog } = open(mock, path)

		catalog.update(akaInventory())
		await settle(catalog)
		const saved = database.prepare('SELECT match_json FROM media_matches').get()
		expect(JSON.parse(String(saved?.match_json)).candidates).toHaveLength(12)
		await catalog.close()
		database.close()
		mock.tmdb.search.mockClear()

		const reopened = open(mock, path).catalog
		reopened.update({ ...akaInventory(), refreshMetadata: false })

		expect(reopened.titles('movie').titles).toMatchObject([
			{ matchStatus: 'needs-review', matchReview: { reason: 'multiple-same-year', sameYearCount: 14 } },
		])
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('explains an unresolved legacy match and clears its reason after confirmation', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { database, catalog } = open(mock, path)
		const inventory = {
			...akaInventory(),
			files: [file('movies', movieReleasePath('Arrival.Remastered.2021.1080p.mkv')), file('movies', movieReleasePath(akaRelease))],
		}
		const [{ key }, { key: cappedKey }] = collectMediaGroups(inventory.files)
		const insert = database.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)')
		const capped = Array.from({ length: 12 }, (_, index) => ({ ...akaMovie, id: index + 1 }))
		const saved = { metadata: null, episodes: [], checkedAt: Date.now() }
		insert.run(key, JSON.stringify({ ...saved, candidates: [movie] }))
		insert.run(cappedKey, JSON.stringify({ ...saved, candidates: capped }))
		await catalog.close()
		database.close()

		const reopened = open(mock, path).catalog
		reopened.update({ ...inventory, refreshMetadata: false })

		expect(reopened.titles('movie').titles).toMatchObject([
			{ key, matchStatus: 'needs-review', matchReview: { reason: 'title-conflict', sameYearCount: 1 } },
			{ key: cappedKey, matchStatus: 'needs-review', matchReview: { reason: 'multiple-same-year' } },
		])
		expect(reopened.detail(cappedKey).title.matchReview?.sameYearCount).toBeUndefined()
		await expect(mediaRequest(reopened, `/media/titles/${key}/matches`)).resolves.toMatchObject({
			status: 200,
			body: { candidates: [movie] },
		})
		await expect(mediaRequest(reopened, `/media/titles/${key}/match`, 'PUT', { id: movie.id })).resolves.toMatchObject({
			status: 200,
			body: { title: { matchStatus: 'matched', metadata: movie, matchReview: undefined } },
		})
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('keeps a flagged candidate in review across refreshes until it is confirmed', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { database, catalog } = open(mock, path)
		const inventory = { ...akaInventory(), files: [file('movies', movieReleasePath('The.Arrival.2021.KOREAN.1080p.mkv'))] }
		const [{ key }] = collectMediaGroups(inventory.files)
		const matchReview = { reason: 'language-conflict' }
		database.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)').run(
			key,
			JSON.stringify({
				metadata: null,
				candidates: [movie],
				episodes: [],
				checkedAt: 0,
				matchReview,
				reviewCandidateId: movie.id,
			})
		)
		await catalog.close()
		database.close()

		const reopened = open(mock, path).catalog
		reopened.update(inventory)
		await settle(reopened)

		expect(mock.tmdb.search).toHaveBeenCalledExactlyOnceWith('The Arrival', 2021)
		expect(reopened.detail(key).title).toMatchObject({ metadata: null, matchStatus: 'needs-review', matchReview })
		await expect(mediaRequest(reopened, `/media/titles/${key}/match`, 'PUT', { id: movie.id })).resolves.toMatchObject({
			status: 200,
			body: { title: { matchStatus: 'matched', metadata: movie, matchReview: undefined } },
		})
	})

	it('normalizes a pasted AKA release and lists distinct same-year search suggestions first', async () => {
		const mock = providers()
		mock.tmdb.search.mockResolvedValueOnce([nearbyMovie, akaMovie]).mockResolvedValueOnce([akaMovie])
		const { catalog } = open(mock)
		catalog.update({ ...data(), refreshMetadata: false })
		const [title] = catalog.titles('movie').titles
		const query = new URLSearchParams({ q: akaRelease })

		await expect(mediaRequest(catalog, `/media/titles/${title.key}/matches?${query}`)).resolves.toMatchObject({
			status: 200,
			body: { candidates: [akaMovie, nearbyMovie] },
		})
		expect(mock.tmdb.search.mock.calls.map(([title, year]) => [title, year])).toEqual([
			['Aku wa sonzai shinai', undefined],
			['Evil Does Not Exist', undefined],
		])
	})

	it.each([
		[akaRelease, 'aku wa sonzai shinai 2023 aka evil does not exist'],
		['The.Arrival.2021.Director’s.Cut.UHD.REPACK2.2160p.mkv', 'the arrival 2021 directors cut uhd repack2'],
		['Big.Fish.And.Begonia.2016.CHINESE.1080p.BluRay.x264.DTS-WiKi.mkv', 'big fish and begonia 2016 chinese'],
	])('retains a saved match when release parsing changes for %s', async (release, legacyTitle) => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { catalog, database } = open(mock, path)
		const legacyKey = oldMovieKey(release.slice(0, -4), legacyTitle, null)
		const saved = { ...movieCorrection, posterUrl: null }
		const inventory = { ...akaInventory(), files: [file('movies', movieReleasePath(release))] }
		database
			.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)')
			.run(legacyKey, JSON.stringify({ metadata: saved, candidates: [], episodes: [], checkedAt: Date.now() }))
		await catalog.close()
		database.close()

		const reopened = open(mock, path).catalog
		reopened.update(inventory)
		await settle(reopened)

		expect(reopened.titles('movie').titles).toMatchObject([{ metadata: saved, matchStatus: 'matched', fileCount: 1 }])
		expect(reopened.detail(legacyKey).files).toEqual(inventory.files)
		expect(mock.tmdb.search).not.toHaveBeenCalled()
	})

	it('counts past missing episodes and finds the next regular air date on or after the requested day', async () => {
		const mock = providers()
		mock.tvdb.episodes.mockResolvedValue([
			...episodes,
			{ id: 100, season: 0, number: 1, title: 'Special', airDate: '2026-12-01' },
			{ id: 104, season: 1, number: 4, title: 'Airs today', airDate: '2026-12-03' },
			{ id: 105, season: 1, number: 5, title: 'Partial file', airDate: '2026-12-01' },
			{ id: 201, season: 2, number: 1, title: 'Missing file', airDate: '2026-12-02' },
			{ id: 106, season: 0, number: 2, title: 'Upcoming special', airDate: '2026-12-04' },
		])
		const inventory = data()
		inventory.files.push(file('tvshows', 'Harbor Lights (2025)/Season 1/Harbor.Lights.S01E04.mkv'), {
			...file('tvshows', 'Harbor Lights (2025)/Season 1/Harbor.Lights.S01E05.mkv'),
			incompleteEvidence: true,
		})
		const { catalog } = open(mock)
		catalog.update(inventory)
		const [unmatched] = catalog.titles('show', '2026-12-03').titles
		expect(unmatched).not.toHaveProperty('episodeCount')
		expect(unmatched).not.toHaveProperty('nextAirDate')
		await settle(catalog)
		vi.clearAllMocks()

		const response = await mediaResponse(
			catalog,
			{ method: 'GET' } as IncomingMessage,
			new URL('http://localhost/media/titles?kind=show&today=2026-12-03')
		)
		expect(response).toMatchObject({
			status: 200,
			body: { titles: [{ episodeCount: 8, missingEpisodeCount: 1, nextAirDate: '2026-12-03' }] },
		})
		expect(catalog.titles('show', '2026-12-04').titles[0]).toMatchObject({ nextAirDate: '2026-12-05' })
		expect(catalog.titles('show', '2026-12-06').titles[0]).toMatchObject({
			episodeCount: 8,
			missingEpisodeCount: 2,
			nextAirDate: null,
		})
		expect(catalog.titles('movie').titles[0]).not.toHaveProperty('episodeCount')
		expect(catalog.titles('movie').titles[0]).not.toHaveProperty('nextAirDate')

		catalog.update({ ...inventory, readyRoots: new Set(['movies']), refreshMetadata: false })
		expect(catalog.titles('show', '2026-12-04').titles[0]).toMatchObject({
			episodeCount: 8,
			missingEpisodeCount: 0,
			nextAirDate: '2026-12-05',
		})
		expect(mock.tvdb.episodes).not.toHaveBeenCalled()
	})

	it('preserves a manual TMDB correction across a SQLite reopen and the cache window', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { database, catalog } = open(mock, path)
		catalog.update(data())
		await settle(catalog)
		const [matched] = catalog.titles('movie').titles
		const corrected = await catalog.match(matched.key, movieCorrection.id)
		expect(corrected.title).toMatchObject({ key: 'tmdb_52', metadata: movieCorrection })
		await catalog.close()
		database.close()

		const restarted = open(mock, path).catalog
		restarted.update(data())
		await settle(restarted)
		expect(restarted.titles('movie').titles).toMatchObject([
			{ key: corrected.title.key, metadata: movieCorrection, matchStatus: 'matched' },
		])
		const legacyKey = collectMediaGroups(data().files).find(({ kind }) => kind === 'movie')?.key ?? ''
		expect(restarted.detail(legacyKey).title.key).toBe(corrected.title.key)
		expect(mock.tmdb.search).toHaveBeenCalledTimes(1)
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movieCorrection.id)
	})

	it('keeps the previous episode schedule when a forced TVDB refresh fails', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		const previous = catalog.calendar(null, null).episodes
		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		catalog.refresh(true)
		await settle(catalog)
		expect(catalog.state().errors?.tvdb).toContain('503')
		expect(catalog.calendar(null, null).episodes).toEqual(previous)
	})

	it('refreshes only the selected movie by its saved TMDB ID and leaves global metadata status intact', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const mock = providers()
		const other = { ...movie, id: 76, title: 'The Runner', year: 2017 }
		mock.tmdb.search.mockImplementation((query) => Promise.resolve([query === other.title ? other : movie]))
		const { catalog } = open(mock)
		const inventory = data()
		inventory.files.push(file('movies', 'The Runner (2017)/The.Runner.2017.1080p.mkv'))
		catalog.update(inventory)
		await settle(catalog)
		const previousStatus = catalog.refreshStatus()
		expect(previousStatus.lastRefreshedAt?.slice(0, 19)).toBe('2026-12-03T08:00:00')
		const previousMovie = catalog.detail('tmdb_21')
		const previousOther = catalog.detail('tmdb_76')
		const previousShow = catalog.detail('tvdb_67')
		vi.clearAllMocks()

		vi.setSystemTime(new Date('2026-12-03T08:10:00Z'))
		const updated = { ...movie, title: 'The Arrival: Restored', posterUrl: 'https://image.tmdb.org/t/p/w185/restored.jpg' }
		mock.tmdb.title.mockResolvedValue(updated)
		await expect(mediaRequest(catalog, '/media/titles/tmdb_21/refresh-metadata', 'POST')).resolves.toMatchObject({
			status: 200,
			body: {
				title: { key: 'tmdb_21', metadata: updated },
				files: previousMovie.files,
				episodes: [],
			},
		})
		expect(catalog.detail('tmdb_21').title.metadata).toEqual(updated)
		expect(catalog.detail('tmdb_76')).toEqual(previousOther)
		expect(catalog.detail('tvdb_67')).toEqual(previousShow)
		expect(catalog.refreshStatus()).toEqual(previousStatus)
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movie.id)
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tvdb.title).not.toHaveBeenCalled()
		expect(mock.tvdb.episodes).not.toHaveBeenCalled()
	})

	it.each([
		{ history: 'no prior global refresh', lastRefreshedAt: null },
		{ history: 'a legacy refresh timestamp', lastRefreshedAt: '2026-12-03T08:00:00.000Z' },
	])('persists refreshed title metadata while retaining $history on restart', async ({ lastRefreshedAt }) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const mock = providers()
		const { catalog: initial, database } = open(mock)
		const inventory = { ...data(), refreshMetadata: false }
		initial.update(inventory)
		const [unmatched] = initial.titles('movie').titles
		await initial.match(unmatched.key, movie.id)
		let catalog = initial
		if (lastRefreshedAt) {
			await initial.close()
			catalog = createMediaCatalog(database, mock)
			catalogs.push(catalog)
			catalog.update(inventory)
		}
		expect(catalog.refreshStatus().lastRefreshedAt).toBe(lastRefreshedAt)

		vi.setSystemTime(new Date('2026-12-03T08:10:00Z'))
		const updated = { ...movie, title: 'The Arrival: Restored', posterUrl: null }
		mock.tmdb.title.mockResolvedValue(updated)
		await expect(mediaRequest(catalog, '/media/titles/tmdb_21/refresh-metadata', 'POST')).resolves.toMatchObject({ status: 200 })
		await catalog.close()

		const reopened = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(reopened)
		reopened.update(inventory)
		expect(reopened.detail('tmdb_21').title.metadata).toEqual(updated)
		expect(reopened.refreshStatus().lastRefreshedAt).toBe(lastRefreshedAt)
	})

	it('refreshes a show’s TVDB episodes and cached header while saved media requests remain available', async () => {
		const mock = providers()
		const imdbId = 'tt2243973'
		mock.tvdb.search.mockResolvedValue([{ ...show, imdbId }])
		const fetchHeader = vi.fn<(id: number) => Promise<TvShowHeader>>().mockResolvedValue(showHeader)
		const { catalog, database } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } })
		catalog.update(data())
		await settle(catalog)
		const showPath = '/media/titles/tvdb_67'
		const previous = catalog.detail('tvdb_67')
		const previousStatus = catalog.refreshStatus()
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
		vi.clearAllMocks()

		const updatedHeader = {
			...showHeader,
			posterUrl: 'https://artworks.thetvdb.com/banners/v4/series/67/posters/updated.jpg',
			endYear: 2027,
		}
		const updated = { ...show, posterUrl: updatedHeader.posterUrl }
		const updatedEpisodes = [
			{ ...episodes[0], title: 'The Departure Revised' },
			{ ...episodes[1], airDate: '2026-12-12' },
		]
		let resolveEpisodes: ((value: ProviderEpisode[]) => void) | undefined
		const pendingEpisodes = new Promise<ProviderEpisode[]>((resolve) => {
			resolveEpisodes = resolve
		})
		let resolveHeader: ((value: TvShowHeader) => void) | undefined
		const pendingHeader = new Promise<TvShowHeader>((resolve) => {
			resolveHeader = resolve
		})
		mock.tvdb.title.mockResolvedValue(updated)
		mock.tvdb.episodes.mockReturnValue(pendingEpisodes)
		fetchHeader.mockReturnValue(pendingHeader)
		const refresh = mediaRequest(catalog, `${showPath}/refresh-metadata`, 'POST')
		const duplicateRefresh = mediaRequest(catalog, `${showPath}/refresh-metadata`, 'POST')
		const readHeader = () => Promise.race([mediaRequest(catalog, showHeaderPath), setImmediate('The saved header did not respond.')])
		const savedHeader = { status: 200, body: showHeader }
		try {
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id))
			await expect(
				Promise.race([mediaRequest(catalog, showPath), setImmediate('The saved detail did not respond.')])
			).resolves.toEqual({ status: 200, body: previous })
			await expect(readHeader()).resolves.toEqual(savedHeader)
			resolveHeader?.(updatedHeader)
			await setImmediate()
			database.prepare('UPDATE media_tv_show_headers SET checked_at = 0 WHERE tvdb_id = ?').run(show.id)
			await expect(readHeader()).resolves.toEqual(savedHeader)
			expect(catalog.refreshStatus()).toEqual(previousStatus)
		} finally {
			resolveHeader?.(updatedHeader)
			resolveEpisodes?.(updatedEpisodes)
		}

		await expect(refresh).resolves.toMatchObject({
			status: 200,
			body: {
				title: { key: 'tvdb_67', metadata: { ...updated, imdbId } },
				files: previous.files,
				episodes: [
					{ ...updatedEpisodes[0], localStatus: 'present', torrentStatus: 'complete' },
					{ ...updatedEpisodes[1], localStatus: 'absent', torrentStatus: 'queued' },
				],
			},
		})
		await expect(duplicateRefresh).resolves.toEqual(await refresh)
		await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: updatedHeader })
		expect(catalog.calendar('2026-12-04', null).episodes).toMatchObject([{ ...updatedEpisodes[1], showKey: 'tvdb_67' }])
		expect(catalog.refreshStatus()).toEqual(previousStatus)
		expect(mock.tvdb.title).toHaveBeenCalledExactlyOnceWith(show.id)
		expect(fetchHeader).toHaveBeenCalledExactlyOnceWith(show.id)
		expect(mock.tvdb.search).not.toHaveBeenCalled()
		expect(mock.tmdb.title).not.toHaveBeenCalled()
	})

	it.each(['episodes', 'header'] as const)(
		'keeps saved TVDB metadata when the %s request fails during a title refresh',
		async (source) => {
			const mock = providers()
			const fetchHeader = vi.fn<(id: number) => Promise<TvShowHeader>>().mockResolvedValue(showHeader)
			const { catalog } = open({ ...mock, tvdb: { ...mock.tvdb, showHeader: fetchHeader } })
			catalog.update(data())
			await settle(catalog)
			const previous = catalog.detail('tvdb_67')
			const previousStatus = catalog.refreshStatus()
			await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
			mock.tvdb.title.mockResolvedValue({ ...show, title: 'Uncommitted title' })
			mock.tvdb.episodes.mockResolvedValue([])
			fetchHeader.mockResolvedValue({ ...showHeader, posterUrl: null })
			const providerError = new MediaProviderError('TVDB', 503)
			if (source === 'episodes') {
				mock.tvdb.episodes.mockRejectedValueOnce(providerError)
			} else {
				fetchHeader.mockRejectedValueOnce(providerError)
			}

			await expect(mediaRequest(catalog, '/media/titles/tvdb_67/refresh-metadata', 'POST')).resolves.toMatchObject({
				status: 502,
				body: { error: expect.stringContaining('503') },
			})
			expect(catalog.detail('tvdb_67')).toEqual(previous)
			await expect(mediaRequest(catalog, showHeaderPath)).resolves.toEqual({ status: 200, body: showHeader })
			expect(catalog.refreshStatus()).toEqual(previousStatus)
		}
	)

	it.each(['movie', 'show'] as const)('requires an existing match before refreshing a %s', async (kind) => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update({ ...data(), refreshMetadata: false })
		const [unmatched] = catalog.titles(kind).titles
		expect(unmatched.matchStatus).toBe('unmatched')

		await expect(mediaRequest(catalog, `/media/titles/${unmatched.key}/refresh-metadata`, 'POST')).resolves.toMatchObject({
			status: 409,
		})
		expect(mock.tmdb.title).not.toHaveBeenCalled()
		expect(mock.tvdb.title).not.toHaveBeenCalled()
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tvdb.search).not.toHaveBeenCalled()
	})

	it('keeps metadata and outage details across a restart and hydrates without a provider request', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { catalog, database } = open(mock, path)
		catalog.update({ ...data(), refreshMetadata: false })
		expect(catalog.refreshStatus()).toMatchObject({ running: false, lastRefreshedAt: null, stale: true })
		expect(mock.tmdb.search).not.toHaveBeenCalled()
		expect(mock.tvdb.search).not.toHaveBeenCalled()
		catalog.refresh(true)
		await settle(catalog)
		const previous = catalog.calendar(null, null).episodes
		const timestamp = catalog.refreshStatus().lastRefreshedAt
		expect(timestamp?.slice(0, 19)).toBe('2026-12-03T08:00:00')
		expect(catalog.refreshStatus()).toMatchObject({ running: false, stale: false, error: null })

		vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		catalog.refresh(true)
		await settle(catalog)
		const unavailable = { running: false, lastRefreshedAt: timestamp, stale: true, error: 'TVDB returned HTTP 503.' }
		expect(catalog.refreshStatus()).toEqual(unavailable)
		await catalog.close()
		database.close()

		const restartedProviders = providers()
		const reopened = open(restartedProviders, path).catalog
		reopened.update({ ...data(), refreshMetadata: false })
		expect(reopened.refreshStatus()).toEqual(unavailable)
		expect(reopened.calendar(null, null).episodes).toEqual(previous)
		expect(restartedProviders.tvdb.episodes).not.toHaveBeenCalled()
		reopened.refresh(true)
		await settle(reopened)
		expect(reopened.refreshStatus()).toMatchObject({
			running: false,
			stale: false,
			error: null,
		})
		expect(reopened.refreshStatus().lastRefreshedAt?.slice(0, 19)).toBe('2026-12-03T10:00:00')
	})

	it('refreshes saved watchlist metadata only with a metadata refresh', async () => {
		const loadRelease = vi
			.fn<(id: number) => Promise<{ metadata: MediaCandidate; releaseDate: string }>>()
			.mockResolvedValueOnce({ metadata: movie, releaseDate: '2026-12-10' })
			.mockResolvedValueOnce({ metadata: movie, releaseDate: '2026-12-11' })
			.mockRejectedValueOnce(new MediaProviderError('TMDB', 503))
		const tmdb = { ...providers().tmdb, movieRelease: loadRelease }
		const { catalog, database } = open({ tmdb, tvdb: undefined })
		const watchlist = createMovieWatchlist(database, tmdb, catalog)
		await watchlist.add(movie.id)
		database.exec('UPDATE movie_watchlist SET refreshed_at = 0')
		expect(watchlist.list([]).movies).toMatchObject([{ releaseDate: '2026-12-10' }])
		expect(loadRelease).toHaveBeenCalledTimes(1)
		catalog.refresh(true)
		await settle(catalog)
		expect(watchlist.list([]).movies).toMatchObject([{ releaseDate: '2026-12-11' }])
		const timestamp = catalog.refreshStatus().lastRefreshedAt
		expect(timestamp).not.toBeNull()
		catalog.refresh(true)
		await settle(catalog)
		expect(watchlist.list([]).movies).toMatchObject([{ releaseDate: '2026-12-11' }])
		expect(catalog.refreshStatus()).toMatchObject({
			lastRefreshedAt: timestamp,
			stale: true,
			error: 'TMDB watchlist returned HTTP 503.',
		})
		await watchlist.close()
	})

	it('keeps separate provider refresh times and errors when reopening a legacy snapshot', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const mock = providers()
		const { catalog: initial, database } = open(mock)
		const legacyTime = new Date(Date.now()).toISOString()
		database
			.prepare('INSERT INTO media_metadata_refresh (id, status_json) VALUES (1, ?)')
			.run(JSON.stringify({ lastRefreshedAt: Date.now(), errors: {} }))
		await initial.close()
		const inventory = { ...data(), refreshMetadata: false }
		const catalog = createMediaCatalog(database, mock)
		catalogs.push(catalog)
		catalog.update(inventory)
		expect(catalog.refreshStatus('tvdb').lastRefreshedAt).toBe(legacyTime)
		expect(catalog.refreshStatus('tmdb').lastRefreshedAt).toBe(legacyTime)

		vi.setSystemTime(new Date('2026-12-03T09:00:00Z'))
		const refreshWatchlist = vi.fn<() => Promise<{ checked: boolean }>>().mockResolvedValue({ checked: true })
		catalog.setMovieReleaseRefresh(refreshWatchlist)
		catalog.refresh(true, 'tmdb')
		await settle(catalog)
		const tmdbTime = catalog.refreshStatus('tmdb').lastRefreshedAt
		expect(tmdbTime?.slice(0, 19)).toBe('2026-12-03T09:00:00')
		expect(refreshWatchlist).toHaveBeenCalledExactlyOnceWith(true, 6 * 60 * 60 * 1000)
		expect(mock.tmdb.search).toHaveBeenCalledTimes(1)
		expect(mock.tvdb.search).not.toHaveBeenCalled()

		vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		catalog.refresh(true, 'tvdb')
		await settle(catalog)
		expect(mock.tvdb.search).toHaveBeenCalledTimes(1)
		expect(mock.tmdb.search).toHaveBeenCalledTimes(1)
		expect(refreshWatchlist).toHaveBeenCalledTimes(1)
		await catalog.close()

		const reopened = createMediaCatalog(database, mock)
		catalogs.push(reopened)
		reopened.update(inventory)
		expect(reopened.refreshStatus('tmdb')).toEqual({ running: false, lastRefreshedAt: tmdbTime, stale: false, error: null })
		expect(reopened.refreshStatus('tvdb')).toEqual({
			running: false,
			lastRefreshedAt: legacyTime,
			stale: true,
			error: 'TVDB returned HTTP 503.',
		})
	})

	it('lets TMDB refresh while a TVDB title refresh queues a full TVDB refresh', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		catalog.update(data())
		await settle(catalog)
		vi.clearAllMocks()

		let resolveTitle: ((value: ProviderEpisode[]) => void) | undefined
		const pendingTitle = new Promise<ProviderEpisode[]>((resolve) => {
			resolveTitle = resolve
		})
		let resolveProvider: ((value: ProviderEpisode[]) => void) | undefined
		const pendingProvider = new Promise<ProviderEpisode[]>((resolve) => {
			resolveProvider = resolve
		})
		mock.tvdb.episodes.mockReturnValueOnce(pendingTitle).mockReturnValueOnce(pendingProvider)
		const scoped = catalog.refreshTitleMetadata('tvdb_67')
		try {
			catalog.refresh(true, 'tvdb')
			catalog.refresh(false, 'tvdb')
			expect(catalog.refreshStatus('tvdb').running).toBe(true)
			expect(catalog.refreshStatus('tmdb').running).toBe(false)
			expect(catalog.titles('show').refreshing).toBe(true)
			expect(catalog.calendar(null, null).refreshing).toBe(true)
			expect(catalog.titles('movie').refreshing).toBe(false)
			catalog.refresh(true, 'tmdb')
			await vi.waitUntil(() => !catalog.refreshStatus('tmdb').running)
			expect(catalog.refreshStatus('tvdb').running).toBe(true)
			expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movie.id)
			expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)

			resolveTitle?.(episodes)
			await scoped
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledTimes(2))
			expect(catalog.refreshStatus('tvdb').running).toBe(true)
			expect(() => catalog.refreshTitleMetadata('tvdb_67')).toThrow('Wait for the library metadata refresh to finish.')
			await expect(catalog.refreshTitleMetadata('tmdb_21')).resolves.toMatchObject({ title: { metadata: movie } })
		} finally {
			resolveTitle?.(episodes)
			resolveProvider?.(episodes)
		}
		await settle(catalog)
		expect(mock.tvdb.episodes).toHaveBeenCalledTimes(2)
	})

	it('uses separate automatic freshness windows for shows, movies, and watchlist releases', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2026-12-03T08:00:00Z'))
		const mock = providers()
		const loadRelease = vi
			.fn<(id: number) => Promise<{ metadata: MediaCandidate; releaseDate: string }>>()
			.mockResolvedValueOnce({ metadata: movie, releaseDate: '2026-12-10' })
			.mockResolvedValue({ metadata: movie, releaseDate: '2026-12-11' })
		const tmdb = { ...mock.tmdb, movieRelease: loadRelease }
		const hour = 60 * 60 * 1000
		const { catalog, database } = open({ ...mock, tmdb }, ':memory:', undefined, { tvdb: hour, tmdb: 8 * hour })
		const watchlist = createMovieWatchlist(database, tmdb, catalog)
		await watchlist.add(movie.id)
		catalog.update(data())
		await settle(catalog)
		vi.clearAllMocks()

		vi.setSystemTime(new Date('2026-12-03T08:30:00Z'))
		catalog.refresh(false, 'tvdb')
		await settle(catalog)
		expect(mock.tvdb.episodes).not.toHaveBeenCalled()

		vi.setSystemTime(new Date('2026-12-03T09:05:00Z'))
		expect(catalog.refreshStatus('tvdb').stale).toBe(true)
		expect(catalog.refreshStatus('tmdb').stale).toBe(false)
		catalog.refresh(false, 'tvdb')
		await settle(catalog)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)

		vi.setSystemTime(new Date('2026-12-03T15:00:00Z'))
		catalog.refresh(false, 'tmdb')
		await settle(catalog)
		expect(mock.tmdb.title).not.toHaveBeenCalled()
		expect(loadRelease).not.toHaveBeenCalled()

		vi.setSystemTime(new Date('2026-12-03T16:05:00Z'))
		catalog.refresh(false, 'tmdb')
		await settle(catalog)
		expect(mock.tmdb.title).toHaveBeenCalledExactlyOnceWith(movie.id)
		expect(loadRelease).toHaveBeenCalledExactlyOnceWith(movie.id)
		expect(watchlist.list([]).movies).toMatchObject([{ releaseDate: '2026-12-11' }])
		catalog.refreshScheduled('tmdb')
		await settle(catalog)
		expect(mock.tmdb.title).toHaveBeenCalledTimes(2)
		expect(loadRelease).toHaveBeenCalledTimes(2)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)
		await watchlist.close()
	})

	it('runs custom scheduled refreshes for fresh titles without duplicating running work or bypassing provider backoff', async () => {
		const mock = providers()
		const { catalog } = open(mock, ':memory:', undefined, { tvdb: 60 * 60 * 1000 })
		catalog.update(data())
		await settle(catalog)
		vi.clearAllMocks()
		let resolveEpisodes: ((value: ProviderEpisode[]) => void) | undefined
		const pendingEpisodes = new Promise<ProviderEpisode[]>((resolve) => {
			resolveEpisodes = resolve
		})
		mock.tvdb.episodes.mockReturnValueOnce(pendingEpisodes)
		try {
			expect(catalog.refreshStatus('tvdb').stale).toBe(false)
			catalog.refreshScheduled('tvdb')
			await vi.waitFor(() => expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id))
			catalog.refreshScheduled('tvdb')
		} finally {
			resolveEpisodes?.(episodes)
		}
		await settle(catalog)
		expect(mock.tvdb.episodes).toHaveBeenCalledExactlyOnceWith(show.id)

		mock.tvdb.episodes.mockRejectedValueOnce(new MediaProviderError('TVDB', 503))
		catalog.refreshScheduled('tvdb')
		await settle(catalog)
		catalog.refreshScheduled('tvdb')
		catalog.refreshScheduled('tmdb')
		await settle(catalog)
		expect(mock.tvdb.episodes).toHaveBeenCalledTimes(2)
		expect(mock.tmdb.title).not.toHaveBeenCalled()
		expect(catalog.refreshStatus('tvdb').error).toBe('TVDB returned HTTP 503.')

		catalog.refresh(true, 'tvdb')
		await settle(catalog)
		expect(mock.tvdb.episodes).toHaveBeenCalledTimes(3)
		expect(catalog.refreshStatus('tvdb').error).toBeNull()
	})

	it('displays saved file and torrent states for cached incomplete observations', async () => {
		const { catalog } = open(providers())
		const inventory = data()
		catalog.update(inventory)
		await settle(catalog)
		catalog.update({
			...inventory,
			files: inventory.files.map((entry) => (entry.root === 'tvshows' ? { ...entry, stale: true } : entry)),
			unreadablePaths: { tvshows: ['Harbor Lights (2025)/Season 1'] },
			torrentStale: true,
			refreshMetadata: false,
		})
		expect(catalog.detail('tvdb_67').episodes).toMatchObject([
			{ localStatus: 'present', localEvidenceStale: true, files: [{ stale: true }] },
			{ localStatus: 'unknown', torrentStatus: 'queued', torrentEvidenceStale: true },
			{ localStatus: 'unknown', torrentStatus: 'none', torrentEvidenceStale: true },
		])
		expect(catalog.movieStatus(movie)).toMatchObject({ localStatus: 'present', torrentStatus: 'none', torrentEvidenceStale: true })
	})

	it('merges calendar availability when two local folders match the same TVDB show', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		const inventory = data()
		const secondFolder = file('tvshows', 'Harbor Lights/Season 1/Harbor.Lights.S01E02.mkv')
		catalog.update({ ...inventory, files: [...inventory.files, secondFolder] })
		await settle(catalog)
		expect(catalog.titles('show').titles).toMatchObject([
			{ key: 'tvdb_67', observedFolders: ['Harbor Lights', 'Harbor Lights (2025)'], preferredFolder: null },
		])
		const { episodes: calendar } = catalog.calendar(null, null)
		expect(calendar).toHaveLength(2)
		expect(calendar.find((episode) => episode.id === 102)).toMatchObject({
			files: [secondFolder],
			localStatus: 'present',
			torrentStatus: 'queued',
		})
		expect(catalog.detail('tvdb_67').episodes.find(({ id }) => id === 102)).toMatchObject({
			files: [secondFolder],
			localStatus: 'present',
			torrentStatus: 'queued',
		})
	})

	it('persists preferred folders independently of observed files and rejects ambiguous or unknown destinations', async () => {
		const { database, catalog } = open(providers())
		const secondFolder = file('tvshows', 'Harbor Lights/Season 1/Harbor.Lights.S01E02.mkv')
		const inventory = data()
		catalog.update({ ...inventory, files: [...inventory.files, secondFolder] })
		await settle(catalog)
		expect(() => catalog.downloadFolder('show', show.id)).toThrow('Choose a preferred download folder')
		expect(() => catalog.setPreferredFolder('tvdb_67', '../other')).toThrow('Choose a folder observed')
		catalog.setPreferredFolder('tvdb_67', 'Harbor Lights')
		expect(catalog.downloadFolder('show', show.id)).toBe('Harbor Lights')

		await catalog.close()
		const restored = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(restored)
		restored.update({ ...inventory, files: [] })
		expect(restored.titles('show').titles).toMatchObject([
			{ key: 'tvdb_67', observedFolders: [], preferredFolder: 'Harbor Lights', localStatus: 'absent' },
		])
		expect(restored.downloadFolder('show', show.id)).toBe('Harbor Lights')
		expect(restored.calendar(null, null).episodes).toHaveLength(2)
		restored.setPreferredFolder('tvdb_67', null)
		expect(restored.downloadFolder('show', show.id)).toBeUndefined()
	})

	it('uses a chosen show folder to match indexed files after a relocation', async () => {
		const { catalog } = open(providers())
		await catalog.addShow(show.id)
		catalog.setPreferredFolder('tvdb_67', 'Custom/Series folder', true)
		const moved = file('tvshows', 'Custom/Series folder/Season 1/E01.mkv')
		catalog.update({ ...data(), files: [moved], refreshMetadata: false })
		expect(catalog.titles('show').titles).toHaveLength(1)
		expect(catalog.detail('tvdb_67')).toMatchObject({
			title: { preferredFolder: 'Custom/Series folder', observedFolders: ['Custom/Series folder'], fileCount: 1 },
			files: [moved],
		})
		expect(catalog.detail('tvdb_67').episodes.find(({ number }) => number === 1)?.files).toContainEqual(moved)
	})

	it('keeps explicit torrent identity and last-known positive evidence through incomplete inventories', async () => {
		const { catalog, database } = open(providers())
		const other = { ...movie, id: 22, year: 2001 }
		catalog.setWatchlistMovies([movie, other])
		const inventory = data()
		const member = { root: null, path: 'Unknown/Unlabelled.mkv', torrent: { ...queued, hash: 'known-id' } }
		catalog.recordTorrentMatch(member.torrent.hash, { kind: 'movie', tmdbId: movie.id })
		catalog.update({ ...inventory, torrentFiles: [member] })
		await settle(catalog)
		expect(catalog.movieStatus(movie)).toMatchObject({ torrentStatus: 'queued', torrentEvidenceStale: false })
		expect(catalog.titles('movie').titles[0]).toMatchObject({ torrentStatus: 'queued' })
		expect(catalog.movieStatus(other)).toMatchObject({ torrentStatus: 'none' })

		catalog.update({ ...inventory, torrentFiles: [], torrentHealthy: false })
		expect(catalog.movieStatus(movie)).toMatchObject({ torrentStatus: 'queued', torrentEvidenceStale: true })
		await catalog.close()
		const restored = createMediaCatalog(database, { tmdb: undefined, tvdb: undefined })
		catalogs.push(restored)
		restored.update({ ...inventory, torrentFiles: [], torrentHealthy: false })
		expect(restored.movieStatus(movie)).toMatchObject({ torrentStatus: 'queued', torrentEvidenceStale: true })
		restored.update({ ...inventory, torrentFiles: [], torrentHealthy: false, resetTorrentEvidence: true })
		expect(restored.movieStatus(movie)).toMatchObject({ torrentStatus: 'unknown', torrentEvidenceStale: false })
		restored.update({ ...inventory, torrentFiles: [] })
		expect(restored.movieStatus(movie)).toMatchObject({ torrentStatus: 'none', torrentEvidenceStale: false })
	})

	it('leaves ambiguous undated torrent titles unresolved and preserves uncertainty for local incomplete evidence', async () => {
		const { catalog } = open(providers())
		const other = { ...movie, id: 22, year: 2001 }
		catalog.setWatchlistMovies([movie, other])
		const inventory = data()
		inventory.files[0] = { ...inventory.files[0], incompleteEvidence: true }
		catalog.update({
			...inventory,
			torrentFiles: [{ root: 'movies', path: 'The Arrival.mkv', torrent: { ...queued, name: 'The Arrival', hash: 'ambiguous' } }],
		})
		await settle(catalog)
		expect(catalog.movieStatus(movie)).toMatchObject({ localStatus: 'partial', torrentStatus: 'unknown' })
		expect(catalog.movieStatus(other)).toMatchObject({ localStatus: 'absent', torrentStatus: 'unknown' })
	})

	it('keeps disk absence uncertain when a show folder was only partly read', async () => {
		const mock = providers()
		const { catalog } = open(mock)
		const inventory = data()
		catalog.update({ ...inventory, unreadablePaths: { tvshows: ['Harbor Lights (2025)/Season 1'] } })
		await settle(catalog)
		expect(catalog.calendar('2026-12-04', null).episodes).toMatchObject([{ localStatus: 'unknown', torrentStatus: 'queued' }])

		catalog.update({ ...inventory, unreadablePaths: { tvshows: ['Harbor Lights (1995)'] } })
		await settle(catalog)
		expect(catalog.calendar('2026-12-04', null).episodes).toMatchObject([{ localStatus: 'absent', torrentStatus: 'queued' }])
	})

	it('adds a TVDB show without files, persists it, and merges it with future matched local files', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { catalog, database } = open(mock, path)
		const empty = { ...data(), files: [], torrentFiles: [] }
		catalog.update({ ...empty, refreshMetadata: false })
		expect(catalog.titles('show').titles).toEqual([])

		expect((await mediaRequest(catalog, '/media/shows/search?q=+')).status).toBe(400)
		const search = await mediaRequest(catalog, '/media/shows/search?q=Harbor+Lights')
		expect(search).toMatchObject({ status: 200, body: { candidates: [show] } })
		expect(mock.tvdb.search.mock.calls[0]?.[0]).toBe('Harbor Lights')
		expect((await mediaRequest(catalog, '/media/shows', 'POST', { id: 0 })).status).toBe(400)
		const added = await mediaRequest(catalog, '/media/shows', 'POST', { id: show.id })
		expect(added.status).toBe(200)
		expect(added.body).toMatchObject({
			title: { key: 'tvdb_67', fileCount: 0, matchStatus: 'matched', localStatus: 'absent' },
			files: [],
			episodes: [{ id: 101 }, { id: 102 }, { id: 103 }],
		})
		expect(catalog.calendar(null, null).episodes.map(({ id }) => id)).toEqual([101, 102])

		await catalog.close()
		database.close()
		const restarted = open(mock, path).catalog
		restarted.update({ ...empty, refreshMetadata: false })
		expect(restarted.titles('show').titles).toMatchObject([{ key: 'tvdb_67', fileCount: 0 }])
		expect(restarted.detail('tvdb_67').episodes.map(({ id }) => id)).toEqual([101, 102, 103])

		restarted.update(data())
		await settle(restarted)
		expect(restarted.titles('show').titles).toMatchObject([{ key: 'tvdb_67', fileCount: 1, observedFolders: ['Harbor Lights (2025)'] }])
		expect(restarted.calendar(null, null).episodes).toHaveLength(2)
	})

	it('removes a show across updates and restarts and restores its file and torrent evidence on re-add', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'qwb-media-catalog-'))
		temporaryDirectories.push(directory)
		const path = join(directory, 'library.sqlite')
		const mock = providers()
		const { catalog, database } = open(mock, path)
		const inventory = data()
		const showPath = '/media/titles/tvdb_67'
		const [observed] = collectMediaGroups([inventory.files[1]])
		catalog.update(inventory)
		await settle(catalog)
		catalog.setPreferredFolder('tvdb_67', 'Harbor Lights (2025)')
		catalog.recordTorrentMatch(queued.hash, { kind: 'episode', tvdbId: show.id, season: 1, episode: 2 })
		const before = catalog.detail('tvdb_67')
		expect(before.episodes).toMatchObject([
			{ id: 101, files: [inventory.files[1]], torrents: [completed] },
			{ id: 102, files: [], torrents: [queued] },
			{ id: 103 },
		])
		const registeredAgain = await mediaRequest(catalog, '/media/shows', 'POST', { id: show.id })
		expect(registeredAgain.status).toBe(200)
		expect(registeredAgain.body).toMatchObject({ title: { key: 'tvdb_67', fileCount: 1 } })
		expect(catalog.titles('show').titles).toHaveLength(1)

		const removed = await mediaRequest(catalog, showPath, 'DELETE')
		expect(removed).toEqual({ status: 200, body: { deleted: true } })
		catalog.update(inventory)
		catalog.refresh(true)
		await settle(catalog)
		expect(catalog.titles('show').titles).toEqual([])
		expect(catalog.calendar(null, null).episodes).toEqual([])
		expect((await mediaRequest(catalog, showPath)).status).toBe(404)
		expect((await mediaRequest(catalog, `/media/titles/${observed.key}`)).status).toBe(404)

		await catalog.close()
		database.close()
		const restarted = open(mock, path).catalog
		restarted.update({ ...inventory, refreshMetadata: false })
		expect(restarted.titles('show').titles).toEqual([])
		expect(restarted.titles('movie').titles).toMatchObject([{ key: 'tmdb_21' }])
		expect(restarted.calendar(null, null).episodes).toEqual([])
		expect(restarted.trackerMatch(queued.hash)).toEqual({ kind: 'episode', tvdbId: show.id, season: 1, episode: 2 })

		const restored = await mediaRequest(restarted, '/media/shows', 'POST', { id: show.id })
		expect(restored.body).toMatchObject({
			title: { key: 'tvdb_67', fileCount: 1, preferredFolder: 'Harbor Lights (2025)' },
			files: before.files,
			episodes: before.episodes,
		})
		expect(restarted.titles('show').titles).toHaveLength(1)
		expect(restarted.calendar(null, null).episodes).toHaveLength(2)
	})

	it('keeps an unmatched show deleted when an in-flight metadata refresh completes', async () => {
		const mock = providers()
		let completeSearch: (() => void) | undefined
		const search = new Promise<MediaCandidate[]>((resolve) => {
			completeSearch = () => resolve([show])
		})
		mock.tvdb.search.mockReturnValueOnce(search)
		const { catalog } = open(mock)
		const inventory = data()
		catalog.update({ ...inventory, refreshMetadata: false })
		const [unmatched] = catalog.titles('show').titles
		expect(unmatched.matchStatus).toBe('unmatched')
		catalog.refresh(true)
		try {
			expect(mock.tvdb.search).toHaveBeenCalledWith(show.title, show.year)
			expect(await mediaRequest(catalog, `/media/titles/${unmatched.key}`, 'DELETE')).toEqual({
				status: 200,
				body: { deleted: true },
			})
		} finally {
			completeSearch?.()
		}
		await settle(catalog)
		catalog.update(inventory)
		await settle(catalog)
		expect(catalog.titles('show').titles).toEqual([])
		expect(catalog.calendar(null, null).episodes).toEqual([])
	})
})
