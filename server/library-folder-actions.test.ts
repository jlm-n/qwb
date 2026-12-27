// @vitest-environment node

import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
	LibraryFolderBatchDeletePreview,
	LibraryFolderDeletePreview,
	LibraryFolderDeleteResult,
	LibraryShowDeletePreview,
	LibraryShowDeleteResult,
} from '../src/types/library-folder-actions.ts'
import type { LibraryFolderPage, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaKind, MediaTitlesResponse } from '../src/types/library-media.ts'
import { createLibraryService } from './library-service.ts'

const folder = 'Example Show'
const episode = 'Example.Show.S01E01.mkv'
const subtitle = 'Example.Show.S01E01.srt'
const nested = 'Example.Show.S01E02.mkv'
const extra = 'Behind the Scenes.mkv'
const season = 'Season 1'
const seasonFolder = `${folder}/${season}`
const extrasFolder = `${seasonFolder}/Extras`
const extraPath = `${extrasFolder}/${extra}`
const secondSeason = 'Season 2'
const secondSeasonEpisode = 'Example.Show.S02E01.mkv'
const siblingFolder = 'Example Show Revisited'
const siblingEpisode = 'Revisited.S01E01.mkv'
const looseFile = 'Loose.mkv'
const torrentHash = 'a'.repeat(40)
const siblingTorrentHash = 'b'.repeat(40)
const folderRef = { root: 'tvshows', path: folder }

