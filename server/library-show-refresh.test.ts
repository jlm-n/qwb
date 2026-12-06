// @vitest-environment node

import { mkdir, mkdtemp, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { LibraryFilePage, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaTitleDetail, MediaTitlesResponse } from '../src/types/library-media.ts'
import { createLibraryService } from './library-service.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
	const filesystem = await importOriginal<typeof import('node:fs/promises')>()
	return { ...filesystem, opendir: vi.fn(filesystem.opendir) }
})

const show = 'Fixture Series'
const otherShow = 'Fixture Series Revisited'
const previousEpisode = `${show}/Season 1/Fixture.Series.S01E01.mkv`
const episode = `${show}/Season 1/Fixture.Series.S01E02.mkv`
const alternate = `${show}/Season 1/Fixture.Series.S01E02.720p.mkv`
const siblingEpisode = `${otherShow}/Fixture.Series.Revisited.S01E01.mkv`
const movie = 'Fixture Movie (2024).mkv'
const hash = 'a'.repeat(40)

type Service = ReturnType<typeof createLibraryService>

async function request<T>(service: Service, url: string, method = 'GET') {
	const response = {
		writeHead: vi.fn(),
		end: vi.fn(),
	}
	const input = Object.assign(Readable.from([]), { method, url }) as IncomingMessage
	await service.handle(input, response as unknown as ServerResponse)
	return { status: response.writeHead.mock.calls[0]?.[0], body: JSON.parse(response.end.mock.calls[0]?.[0]) as T }
}

function providerResponse(input: URL | Request | string) {
	const url = new URL(input instanceof Request ? input.url : input)
	switch (url.pathname) {
		case '/api/v2/torrents/info':
			return Response.json([
				{
					hash,
					name: 'Cached episode release',
					tracker: 'https://aither.cc/fixture-passkey/announce',
					save_path: `/tvshows/${dirname(episode)}`,
					content_path: `/tvshows/${episode}`,
					root_path: '',
					files: [{ index: 0, name: basename(episode), priority: 1, progress: 1, size: 3 }],
				},
			])
		case '/v4/login':
			return Response.json({ data: { token: 'fixture-tvdb-session' } })
		case '/v4/search':
			return Response.json({ data: url.searchParams.get('query') === show ? [{ tvdb_id: '51', name: show }] : [] })
		case '/v4/series/51/episodes/official':
			return Response.json({
				data: {
					episodes: [
						{ id: 501, seasonNumber: 1, number: 1, name: 'First Episode', aired: '2024-01-03' },
						{ id: 502, seasonNumber: 1, number: 2, name: 'Second Episode', aired: '2024-01-10' },
					],
				},
				links: { next: null, total_items: 2 },
			})
		default:
			throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
	}
}

