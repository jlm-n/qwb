// @vitest-environment node

import { EventEmitter } from 'node:events'
import { link, lstat, mkdir, mkdtemp, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { LibraryFilePage, LibraryRefreshSource, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaTitlesResponse } from '../src/types/library-media.ts'
import { searchInventoryPattern } from './library-file-search.ts'
import { createLibraryService } from './library-service.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
	const filesystem = await importOriginal<typeof import('node:fs/promises')>()
	return { ...filesystem, opendir: vi.fn(filesystem.opendir) }
})

function query<Result>(service: ReturnType<typeof createLibraryService>, url: string, method = 'GET'): Result {
	let body = ''
	const response = {
		writeHead: vi.fn(),
		end: (json: string) => {
			body = json
		},
	}
	service.handle({ method, url } as IncomingMessage, response as unknown as ServerResponse)
	return JSON.parse(body) as Result
}

it('publishes readable files, retains unreadable paths as stale, and recovers after access returns', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-library-service-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const denied = join(tv, 'Blocked')
	const databasePath = join(scratch, 'inventory.sqlite')
	await mkdir(denied, { recursive: true })
	await mkdir(movies)
	await writeFile(join(tv, 'Readable.mkv'), 'movie')
	await writeFile(join(denied, 'Series.S01E01.mkv'), 'episode')

	// Start from the schema used before stale individual rows were supported.
	const previousDatabase = new DatabaseSync(databasePath)
	previousDatabase.exec(`
		CREATE TABLE roots (
			id TEXT PRIMARY KEY,
			configuration TEXT NOT NULL,
			identity TEXT NOT NULL,
			last_scan_at TEXT NOT NULL
		);
		CREATE TABLE files (
			root TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
			path TEXT NOT NULL,
			size INTEGER NOT NULL,
			modified_at TEXT NOT NULL,
			identity TEXT NOT NULL,
			association TEXT NOT NULL,
			torrents TEXT NOT NULL,
			PRIMARY KEY (root, path)
		);
	`)
	const { dev, ino } = await lstat(tv, { bigint: true })
	const oldTimestamp = '2026-01-01T00:00:00.000Z'
	previousDatabase
		.prepare('INSERT INTO roots VALUES (?, ?, ?, ?)')
		.run('tvshows', JSON.stringify([tv, '/tvshows', null]), `${dev}:${ino}`, oldTimestamp)
	previousDatabase
		.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run('tvshows', 'Cached subtitle.srt', 10, oldTimestamp, '', 'unassociated', '[]')
	previousDatabase.close()

	const deniedPath = await realpath(denied)
	const filesystem = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
	let blocked = true
	vi.mocked(opendir).mockImplementation((path, options) => {
		if (blocked && path === deniedPath) {
			return Promise.reject(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
		}
		return filesystem.opendir(path, options)
	})
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json([]))
	)
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
	})

	function request<Result>(url: string, method = 'GET'): Result {
		return query<Result>(service, url, method)
	}

	function waitForScan() {
		return vi.waitFor(() => expect(request<LibraryStatus>('/status').scanning).toBe(false))
	}

	try {
		service.start()
		expect(request<LibraryStatus>('/status')).toMatchObject({ scanning: false, lastScanAt: oldTimestamp })
		expect(request<LibraryStatus>('/status').refreshes?.filesystem).toMatchObject({ lastRefreshedAt: oldTimestamp, stale: true })
		expect(service.unassociatedTotals()).toBeNull()
		expect(fetch).not.toHaveBeenCalled()
		expect(request<LibraryFilePage>('/files?type=subtitle&q=CACHED').files).toMatchObject([
			{ path: 'Cached subtitle.srt', association: 'unassociated', stale: false },
		])
		const cached = await queryMedia<LibraryFilePage>(service, filePatternUrl('/^CACHED SUBTITLE\\.srt$/i', { type: 'subtitle' }))
		expect(cached.files).toMatchObject([{ path: 'Cached subtitle.srt', association: 'unassociated', stale: false }])
		expect(fetch).not.toHaveBeenCalled()
		expect(opendir).not.toHaveBeenCalled()
		request('/scans', 'POST')
		await waitForScan()
		expect(request<LibraryStatus>('/status').roots[0]).toMatchObject({ stale: false, unreadablePaths: ['Blocked'] })
		expect(request<LibraryFilePage>('/files?association=unassociated').files.map((file) => file.path)).toEqual(['Readable.mkv'])
		expect(service.unassociatedTotals()).toMatchObject({ bytes: 5, fileCount: 1, stale: true })
		expect(request<LibraryFilePage>('/files?root=tvshows&type=video&q=READABLE&sort=size&direction=desc').total).toBe(1)
		expect(request<LibraryFilePage>('/files?root=movies&sort=modified&direction=asc').total).toBe(0)
		expect(request<LibraryFilePage>('/files?type=subtitle').total).toBe(0)

		blocked = false
		request('/scans', 'POST')
		await waitForScan()
		expect(request<LibraryFilePage>('/files?association=unassociated').total).toBe(2)

		blocked = true
		await rm(join(tv, 'Readable.mkv'))
		await writeFile(join(tv, 'New.mkv'), 'new')
		request('/scans', 'POST')
		await waitForScan()
		expect(request<LibraryFilePage>('/files?association=unassociated').files).toMatchObject([
			{ path: 'Blocked/Series.S01E01.mkv', stale: true, association: 'unassociated', torrents: [] },
			{ path: 'New.mkv', stale: false, association: 'unassociated' },
		])
		expect(request<LibraryStatus>('/status').torrentInventory).toBe('ready')
		expect(service.unassociatedTotals()).toMatchObject({ bytes: 3, fileCount: 1, stale: true })

		blocked = false
		request('/scans', 'POST')
		await waitForScan()
		expect(request<LibraryStatus>('/status').roots[0].unreadablePaths).toBeUndefined()
		expect(request<LibraryFilePage>('/files?association=unknown').total).toBe(0)
		expect(request<LibraryFilePage>('/files?association=unassociated').total).toBe(2)
		expect(service.unassociatedTotals()).toMatchObject({ bytes: 10, fileCount: 2, stale: false })
	} finally {
		await service.close()
		vi.unstubAllGlobals()
		vi.mocked(opendir).mockReset()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('serves the previous generation during staging and retains incomplete torrent progress across an outage', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-inventory-generation-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	await Promise.all([mkdir(tv), mkdir(movies)])
	const episode = 'Fixture.S01E02.mkv'
	const hash = 'a'.repeat(40)
	await writeFile(join(tv, episode), 'abc')
	let progress = 0.3
	let offline = false
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				offline
					? new Response(null, { status: 503 })
					: Response.json([
							{
								hash,
								name: 'Fixture release',
								save_path: '/tvshows',
								content_path: `/tvshows/${episode}`,
								root_path: '',
								files: [{ name: episode, index: 0, size: 3, priority: 1, progress }],
							},
						])
			)
		)
	)
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
	})
	const status = () => query<LibraryStatus>(service, '/status')
	const scan = () => query(service, '/scans', 'POST')
	const waitForScan = () => vi.waitFor(() => expect(status().scanning).toBe(false))
	try {
		scan()
		await waitForScan()
		expect(query<LibraryFilePage>(service, '/files?q=fixture%20release').files).toMatchObject([
			{ path: episode, association: 'linked' },
		])

		await Promise.all(Array.from({ length: 270 }, (_, number) => writeFile(join(movies, `Subtitle ${number}.srt`), 'fixture')))
		offline = true
		scan()
		await vi.waitFor(
			() => {
				expect(status().progress).toMatchObject({ phase: 'saving', filesToSave: 271 })
				expect(query<LibraryFilePage>(service, '/files').total).toBe(1)
			},
			{ interval: 2 }
		)
		await waitForScan()
		const subtitles = query<LibraryFilePage>(service, '/files?root=movies&type=subtitle&sort=path&direction=desc&limit=2&offset=1')
		expect(subtitles.total).toBe(270)
		expect(subtitles.files.map(({ path }) => path)).toEqual(['Subtitle 98.srt', 'Subtitle 97.srt'])
		const filteredSubtitles = await queryMedia<LibraryFilePage>(
			service,
			filePatternUrl('/^subtitle 2[0-9]\\.srt$', { root: 'movies', type: 'subtitle', direction: 'desc', limit: '2', offset: '1' })
		)
		expect(filteredSubtitles.total).toBe(10)
		expect(filteredSubtitles.files.map(({ path }) => path)).toEqual(['Subtitle 28.srt', 'Subtitle 27.srt'])
		const regexRelease = await queryMedia<LibraryFilePage>(service, filePatternUrl('/^Fixture release$/u', { association: 'linked' }))
		expect(regexRelease.files).toMatchObject([{ path: episode, association: 'linked' }])
		expect(await queryMedia<LibraryFilePage>(service, filePatternUrl('/^fixture release$/u'))).toMatchObject({ total: 0 })
		expect(await queryMedia<LibraryFilePage>(service, filePatternUrl('/^Fixture release '))).toMatchObject({ total: 0 })
		expect(await queryMedia<LibraryFilePage>(service, filePatternUrl(' /Fixture.*'))).toMatchObject({ total: 0 })
		expect(await queryResponse<{ error: string }>(service, filePatternUrl('/['))).toEqual({
			code: 400,
			data: { error: 'Enter a valid regular expression.' },
		})
		await expect(
			searchInventoryPattern(
				join(scratch, 'inventory.sqlite'),
				{ q: '/subtitle', association: 'all', root: 'all', type: 'all', sort: 'path', offset: 0, limit: 1 },
				true,
				AbortSignal.timeout(0)
			)
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(status().scanning).toBe(false)
		expect(query<LibraryFilePage>(service, '/files?root=tvshows&association=linked').files).toMatchObject([
			{ path: episode, torrents: [{ hash, progress: 0.3 }], stale: false },
		])
		expect(status().refreshes?.torrents).toMatchObject({ stale: true, error: 'Could not refresh the qBittorrent inventory.' })

		scan()
		await waitForScan()
		expect(query<LibraryFilePage>(service, '/files?root=tvshows').files[0].torrents[0].progress).toBe(0.3)
		offline = false
		progress = 1
		scan()
		await waitForScan()
		const restored = query<LibraryFilePage>(service, '/files?root=tvshows').files[0]
		expect(restored).toMatchObject({ association: 'linked', torrents: [{ hash, progress: 1 }] })
		expect(restored.incompleteEvidence).toBeUndefined()
	} finally {
		await service.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

function filePatternUrl(q: string, filters: Record<string, string> = {}) {
	return `/files?${new URLSearchParams({ q, ...filters })}`
}

async function queryResponse<Result>(service: ReturnType<typeof createLibraryService>, url: string, method = 'GET') {
	let body = ''
	const response = Object.assign(new EventEmitter(), {
		writeHead: vi.fn(),
		end: (json: string) => {
			body = json
		},
	})
	await service.handle({ method, url } as IncomingMessage, response as unknown as ServerResponse)
	return { code: response.writeHead.mock.calls[0]?.[0], data: JSON.parse(body) as Result }
}

async function queryMedia<Result>(service: ReturnType<typeof createLibraryService>, url: string): Promise<Result> {
	return (await queryResponse<Result>(service, url)).data
}

it('sorts the cached file inventory by association and link count before paging in text and regex searches', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-inventory-sort-'))
	const movies = join(scratch, 'movies')
	const databasePath = join(scratch, 'inventory.sqlite')
	const config = {
		QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tvshows'),
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
	}
	const target = new URL('http://127.0.0.1:8080')
	const openService = () => createLibraryService(target, 'fixture-credential', config)
	const initializer = openService()
	await initializer.close()
	const database = new DatabaseSync(databasePath)
	const timestamp = '2026-01-01T00:00:00.000Z'
	database
		.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
		.run('movies', JSON.stringify([movies, '/movies', null]), 'fixture', timestamp)
	const insert = database.prepare(
		'INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)'
	)
	for (const [path, association, linkCount] of [
		['A.srt', 'linked', 10],
		['B.srt', 'linked', 1],
		['C.srt', 'linked', 10],
		['D.srt', 'unassociated', 0],
		['E.srt', 'unknown', 0],
	] as const) {
		const links = Array.from({ length: linkCount }, (_, index) => ({
			hash: index.toString(16).padStart(40, '0'),
			name: 'Fixture release',
			index,
			progress: 1,
			priority: 1,
			evidence: 'path',
		}))
		insert.run('movies', path, 1, timestamp, 'fixture', association, JSON.stringify(links))
	}
	database.close()

	const service = openService()
	try {
		const ascending = query<LibraryFilePage>(service, '/files?q=.srt&sort=association&direction=asc')
		expect(ascending.files.map(({ path }) => path)).toEqual(['B.srt', 'A.srt', 'C.srt', 'D.srt', 'E.srt'])
		const filters = { root: 'movies', type: 'subtitle', sort: 'association', direction: 'desc', limit: '2', offset: '2' }
		const plain = query<LibraryFilePage>(service, filePatternUrl('.srt', filters))
		const regex = await queryMedia<LibraryFilePage>(service, filePatternUrl('/\\.srt$', filters))
		expect(plain.total).toBe(5)
		expect(plain.files.map(({ path }) => path)).toEqual(['A.srt', 'C.srt'])
		expect(regex).toEqual(plain)
		expect(query<LibraryStatus>(service, '/status').scanning).toBe(false)
	} finally {
		await service.close()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('refreshes each source independently and preserves known file and torrent state across failures and restarts', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-split-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const folder = 'Fixture Movie (2024)'
	const file = 'Fixture.Movie.2024.mkv'
	await Promise.all([mkdir(tv), mkdir(join(movies, folder), { recursive: true })])
	await writeFile(join(movies, folder, file), 'test')
	const movie = { id: 76, title: 'Fixture Movie', release_date: '2024-01-02', poster_path: '/fixture.jpg' }
	const hash = 'b'.repeat(40)
	const config = {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		TMDB_ACCESS_TOKEN: 'fixture-tmdb',
	}
	const torrent = {
		hash,
		name: 'Fixture release',
		save_path: `/movies/${folder}`,
		content_path: `/movies/${folder}/${file}`,
		root_path: '',
		files: [{ name: file, index: 0, size: 4, priority: 1, progress: 1 }],
	}
	let qbResponse: 'ready' | 'partial' | 'offline' = 'ready'
	const fetch = vi.fn((request: URL) => {
		if (request.pathname === '/api/v2/torrents/info') {
			if (qbResponse === 'offline') {
				return new Response(null, { status: 503 })
			}
			return Response.json(qbResponse === 'ready' ? [torrent] : [{ ...torrent, has_metadata: false }])
		}
		if (request.pathname === '/3/search/movie') {
			return Response.json({ results: [movie] })
		}
		if (request.pathname === '/3/movie/76') {
			return Response.json(movie)
		}
		throw new Error(`Unexpected request: ${request.pathname}`)
	})
	vi.stubGlobal('fetch', fetch)
	const filesystem = vi.mocked(opendir)
	filesystem.mockClear()
	const qbUrl = new URL('http://127.0.0.1:8080')
	let service = createLibraryService(qbUrl, 'fixture-credential', config)
	const status = () => query<LibraryStatus>(service, '/status')
	const sources = () => status().refreshes
	const files = () => query<LibraryFilePage>(service, '/files').files
	const titles = async () => (await queryMedia<MediaTitlesResponse>(service, '/media/titles?kind=movie')).titles
	async function refresh(source: LibraryRefreshSource) {
		query(service, `/refresh/${source}`, 'POST')
		await vi.waitFor(() => expect(sources()?.[source]?.running).toBe(false))
	}

	try {
		service.start()
		expect(fetch).not.toHaveBeenCalled()
		await refresh('filesystem')
		const lastFilesystem = sources()?.filesystem.lastRefreshedAt
		expect(lastFilesystem).toEqual(expect.any(String))
		expect(files()).toMatchObject([{ association: 'unknown', path: `${folder}/${file}` }])
		expect(fetch).not.toHaveBeenCalled()

		const opened = filesystem.mock.calls.length
		await refresh('torrents')
		const lastTorrent = sources()?.torrents.lastRefreshedAt
		expect(lastTorrent).toEqual(expect.any(String))
		expect(filesystem).toHaveBeenCalledTimes(opened)
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(sources()?.filesystem.lastRefreshedAt).toBe(lastFilesystem)
		expect(sources()?.metadata.lastRefreshedAt).toBeNull()
		expect(files()).toMatchObject([{ association: 'linked', torrents: [{ hash, progress: 1 }] }])

		await refresh('metadata')
		expect(sources()?.metadata.lastRefreshedAt).toEqual(expect.any(String))
		expect(sources()?.filesystem.lastRefreshedAt).toBe(lastFilesystem)
		expect(sources()?.torrents.lastRefreshedAt).toBe(lastTorrent)
		expect(filesystem).toHaveBeenCalledTimes(opened)
		expect(await titles()).toMatchObject([{ matchStatus: 'matched', localStatus: 'present', torrentStatus: 'complete' }])
		const future = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(lastTorrent ?? '') + 16 * 60 * 1000)
		try {
			expect(sources()?.torrents).toMatchObject({ stale: true, error: null })
			expect(files()).toMatchObject([{ association: 'linked' }])
		} finally {
			future.mockRestore()
		}

		qbResponse = 'partial'
		await refresh('torrents')
		expect(sources()?.torrents).toMatchObject({
			lastRefreshedAt: lastTorrent,
			stale: true,
			error: 'qBittorrent returned an incomplete inventory.',
		})
		expect(files()).toMatchObject([{ association: 'linked' }])

		await rm(join(movies, folder, file))
		await rm(movies, { recursive: true })
		qbResponse = 'offline'
		await refresh('torrents')
		expect(filesystem).toHaveBeenCalledTimes(opened)
		expect(sources()?.torrents).toMatchObject({
			lastRefreshedAt: lastTorrent,
			stale: true,
			error: 'Could not refresh the qBittorrent inventory.',
		})
		const requestsBeforeFilesystem = fetch.mock.calls.length
		await refresh('filesystem')
		expect(fetch).toHaveBeenCalledTimes(requestsBeforeFilesystem)
		expect(sources()?.filesystem.stale).toBe(true)
		expect(await titles()).toMatchObject([{ localStatus: 'present', torrentStatus: 'complete', torrentEvidenceStale: true }])
		expect(files()).toMatchObject([{ stale: true, association: 'linked', torrents: [{ hash, progress: 1 }] }])

		await service.close()
		service = createLibraryService(qbUrl, 'fixture-credential', config)
		service.start()
		expect(fetch).toHaveBeenCalledTimes(requestsBeforeFilesystem)
		expect(sources()?.filesystem.stale).toBe(true)
		expect(sources()?.torrents).toMatchObject({ lastRefreshedAt: lastTorrent, stale: true })
		expect(files()).toMatchObject([{ stale: true, association: 'linked', torrents: [{ hash, progress: 1 }] }])
		expect(await titles()).toMatchObject([{ localStatus: 'present', torrentStatus: 'complete' }])

		await service.close()
		service = createLibraryService(new URL('http://127.0.0.1:8081'), 'different-credential', config)
		expect(sources()?.torrents.lastRefreshedAt).toBeNull()
		expect(files()).toMatchObject([{ association: 'unknown', torrents: [] }])
		expect(query<LibraryFilePage>(service, '/files?q=fixture%20release').total).toBe(0)
		expect(await titles()).toMatchObject([{ localStatus: 'present', torrentStatus: 'unknown' }])
	} finally {
		await service.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('refreshes TVDB and TMDB independently and exposes provider-specific metadata status', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-metadata-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const movieFolder = join(movies, 'Fixture Movie (2024)')
	await Promise.all([mkdir(tv), mkdir(movieFolder, { recursive: true })])
	await Promise.all([
		writeFile(join(tv, 'Fixture.Show.S01E01.mkv'), 'series fixture'),
		writeFile(join(movieFolder, 'Fixture.Movie.2024.mkv'), 'movie fixture'),
	])
	let respondToTvdb!: (response: Response) => void
	const tvdbLogin = new Promise<Response>((resolve) => {
		respondToTvdb = resolve
	})
	const fetch = vi.fn((url: URL) => {
		if (url.pathname === '/v4/login') {
			return tvdbLogin
		}
		if (url.pathname === '/3/search/movie') {
			return Promise.resolve(Response.json({ results: [{ id: 76, title: 'Fixture Movie', release_date: '2024-01-02' }] }))
		}
		throw new Error(`Unexpected request: ${url.pathname}`)
	})
	vi.stubGlobal('fetch', fetch)
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		TMDB_ACCESS_TOKEN: 'fixture-tmdb',
		TVDB_API_KEY: 'fixture-tvdb',
	})
	const status = () => query<LibraryStatus>(service, '/status')
	const refresh = (provider: 'tmdb' | 'tvdb') => queryResponse<LibraryStatus>(service, `/refresh/metadata/${provider}`, 'POST')
	const calls = () => fetch.mock.calls.map(([url]) => url.pathname)
	try {
		query(service, '/refresh/filesystem', 'POST')
		await vi.waitFor(() => expect(status().scanning).toBe(false))
		expect(calls()).toEqual([])
		const scansBeforeMetadata = vi.mocked(opendir).mock.calls.length

		const tvdb = await refresh('tvdb')
		expect(tvdb.code).toBe(202)
		expect(tvdb.data.refreshes).toMatchObject({ tvdb: { running: true }, tmdb: { running: false, lastRefreshedAt: null } })
		await vi.waitFor(() => expect(calls()).toEqual(['/v4/login']))

		const tmdb = await refresh('tmdb')
		expect(tmdb.code).toBe(202)
		await vi.waitFor(() =>
			expect(status().refreshes).toMatchObject({
				tmdb: { running: false, lastRefreshedAt: expect.any(String), error: null },
				tvdb: { running: true, lastRefreshedAt: null },
			})
		)
		expect(calls()).toEqual(['/v4/login', '/3/search/movie'])
		const refreshedTmdb = status().refreshes?.tmdb
		respondToTvdb(new Response(null, { status: 503 }))
		await vi.waitFor(() =>
			expect(status().refreshes).toMatchObject({
				tmdb: refreshedTmdb,
				tvdb: { running: false, lastRefreshedAt: null, stale: true, error: 'TVDB returned HTTP 503.' },
			})
		)
		expect(vi.mocked(opendir).mock.calls).toHaveLength(scansBeforeMetadata)
	} finally {
		respondToTvdb(new Response(null, { status: 503 }))
		await service.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('queues a requested filesystem refresh behind a running torrent refresh and publishes both snapshots', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-refresh-queue-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	await Promise.all([mkdir(tv), mkdir(movies)])
	await writeFile(join(tv, 'Fixture.S01E01.mkv'), 'local fixture')
	let sendResponse!: (response: Response) => void
	const promise = new Promise<Response>((resolve) => {
		sendResponse = resolve
	})
	const fetch = vi.fn(() => promise)
	vi.stubGlobal('fetch', fetch)
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
	})
	try {
		query(service, '/refresh/torrents', 'POST')
		const queued = query<LibraryStatus>(service, '/refresh/filesystem', 'POST')
		expect(queued.refreshes).toMatchObject({ torrents: { running: true }, filesystem: { running: true, lastRefreshedAt: null } })
		expect(queued.refreshes?.torrents?.progress).toMatchObject({ phase: 'reading-torrents' })
		expect(queued.refreshes?.filesystem.progress).toBeUndefined()
		expect(query<LibraryFilePage>(service, '/files').total).toBe(0)
		sendResponse(Response.json([]))
		await vi.waitFor(() =>
			expect(query<LibraryStatus>(service, '/status').refreshes).toMatchObject({
				torrents: { running: false, lastRefreshedAt: expect.any(String) },
				filesystem: { running: false, lastRefreshedAt: expect.any(String) },
			})
		)
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(query<LibraryFilePage>(service, '/files').files).toMatchObject([{ association: 'unassociated' }])
	} finally {
		sendResponse(Response.json([]))
		await service.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('publishes the new root identity after verifying a device change against the saved inventory', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-remounted-root-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const databasePath = join(scratch, 'inventory.sqlite')
	await Promise.all([mkdir(tv), mkdir(movies)])
	await writeFile(join(movies, 'Existing.mkv'), 'existing media')
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
	})
	const db = new DatabaseSync(databasePath)
	const identity = db.prepare("SELECT identity FROM roots WHERE id = 'movies'")
	const waitForIdle = () => vi.waitFor(() => expect(query<LibraryStatus>(service, '/status').scanning).toBe(false))
	try {
		query(service, '/refresh/filesystem/movies', 'POST')
		await waitForIdle()
		const { dev, ino } = await lstat(movies, { bigint: true })
		expect(identity.get()).toMatchObject({ identity: `${dev}:${ino}` })
		db.prepare("UPDATE roots SET identity = ? WHERE id = 'movies'").run(`${dev + 1n}:${ino}`)
		await writeFile(join(movies, 'Added.mkv'), 'new media')

		vi.mocked(opendir).mockClear()
		query(service, '/refresh/filesystem/movies', 'POST')
		await waitForIdle()
		expect(vi.mocked(opendir).mock.calls.map(([path]) => path)).toEqual([await realpath(movies)])
		expect(identity.get()).toMatchObject({ identity: `${dev}:${ino}` })
		const { files } = query<LibraryFilePage>(service, '/files')
		expect(files.map(({ path }) => path).sort()).toEqual(['Added.mkv', 'Existing.mkv'])
		expect(query<LibraryStatus>(service, '/status').roots.find(({ id }) => id === 'movies')).toMatchObject({
			stale: false,
			error: null,
		})
	} finally {
		db.close()
		await service.close()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('refreshes only the requested media root and retains the other inventory and hardlink evidence', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-scoped-root-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const episode = 'Fixture.S01E01.mkv'
	const movie = 'Fixture.Movie.2025.mkv'
	const hash = 'b'.repeat(40)
	await Promise.all([mkdir(tv), mkdir(movies)])
	await writeFile(join(tv, episode), 'data')
	await link(join(tv, episode), join(movies, movie))
	const fetch = vi.fn(async () =>
		Response.json([
			{
				hash,
				name: 'Fixture torrent',
				save_path: '/tvshows',
				content_path: `/tvshows/${episode}`,
				files: [{ name: episode, index: 0, size: 4, priority: 1, progress: 1 }],
			},
		])
	)
	vi.stubGlobal('fetch', fetch)
	const opened = vi.mocked(opendir)
	const server = () =>
		createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
			QWB_LIBRARY_TVSHOWS_DIR: tv,
			QWB_LIBRARY_MOVIES_DIR: movies,
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		})
	let service = server()
	const status = () => query<LibraryStatus>(service, '/status')
	const files = () => query<LibraryFilePage>(service, '/files').files
	const waitForIdle = () => vi.waitFor(() => expect(status().scanning).toBe(false))

	try {
		opened.mockClear()
		const requested = query<LibraryStatus>(service, '/refresh/filesystem/movies', 'POST')
		expect(requested.refreshes).toMatchObject({ movies: { running: true }, tvshows: { running: false } })
		await waitForIdle()
		expect(opened.mock.calls.map(([path]) => path)).toEqual([await realpath(movies)])
		expect(fetch).not.toHaveBeenCalled()
		expect(files()).toMatchObject([{ root: 'movies', path: movie, association: 'unknown' }])
		expect(status().refreshes?.tvshows).toMatchObject({ lastRefreshedAt: null, stale: true })

		query(service, '/scans', 'POST')
		await waitForIdle()
		const before = status().refreshes
		await writeFile(join(tv, 'Fixture.S01E02.mkv'), 'new episode')
		await writeFile(join(movies, 'Another.Movie.2025.mkv'), 'new movie')
		opened.mockClear()
		query(service, '/refresh/filesystem/movies', 'POST')
		await waitForIdle()
		expect(opened.mock.calls.map(([path]) => path)).toEqual([await realpath(movies)])
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(status().refreshes?.tvshows).toEqual(before?.tvshows)
		expect(files()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ root: 'movies', path: 'Another.Movie.2025.mkv', association: 'unassociated' }),
				expect.objectContaining({
					root: 'movies',
					path: movie,
					torrents: [expect.objectContaining({ hash, evidence: 'hardlink' })],
				}),
				expect.objectContaining({
					root: 'tvshows',
					path: episode,
					torrents: [expect.objectContaining({ hash, evidence: 'path' })],
				}),
			])
		)
		expect(files()).toHaveLength(3)

		await rm(tv, { recursive: true })
		query(service, '/refresh/filesystem/tvshows', 'POST')
		await waitForIdle()
		const saved = status().refreshes
		expect(saved).toMatchObject({ movies: { stale: false }, tvshows: { stale: true, error: expect.any(String) } })
		expect(saved?.tvshows?.lastRefreshedAt).toBe(before?.tvshows?.lastRefreshedAt)
		await service.close()
		service = server()
		expect(status().refreshes).toEqual(saved)
		expect(files()).toHaveLength(3)
	} finally {
		await service.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

it.each([undefined, '0'])('keeps scheduled root refreshes independent with the TV interval set to %s', async (tvInterval) => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-scheduled-root-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	await Promise.all([mkdir(tv), mkdir(movies)])
	const fetch = vi.fn(async () => Response.json([]))
	vi.stubGlobal('fetch', fetch)
	const timers = vi.spyOn(globalThis, 'setInterval')
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '180',
		QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS: '123',
		QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS: tvInterval,
		QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS: '211',
		QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS: '191',
	})
	const status = () => query<LibraryStatus>(service, '/status')
	try {
		service.start()
		expect(timers.mock.calls.some(([, ms]) => ms === 211_000 || ms === 191_000)).toBe(false)
		const scheduled = timers.mock.calls.filter(([, ms]) => ms === 180_000 || ms === 123_000)
		expect(scheduled.map(([, ms]) => ms)).toEqual(tvInterval ? [123_000, 180_000] : [180_000, 123_000, 180_000])
		for (const [tick] of scheduled) {
			tick()
		}
		expect(status().refreshes).toMatchObject({
			movies: { running: true },
			tvshows: { running: tvInterval === undefined },
			torrents: { running: true },
		})
		await vi.waitFor(() => expect(status().scanning).toBe(false))
		expect(status().refreshes).toMatchObject({
			movies: { lastRefreshedAt: expect.any(String), stale: false },
			tvshows: { lastRefreshedAt: tvInterval ? null : expect.any(String), stale: tvInterval !== undefined },
			torrents: { lastRefreshedAt: expect.any(String), stale: false },
		})
		expect(fetch).toHaveBeenCalledTimes(1)
	} finally {
		await service.close()
		timers.mockRestore()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
})