describe('folder expansion and deletion against the cached inventory', () => {
	let scratch: string
	let tv: string
	let showPath: string
	let service: ReturnType<typeof createLibraryService>
	const qb = vi.fn<typeof fetch>(async () =>
		Response.json([
			{
				hash: torrentHash,
				name: 'Example Show S01E01',
				save_path: `/tvshows/${folder}`,
				content_path: `/tvshows/${folder}/${episode}`,
				root_path: '',
				files: [{ name: episode, index: 0, size: 3, priority: 1, progress: 1 }],
			},
		])
	)

	async function request<Result>(url: string, method = 'GET', body?: object) {
		const request = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), { method, url })
		let data = ''
		const response = Object.assign(new EventEmitter(), {
			writeHead: vi.fn(),
			end: (json: string) => {
				data = json
			},
		})
		await service.handle(request as unknown as IncomingMessage, response as unknown as ServerResponse)
		return { status: response.writeHead.mock.calls[0]?.[0], body: JSON.parse(data) as Result }
	}

	function children(path: string, page: Record<string, string> = {}) {
		const query = new URLSearchParams({ root: folderRef.root, path, ...page })
		return request(`/folders/children?${query}`)
	}

	async function titleEndpoint(title: string, kind: MediaKind = 'show') {
		const { body } = await request<MediaTitlesResponse>(`/media/titles?kind=${kind}`)
		const selected = body.titles.find((row) => row.title === title)
		if (!selected) {
			throw new Error(`Fixture ${kind} not found: ${title}`)
		}
		return `/media/titles/${selected.key}`
	}

	async function scanFixture() {
		const scan = await request('/scans', 'POST')
		if (scan.status !== 202) {
			throw new Error('Could not start the fixture scan')
		}
		await vi.waitUntil(async () => !(await request<LibraryStatus>('/status')).body.scanning)
	}

	function mockActiveTorrents<T extends { hash: string; name: string }>(entries: T[]) {
		const active = new Map(entries.map((entry) => [entry.hash, entry]))
		const client = vi.fn<typeof fetch>((input, init) => {
			const url = new URL(String(input))
			if (url.pathname === '/api/v2/torrents/delete') {
				const body = new URLSearchParams(String(init?.body))
				for (const hash of (body.get('hashes') ?? '').split('|')) {
					active.delete(hash)
				}
				return Promise.resolve(new Response(null))
			}
			const hashes = url.searchParams.get('hashes')?.split('|')
			return Promise.resolve(Response.json([...active.values()].filter(({ hash }) => !hashes || hashes.includes(hash))))
		})
		vi.stubGlobal('fetch', client)
		return { active, client, deletions: () => client.mock.calls.filter(([, init]) => init?.method === 'POST') }
	}

	function openFixtureLibrary() {
		return createLibraryService(new URL('http://127.0.0.1:8080'), 'fixture-credential', {
			QWB_LIBRARY_TVSHOWS_DIR: tv,
			QWB_LIBRARY_MOVIES_DIR: join(scratch, 'movies'),
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		})
	}

	beforeEach(async () => {
		scratch = await mkdtemp(join(tmpdir(), 'qwb-folder-actions-'))
		tv = join(scratch, 'tv')
		const movies = join(scratch, 'movies')
		showPath = join(tv, folder)
		await Promise.all([
			mkdir(join(tv, extrasFolder), { recursive: true }),
			mkdir(join(showPath, secondSeason), { recursive: true }),
			mkdir(join(tv, siblingFolder), { recursive: true }),
			mkdir(movies),
		])
		await Promise.all([
			writeFile(join(showPath, episode), 'abc'),
			writeFile(join(showPath, subtitle), 'subtitle'),
			writeFile(join(showPath, season, nested), 'nested episode'),
			writeFile(join(tv, extraPath), 'behind the scenes'),
			writeFile(join(showPath, secondSeason, secondSeasonEpisode), 'second season'),
			writeFile(join(tv, siblingFolder, siblingEpisode), 'sibling show'),
			writeFile(join(tv, looseFile), 'loose episode'),
		])
		qb.mockClear()
		vi.stubGlobal('fetch', qb)
		service = openFixtureLibrary()
		await scanFixture()
	})

	afterEach(async () => {
		await service?.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	})

	it('lists top-level branches and expands only their immediate children, with pagination', async () => {
		const cached = (await request<LibraryFolderPage>('/folders')).body
		expect(cached).toMatchObject({
			total: 3,
			folders: expect.arrayContaining([
				expect.objectContaining({
					root: 'tvshows',
					path: folder,
					fileCount: 5,
					size: 55,
					counts: { linked: 1, unassociated: 4, unknown: 0 },
					association: 'mixed',
				}),
				expect.objectContaining({ root: 'tvshows', path: siblingFolder, fileCount: 1 }),
				expect.objectContaining({ root: 'tvshows', path: '', fileCount: 1 }),
			]),
		})
		expect(cached.folders).toHaveLength(3)
		expect(await children(folder, { offset: '1', limit: '2' })).toMatchObject({
			status: 200,
			body: {
				total: 4,
				entries: [
					{ kind: 'folder', folder: { path: `${folder}/${secondSeason}`, fileCount: 1, association: 'unassociated' } },
					{ kind: 'file', file: { path: `${folder}/${episode}`, association: 'linked' } },
				],
			},
		})
		expect(await children(folder, { limit: '1' })).toMatchObject({
			status: 200,
			body: { total: 4, entries: [{ kind: 'folder', folder: { path: seasonFolder, fileCount: 2, size: 31 } }] },
		})
		expect(await children(seasonFolder)).toMatchObject({
			status: 200,
			body: {
				total: 2,
				entries: [
					{ kind: 'folder', folder: { path: extrasFolder, fileCount: 1 } },
					{ kind: 'file', file: { path: `${seasonFolder}/${nested}`, association: 'unassociated' } },
				],
			},
		})
		expect(await children(extrasFolder)).toMatchObject({
			status: 200,
			body: { total: 1, entries: [{ kind: 'file', file: { path: extraPath, association: 'unassociated' } }] },
		})
		expect(await children('')).toMatchObject({
			status: 200,
			body: { total: 1, entries: [{ kind: 'file', file: { path: looseFile } }] },
		})
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('deletes the indexed subtree while preserving unindexed files and other branches', async () => {
		const before = (await request<LibraryStatus>('/status')).body
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', folderRef)
		expect(preview).toMatchObject({
			status: 200,
			body: {
				root: 'tvshows',
				path: folder,
				files: [
					{ path: `${folder}/${episode}`, size: 3, association: 'linked' },
					{ path: `${folder}/${subtitle}`, size: 8, association: 'unassociated' },
					{ path: `${seasonFolder}/${nested}`, size: 14, association: 'unassociated' },
					{ path: extraPath, size: 17, association: 'unassociated' },
					{ path: `${folder}/${secondSeason}/${secondSeasonEpisode}`, size: 13, association: 'unassociated' },
				],
			},
		})
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		await writeFile(join(showPath, 'New.mkv'), 'not indexed')
		await writeFile(join(showPath, season, 'New.srt'), 'also not indexed')

		const result = await request<LibraryFolderDeleteResult>('/folders/delete', 'POST', { id: preview.body.id })
		expect(result).toEqual({ status: 200, body: { deleted: 5, errors: [] } })
		for (const { path } of preview.body.files) {
			await expect(lstat(join(tv, path))).rejects.toMatchObject({ code: 'ENOENT' })
		}
		expect(await readFile(join(showPath, 'New.mkv'), 'utf8')).toBe('not indexed')
		expect(await readFile(join(showPath, season, 'New.srt'), 'utf8')).toBe('also not indexed')
		expect(await readFile(join(tv, siblingFolder, siblingEpisode), 'utf8')).toBe('sibling show')
		expect(await readFile(join(tv, looseFile), 'utf8')).toBe('loose episode')
		expect((await request<LibraryFolderPage>('/folders')).body).toMatchObject({
			total: 2,
			folders: expect.arrayContaining([expect.objectContaining({ path: '' }), expect.objectContaining({ path: siblingFolder })]),
		})
		expect((await request<LibraryStatus>('/status')).body.refreshes?.filesystem).toEqual(before.refreshes?.filesystem)
		expect(qb).toHaveBeenCalledTimes(1)
		expect(String(qb.mock.calls[0]?.[0])).toContain('/api/v2/torrents/info')
	})

	it('deletes a nested branch without deleting the parent files or the other season', async () => {
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', { ...folderRef, path: seasonFolder })
		expect(preview.status).toBe(200)
		expect(preview.body.files.map(({ path }) => path)).toEqual([`${seasonFolder}/${nested}`, extraPath])
		expect(await request('/folders/delete', 'POST', { id: preview.body.id })).toEqual({ status: 200, body: { deleted: 2, errors: [] } })
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(await readFile(join(showPath, secondSeason, secondSeasonEpisode), 'utf8')).toBe('second season')
		expect(await children(folder)).toMatchObject({
			status: 200,
			body: {
				total: 3,
				entries: [
					{ kind: 'folder', folder: { path: `${folder}/${secondSeason}`, fileCount: 1 } },
					{ kind: 'file', file: { path: `${folder}/${episode}` } },
					{ kind: 'file', file: { path: `${folder}/${subtitle}` } },
				],
			},
		})
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('limits deletion from the root group to loose files', async () => {
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', { ...folderRef, path: '' })
		expect(preview.status).toBe(200)
		expect(preview.body.files.map(({ path }) => path)).toEqual([looseFile])
		expect(await request('/folders/delete', 'POST', { id: preview.body.id })).toEqual({ status: 200, body: { deleted: 1, errors: [] } })
		await expect(lstat(join(tv, looseFile))).rejects.toMatchObject({ code: 'ENOENT' })
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(await readFile(join(tv, extraPath), 'utf8')).toBe('behind the scenes')
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('previews and deletes a batch across roots while collapsing overlapping selections', async () => {
		const movie = 'Movie.mkv'
		const moviePath = join(scratch, 'movies', movie)
		await writeFile(moviePath, 'movie')
		await scanFixture()

		const targets = [
			{ root: 'movies', path: movie, kind: 'file' },
			{ ...folderRef, path: '' },
			{ ...folderRef, path: looseFile, kind: 'file' },
			{ ...folderRef, path: seasonFolder },
			{ ...folderRef, path: extrasFolder },
			{ ...folderRef, path: extraPath, kind: 'file' },
		]
		const preview = await request<LibraryFolderBatchDeletePreview>('/folders/batch-delete-preview', 'POST', { targets })
		expect(preview.status).toBe(200)
		expect(preview.body.files).toHaveLength(4)
		expect(preview.body.files).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ root: 'movies', path: movie, size: 5 }),
				expect.objectContaining({ root: 'tvshows', path: looseFile }),
				expect.objectContaining({ root: 'tvshows', path: `${seasonFolder}/${nested}` }),
				expect.objectContaining({ root: 'tvshows', path: extraPath }),
			])
		)
		await writeFile(join(tv, extrasFolder, 'New.mkv'), 'not indexed')
		const body = { id: preview.body.id }
		expect(await request('/folders/delete', 'POST', body)).toMatchObject({ status: 410 })
		expect(await request('/folders/batch-delete', 'POST', body)).toEqual({ status: 200, body: { deleted: 4, errors: [] } })
		expect(await request('/folders/batch-delete', 'POST', body)).toMatchObject({ status: 410 })
		await expect(lstat(moviePath)).rejects.toMatchObject({ code: 'ENOENT' })
		await expect(lstat(join(tv, looseFile))).rejects.toMatchObject({ code: 'ENOENT' })
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(await readFile(join(tv, extrasFolder, 'New.mkv'), 'utf8')).toBe('not indexed')
		expect(await children('')).toMatchObject({ status: 200, body: { total: 0 } })
		expect(qb).toHaveBeenCalledTimes(2)
	})

	it('validates every target in a delete batch before removing any files', async () => {
		const sibling = `${siblingFolder}/${siblingEpisode}`
		const targets = [
			{ ...folderRef, path: '' },
			{ ...folderRef, path: sibling, kind: 'file' },
		]
		const preview = await request<{ id: string }>('/folders/batch-delete-preview', 'POST', { targets })
		expect(preview.status).toBe(200)
		await writeFile(join(tv, sibling), 'changed since review')
		expect(await request('/folders/batch-delete', 'POST', { id: preview.body.id })).toMatchObject({ status: 409 })
		expect(await readFile(join(tv, looseFile), 'utf8')).toBe('loose episode')
	})

	it('deletes only the selected indexed file and updates its folder totals', async () => {
		const selected = { ...folderRef, kind: 'file', path: `${folder}/${subtitle}` }
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', selected)
		expect(preview).toMatchObject({
			status: 200,
			body: { ...selected, files: [{ path: selected.path, size: 8, association: 'unassociated' }] },
		})
		expect(await readFile(join(tv, selected.path), 'utf8')).toBe('subtitle')
		expect(await request('/folders/delete', 'POST', { id: preview.body.id })).toEqual({ status: 200, body: { deleted: 1, errors: [] } })
		await expect(lstat(join(tv, selected.path))).rejects.toMatchObject({ code: 'ENOENT' })
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(await readFile(join(tv, extraPath), 'utf8')).toBe('behind the scenes')
		expect((await request<LibraryFolderPage>('/folders')).body.folders.find(({ path }) => path === folder)?.fileCount).toBe(4)
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('requires a valid relative path to an indexed file for a file deletion preview', async () => {
		const preview = (path: string) => request('/folders/delete-preview', 'POST', { ...folderRef, kind: 'file', path })
		expect((await preview('')).status).toBe(400)
		expect((await preview('../movies/Test.mkv')).status).toBe(400)
		expect((await preview(folder)).status).toBe(404)
		expect((await preview(`${folder}/Missing.mkv`)).status).toBe(404)
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
	})

	it('rejects a folder path outside the library root', async () => {
		const response = await request('/folders/delete-preview', 'POST', { root: 'tvshows', path: '../movies' })
		expect(response.status).toBe(400)
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('rejects confirmation when a file was replaced after the preview', async () => {
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', folderRef)
		expect(preview.status).toBe(200)
		const path = join(showPath, subtitle)
		const previous = await lstat(path)
		await rename(path, join(showPath, 'Original.srt'))
		await writeFile(path, 'replaced')
		await utimes(path, previous.atime, previous.mtime)

		const result = await request<{ error: string }>('/folders/delete', 'POST', { id: preview.body.id })
		expect(result.status).toBe(409)
		expect(result.body.error).toContain('changed')
		expect(await readFile(path, 'utf8')).toBe('replaced')
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect((await request<LibraryFolderPage>('/folders')).body.folders.find(({ path }) => path === folder)?.fileCount).toBe(5)
		expect(qb).toHaveBeenCalledTimes(1)
	})

	it('rejects the whole deletion if a nested directory was replaced by a symlink after preview', async () => {
		const preview = await request<LibraryFolderDeletePreview>('/folders/delete-preview', 'POST', folderRef)
		expect(preview.status).toBe(200)
		expect(preview.body.files.map(({ path }) => path)).toContain(`${seasonFolder}/${nested}`)

		const outside = join(scratch, 'moved season')
		await rename(join(showPath, season), outside)
		await symlink(outside, join(showPath, season), 'dir')

		const result = await request<{ error: string }>('/folders/delete', 'POST', { id: preview.body.id })
		expect(result.status).toBe(409)
		expect(result.body.error).toContain('changed')
		expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
		expect(await readFile(join(showPath, subtitle), 'utf8')).toBe('subtitle')
		expect(await readFile(join(outside, nested), 'utf8')).toBe('nested episode')
		expect((await request<LibraryFolderPage>('/folders')).body.folders.find(({ path }) => path === folder)?.fileCount).toBe(5)
		expect(qb).toHaveBeenCalledTimes(1)
	})

	describe('deleting a TV show and its files', () => {
		function mockShowTorrents() {
			return mockActiveTorrents([
				{ hash: torrentHash, name: 'Example Show S01E01', tracker: 'https://aither.cc/fixture-key/announce' },
				{ hash: siblingTorrentHash, name: 'Unrelated show' },
			])
		}

		it('previews and removes only the linked torrent while preserving local files and updating saved associations', async () => {
			const { active, client, deletions } = mockShowTorrents()
			const endpoint = await titleEndpoint(folder)
			const before = (await request<LibraryStatus>('/status')).body
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST', {
				deleteFiles: false,
				removeTorrents: true,
			})
			expect(preview).toMatchObject({
				status: 200,
				body: {
					files: [],
					folders: [],
					torrents: [{ hash: torrentHash, name: 'Example Show S01E01', tracker: 'aither.cc' }],
				},
			})
			expect(deletions()).toHaveLength(0)
			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toMatchObject({
				status: 200,
				body: { deleted: true, deletedFiles: 0, deletedFolders: 0, deletedTorrents: 1, errors: [] },
			})
			expect(deletions()).toEqual([
				[
					new URL('http://127.0.0.1:8080/api/v2/torrents/delete'),
					expect.objectContaining({ body: new URLSearchParams({ hashes: torrentHash, deleteFiles: 'false' }) }),
				],
			])
			expect(client.mock.calls.filter(([, init]) => init?.method === 'GET').map(([input]) => new URL(String(input)).search)).toEqual([
				`?hashes=${torrentHash}`,
				`?hashes=${torrentHash}`,
				`?hashes=${torrentHash}`,
			])
			expect([...active.keys()]).toEqual([siblingTorrentHash])
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(await readFile(join(showPath, subtitle), 'utf8')).toBe('subtitle')
			expect(await request(endpoint)).toMatchObject({ status: 404 })

			const clearedLink = {
				body: {
					entries: expect.arrayContaining([
						{
							kind: 'file',
							file: expect.objectContaining({ path: `${folder}/${episode}`, association: 'unassociated', torrents: [] }),
						},
					]),
				},
			}
			expect(await children(folder)).toMatchObject(clearedLink)
			await service.close()
			service = openFixtureLibrary()
			expect(await children(folder)).toMatchObject(clearedLink)
			expect((await request<LibraryStatus>('/status')).body).toMatchObject({ scanning: false, lastScanAt: before.lastScanAt })
		})

		it('removes both the reviewed folders and their linked torrent when selected', async () => {
			const { active, deletions } = mockShowTorrents()
			const endpoint = await titleEndpoint(folder)
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST', {
				deleteFiles: true,
				removeTorrents: true,
			})
			expect(preview.status).toBe(200)
			expect(preview.body.files).toHaveLength(5)
			expect(preview.body.torrents?.map(({ hash }) => hash)).toEqual([torrentHash])
			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toMatchObject({
				status: 200,
				body: { deleted: true, deletedFiles: 5, deletedFolders: 4, deletedTorrents: 1, errors: [] },
			})
			expect(deletions()).toHaveLength(1)
			expect([...active.keys()]).toEqual([siblingTorrentHash])
			await expect(lstat(showPath)).rejects.toMatchObject({ code: 'ENOENT' })
			expect(await readFile(join(tv, siblingFolder, siblingEpisode), 'utf8')).toBe('sibling show')
		})

		it('rejects both removals before any write when a new file changes the disk preview', async () => {
			const { active, deletions } = mockShowTorrents()
			const endpoint = await titleEndpoint(folder)
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST', {
				deleteFiles: true,
				removeTorrents: true,
			})
			expect(preview.status).toBe(200)
			await writeFile(join(showPath, season, 'New.srt'), 'new entry')

			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toMatchObject({ status: 409 })
			expect(deletions()).toHaveLength(0)
			expect([...active.keys()]).toEqual([torrentHash, siblingTorrentHash])
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(await request(endpoint)).toMatchObject({ status: 200 })
		})

		it('asks for a fresh preview when a linked torrent is renamed before confirmation', async () => {
			const { active, deletions } = mockShowTorrents()
			const endpoint = await titleEndpoint(folder)
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST', {
				deleteFiles: true,
				removeTorrents: true,
			})
			expect(preview.status).toBe(200)
			active.set(torrentHash, { hash: torrentHash, name: 'Renamed in qBittorrent' })

			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toMatchObject({
				status: 409,
				body: { error: 'The linked torrents changed. Review the current torrents before deleting.' },
			})
			expect(deletions()).toHaveLength(0)
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(await request(endpoint)).toMatchObject({ status: 200 })
		})

		it('previews and removes the selected show’s indexed files and dedicated folders', async () => {
			const empty = `${folder}/Empty/Inner`
			await mkdir(join(tv, empty), { recursive: true })
			const endpoint = await titleEndpoint(folder)
			const before = (await request<LibraryStatus>('/status')).body
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST')
			expect(preview.status).toBe(200)
			expect(preview.body.files).toMatchObject([
				{ path: `${folder}/${episode}`, size: 3, association: 'linked' },
				{ path: `${folder}/${subtitle}`, size: 8, association: 'unassociated' },
				{ path: `${seasonFolder}/${nested}`, size: 14, association: 'unassociated' },
				{ path: extraPath, size: 17, association: 'unassociated' },
				{ path: `${folder}/${secondSeason}/${secondSeasonEpisode}`, size: 13, association: 'unassociated' },
			])
			expect(new Set(preview.body.folders)).toEqual(
				new Set([folder, seasonFolder, extrasFolder, `${folder}/${secondSeason}`, `${folder}/Empty`, empty])
			)
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')

			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toEqual({
				status: 200,
				body: { deleted: true, deletedFiles: 5, deletedFolders: 6, errors: [] },
			})
			await expect(lstat(showPath)).rejects.toMatchObject({ code: 'ENOENT' })
			expect(await readFile(join(tv, siblingFolder, siblingEpisode), 'utf8')).toBe('sibling show')
			expect(await readFile(join(tv, looseFile), 'utf8')).toBe('loose episode')
			expect(await request(endpoint)).toMatchObject({ status: 404 })
			expect((await request<LibraryFolderPage>('/folders')).body.folders.map(({ path }) => path).sort()).toEqual(['', siblingFolder])
			expect((await request<LibraryStatus>('/status')).body).toMatchObject({
				scanning: false,
				lastScanAt: before.lastScanAt,
				refreshes: before.refreshes,
			})
			expect(qb).toHaveBeenCalledTimes(1)
		})

		it('deletes only the selected show’s loose videos from shared directories', async () => {
			const sharedSeason = 'Season 3'
			const selectedFile = `${sharedSeason}/Loose.S03E01.mkv`
			const siblingFile = `${sharedSeason}/Another.Show.S03E01.mkv`
			const sharedSubtitle = `${sharedSeason}/Loose.S03E01.srt`
			await mkdir(join(tv, sharedSeason))
			await Promise.all([
				writeFile(join(tv, selectedFile), 'selected'),
				writeFile(join(tv, siblingFile), 'sibling'),
				writeFile(join(tv, sharedSubtitle), 'companion'),
			])
			expect((await request('/refresh/filesystem', 'POST')).status).toBe(202)
			await vi.waitUntil(async () => !(await request<LibraryStatus>('/status')).body.scanning)

			const endpoint = await titleEndpoint('Loose')
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST')
			expect(preview.status).toBe(200)
			expect(preview.body.files.map(({ path }) => path).sort()).toEqual([looseFile, selectedFile])
			expect(preview.body.folders).toEqual([])
			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toEqual({
				status: 200,
				body: { deleted: true, deletedFiles: 2, deletedFolders: 0, errors: [] },
			})
			await expect(lstat(join(tv, looseFile))).rejects.toMatchObject({ code: 'ENOENT' })
			await expect(lstat(join(tv, selectedFile))).rejects.toMatchObject({ code: 'ENOENT' })
			expect((await lstat(tv)).isDirectory()).toBe(true)
			expect((await lstat(join(tv, sharedSeason))).isDirectory()).toBe(true)
			expect(await readFile(join(tv, siblingFile), 'utf8')).toBe('sibling')
			expect(await readFile(join(tv, sharedSubtitle), 'utf8')).toBe('companion')
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(qb).toHaveBeenCalledTimes(1)
		})

		it.each([
			{
				name: 'a new unindexed file appears',
				change: async () => {
					await writeFile(join(showPath, season, 'New.srt'), 'new entry')
				},
			},
			{
				name: 'an empty directory is replaced',
				change: async () => {
					await rename(join(showPath, 'Empty'), join(scratch, 'moved-empty'))
					await mkdir(join(showPath, 'Empty'))
				},
			},
			{
				name: 'an empty directory is replaced by a symlink',
				change: async () => {
					const outside = join(scratch, 'moved-empty')
					await rename(join(showPath, 'Empty'), outside)
					await symlink(outside, join(showPath, 'Empty'), 'dir')
				},
			},
		])('rejects the entire deletion when $name', async ({ change }) => {
			await mkdir(join(showPath, 'Empty'))
			const endpoint = await titleEndpoint(folder)
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST')
			expect(preview.status).toBe(200)
			await change()

			const result = await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })
			expect(result.status).toBe(409)
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(await readFile(join(tv, extraPath), 'utf8')).toBe('behind the scenes')
			expect(await request(endpoint)).toMatchObject({ status: 200 })
			expect((await request<LibraryFolderPage>('/folders')).body.folders.find(({ path }) => path === folder)?.fileCount).toBe(5)
			expect(qb).toHaveBeenCalledTimes(1)
		})
	})

	describe('deleting a movie and its files', () => {
		const movieTitle = 'Example Film'
		const movieFolder = `${movieTitle} (2024)`
		const movieFile = `${movieFolder}/Example.Film.2024.mkv`
		const movieSubtitle = `${movieFolder}/Example.Film.2024.srt`
		const neighborFolder = `${movieFolder} Retrospective`
		const neighborFile = `${neighborFolder}/Retrospective.2024.mkv`
		const alternateFolder = 'Complete Edition'
		const alternateFile = `${alternateFolder}/Shared.Film.2024.mkv`
		const discFolder = `${alternateFolder}/Disc 2`
		const secondDisc = `${discFolder}/Another.Film.2024.mkv`
		const movieHash = 'c'.repeat(40)
		const movieCrossSeed = 'd'.repeat(40)
		const neighborHash = 'e'.repeat(40)
		let movies: string
		let torrents: ReturnType<typeof mockMovieTorrents>

		function mockMovieTorrents() {
			const entry = (hash: string, name: string, path: string, tracker: string) => ({
				hash,
				name,
				tracker,
				save_path: posix.dirname(path),
				content_path: path,
				root_path: '',
				files: [{ name: posix.basename(path), index: 0, size: 3, priority: 1, progress: 1 }],
			})
			return mockActiveTorrents([
				entry(movieHash, movieTitle, `/movies/${movieFile}`, 'https://aither.cc/fixture-key/announce'),
				entry(movieCrossSeed, movieTitle, `/movies/${movieFile}`, 'https://blutopia.cc/fixture-key/announce'),
				entry(neighborHash, 'Retrospective', `/movies/${neighborFile}`, 'https://aither.cc/fixture-key/announce'),
				entry(torrentHash, folder, `/tvshows/${folder}/${episode}`, 'https://aither.cc/fixture-key/announce'),
			])
		}

		beforeEach(async () => {
			movies = join(scratch, 'movies')
			for (const path of [movieFile, movieSubtitle, neighborFile, alternateFile, secondDisc]) {
				await mkdir(join(movies, posix.dirname(path)), { recursive: true })
				await writeFile(join(movies, path), 'abc')
			}
			torrents = mockMovieTorrents()
			await scanFixture()
			torrents.client.mockClear()
		})

		it('removes only the movie catalog entry and remembers the removal after reopening', async () => {
			const endpoint = await titleEndpoint(movieTitle, 'movie')
			expect(await request(endpoint, 'DELETE')).toEqual({ status: 200, body: { deleted: true } })
			expect(await request(endpoint)).toMatchObject({ status: 404 })
			expect(await readFile(join(movies, movieFile), 'utf8')).toBe('abc')
			expect((await request<LibraryFolderPage>('/folders')).body.folders).toContainEqual(
				expect.objectContaining({ root: 'movies', path: movieFolder, fileCount: 2, association: 'mixed' })
			)
			await service.close()
			service = openFixtureLibrary()
			expect(await request(endpoint)).toMatchObject({ status: 404 })
			expect(await request(await titleEndpoint(neighborFolder, 'movie'))).toMatchObject({ status: 200 })
			expect(torrents.client).not.toHaveBeenCalled()
		})

		const diskPreview = {
			files: [
				{ path: movieFile, size: 3, association: 'linked' },
				{ path: movieSubtitle, size: 3, association: 'unassociated' },
			],
			folders: [movieFolder],
		}
		const torrentPreview = [
			{ hash: movieHash, name: movieTitle, tracker: 'aither.cc' },
			{ hash: movieCrossSeed, name: movieTitle, tracker: 'blutopia.cc' },
		]

		it.each([
			{
				name: 'files and folders',
				options: { deleteFiles: true, removeTorrents: false },
				expected: { ...diskPreview, torrents: [] },
			},
			{
				name: 'linked torrents',
				options: { deleteFiles: false, removeTorrents: true },
				expected: { files: [], folders: [], torrents: torrentPreview },
			},
			{
				name: 'files, folders and linked torrents',
				options: { deleteFiles: true, removeTorrents: true },
				expected: { ...diskPreview, torrents: torrentPreview },
			},
		])('previews and removes the selected movie’s $name', async ({ options, expected }) => {
			const endpoint = await titleEndpoint(movieTitle, 'movie')
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST', options)
			expect(preview.status).toBe(200)
			expect(preview.body.files).toEqual(expected.files)
			expect(preview.body.folders).toEqual(expected.folders)
			expect(preview.body.torrents ?? []).toEqual(expected.torrents)
			expect(torrents.deletions()).toHaveLength(0)
			expect(await readFile(join(movies, movieFile), 'utf8')).toBe('abc')

			const confirmed = await request<LibraryShowDeleteResult>(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })
			expect(confirmed).toMatchObject({
				status: 200,
				body: { deleted: true, deletedFiles: expected.files.length, deletedFolders: expected.folders.length, errors: [] },
			})
			expect(confirmed.body.deletedTorrents ?? 0).toBe(expected.torrents.length)
			if (options.removeTorrents) {
				expect(torrents.deletions()).toEqual([
					[
						new URL('http://127.0.0.1:8080/api/v2/torrents/delete'),
						expect.objectContaining({
							body: new URLSearchParams({ hashes: `${movieHash}|${movieCrossSeed}`, deleteFiles: 'false' }),
						}),
					],
				])
				expect([...torrents.active.keys()]).toEqual([neighborHash, torrentHash])
			} else {
				expect(torrents.client).not.toHaveBeenCalled()
			}
			if (options.deleteFiles) {
				await expect(lstat(join(movies, movieFolder))).rejects.toMatchObject({ code: 'ENOENT' })
			} else {
				expect(await readFile(join(movies, movieFile), 'utf8')).toBe('abc')
			}
			expect(await readFile(join(movies, neighborFile), 'utf8')).toBe('abc')
			expect(await readFile(join(showPath, episode), 'utf8')).toBe('abc')
			expect(await request(endpoint)).toMatchObject({ status: 404 })
		})

		it('previews nested files as part of the selected root folder before deleting it', async () => {
			const endpoint = await titleEndpoint(alternateFolder, 'movie')
			const preview = await request<LibraryShowDeletePreview>(`${endpoint}/delete-preview`, 'POST')
			expect(preview).toMatchObject({
				status: 200,
				body: {
					files: expect.arrayContaining([
						{ path: alternateFile, size: 3, association: 'unassociated' },
						{
							path: secondDisc,
							size: 3,
							association: 'unassociated',
						},
					]),
					folders: [alternateFolder, discFolder],
				},
			})
			expect(preview.body.files).toHaveLength(2)
			expect(await readFile(join(movies, secondDisc), 'utf8')).toBe('abc')
			expect(await request(`${endpoint}/delete-files`, 'POST', { id: preview.body.id })).toEqual({
				status: 200,
				body: { deleted: true, deletedFiles: 2, deletedFolders: 2, errors: [] },
			})
			await expect(lstat(join(movies, alternateFolder))).rejects.toMatchObject({ code: 'ENOENT' })
			expect(await readFile(join(movies, movieFile), 'utf8')).toBe('abc')
			expect(torrents.client).not.toHaveBeenCalled()
		})
	})
})