it('refreshes only the selected show files, reuses cached associations and keeps the changes after reopening', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-show-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	let service: Service | undefined
	const openService = () =>
		createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
			QWB_LIBRARY_TVSHOWS_DIR: tv,
			QWB_LIBRARY_MOVIES_DIR: movies,
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
			TVDB_API_KEY: 'fixture-tvdb-key',
		})
	const fetch = vi.fn(async (input: URL | Request | string) => providerResponse(input))
	vi.stubGlobal('fetch', fetch)

	try {
		await Promise.all([
			mkdir(join(tv, show, 'Season 1'), { recursive: true }),
			mkdir(join(tv, otherShow), { recursive: true }),
			mkdir(movies),
		])
		await Promise.all([
			writeFile(join(tv, previousEpisode), 'old'),
			writeFile(join(tv, siblingEpisode), 'old'),
			writeFile(join(movies, movie), 'old'),
		])
		service = openService()
		const active = service
		const readStatus = async () => (await request<LibraryStatus>(active, '/status')).body
		const readShows = async () => (await request<MediaTitlesResponse>(active, '/media/titles?kind=show')).body.titles
		const readFiles = async (target: Service) => (await request<LibraryFilePage>(target, '/files')).body.files
		expect((await request(active, '/scans', 'POST')).status).toBe(202)
		await vi.waitFor(async () => {
			const status = await readStatus()
			expect(status.scanning).toBe(false)
			expect(status.refreshes?.metadata.running).toBe(false)
			expect((await readShows()).find(({ title }) => title === show)?.metadata?.id).toBe(51)
		})

		const matched = (await readShows()).find(({ title }) => title === show)
		expect(matched).toMatchObject({ observedFolders: [show] })
		if (!matched) {
			throw new Error('The fixture has no TVDB match')
		}
		const before = await readStatus()
		const preserveOthers = (await readFiles(active)).filter(({ path }) => path === siblingEpisode || path === movie)
		const endpoint = `/media/titles/${encodeURIComponent(matched.key)}`
		const beforeDetail = (await request<MediaTitleDetail>(active, endpoint)).body
		expect(beforeDetail.episodes.find(({ number }) => number === 2)).toMatchObject({
			files: [],
			torrents: [{ hash, tracker: 'aither.cc' }],
		})
		await Promise.all([
			rm(join(tv, previousEpisode)),
			rm(join(tv, siblingEpisode)),
			rm(join(movies, movie)),
			writeFile(join(tv, episode), 'new'),
			writeFile(join(tv, alternate), 'alt'),
			writeFile(join(tv, otherShow, 'Another.mkv'), 'not scanned'),
			writeFile(join(movies, 'Another.mkv'), 'not scanned'),
		])

		const showDirectory = await realpath(join(tv, show))
		vi.mocked(opendir).mockClear()
		fetch.mockClear()
		const movieKey = (await request<MediaTitlesResponse>(active, '/media/titles?kind=movie')).body.titles[0].key
		expect((await request(active, `/media/titles/${movieKey}/refresh-filesystem`, 'POST')).status).toBe(409)
		expect((await request(active, '/media/titles/unknown/refresh-filesystem', 'POST')).status).toBe(404)
		expect(opendir).not.toHaveBeenCalled()

		const refreshed = await request<{ folders: string[]; lastRefreshedAt: string }>(active, `${endpoint}/refresh-filesystem`, 'POST')
		expect(refreshed).toMatchObject({ status: 200, body: { folders: [show], lastRefreshedAt: expect.any(String) } })
		expect(Date.parse(refreshed.body.lastRefreshedAt)).not.toBeNaN()
		expect(fetch).not.toHaveBeenCalled()
		const openedDirectories = vi.mocked(opendir).mock.calls.map(([path]) => String(path))
		expect(openedDirectories).toContain(showDirectory)
		expect(openedDirectories.every((path) => path === showDirectory || path.startsWith(`${showDirectory}${sep}`))).toBe(true)

		const after = await readStatus()
		expect(after.lastScanAt).toBe(before.lastScanAt)
		expect(after.refreshes?.filesystem).toEqual(before.refreshes?.filesystem)
		expect(after.refreshes?.torrents).toEqual(before.refreshes?.torrents)
		expect(after.roots).toEqual(before.roots)
		const updatedFiles = await readFiles(active)
		expect(updatedFiles.filter(({ path }) => path.startsWith(`${show}/`))).toMatchObject([
			{ path: alternate, association: 'unassociated' },
			{ path: episode, association: 'linked', torrents: [{ hash, tracker: 'aither.cc', evidence: 'path' }] },
		])
		expect(updatedFiles.filter(({ path }) => !path.startsWith(`${show}/`))).toEqual(preserveOthers)
		const detail = (await request<MediaTitleDetail>(active, endpoint)).body
		expect(detail.episodes).toMatchObject([
			{ number: 1, localStatus: 'absent', files: [] },
			{ number: 2, localStatus: 'present', files: [{ path: alternate }, { path: episode }] },
		])

		await service.close()
		service = undefined
		service = openService()
		expect(await readFiles(service)).toEqual(updatedFiles)
		expect(fetch).not.toHaveBeenCalled()
	} finally {
		await service?.close()
		vi.unstubAllGlobals()
		vi.mocked(opendir).mockClear()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('refreshes only the movie’s dedicated folders without advancing the library refresh state', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-movie-refresh-'))
	const tv = join(scratch, 'tv')
	const movies = join(scratch, 'movies')
	const title = 'Folder Movie'
	const folders = [`${title} (2024)`, `${title} (2024) 720p`]
	const siblingPath = 'Neighbor Movie (2024)/Neighbor.Movie.2024.mkv'
	const sharedMovie = `${dirname(siblingPath)}/Folder.Movie.2024.mkv`
	const oldMovie = `${folders[0]}/Folder.Movie.2024.1080p.mkv`
	const keptMovie = `${folders[1]}/Folder.Movie.2024.720p.mkv`
	const replacements = folders.map((folder) => `${folder}/Folder.Movie.2024.Remux.mkv`)
	const fetch = vi.fn((input: URL | Request | string) => {
		const url = new URL(input instanceof Request ? input.url : input)
		if (url.pathname === '/3/search/movie') {
			const results = url.searchParams.get('query') === title ? [{ id: 21, title, release_date: '2024-01-02' }] : []
			return Promise.resolve(Response.json({ results }))
		}
		return Promise.resolve(providerResponse(input))
	})
	let service: Service | undefined
	vi.stubGlobal('fetch', fetch)
	try {
		const beforePaths = [oldMovie, keptMovie, siblingPath, sharedMovie].map((path) => join(movies, path))
		beforePaths.push(join(tv, siblingEpisode))
		for (const path of beforePaths) {
			await mkdir(dirname(path), { recursive: true })
			await writeFile(path, 'old')
		}
		const active = createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
			QWB_LIBRARY_TVSHOWS_DIR: tv,
			QWB_LIBRARY_MOVIES_DIR: movies,
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
			TMDB_ACCESS_TOKEN: 'fixture-tmdb-token',
		})
		service = active
		const readStatus = async () => (await request<LibraryStatus>(active, '/status')).body
		const readFiles = async () => (await request<LibraryFilePage>(active, '/files')).body.files
		const endpoint = '/media/titles/tmdb_21'
		expect((await request(active, '/scans', 'POST')).status).toBe(202)
		await vi.waitFor(async () => {
			expect((await readStatus()).refreshes?.metadata.running).toBe(false)
			expect(await request<MediaTitleDetail>(active, endpoint)).toMatchObject({
				status: 200,
				body: { title: { observedFolders: [...folders, dirname(siblingPath)].sort() } },
			})
		})
		const before = await readStatus()
		const untouchedPaths = new Set([siblingPath, sharedMovie, siblingEpisode])
		const untouched = (await readFiles()).filter(({ path }) => untouchedPaths.has(path))
		expect(untouched).toHaveLength(3)
		await Promise.all([
			rm(join(movies, oldMovie)),
			rm(join(movies, siblingPath)),
			rm(join(movies, sharedMovie)),
			rm(join(tv, siblingEpisode)),
			...replacements.map((path) => writeFile(join(movies, path), 'new')),
		])
		const movieDirectories = await Promise.all(folders.map((folder) => realpath(join(movies, folder))))
		vi.mocked(opendir).mockClear()
		fetch.mockClear()

		expect(await request(active, `${endpoint}/refresh-filesystem`, 'POST')).toMatchObject({
			status: 200,
			body: { folders, lastRefreshedAt: expect.any(String) },
		})
		expect(
			vi
				.mocked(opendir)
				.mock.calls.map(([path]) => String(path))
				.sort()
		).toEqual(movieDirectories.sort())
		expect(fetch).not.toHaveBeenCalled()
		const updated = await readFiles()
		expect(updated.filter(({ path }) => untouchedPaths.has(path))).toEqual(untouched)
		expect(
			updated
				.filter(({ path }) => !untouchedPaths.has(path))
				.map(({ path }) => path)
				.sort()
		).toEqual([keptMovie, ...replacements].sort())
		expect(await readStatus()).toMatchObject({ lastScanAt: before.lastScanAt, refreshes: before.refreshes, roots: before.roots })
	} finally {
		await service?.close()
		vi.unstubAllGlobals()
		vi.mocked(opendir).mockClear()
		await rm(scratch, { recursive: true, force: true })
	}
})