it.each(['89', '0'])('schedules provider refreshes independently with the TMDB interval set to %s', async (tmdbInterval) => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-scheduled-metadata-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const movieFolder = join(movies, 'Fixture Movie (2024)')
	await Promise.all([mkdir(tv), mkdir(movieFolder, { recursive: true })])
	await Promise.all([
		writeFile(join(tv, 'Fixture.Show.S01E01.mkv'), 'series fixture'),
		writeFile(join(movieFolder, 'Fixture.Movie.2024.mkv'), 'movie fixture'),
	])
	const fetch = vi.fn((url: URL) => {
		switch (url.pathname) {
			case '/api/v2/torrents/info':
				return Promise.resolve(Response.json([]))
			case '/v4/login':
				return Promise.resolve(Response.json({ data: { token: 'fixture-tvdb-session' } }))
			case '/v4/search':
				return Promise.resolve(Response.json({ data: [] }))
			case '/3/search/movie':
				return Promise.resolve(Response.json({ results: [{ id: 76, title: 'Fixture Movie', release_date: '2024-01-02' }] }))
			default:
				throw new Error(`Unexpected request: ${url.pathname}`)
		}
	})
	vi.stubGlobal('fetch', fetch)
	vi.useFakeTimers({ toFake: ['Date'] })
	const startedAt = Date.parse('2026-12-03T08:00:00Z')
	vi.setSystemTime(startedAt)
	const timers = vi.spyOn(globalThis, 'setInterval')
	const clearTimers = vi.spyOn(globalThis, 'clearInterval')
	let scheduledTimers: unknown[] = []
	let clearedTimers: unknown[] = []
	const service = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: tmdbInterval === '0' ? '180' : '0',
		QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS: '0',
		QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS: '0',
		QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS: '37',
		QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS: tmdbInterval,
		TVDB_API_KEY: 'fixture-tvdb',
		TMDB_ACCESS_TOKEN: 'fixture-tmdb',
	})
	const status = () => query<LibraryStatus>(service, '/status')
	const paths = () => fetch.mock.calls.map(([url]) => url.pathname)
	const waitForMetadata = () => vi.waitFor(() => expect(status().refreshes?.metadata.running).toBe(false))
	const timerFor = (delay: number) => timers.mock.calls.find(([, ms]) => ms === delay)?.[0]
	try {
		query(service, '/refresh/filesystem', 'POST')
		await vi.waitFor(() => expect(status().scanning).toBe(false))
		const diskScans = vi.mocked(opendir).mock.calls.length
		const beforeStart = timers.mock.calls.length
		service.start()
		const delays = timers.mock.calls
			.slice(beforeStart)
			.map(([, ms]) => ms)
			.sort((a, b) => Number(a) - Number(b))
		expect(delays).toEqual(tmdbInterval === '0' ? [37_000, 180_000] : [37_000, 89_000])
		scheduledTimers = timers.mock.results.slice(beforeStart).map(({ value }) => value)
		const tvdbTick = timerFor(37_000)
		const tmdbTick = timerFor(89_000)
		const torrentTick = timerFor(180_000)

		if (torrentTick) {
			torrentTick()
			await vi.waitFor(() => expect(status().scanning).toBe(false))
			await waitForMetadata()
			expect(paths()).toEqual(['/api/v2/torrents/info'])
			fetch.mockClear()
		}

		tvdbTick?.()
		await waitForMetadata()
		expect(paths()).toEqual(['/v4/login', '/v4/search'])
		expect(status().refreshes?.tmdb?.lastRefreshedAt).toBeNull()
		vi.setSystemTime(startedAt + 37_000)
		tvdbTick?.()
		await waitForMetadata()
		expect(paths()).toEqual(['/v4/login', '/v4/search', '/v4/search'])
		const tvdbRefreshedAt = status().refreshes?.tvdb?.lastRefreshedAt
		expect(tvdbRefreshedAt?.slice(0, 19)).toBe('2026-12-03T08:00:37')

		vi.setSystemTime(startedAt + 89_000)
		if (tmdbTick) {
			tmdbTick()
		} else {
			expect((await queryResponse<LibraryStatus>(service, '/refresh/metadata/tmdb', 'POST')).code).toBe(202)
		}
		await waitForMetadata()
		expect(paths()).toEqual(['/v4/login', '/v4/search', '/v4/search', '/3/search/movie'])
		expect(status().refreshes?.tmdb?.lastRefreshedAt?.slice(0, 19)).toBe('2026-12-03T08:01:29')
		expect(status().refreshes?.tvdb?.lastRefreshedAt).toBe(tvdbRefreshedAt)
		expect(vi.mocked(opendir).mock.calls).toHaveLength(diskScans)
	} finally {
		await service.close()
		clearedTimers = clearTimers.mock.calls.map(([timer]) => timer)
		clearTimers.mockRestore()
		timers.mockRestore()
		vi.useRealTimers()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	}
	for (const timer of scheduledTimers) {
		expect(clearedTimers).toContain(timer)
	}
})
