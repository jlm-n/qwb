// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
	CrossSeedSourcesResponse,
	MovieWatchlistResponse,
	ShowWatchlistResponse,
	TorrentAddJob,
	TorrentAddOutcome,
	TorrentAddPreview,
	TrackerSearchOptions,
	TrackerSearchResponse,
	TrackerTargetRef,
	WatchlistShow,
} from '../src/types/library-acquisition.ts'
import type { LibraryFile, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaTitlesResponse, ShowRelocationPreview } from '../src/types/library-media.ts'
import { type InventorySearchRef, createLibraryAcquisition } from './library-acquisition.ts'
import { createLibraryService } from './library-service.ts'
import { createMediaCatalog } from './media-catalog.ts'
import { createTrackerSearch } from './tracker-search.ts'

const torrentId = 'a'.repeat(40)
const sourceId = 'b'.repeat(40)
const resultName = 'Fixture.Feature.2027.1080p-GROUP'
const movie = { id: 77, title: 'Fixture Feature', release_date: '2027-02-04' }
const manifestFile = `${resultName}.mkv`
const flatMoviePath = 'Actual.Movie.Video.mkv'
const torrentMovieName = 'Fixture Feature (2027) [WEB-DL].mkv'
const flatMovieSavePath = '/remote/movies/Fixture.Feature.2027.WEB-DL'
const defaultSavePath = '/downloads/default'
const temporaryDownloadPath = '/downloads/incomplete'
const originalMember = `${resultName}/Video/${manifestFile}`
const fixtureTorrent = 'd4:infodee'
const qbUrl = new URL('http://qbittorrent.example/qb/')
const rssToken = 'fixture-rss-token'
const qbPasskey = 'fixture-qb-passkey'

type Service = ReturnType<typeof createLibraryService>
type MockFetch = (url: URL | string, init?: RequestInit) => Promise<Response>

function incomingRequest(url: string, method: string, body?: object): IncomingMessage {
	return Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
		method,
		url,
		headers: { 'content-type': 'application/json' },
	}) as IncomingMessage
}

async function request<T>(
	service: Service,
	url: string,
	method = 'GET',
	body?: object
): Promise<{ status: number; body: T; serialized: string }> {
	let serialized = ''
	let status = 0
	const response = {
		writeHead(code: number) {
			status = code
		},
		end(json: string) {
			serialized = json
		},
	}
	await service.handle(incomingRequest(url, method, body), response as unknown as ServerResponse)
	return { status, body: JSON.parse(serialized) as T, serialized }
}

function fixtureFetch(respond: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
	const fetch = vi.fn<MockFetch>().mockImplementation((url, init) => Promise.resolve(respond(new URL(url), init)))
	vi.stubGlobal('fetch', fetch)
	return fetch
}

function trackerRelease(origin: string, id = torrentId) {
	return {
		id: 42,
		attributes: {
			tmdb_id: 77,
			name: resultName,
			size: 12_345,
			seeders: 14,
			times_completed: 23,
			info_hash: id,
			details_link: `${origin}/torrents/42?token=${rssToken}`,
			download_link: `${origin}/torrents/download/42.${rssToken}`,
		},
	}
}

async function torrentUpload(init: RequestInit | undefined) {
	if (!(init?.body instanceof FormData)) {
		throw new Error('Expected a multipart torrent request')
	}
	const { torrents, ...fields } = Object.fromEntries(init.body)
	if (!(torrents instanceof Blob)) {
		throw new Error('Expected a torrent file in the request')
	}
	return { fields, bytes: await torrents.text() }
}

const stoppedOriginal = { contentLayout: 'Original', skip_checking: 'false', stopped: 'true' }
const stoppedWithLocation = { ...stoppedOriginal, autoTMM: 'false', useDownloadPath: 'false' }

function locationRequest(init: RequestInit | undefined) {
	if (!(init?.method === 'POST' && init.body instanceof URLSearchParams)) {
		throw new Error('Expected a POST with form-encoded torrent location')
	}
	return Object.fromEntries(init.body)
}

async function prepareIndexedMovie(fixture: Service, target: Extract<TrackerTargetRef, { kind: 'movie' }>, alternateFolder?: string) {
	await vi.waitUntil(async () => {
		const { body } = await request<MediaTitlesResponse>(fixture, '/media/titles?kind=movie')
		return body.titles.some(
			({ key, matchStatus, observedFolders }) =>
				key === 'tmdb_77' &&
				matchStatus === 'matched' &&
				(!alternateFolder || (observedFolders && observedFolders.length === 2 && observedFolders.includes(alternateFolder)))
		)
	})
	if (target.movieKey === undefined) {
		const watch = await request(fixture, '/media/watchlist/77', 'PUT')
		if (watch.status !== 200) {
			throw new Error(`Could not add the fixture movie to the watchlist (HTTP ${watch.status})`)
		}
	}
}

function discoverFixture(database: DatabaseSync, providers: Parameters<typeof createMediaCatalog>[1], ...files: LibraryFile[]) {
	const catalog = createMediaCatalog(database, providers)
	catalog.update({ files, torrentFiles: [], readyRoots: new Set(['movies', 'tvshows']), torrentHealthy: true, refreshMetadata: false })
	const acquisition = createLibraryAcquisition(
		database,
		catalog,
		providers,
		[],
		qbUrl,
		'fixture-qb-api-token',
		createTrackerSearch({}),
		() => undefined,
		() => false,
		() => undefined
	)
	return {
		catalog,
		acquisition,
		async close() {
			await acquisition.close()
			await catalog.close()
		},
	}
}

function discoverFile(root: LibraryFile['root'], path: string): LibraryFile {
	return { root, path, size: 4096, modifiedAt: '2026-12-03T08:00:00Z', association: 'unassociated', stale: false, torrents: [] }
}

describe('Discover membership', () => {
	it('matches the indexed TMDB movie and adds it to the existing watchlist once', async () => {
		const database = new DatabaseSync(':memory:')
		const title = vi.fn(async () => ({ id: movie.id, title: movie.title, year: 2027, slug: null, aliases: [] }))
		const tmdb = { title, search: vi.fn(async () => []) }
		const fixture = discoverFixture(database, { tmdb, tvdb: undefined }, discoverFile('movies', `${resultName}/${manifestFile}`))
		const { catalog, acquisition } = fixture
		try {
			await catalog.match(catalog.titles('movie').titles[0].key, movie.id)
			expect(acquisition.discoverWatchlistAvailable('movie')).toBe(true)
			expect(acquisition.discoverWatchlistAvailable('show')).toBe(false)
			expect((await acquisition.discoverMembership('movie', [movie.id])).get(movie.id)).toEqual({
				libraryKey: 'tmdb_77',
				watchlisted: false,
			})
			for (let index = 0; index < 2; index++) {
				await expect(acquisition.addDiscoverToWatchlist('movie', movie.id)).resolves.toEqual({
					libraryKey: 'tmdb_77',
					watchlisted: true,
				})
			}
			expect(title).toHaveBeenCalledTimes(2)
			await expect(acquisition.addDiscoverToWatchlist('movie', 0)).rejects.toMatchObject({ status: 400 })
			await expect(acquisition.addDiscoverToWatchlist('show', 88)).rejects.toMatchObject({ status: 503 })
		} finally {
			await fixture.close()
			database.close()
		}
	})

	it('resolves old TVDB shows without TMDB IDs, reuses their watchlist and persists a new mapping', async () => {
		const database = new DatabaseSync(':memory:')
		const series = discoverFile('tvshows', 'Fixture Series/Season 1/Fixture.Series.S01E01.mkv')
		const externalIds = new Map([
			[910, 51],
			[911, 52],
			[920, 60],
		])
		const seriesTvdbId = vi.fn((id: number) => {
			if (id === 913) {
				return Promise.reject(new Error('Temporary TMDB error'))
			}
			return Promise.resolve(externalIds.get(id))
		})
		const tmdb = { title: vi.fn(), search: vi.fn(), seriesTvdbId }
		const title = vi.fn(async (id: number) => ({ id, title: 'Fixture Series', year: null, slug: null, aliases: [] }))
		const tvdb = { title, search: vi.fn(), episodes: vi.fn(async () => []) }
		let fixture = discoverFixture(database, { tmdb, tvdb }, series)
		try {
			const { catalog, acquisition } = fixture
			expect(acquisition.discoverWatchlistAvailable('show')).toBe(true)
			expect((await acquisition.discoverMembership('show', [910])).get(910)).toEqual({ libraryKey: null, watchlisted: false })
			expect(seriesTvdbId).not.toHaveBeenCalled()
			await catalog.match(catalog.titles('show').titles[0].key, 51)
			const legacy = '/media/watchlist/shows/52'
			expect((await acquisition.respond(incomingRequest(legacy, 'PUT'), new URL(legacy, 'http://localhost'))).status).toBe(200)

			expect(await acquisition.discoverMembership('show', [910, 911, 912, 913])).toEqual(
				new Map([
					[910, { libraryKey: 'tvdb_51', watchlisted: false }],
					[911, { libraryKey: null, watchlisted: true }],
					[912, { libraryKey: null, watchlisted: false }],
				])
			)
			expect(title).toHaveBeenCalledTimes(2)
			await expect(acquisition.addDiscoverToWatchlist('show', 912)).rejects.toMatchObject({ status: 404 })
			await expect(acquisition.addDiscoverToWatchlist('show', 913)).rejects.toMatchObject({ status: 502 })
			await expect(acquisition.addDiscoverToWatchlist('show', 920)).resolves.toEqual({ libraryKey: null, watchlisted: true })
			expect(title).toHaveBeenCalledTimes(3)

			await fixture.close()
			fixture = discoverFixture(database, { tmdb, tvdb }, series)
			seriesTvdbId.mockClear()
			expect((await fixture.acquisition.discoverMembership('show', [920])).get(920)).toEqual({ libraryKey: null, watchlisted: true })
			await expect(fixture.acquisition.addDiscoverToWatchlist('show', 920)).resolves.toEqual({ libraryKey: null, watchlisted: true })
			expect(seriesTvdbId).not.toHaveBeenCalled()
			expect(title).toHaveBeenCalledTimes(3)
		} finally {
			await fixture.close()
			database.close()
		}
	})

	it('resolves at most four shows at once and stops queued checks when a page closes', async () => {
		const database = new DatabaseSync(':memory:')
		const series = discoverFile('tvshows', 'Fixture Series/Season 1/Fixture.Series.S01E01.mkv')
		let finish: ((value: number | undefined) => void) | undefined
		const active = new Promise<number | undefined>((resolve) => {
			finish = resolve
		})
		const seriesTvdbId = vi.fn(() => active)
		const tmdb = { seriesTvdbId, title: vi.fn(), search: vi.fn() }
		const tvdb = {
			title: vi.fn(async () => ({ id: 51, title: 'Fixture Series', year: null, slug: null, aliases: [] })),
			search: vi.fn(),
		}
		const fixture = discoverFixture(database, { tmdb, tvdb }, series)
		try {
			const { catalog, acquisition } = fixture
			await catalog.match(catalog.titles('show').titles[0].key, 51)
			const abort = new AbortController()
			const memberships = acquisition.discoverMembership('show', [1, 2, 3, 4, 5, 6], abort.signal)
			expect(seriesTvdbId).toHaveBeenCalledTimes(4)
			abort.abort()
			finish?.(undefined)
			await memberships
			expect(seriesTvdbId).toHaveBeenCalledTimes(4)
		} finally {
			await fixture.close()
			database.close()
		}
	})
})

describe('Library acquisition API', () => {
	let scratch: string
	let service: Service | undefined
	let environment: NodeJS.ProcessEnv

	beforeEach(async () => {
		scratch = await mkdtemp(join(tmpdir(), 'qwb-acquisition-'))
		const tv = join(scratch, 'tvshows')
		const movies = join(scratch, 'movies')
		await Promise.all([mkdir(tv), mkdir(movies)])
		environment = {
			QWB_LIBRARY_TVSHOWS_DIR: tv,
			QWB_LIBRARY_MOVIES_DIR: movies,
			QWB_LIBRARY_MOVIES_QBITTORRENT_PATH: '/remote/movies',
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
			TMDB_ACCESS_TOKEN: 'fixture-tmdb-token',
			QWB_AITHER_TOKEN: 'fixture-aither-token',
		}
	})

	it('shows detected search criteria, then supports a different provider ID or a text-only search', async () => {
		const match = 'tt0123456'
		const release = trackerRelease('https://aither.cc')
		const fetch = fixtureFetch((url) => {
			if (url.hostname === 'api.themoviedb.org') {
				return Response.json({ ...movie, imdb_id: match })
			}
			if (url.searchParams.has('imdbId')) {
				expect(url.searchParams.get('imdbId')).toBe('123456')
				expect(url.searchParams.get('tmdbId')).toBe('78')
				expect(url.searchParams.has('name')).toBe(false)
				return Response.json({
					data: [{ ...release, attributes: { ...release.attributes, tmdb_id: 78, imdb_id: 123456 } }, release],
				})
			}
			if (url.searchParams.has('tmdbId')) {
				expect(url.searchParams.get('tmdbId')).toBe('77')
				expect(url.searchParams.has('name')).toBe(false)
				return Response.json({ data: [release] })
			}
			expect(url.searchParams.has('tmdbId')).toBe(false)
			expect(url.searchParams.get('name')).toBe('fixture feature')
			return Response.json({ data: [release] })
		})
		const fixture = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)
		service = fixture
		expect((await request(fixture, '/media/watchlist/77', 'PUT')).status).toBe(200)
		const target = { kind: 'movie', tmdbId: 77 }
		const options = await request<TrackerSearchOptions>(fixture, '/media/tracker-search-options', 'POST', { target })
		expect(options).toMatchObject({
			status: 200,
			body: {
				trackers: ['Aither'],
				criteria: { tmdbId: 77, imdbId: match },
				trackerCriteria: [{ tracker: 'Aither', criteria: { tmdbId: 77 } }],
			},
		})
		expect(fetch).toHaveBeenCalledTimes(1)
		const automatic = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target })
		expect(automatic).toMatchObject({
			status: 200,
			body: {
				criteria: { tmdbId: 77, imdbId: match },
				trackerCriteria: [{ tracker: 'Aither', criteria: { tmdbId: 77 } }],
			},
		})
		expect(automatic.body.trackerCriteria?.[0].criteria.imdbId).toBeUndefined()

		const manual = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', {
			target,
			criteria: { tmdbId: 78, imdbId: '123456' },
		})
		expect(manual).toMatchObject({
			status: 200,
			body: {
				criteria: { tmdbId: 78, imdbId: match },
				trackerCriteria: [{ tracker: 'Aither', criteria: { tmdbId: 78, imdbId: match } }],
				releases: [{ name: resultName }],
			},
		})
		const textSearch = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target, criteria: {} })
		expect(textSearch).toMatchObject({ status: 200, body: { criteria: {}, releases: [{ name: resultName }] } })
		for (const criteria of [{ tmdbId: -1 }, { imdbId: 'invalid' }, { season: '1' }, { episode: 0.1 }, { seasonNumber: 1 }, null]) {
			expect((await request(fixture, '/media/tracker-search', 'POST', { target, criteria })).status).toBe(400)
		}
		expect(fetch).toHaveBeenCalledTimes(4)
	})

	afterEach(async () => {
		await service?.close()
		service = undefined
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	})

	it('pages through a cached folder name search and checks the selection again before downloading', async () => {
		const target = { kind: 'folder', root: 'tvshows', path: 'Fixture Series/Season 1' }
		const lookup = vi.fn(({ root, path }: InventorySearchRef) =>
			root === target.root && path === target.path ? 'Fixture Series S01' : undefined
		)
		const fetch = fixtureFetch((url) => {
			expect(url.origin).toBe('https://aither.cc')
			expect(url.pathname).toBe('/api/torrents/filter')
			expect(url.searchParams.get('name')).toBe('fixture series s01')
			expect(url.searchParams.has('tvdbId') || url.searchParams.has('tmdbId')).toBe(false)
			if (url.searchParams.get('page') === '2') {
				return Response.json({ data: [trackerRelease(url.origin, sourceId)] })
			}
			return Response.json({
				data: [trackerRelease(url.origin)],
				links: { next: `${url.origin}${url.pathname}?page=2&name=ignored&token=${rssToken}` },
			})
		})
		const database = new DatabaseSync(':memory:')
		const providers = { tmdb: undefined, tvdb: undefined }
		const catalog = createMediaCatalog(database, providers)
		const acquisition = createLibraryAcquisition(
			database,
			catalog,
			providers,
			[],
			qbUrl,
			'fixture-qb-api-token',
			createTrackerSearch(environment),
			() => undefined,
			() => false,
			lookup
		)
		function post(path: string, body: object) {
			return acquisition.respond(incomingRequest(path, 'POST', body), new URL(path, 'http://localhost'))
		}

		try {
			expect((await post('/media/tracker-search', { target: { ...target, path: '../Season 1' } })).status).toBe(400)
			expect((await post('/media/tracker-search', { target: { ...target, path: 'Missing' } })).status).toBe(404)
			const initial = await post('/media/tracker-search', { target })
			expect(initial.status).toBe(200)
			expect(lookup).toHaveBeenLastCalledWith(target)
			const result = initial.body as TrackerSearchResponse
			expect(result).toMatchObject({
				targetLabel: 'Fixture Series S01',
				releases: [{ name: resultName, detailsUrl: 'https://aither.cc/torrents/42' }],
				more: [{ tracker: 'Aither' }],
			})
			expect(JSON.stringify(result)).not.toContain(rssToken)
			const next = await post('/media/tracker-search', { continuationId: result.more?.[0].id })
			expect(next.status).toBe(200)
			expect(next.body).toMatchObject({ releases: [{ tracker: 'Aither' }], more: [] })
			expect((await post('/media/add-previews', { resultId: result.releases[0].id })).status).toBe(409)
			lookup.mockReturnValueOnce(undefined)
			expect((await post('/media/adds', { resultId: (next.body as TrackerSearchResponse).releases[0].id })).status).toBe(404)
			expect(fetch).toHaveBeenCalledTimes(2)
		} finally {
			await acquisition.close()
			await catalog.close()
			database.close()
		}
	})

	it.each<{
		target: Extract<TrackerTargetRef, { kind: 'file' | 'folder' | 'movie' }>
		localFile: string
		query?: string
		destination: string
		preferredFolder?: string
		torrentName?: string
		member?: string
	}>([
		{
			target: { kind: 'folder', root: 'tvshows', path: 'Fixture Series/Season 1' },
			localFile: 'Fixture Series/Season 1/Fixture.Series.S01E01.mkv',
			query: 'fixture series s01',
			destination: '/remote/tvshows/Fixture Series/Season 1',
		},
		{
			target: { kind: 'file', root: 'movies', path: 'Example Movie/Indexed.Release.mkv' },
			localFile: 'Example Movie/Indexed.Release.mkv',
			query: 'indexed release',
			destination: '/remote/movies/Example Movie',
		},
		{
			target: { kind: 'file', root: 'movies', path: 'Indexed.Release.mkv' },
			localFile: 'Indexed.Release.mkv',
			query: 'indexed release',
			destination: '/remote/movies',
		},
		{
			target: { kind: 'movie', tmdbId: 77 },
			localFile: 'Fixture Feature (2027)/Fixture.Feature.2027.mkv',
			torrentName: torrentMovieName,
			member: flatMoviePath,
			destination: flatMovieSavePath,
		},
		{
			target: { kind: 'movie', tmdbId: 77, movieKey: 'tmdb_77' },
			localFile: 'Fixture Feature (2027)/Fixture.Feature.2027.mkv',
			destination: '/remote/movies',
		},
		{
			target: { kind: 'movie', tmdbId: 77, movieKey: 'tmdb_77' },
			localFile: 'Fixture Feature (2027)/Fixture.Feature.2027.mkv',
			preferredFolder: 'Fixture.Feature.2027.UHD',
			torrentName: torrentMovieName,
			member: flatMoviePath,
			destination: flatMovieSavePath,
		},
		{
			target: { kind: 'movie', tmdbId: 77, movieKey: 'tmdb_77' },
			localFile: 'Fixture.Feature.2027/Fixture.Feature.2027.mkv',
			member: flatMoviePath,
			destination: '/remote/movies/Actual.Movie.Video',
		},
	])(
		'adds a $target.kind result stopped with its original layout from $localFile',
		async ({ target, localFile, query, destination, preferredFolder, torrentName, member = originalMember }) => {
			const localRoot = join(scratch, target.kind === 'movie' ? 'movies' : target.root)
			await mkdir(join(localRoot, dirname(localFile)), { recursive: true })
			await writeFile(join(localRoot, localFile), 'indexed file')
			if (preferredFolder) {
				await mkdir(join(localRoot, preferredFolder), { recursive: true })
				await writeFile(join(localRoot, preferredFolder, 'Fixture.Feature.2027.mkv'), 'second indexed file')
			}
			let installedPath: string | undefined
			let locationSet = false
			const observedPaths: { path: string; locationSet: boolean }[] = []
			function torrentInfo(hash: string | null) {
				if (hash === null) {
					return Response.json([
						{
							hash: sourceId,
							name: 'Existing torrent',
							save_path: destination,
							download_path: '',
							content_path: `${destination}/${member}`,
							root_path: `${destination}/${resultName}`,
							files: [{ index: 0, name: member, size: 12_345, priority: 1, progress: 1 }],
						},
					])
				}
				if (hash !== torrentId || !installedPath) {
					return Response.json([])
				}
				observedPaths.push({ path: installedPath, locationSet })
				return Response.json([
					{
						hash: torrentId,
						save_path: installedPath,
						download_path: '',
						auto_tmm: false,
						state: 'stoppedDL',
						files: [{ name: member }],
					},
				])
			}
			function trackerResponse(url: URL) {
				expect(url.searchParams.get('name')).toBe(query ?? null)
				expect(url.searchParams.get('tmdbId')).toBe(target.kind === 'movie' ? '77' : null)
				const release = trackerRelease(url.origin)
				if (target.kind !== 'movie') {
					return Response.json({ data: [release] })
				}
				if (url.searchParams.get('perPage') !== '100') {
					expect(url.searchParams.getAll('categories[]')).toEqual(['4'])
				}
				return Response.json({ data: [{ ...release, attributes: { ...release.attributes, category: 'Movie', category_id: 4 } }] })
			}
			const fetch = fixtureFetch(async (url, init) => {
				switch (url.pathname) {
					case '/qb/api/v2/app/preferences':
						return Response.json({
							save_path: `${defaultSavePath}/`,
							temp_path_enabled: true,
							temp_path: `${temporaryDownloadPath}/`,
						})
					case '/qb/api/v2/torrents/info':
						return torrentInfo(url.searchParams.get('hashes'))
					case '/api/torrents/filter':
						return trackerResponse(url)
					case '/3/movie/77':
						return Response.json(movie)
					case '/3/search/movie':
						return Response.json({ results: [movie] })
					case `/torrents/download/42.${rssToken}`:
						return new Response(fixtureTorrent)
					case '/qb/api/v2/torrents/parseMetadata':
						return Response.json([{ hash: torrentId, info: { name: torrentName, files: [{ path: member }] } }])
					case '/qb/api/v2/torrents/add': {
						expect(await torrentUpload(init)).toEqual({
							fields: { ...stoppedWithLocation, savepath: destination },
							bytes: fixtureTorrent,
						})
						installedPath = destination
						return Response.json({ success_count: 1, added_torrent_ids: [torrentId] })
					}
					case '/qb/api/v2/torrents/setLocation': {
						expect(observedPaths).toContainEqual({ path: destination, locationSet: false })
						expect(locationRequest(init)).toEqual({ hashes: torrentId, location: destination })
						locationSet = true
						return new Response('')
					}
					default:
						throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
				}
			})
			const fixture = createLibraryService(qbUrl, 'fixture-qb-api-token', {
				...environment,
				QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH: '/remote/tvshows',
			})
			service = fixture
			expect((await request(fixture, '/scans', 'POST')).status).toBe(202)
			await vi.waitUntil(async () => !(await request<LibraryStatus>(fixture, '/status')).body.scanning)
			if (target.kind === 'movie') {
				await prepareIndexedMovie(fixture, target, preferredFolder)
				expect(await request(fixture, '/media/titles/tmdb_77/tracker-links')).toMatchObject({
					status: 200,
					body: [{ tracker: 'Aither', tmdbId: 77, categoryId: 4, url: 'https://aither.cc/torrents/similar/4.77' }],
				})
			}
			if (target.kind === 'file') {
				const missing = { ...target, path: `${target.path}.missing` }
				expect((await request(fixture, '/media/tracker-search', 'POST', { target: missing })).status).toBe(404)
			}
			const search = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target })
			expect(search.status).toBe(200)
			const selection = { resultId: search.body.releases[0].id }
			if (target.kind === 'movie') {
				const callsBeforePreview = fetch.mock.calls.length
				expect(await request(fixture, '/media/add-previews', 'POST', selection)).toMatchObject({
					status: 409,
					body: { error: 'Use Add stopped to add this release.' },
				})
				expect(fetch).toHaveBeenCalledTimes(callsBeforePreview)
			}
			if (preferredFolder && target.kind === 'movie' && target.movieKey) {
				const corrected = `/media/titles/${target.movieKey}/preferred-folder`
				expect((await request(fixture, corrected, 'PUT', { folder: preferredFolder })).status).toBe(200)
				expect((await request(fixture, '/media/tracker-search', 'POST', { target: { ...target, tmdbId: 78 } })).status).toBe(404)
				expect(
					(await request(fixture, '/media/tracker-search', 'POST', { target: { ...target, movieKey: '../movies' } })).status
				).toBe(400)
			}
			const added = await request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', selection)
			expect(added).toMatchObject({
				status: 200,
				body: { status: 'added', hash: torrentId, savePath: destination, message: expect.stringContaining('stopped') },
			})
			expect(observedPaths).toContainEqual({ path: destination, locationSet: true })
			expect(await request(fixture, '/media/adds', 'POST', selection)).toEqual(added)

			installedPath = '/downloads/moved by user'
			const nextSearch = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target })
			const existing = await request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', { resultId: nextSearch.body.releases[0].id })
			expect(existing).toMatchObject({ status: 200, body: { status: 'existing', hash: torrentId, savePath: installedPath } })

			expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/add'))).toHaveLength(1)
			expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))).toHaveLength(1)
			expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/torrents/start'))).toBe(false)
		}
	)

	it('finds TMDB candidates and persists and removes a watchlist entry', async () => {
		const fetch = fixtureFetch((url, init) => {
			expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-tmdb-token')
			if (url.pathname === '/3/search/movie') {
				expect(url.searchParams.get('query')).toBe('Fixture')
				return Response.json({ results: [movie] })
			}
			expect(url.pathname).toBe('/3/movie/77')
			return Response.json(movie)
		})
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)

		const search = await request<{ candidates: { id: number; title: string }[] }>(service, '/media/watchlist/movies?q=Fixture')
		expect(search.status).toBe(200)
		expect(search.body.candidates).toMatchObject([{ id: 77, title: movie.title }])
		const added = await request<{ movie: MovieWatchlistResponse['movies'][number] }>(service, '/media/watchlist/77', 'PUT')
		expect(added.status).toBe(200)
		expect(added.body.movie).toMatchObject({
			metadata: { id: 77, title: movie.title, year: 2027 },
			releaseDate: '2027-02-04',
		})
		await service.close()
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)

		expect((await request<MovieWatchlistResponse>(service, '/media/watchlist')).body).toMatchObject({
			movies: [added.body.movie],
			tmdb: true,
			trackers: ['Aither'],
		})
		expect(fetch).toHaveBeenCalledTimes(2)
		expect((await request(service, '/media/watchlist/77', 'DELETE')).status).toBe(200)
		expect((await request<MovieWatchlistResponse>(service, '/media/watchlist')).body.movies).toEqual([])
	})

	it('persists a TVDB watchlist series across restarts and keeps the library title when unwatched', async () => {
		const show = {
			id: 51,
			name: 'Fixture Series',
			year: '2024',
			remoteIds: [{ id: '40008', sourceName: 'TheMovieDB.com' }],
		}
		const episodes = [
			{ id: 501, seasonNumber: 1, number: 1, name: 'Pilot', aired: '2024-01-01' },
			{ id: 502, seasonNumber: 2, number: 1, name: 'Next episode', aired: '2099-02-01' },
			{ id: 503, seasonNumber: 0, number: 1, name: 'Special', aired: '2099-01-01' },
		]
		const fetch = fixtureFetch((url) => {
			switch (url.pathname) {
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-session-fixture' } })
				case '/v4/search': {
					expect(url.searchParams.get('query')).toBe('Fixture')
					return Response.json({ data: [{ ...show, tvdb_id: '51' }] })
				}
				case '/v4/series/51':
					return Response.json({ data: show })
				case '/v4/series/51/episodes/official':
					return Response.json({ data: { episodes }, links: { next: null, total_items: episodes.length } })
				case '/api/torrents/filter': {
					expect(url.hostname).toBe('aither.cc')
					expect(Object.fromEntries(url.searchParams)).toMatchObject({ tmdbId: '40008', perPage: '100' })
					expect(url.searchParams.has('tvdbId')).toBe(false)
					const release = trackerRelease(url.origin)
					return Response.json({
						data: [{ ...release, attributes: { ...release.attributes, tmdb_id: 40008, category: 'TV Show', category_id: 2 } }],
					})
				}
				default:
					throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
			}
		})
		environment.TVDB_API_KEY = 'tvdb-api-fixture'
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)
		const search = await request(service, '/media/shows/search?q=Fixture')
		expect(search).toMatchObject({ status: 200, body: { candidates: [{ id: 51, title: show.name }] } })
		const path = '/media/watchlist/shows/51'
		const added = await request<{ show: WatchlistShow }>(service, path, 'PUT')
		expect(added).toMatchObject({
			status: 200,
			body: {
				show: {
					key: 'tvdb_51',
					metadata: { id: 51, title: show.name },
					episodeCount: 3,
					nextEpisode: { id: 502, airDate: '2099-02-01' },
				},
			},
		})
		expect((await request(service, path, 'PUT')).body).toEqual(added.body)
		expect(await request(service, '/media/calendar?from=2099-01-01')).toMatchObject({
			status: 200,
			body: { episodes: [{ showKey: 'tvdb_51', id: 502 }] },
		})
		const folderPath = '/media/titles/tvdb_51/preferred-folder'
		const folder = '/tvshows/Watchlist/Fixture Series'
		expect(await request(service, folderPath, 'PUT', { folder: '/movies/Fixture Series' })).toMatchObject({ status: 400 })
		expect(await request(service, `${folderPath}-preview`, 'POST', { folder: '/movies/Fixture Series' })).toMatchObject({ status: 400 })
		const preview = await request<ShowRelocationPreview>(service, `${folderPath}-preview`, 'POST', { folder })
		expect(preview).toMatchObject({ status: 200, body: { token: expect.any(String), torrents: [] } })
		expect(await request(service, folderPath)).toMatchObject({ body: { folder: null, relocation: null } })
		expect(await request(service, folderPath, 'PUT', { folder, relocate: true, previewToken: '0'.repeat(64) })).toMatchObject({
			status: 409,
		})
		expect(await request(service, folderPath, 'PUT', { folder, relocate: true, previewToken: preview.body.token })).toMatchObject({
			status: 200,
			body: { title: { preferredFolder: 'Watchlist/Fixture Series' }, relocation: { state: 'complete', total: 0 } },
		})
		expect(await request(service, folderPath)).toMatchObject({ body: { root: '/tvshows', refreshing: false } })
		const linksPath = '/media/titles/tvdb_51/tracker-links'
		const trackerLinks = await request(service, linksPath)
		expect(trackerLinks).toMatchObject({
			status: 200,
			body: [{ tracker: 'Aither', tmdbId: 40008, categoryId: 2, url: 'https://aither.cc/torrents/similar/2.40008' }],
		})
		await service.close()
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)
		expect(await request(service, linksPath)).toEqual(trackerLinks)
		expect(fetch).toHaveBeenCalledTimes(5)
		expect(await request(service, folderPath)).toMatchObject({ body: { folder: 'Watchlist/Fixture Series', relocation: null } })
		expect((await request<ShowWatchlistResponse>(service, '/media/watchlist/shows')).body).toEqual({
			shows: [{ ...added.body.show, preferredFolder: 'Watchlist/Fixture Series' }],
			tvdb: true,
			trackers: ['Aither'],
		})
		const aired = await request<ShowWatchlistResponse>(service, '/media/watchlist/shows?today=2099-02-02')
		expect(aired.body.shows[0].nextEpisode).toBeUndefined()
		expect((await request(service, '/media/watchlist/shows?today=2099-02-30')).status).toBe(400)
		expect((await request(service, path, 'DELETE')).body).toEqual({ removed: true })
		expect((await request<ShowWatchlistResponse>(service, '/media/watchlist/shows')).body.shows).toEqual([])
		expect((await request(service, '/media/titles/tvdb_51')).status).toBe(200)
		expect((await request<MovieWatchlistResponse>(service, '/media/watchlist')).body.movies).toEqual([])
	})

	it.each([
		{ layout: 'flat movie', name: torrentMovieName, file: flatMoviePath, destination: flatMovieSavePath },
		{ layout: 'wrapped movie', name: torrentMovieName, file: originalMember, destination: '/remote/movies' },
		{
			layout: 'TV episode',
			name: 'Fixture Series S02E03 1080p WEB-DL.mkv',
			file: 'Fixture.Series.S02E03.mkv',
			destination: '/remote/tvshows/Fixture.Series/Season.02',
		},
		{
			layout: 'release name fallback',
			name: undefined,
			file: flatMoviePath,
			destination: '/remote/movies/Fixture.Feature.2027',
		},
		{ layout: 'unsafe folder', name: '/elsewhere/Fixture.mp4', file: flatMoviePath, destination: null },
	])('finds alternatives for an incomplete torrent and resolves the $layout destination', async ({ name, file, destination }) => {
		const sourceName = 'Fixture.Feature(2027).2160p-HOME.mkv'
		const sourcePrefill = 'Fixture Feature 2027'
		const episodeHash = '7'.repeat(40)
		const episodeName = 'Fixture.Series.S02E03.1080p.WEB-DL-GROUP.mkv'
		const unmatchedHash = 'c'.repeat(40)
		const additionalHash = 'd'.repeat(40)
		const unknownSizeHash = 'f'.repeat(40)
		const missingSourceSizeHash = '9'.repeat(40)
		const sourceTorrents = new Map([
			[sourceId, { name: sourceName, total_size: 15_000, size: 10_000 }],
			[unmatchedHash, { name: sourceName, total_size: 0, size: 12_345 }],
			[missingSourceSizeHash, { name: sourceName, total_size: 0, size: 0 }],
			[episodeHash, { name: episodeName, total_size: 3_000, size: 3_000 }],
		])
		let installed = false
		function torrentInfo(url: URL) {
			const hash = url.searchParams.get('hashes')
			expect(url.searchParams.has('filter')).toBe(false)
			const source = sourceTorrents.get(hash ?? '')
			if (source) {
				return Response.json([{ hash, progress: 0.3, completed: 3_000, ...source }])
			}
			return Response.json(
				hash === torrentId && installed
					? [
							{
								hash,
								save_path: destination,
								state: 'stoppedDL',
								download_path: '',
								auto_tmm: false,
								files: [{ name: file }],
							},
						]
					: []
			)
		}
		const fetch = fixtureFetch(async (url, init) => {
			switch (url.pathname) {
				case '/qb/api/v2/torrents/info':
					return torrentInfo(url)
				case '/api/torrents/filter': {
					const source = trackerRelease(url.origin, sourceId)
					if (url.searchParams.get('page') === '2') {
						const alternate = trackerRelease(url.origin, additionalHash)
						const unknownSize = trackerRelease(url.origin, unknownSizeHash)
						return Response.json({
							data: [
								source,
								{
									...alternate,
									id: 43,
									attributes: { ...alternate.attributes, name: 'Another alternative', size: 20_000 },
								},
								{
									...unknownSize,
									id: 44,
									attributes: { ...unknownSize.attributes, name: 'Unknown size alternative', size: 0 },
								},
							],
						})
					}
					return Response.json({
						data: [source, trackerRelease(url.origin)],
						links: { next: `${url.origin}${url.pathname}?page=2` },
					})
				}
				case `/torrents/download/42.${rssToken}`:
					return new Response(fixtureTorrent)
				case '/qb/api/v2/torrents/parseMetadata':
					return Response.json([{ hash: torrentId, info: { name, files: [{ path: file }] } }])
				case '/qb/api/v2/torrents/add': {
					expect(await torrentUpload(init)).toEqual({
						fields: { ...stoppedWithLocation, savepath: destination },
						bytes: fixtureTorrent,
					})
					installed = true
					return Response.json({ success_count: 1, added_torrent_ids: [torrentId] })
				}
				case '/qb/api/v2/torrents/setLocation': {
					expect(installed).toBe(true)
					expect(locationRequest(init)).toEqual({ hashes: torrentId, location: destination })
					return new Response('')
				}
				default:
					throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
			}
		})
		const database = new DatabaseSync(':memory:')
		const providers = { tmdb: undefined, tvdb: undefined }
		const catalog = createMediaCatalog(database, providers)
		catalog.recordTorrentMatch(sourceId, { kind: 'movie', tmdbId: 77 })
		catalog.recordTorrentMatch(episodeHash, { kind: 'episode', tvdbId: 51, season: 2, episode: 3 })
		const acquisition = createLibraryAcquisition(
			database,
			catalog,
			providers,
			[
				{ id: 'movies', localPath: join(scratch, 'movies'), torrentPath: '/remote/movies' },
				{ id: 'tvshows', localPath: join(scratch, 'tvshows'), torrentPath: '/remote/tvshows' },
			],
			qbUrl,
			'fixture-qb-api-token',
			createTrackerSearch(environment),
			() => undefined,
			() => false,
			() => undefined
		)
		function post(path: string, body: object) {
			return acquisition.respond(incomingRequest(path, 'POST', body), new URL(path, 'http://localhost'))
		}
		const searchPath = '/media/tracker-search'
		try {
			const target = { kind: 'torrent', hash: sourceId.toUpperCase() }
			const first = await post(searchPath, { target, query: sourcePrefill })
			expect(first.status).toBe(200)
			const initial = first.body as TrackerSearchResponse
			expect(initial).toMatchObject({
				targetLabel: sourceName,
				releases: [{ name: resultName, sizeDifference: -2_655 }],
				more: [{ tracker: 'Aither' }],
			})
			expect(initial.releases).toHaveLength(1)
			const next = await post(searchPath, { continuationId: initial.more?.[0].id })
			expect(next.status).toBe(200)
			expect((next.body as TrackerSearchResponse).releases.map(({ name, sizeDifference }) => [name, sizeDifference])).toEqual([
				['Another alternative', 5_000],
				['Unknown size alternative', undefined],
			])
			expect((await post(searchPath, { target, query: sourceName })).status).toBe(200)
			expect((await post(searchPath, { target, query: 'Fixture Feature 1080p' })).status).toBe(200)
			const unmatched = await post(searchPath, { target: { kind: 'torrent', hash: unmatchedHash }, query: sourcePrefill })
			expect(unmatched.status).toBe(200)
			expect((unmatched.body as TrackerSearchResponse).releases.map(({ sizeDifference }) => sizeDifference)).toEqual([0, 0])
			const missingSize = await post(searchPath, { target: { kind: 'torrent', hash: missingSourceSizeHash } })
			expect(missingSize.status).toBe(200)
			expect((missingSize.body as TrackerSearchResponse).releases.map(({ sizeDifference }) => sizeDifference)).toEqual([
				undefined,
				undefined,
			])
			expect((await post(searchPath, { target: { kind: 'torrent', hash: 'e'.repeat(40) } })).status).toBe(404)
			expect(
				fetch.mock.calls
					.map(([url]) => new URL(url))
					.filter(({ pathname }) => pathname === '/api/torrents/filter')
					.map(({ searchParams }) => [searchParams.get('tmdbId'), searchParams.get('name')])
			).toEqual([
				['77', null],
				['77', null],
				['77', null],
				['77', 'fixture feature 1080p'],
				[null, 'fixture feature 2027'],
				[null, 'fixture feature 2027'],
			])
			const episode = await post(searchPath, { target: { kind: 'torrent', hash: episodeHash }, query: 'Fixture Series S02E03' })
			expect(episode).toMatchObject({ status: 200, body: { targetLabel: episodeName } })
			const episodeQuery = new URL(fetch.mock.lastCall?.[0] ?? '').searchParams
			expect(episodeQuery.get('name')).toBeNull()
			expect(episodeQuery.get('tvdbId')).toBe('51')
			expect(episodeQuery.get('seasonNumber')).toBe('2')
			expect(episodeQuery.get('episodeNumber')).toBe('3')
			const added = await post('/media/adds', { resultId: initial.releases[0].id })
			const setLocations = fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))
			if (destination) {
				expect(added).toMatchObject({ status: 200, body: { status: 'added', hash: torrentId, savePath: destination } })
				expect(setLocations).toHaveLength(1)
			} else {
				expect(added).toMatchObject({ status: 409, body: { error: expect.stringContaining('unsafe path') } })
				expect(installed).toBe(false)
				expect(setLocations).toHaveLength(0)
			}
		} finally {
			await acquisition.close()
			await catalog.close()
			database.close()
		}
	})

	it('groups completed copies and searches trackers and hashes outside the group', async () => {
		const siblingId = 'c'.repeat(40)
		const fetch = fixtureFetch((url) => {
			if (url.hostname === qbUrl.hostname) {
				expect(url.pathname).toBe('/qb/api/v2/torrents/info')
				expect(url.searchParams.get('filter')).toBe('completed')
				expect(url.searchParams.get('includeTrackers')).toBe('true')
				const source = {
					hash: sourceId,
					name: resultName,
					progress: 1,
					size: 11_000,
					total_size: 12_345,
					trackers: [{ url: `https://announce.aither.cc/${qbPasskey}/announce` }],
				}
				return Response.json([
					{ ...source, hash: siblingId, trackers: [{ url: `https://announce.hawke.uno/${qbPasskey}/announce` }] },
					source,
					{ ...source, hash: 'd'.repeat(40), progress: 0.9 },
				])
			}
			expect(url.origin).toBe('https://blutopia.cc')
			expect(url.searchParams.get('name')).toBe('fixture feature 2027 1080p group')
			const duplicate = { ...trackerRelease(url.origin, sourceId), id: 43 }
			return Response.json({ data: [trackerRelease(url.origin), duplicate] })
		})
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', {
			...environment,
			QWB_BLUTOPIA_TOKEN: 'fixture-blutopia-token',
			QWB_HAWK_UNO_TOKEN: 'fixture-hawke-token',
		})

		const sources = await request<CrossSeedSourcesResponse>(service, '/media/cross-seed-sources')
		expect(sources.status).toBe(200)
		expect(sources.body.sources).toMatchObject([
			{ hash: sourceId, relatedHashes: [siblingId], name: resultName, trackerHosts: ['announce.aither.cc', 'announce.hawke.uno'] },
		])
		expect(sources.serialized).not.toContain(qbPasskey)
		const search = await request<TrackerSearchResponse>(service, '/media/tracker-search', 'POST', {
			target: { kind: 'cross-seed', hash: siblingId },
		})
		expect(search.status).toBe(200)
		expect(search.body.trackers).toEqual(['Blutopia'])
		expect(search.body.releases).toMatchObject([
			{ tracker: 'Blutopia', detailsUrl: 'https://blutopia.cc/torrents/42', sizeDifference: 0 },
		])
		expect(search.serialized).not.toContain(rssToken)
		expect(search.serialized).not.toContain('downloadUrl')
		expect(fetch.mock.calls.map(([url]) => new URL(url).hostname)).toEqual([qbUrl.hostname, qbUrl.hostname, 'blutopia.cc'])
		const excluded = await request<TrackerSearchResponse>(service, '/media/tracker-search', 'POST', {
			target: { kind: 'cross-seed', hash: siblingId },
			trackers: ['Aither', 'Hawke Uno'],
		})
		expect(excluded).toMatchObject({ status: 200, body: { trackers: ['Blutopia'], releases: [], more: [] } })
		expect(fetch.mock.calls.filter(([url]) => new URL(url).hostname === 'blutopia.cc')).toHaveLength(1)
	})

	it('downloads a matched series pack, season or episode stopped and keeps preview and cross-seed search working', async () => {
		const showFolder = 'Fixture.Series.2024.1080p'
		const alternateFolder = 'Fixture Series (2024)'
		const seasonId = 'c'.repeat(40)
		const seriesId = 'd'.repeat(40)
		const seasonName = 'Fixture.Series.S01.1080p-GROUP'
		const seriesName = 'Fixture.Series.S01-S02.1080p-GROUP'
		const unlinkedSeasonName = 'Fixture.Series.S01.Unrated.Hybrid.1080p.x264-Chotab'
		const name = 'Fixture.Series.S01E02.1080p-GROUP'
		const sourceName = 'Fixture.Series.S01E01.1080p-GROUP'
		const sourceFile = `${sourceName}.mkv`
		const showSavePath = `/remote/series/${showFolder}`
		const sourceSavePath = `${showSavePath}/Season 1`
		const episodeFile = `${name}.mkv`
		const episodeMembers = [`${name}/${episodeFile}`]
		const seasonMembers = [`${seasonName}/${sourceFile}`, `${seasonName}/${episodeFile}`]
		const seriesMembers = [`${seriesName}/Season 1/${sourceFile}`, `${seriesName}/Season 2/Fixture.Series.S02E01.mkv`]
		const seasonTorrent = 'd4:infod4:name6:seasonee'
		const seriesTorrent = 'd4:infod4:name6:seriesee'
		const torrents = [
			{ hash: torrentId, name, files: episodeMembers, bytes: fixtureTorrent },
			{ hash: seasonId, name: seasonName, files: seasonMembers, bytes: seasonTorrent },
			{ hash: seriesId, name: seriesName, files: seriesMembers, bytes: seriesTorrent },
		]
		const localSeason = join(scratch, 'tvshows', showFolder, 'Season 1')
		const alternate = join(scratch, 'tvshows', alternateFolder)
		const contents = 'local fixture'
		await Promise.all([mkdir(localSeason, { recursive: true }), mkdir(alternate)])
		await Promise.all([
			writeFile(join(localSeason, sourceFile), contents),
			writeFile(join(alternate, 'Fixture.Series.S01E03.mkv'), 'alternate folder fixture'),
		])
		const source = {
			hash: sourceId,
			name: sourceName,
			progress: 1,
			size: contents.length,
			has_metadata: true,
			save_path: sourceSavePath,
			download_path: '',
			content_path: `${sourceSavePath}/${sourceFile}`,
			root_path: '',
			tracker: `https://announce.aither.cc/${qbPasskey}/announce`,
			files: [{ index: 0, name: sourceFile, size: contents.length, progress: 1, priority: 1 }],
		}
		function seasonPackResponse(url: URL, attributes: Record<string, unknown>) {
			expect(url.searchParams.get('seasonNumber')).toBe('1')
			expect(url.searchParams.has('name')).toBe(false)
			const season = { ...attributes, season_number: 1 }
			const linked = {
				id: 43,
				attributes: {
					...season,
					name: seasonName,
					info_hash: seasonId,
					download_link: `${url.origin}/torrents/download/43.${rssToken}`,
				},
			}
			const unlinked = {
				id: 118988,
				attributes: {
					...season,
					name: unlinkedSeasonName,
					tvdb_id: null,
					info_hash: 'e'.repeat(40),
					times_completed: 5,
				},
			}
			return Response.json({ data: url.hostname === 'blutopia.cc' ? [linked, unlinked] : [linked] })
		}
		function seriesPackResponse(url: URL, attributes: Record<string, unknown>) {
			expect(url.searchParams.has('episodeNumber')).toBe(false)
			expect(url.searchParams.has('name')).toBe(false)
			return Response.json({
				data: [
					{
						id: 44,
						attributes: {
							...attributes,
							name: seriesName,
							info_hash: seriesId,
							download_link: `${url.origin}/torrents/download/44.${rssToken}`,
						},
					},
					{ id: 42, attributes: { ...attributes, name: 'Fixture.Series.S01.Complete.1080p' } },
					{ id: 42, attributes: { ...attributes, name } },
				],
			})
		}
		function trackerDiscoveryResponse(url: URL, attributes: Record<string, unknown>) {
			expect(url.searchParams.get('tvdbId')).toBe('51')
			expect(url.searchParams.has('tmdbId')).toBe(false)
			return Response.json({ data: [{ id: 42, attributes: { ...attributes, name: seriesName } }] })
		}
		function episodeResponse(url: URL, attributes: Record<string, unknown>) {
			const crossSeed = url.searchParams.has('name')
			expect(Object.fromEntries(url.searchParams)).toMatchObject({
				seasonNumber: '1',
				episodeNumber: crossSeed ? '1' : '2',
			})
			if (crossSeed) {
				expect(url.origin).toBe('https://blutopia.cc')
				expect(url.searchParams.get('name')).toBe('fixture series 1080p')
			}
			return Response.json({ data: [{ id: 42, attributes: { ...attributes, name: crossSeed ? sourceName : name } }] })
		}
		function trackerResponse(url: URL) {
			const result = trackerRelease(url.origin)
			const categoryId = url.hostname === 'aither.cc' ? 2 : 8
			const attributes = { ...result.attributes, tmdb_id: 40008, tvdb_id: 51, category: 'TV Show', category_id: categoryId }
			if (url.searchParams.get('perPage') === '100') {
				return trackerDiscoveryResponse(url, attributes)
			}
			expect(url.searchParams.get('tmdbId')).toBe('40008')
			expect(url.searchParams.has('tvdbId')).toBe(false)
			expect(url.searchParams.getAll('categories[]')).toEqual([String(categoryId)])
			switch (true) {
				case !url.searchParams.has('seasonNumber'):
					return seriesPackResponse(url, attributes)
				case !url.searchParams.has('episodeNumber'):
					return seasonPackResponse(url, attributes)
				default:
					return episodeResponse(url, attributes)
			}
		}
		const installed = new Set<string>()
		const locationSet = new Set<string>()
		const observedBeforeLocation = new Set<string>()
		const observedAfterLocation = new Set<string>()
		let seasonState = 'checkingResumeData'
		let failFullInventory = false
		function addedTorrent(hash: string) {
			const torrent = torrents.find((entry) => entry.hash === hash)
			if (!torrent) {
				throw new Error('Expected an installed fixture torrent')
			}
			const { name: root, files } = torrent
			const seen = locationSet.has(hash) ? observedAfterLocation : observedBeforeLocation
			seen.add(hash)
			return {
				hash,
				name: root,
				save_path: showSavePath,
				download_path: '',
				content_path: `${showSavePath}/${hash === torrentId ? files[0] : root}`,
				root_path: `${showSavePath}/${root}`,
				state: hash === seasonId ? seasonState : 'stoppedDL',
				auto_tmm: false,
				files: files.map((name, index) => ({ index, name, size: 12_345, priority: 1, progress: 0 })),
			}
		}
		function torrentInfo(hash: string | null) {
			if (hash) {
				return Response.json(hash === sourceId ? [source] : installed.has(hash) ? [addedTorrent(hash)] : [])
			}
			return failFullInventory ? new Response(null, { status: 503 }) : Response.json([source, ...[...installed].map(addedTorrent)])
		}
		async function parseTorrent(init: RequestInit | undefined) {
			const { bytes } = await torrentUpload(init)
			const torrent = torrents.find((entry) => entry.bytes === bytes)
			if (!torrent) {
				throw new Error('Expected to parse an unchanged fixture torrent')
			}
			return Response.json([{ hash: torrent.hash, info: { files: torrent.files.map((path) => ({ path })) } }])
		}
		async function addTorrent(init: RequestInit | undefined) {
			const { fields, bytes } = await torrentUpload(init)
			expect(fields).toEqual({ ...stoppedWithLocation, savepath: showSavePath })
			const torrent = torrents.find((entry) => entry.bytes === bytes)
			if (!torrent) {
				throw new Error('Expected to add an unchanged fixture torrent')
			}
			const { hash } = torrent
			expect(installed.has(hash)).toBe(false)
			installed.add(hash)
			return Response.json({ success_count: 1, added_torrent_ids: [hash] })
		}
		function setTorrentLocation(init: RequestInit | undefined) {
			const { hashes, location } = locationRequest(init)
			const hash = String(hashes)
			expect(torrents.map(({ hash }) => hash)).toContain(hash)
			expect(location).toBe(showSavePath)
			expect(installed.has(hash)).toBe(true)
			expect(observedBeforeLocation.has(hash)).toBe(true)
			if (hash === seasonId) {
				expect(seasonState).toBe('stoppedDL')
			}
			locationSet.add(hash)
			return new Response('')
		}
		const fetch = fixtureFetch((url, init) => {
			switch (url.pathname) {
				case '/qb/api/v2/app/preferences':
					return Response.json({ save_path: defaultSavePath, temp_path_enabled: false })
				case '/qb/api/v2/torrents/parseMetadata':
					return parseTorrent(init)
				case '/qb/api/v2/torrents/info':
					return torrentInfo(url.searchParams.get('hashes'))
				case '/qb/api/v2/torrents/files': {
					expect(url.searchParams.get('hash')).toBe(sourceId)
					return Response.json(source.files)
				}
				case '/qb/api/v2/torrents/add':
					return addTorrent(init)
				case '/qb/api/v2/torrents/setLocation':
					return setTorrentLocation(init)
				case '/qb/api/v2/torrents/trackers':
					return Response.json([{ url: source.tracker }])
				case `/torrents/download/42.${rssToken}`:
					return new Response(fixtureTorrent)
				case `/torrents/download/43.${rssToken}`:
					return new Response(seasonTorrent)
				case `/torrents/download/44.${rssToken}`:
					return new Response(seriesTorrent)
				case '/api/torrents/filter': {
					if (url.searchParams.has('tvdbId') || url.searchParams.has('tmdbId')) {
						return trackerResponse(url)
					}
					expect(url.searchParams.has('seasonNumber')).toBe(false)
					expect(url.searchParams.has('episodeNumber')).toBe(false)
					expect(['fixture series', 'fixture series s01', 'fixture series s01e02']).toContain(url.searchParams.get('name'))
					return Response.json({ data: [] })
				}
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-session-fixture' } })
				case '/v4/search':
					return Response.json({ data: [{ tvdb_id: '51', name: 'Fixture Series', year: '2024' }] })
				case '/v4/series/51':
					return Response.json({ data: { id: 51, name: 'Fixture Series', year: '2024', originalLanguage: 'eng' } })
				case '/v4/series/51/episodes/official':
					return Response.json({
						data: {
							episodes: [
								{ id: 501, seasonNumber: 1, number: 1, name: 'First Episode' },
								{ id: 502, seasonNumber: 1, number: 2, name: 'Second Episode' },
								{ id: 503, seasonNumber: 2, number: 1, absoluteNumber: 3, name: 'Season Two Premiere' },
								{ id: 504, seasonNumber: 3, number: 1, name: 'Announced Season', aired: '2099-01-01' },
								{ id: 505, seasonNumber: 0, number: 1, name: 'Special' },
							],
						},
						links: { next: null, total_items: 5 },
					})
				default:
					throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
			}
		})
		const fixture = createLibraryService(qbUrl, 'fixture-qb-api-token', {
			...environment,
			QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH: '/remote/series',
			TVDB_API_KEY: 'tvdb-api-fixture',
			QWB_BLUTOPIA_TOKEN: 'fixture-blutopia-token',
		})
		service = fixture
		fixture.start()
		await request(fixture, '/scans', 'POST')
		const titles = () => request<MediaTitlesResponse>(fixture, '/media/titles?kind=show')
		await expect.poll(async () => (await titles()).body.titles[0]?.matchStatus).toBe('matched')
		const { key: showKey, observedFolders } = (await titles()).body.titles[0]
		expect(observedFolders).toEqual([alternateFolder, showFolder])
		const trackerLinks = await request(fixture, `/media/titles/${showKey}/tracker-links`)
		expect(trackerLinks).toMatchObject({
			status: 200,
			body: [
				{ tracker: 'Aither', tmdbId: 40008, categoryId: 2, url: 'https://aither.cc/torrents/similar/2.40008' },
				{ tracker: 'Blutopia', tmdbId: 40008, categoryId: 8, url: 'https://blutopia.cc/torrents/similar/8.40008' },
			],
		})
		expect(trackerLinks.serialized).not.toContain(rssToken)
		const preferred = await request(fixture, `/media/titles/${showKey}/preferred-folder`, 'PUT', { folder: showFolder })
		expect(preferred.status).toBe(200)
		const searchSeries = (showKey: string) =>
			request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', {
				target: { kind: 'show', showKey },
				trackers: ['Aither'],
			})
		expect((await searchSeries('../tvshows')).status).toBe(400)
		expect((await searchSeries('unknown_show')).status).toBe(404)
		const showResult = await searchSeries(showKey)
		expect(showResult).toMatchObject({
			status: 200,
			body: { targetLabel: 'Fixture Series (all seasons)', errors: [], releases: [{ tracker: 'Aither', name: seriesName }] },
		})
		const seriesSelection = { resultId: showResult.body.releases[0].id }
		expect((await request(fixture, '/media/add-previews', 'POST', seriesSelection)).status).toBe(409)
		const searchSeason = (season: number) =>
			request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target: { kind: 'season', showKey, season } })
		expect((await searchSeason(-1)).status).toBe(400)
		expect((await searchSeason(4)).status).toBe(404)
		const seasonResult = await searchSeason(1)
		expect(seasonResult.status).toBe(200)
		expect(seasonResult.body).toMatchObject({
			targetLabel: 'Fixture Series S01',
			trackers: ['Aither', 'Blutopia'],
			errors: [],
			releases: [
				{ tracker: 'Aither', name: seasonName },
				{ tracker: 'Blutopia', name: seasonName },
				{ tracker: 'Blutopia', name: unlinkedSeasonName },
			],
		})
		expect((await request(fixture, '/media/add-previews', 'POST', { resultId: seasonResult.body.releases[0].id })).status).toBe(409)
		const seasonSelection = { resultId: seasonResult.body.releases[0].id }
		const pending = await request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', seasonSelection)
		expect(pending).toMatchObject({
			status: 200,
			body: { status: 'pending', id: expect.any(String), hash: seasonId },
		})
		expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))).toBe(false)
		seasonState = 'stoppedDL'
		const seasonAdd = await request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', seasonSelection)
		expect(seasonAdd).toMatchObject({
			status: 200,
			body: { status: 'added', id: pending.body.id, hash: seasonId, savePath: showSavePath },
		})
		expect(observedAfterLocation.has(seasonId)).toBe(true)
		expect(await request(fixture, '/media/adds', 'POST', seasonSelection)).toEqual(seasonAdd)
		const seasonJob = await request<TorrentAddJob>(fixture, `/media/add-jobs/${seasonAdd.body.id}`)
		expect(seasonJob).toMatchObject({ status: 200, body: { kind: 'media', state: 'added', hash: seasonId, savePath: showSavePath } })
		const seriesAdd = await request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', seriesSelection)
		expect(seriesAdd).toMatchObject({ status: 200, body: { status: 'added', hash: seriesId, savePath: showSavePath } })
		expect(observedAfterLocation.has(seriesId)).toBe(true)
		const searchEpisode = () =>
			request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', {
				target: { kind: 'episode', showKey, episodeId: 502 },
			})
		const search = await searchEpisode()
		expect(search.status).toBe(200)
		expect(search.body.targetLabel).toBe('Fixture Series S01E02')
		expect(search.body.errors).toEqual([])
		failFullInventory = true
		const preview = await request<TorrentAddPreview>(fixture, '/media/add-previews', 'POST', { resultId: search.body.releases[0].id })
		expect(preview.status).toBe(200)
		expect(preview.body).toMatchObject({ savePath: showSavePath, paths: [`${showSavePath}/${episodeFile}`] })
		expect(installed.has(torrentId)).toBe(false)
		failFullInventory = false

		const occupiedFile = join(scratch, 'tvshows', showFolder, episodeFile)
		await writeFile(occupiedFile, 'existing file')
		const blocked = await request<{ error: string }>(fixture, '/media/adds', 'POST', { previewId: preview.body.id })
		expect(blocked.status).toBe(409)
		expect(blocked.body.error).toContain('already exists')
		expect(installed.has(torrentId)).toBe(false)
		await rm(occupiedFile)

		const direct = await searchEpisode()
		expect(direct.status).toBe(200)
		const selection = { resultId: direct.body.releases[0].id }
		const [added, repeated] = await Promise.all([
			request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', selection),
			request<TorrentAddOutcome>(fixture, '/media/adds', 'POST', selection),
		])
		expect(added.status).toBe(200)
		expect(added.body).toMatchObject({ status: 'added', id: expect.any(String), hash: torrentId, savePath: showSavePath })
		expect(observedAfterLocation.has(torrentId)).toBe(true)
		expect(added.body.message).toContain('stopped')
		expect(repeated).toEqual(added)
		expect(await request(fixture, '/media/adds', 'POST', selection)).toEqual(added)
		const job = await request<TorrentAddJob>(fixture, `/media/add-jobs/${added.body.id}`)
		expect(job.status).toBe(200)
		expect(job.body).toMatchObject({ state: 'added', kind: 'media', hash: torrentId, savePath: showSavePath, actions: [] })
		const uploads = fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/add'))
		expect(uploads).toHaveLength(3)
		expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))).toHaveLength(3)
		expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/torrents/start'))).toBe(false)

		const crossSeed = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', {
			target: { kind: 'cross-seed', hash: sourceId },
			query: 'Fixture Series 1080p',
		})
		expect(crossSeed.status).toBe(200)
		expect(crossSeed.body.releases).toMatchObject([{ tracker: 'Blutopia', name: sourceName }])
		const directCrossSeed = await request(fixture, '/media/adds', 'POST', { resultId: crossSeed.body.releases[0].id })
		expect(directCrossSeed.status).toBe(409)
	})

	it.each([
		{
			state: 'leaves a mismatched release stopped',
			reportedPath: '/remote/unexpected',
			initialState: 'stoppedDL',
			outcome: 'stopped',
		},
		{
			state: 'waits for qBittorrent to finish checking resume data',
			reportedPath: '/remote/movies',
			initialState: 'checkingResumeData',
			outcome: 'pending',
		},
	])('$state after adding a watchlist release', async ({ reportedPath, initialState, outcome }) => {
		let installed = false
		let torrentState = initialState
		const savePath = '/remote/movies'
		const members = [originalMember, `${resultName}/Extras/Notes.nfo`]
		const files = members.map((name) => ({ name }))
		function qbittorrentResponse(url: URL, init?: RequestInit) {
			expect(url.hostname).toBe(qbUrl.hostname)
			const body = init?.body
			switch (url.pathname) {
				case '/qb/api/v2/torrents/parseMetadata': {
					expect(body).toBeInstanceOf(FormData)
					return Response.json([{ hash: torrentId, info: { name: torrentMovieName, files: members.map((path) => ({ path })) } }])
				}
				case '/qb/api/v2/torrents/info': {
					const hash = url.searchParams.get('hashes')
					expect(hash).toBe(torrentId)
					return Response.json(
						installed
							? [
									{
										hash: torrentId,
										save_path: reportedPath,
										state: torrentState,
										auto_tmm: false,
										download_path: '',
										files,
									},
								]
							: []
					)
				}
				case '/qb/api/v2/torrents/add': {
					expect(installed).toBe(false)
					expect(Object.fromEntries((body as FormData).entries())).toMatchObject({
						savepath: savePath,
						stopped: 'true',
						autoTMM: 'false',
						useDownloadPath: 'false',
						contentLayout: 'Original',
					})
					installed = true
					return Response.json({ success_count: 1, added_torrent_ids: [torrentId] })
				}
				case '/qb/api/v2/torrents/setLocation': {
					expect(installed).toBe(true)
					expect(torrentState).toBe('stoppedDL')
					expect(locationRequest(init)).toEqual({ hashes: torrentId, location: savePath })
					return new Response('')
				}
				default:
					throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
			}
		}
		const fetch = fixtureFetch((url, init) => {
			if (url.hostname === 'api.themoviedb.org') {
				return Response.json(movie)
			}
			if (url.hostname !== 'aither.cc') {
				return qbittorrentResponse(url, init)
			}
			if (url.pathname.endsWith(rssToken)) {
				return new Response('d4:infodee')
			}
			expect(url.searchParams.get('tmdbId')).toBe('77')
			return Response.json({ data: [trackerRelease(url.origin)] })
		})
		service = createLibraryService(qbUrl, 'fixture-qb-api-token', environment)

		expect((await request(service, '/media/watchlist/77', 'PUT')).status).toBe(200)
		const search = await request<TrackerSearchResponse>(service, '/media/tracker-search', 'POST', {
			target: { kind: 'movie', tmdbId: 77 },
		})
		expect(search.status).toBe(200)
		expect(search.body.releases).toHaveLength(1)
		const selection = { resultId: search.body.releases[0].id }
		const added = await request<TorrentAddOutcome>(service, '/media/adds', 'POST', selection)
		expect(added.status).toBe(200)
		expect(added.body).toMatchObject({ id: expect.any(String), status: outcome, hash: torrentId, savePath: reportedPath })
		expect(added.serialized).not.toContain(rssToken)
		expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))).toBe(false)
		const retried = await request<TorrentAddOutcome>(service, '/media/adds', 'POST', selection)
		expect(retried.body).toEqual(added.body)
		if (outcome === 'pending') {
			torrentState = 'stoppedDL'
			const resumed = await request<TorrentAddJob>(service, `/media/add-jobs/${added.body.id}/check`, 'POST')
			expect(resumed).toMatchObject({
				status: 200,
				body: { id: added.body.id, state: 'added', hash: torrentId, savePath, message: expect.stringContaining('left stopped') },
			})
		}
		expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/add'))).toHaveLength(1)
		expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/torrents/setLocation'))).toHaveLength(
			outcome === 'pending' ? 1 : 0
		)
		expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/torrents/start'))).toBe(false)
	})

	it('searches and pages only selected trackers while listing the available choices', async () => {
		const secondHash = 'd'.repeat(40)
		const fetch = fixtureFetch((url) => {
			if (url.hostname === 'api.themoviedb.org') {
				return Response.json(movie)
			}
			expect(url.hostname).toBe('aither.cc')
			expect(url.searchParams.get('tmdbId')).toBe('77')
			expect(url.searchParams.get('name')).toBe('fixture release')
			const first = trackerRelease(url.origin)
			if (!url.searchParams.has('page')) {
				return Response.json({ data: [first], links: { next: `${url.origin}${url.pathname}?page=2&api_token=${rssToken}` } })
			}
			expect(url.searchParams.get('page')).toBe('2')
			expect(url.searchParams.has('api_token')).toBe(false)
			const second = trackerRelease(url.origin, secondHash)
			return Response.json({
				data: [first, { ...second, id: 44, attributes: { ...second.attributes, name: 'Another release' } }],
				links: { next: null },
			})
		})
		const fixture = createLibraryService(qbUrl, 'fixture-qb-api-token', {
			...environment,
			QWB_BLUTOPIA_TOKEN: 'fixture-blutopia-token',
		})
		service = fixture
		expect((await request(fixture, '/media/watchlist/77', 'PUT')).status).toBe(200)
		const target = { kind: 'movie', tmdbId: 77 }
		const first = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', {
			target,
			query: 'Fixture Release',
			trackers: ['Aither'],
		})
		expect(first.status).toBe(200)
		expect(first.body.trackers).toEqual(['Aither', 'Blutopia'])
		expect(first.body.more).toEqual([{ tracker: 'Aither', id: expect.any(String) }])
		expect(first.serialized).not.toContain(rssToken)
		const body = { continuationId: first.body.more?.[0].id }
		const [next, repeated] = await Promise.all([
			request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', body),
			request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', body),
		])
		expect(next.status).toBe(200)
		expect(next.body).toEqual(repeated.body)
		expect(next.body.traceId).toBe(first.body.traceId)
		expect(next.body.releases.map(({ name }) => name)).toEqual(['Another release'])
		expect(next.body.more).toEqual([])
		expect(next.body.trackers).toBeUndefined()
		const stale = await request<TrackerSearchResponse>(fixture, '/media/tracker-search', 'POST', { target, trackers: ['Retired'] })
		expect(stale).toMatchObject({ status: 200, body: { trackers: ['Aither', 'Blutopia'], releases: [], more: [] } })
		for (const trackers of [[], [5], [' '], null, 'Aither']) {
			expect((await request(fixture, '/media/tracker-search', 'POST', { target, trackers })).status).toBe(400)
		}
		expect(fetch.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(['api.themoviedb.org', 'aither.cc', 'aither.cc'])
	})
})
