// @vitest-environment node

import { lstat, mkdir, mkdtemp, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LibraryFilePage, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaTitleDetail } from '../src/types/library-media.ts'
import type { MediaInfoRefreshStatus } from '../src/types/media-info.ts'
import { createLibraryService } from './library-service.ts'
import { MediaCatalogError } from './media-catalog.ts'
import { legacyShowFolder } from './media-matching.ts'
import { type MediaInfoIndexedFile, createMediaInfoRefresh } from './mediainfo-refresh.ts'

const hash = 'a'.repeat(40)
const movie = 'Example Movie.2024.mkv'
const movieContents = 'Audio format fixture'
let scratch: string
let movies: string
let downloads: string
let service: ReturnType<typeof createLibraryService> | undefined
let env: NodeJS.ProcessEnv

beforeEach(async () => {
	scratch = await mkdtemp(join(tmpdir(), 'qwb-media-info-test-'))
	movies = join(scratch, 'movies')
	downloads = join(scratch, 'downloads')
	const bin = join(scratch, 'bin')
	await Promise.all([mkdir(movies), mkdir(downloads), mkdir(bin)])
	await writeFile(join(movies, movie), movieContents)
	await writeFile(join(bin, 'mediainfo'), '#!/bin/sh\nprintf "General\\nComplete name : %s\\n" "$1"\n/bin/cat "$1"\n', { mode: 0o700 })
	const databasePath = join(scratch, 'inventory.sqlite')
	env = {
		PATH: bin,
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tvshows'),
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		QWB_LIBRARY_PATH_MAPPINGS: JSON.stringify([{ localPath: downloads, torrentPath: '/downloads' }]),
	}
	await newService().close()
	const database = new DatabaseSync(databasePath)
	try {
		const root = await lstat(movies, { bigint: true })
		const file = await lstat(join(movies, movie), { bigint: true })
		const date = file.mtime.toISOString()
		database
			.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
			.run('movies', JSON.stringify([movies, '/movies', null]), `${root.dev}:${root.ino}`, date)
		database
			.prepare('INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run('movies', movie, Number(file.size), date, '', 'unassociated', '[]')
	} finally {
		database.close()
	}
})

afterEach(async () => {
	await service?.close()
	service = undefined
	vi.unstubAllGlobals()
	await rm(scratch, { recursive: true, force: true })
})

function newService() {
	return createLibraryService(new URL('http://127.0.0.1:8080/client/'), 'fixture-token', env)
}

async function requestMediaInfo<Result = unknown>(url: string, method: 'GET' | 'POST', body?: unknown) {
	service ??= newService()
	const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url })
	let status = 0
	let result: Result | undefined
	const response = {
		writeHead(code: number) {
			status = code
		},
		end(json: string) {
			result = JSON.parse(json)
		},
	}
	await service.handle(request as unknown as IncomingMessage, response as unknown as ServerResponse)
	return { status, result }
}

function probe(body: unknown) {
	return requestMediaInfo('/mediainfo', 'POST', body)
}

function torrentFiles({ progress = 1, storage = '/downloads' } = {}) {
	const paths: URL[] = []
	const pack = `${storage}/Pack`
	vi.stubGlobal(
		'fetch',
		vi.fn((url: URL) => {
			paths.push(url)
			return Promise.resolve(
				url.pathname.endsWith('/info')
					? Response.json([{ hash, name: 'Pack', save_path: storage, root_path: pack, content_path: pack }])
					: Response.json([
							{ name: 'Pack/First.wav', size: 40, index: 0, progress: 0, priority: 1 },
							{ name: 'Pack/Second.wav', size: movieContents.length, index: 2, progress, priority: 1 },
						])
			)
		})
	)
	return paths
}

it('runs MediaInfo against an indexed local file and labels the report with its file name', async () => {
	const result = await probe({ kind: 'file', root: 'movies', path: movie })
	expect(result).toEqual({
		status: 200,
		result: { name: movie, text: `General\nComplete name : ${movie}\n${movieContents}`, saved: true },
	})
})

it('saves an on-demand report and tags for a regular indexed file, and invalidates them after a change', async () => {
	const target = { kind: 'file', root: 'movies', path: movie }
	const binary = join(env.PATH ?? '', 'mediainfo')
	const video = JSON.stringify({ media: { track: [{ '@type': 'Video', Format: 'AV1' }] } })
	await writeFile(
		binary,
		`#!/bin/sh\nif [ "$1" = "--Output=JSON" ]; then printf '%s' '${video}'; else printf '%s' 'A saved report'; fi\n`,
		{
			mode: 0o700,
		}
	)
	expect(await probe(target)).toEqual({ status: 200, result: { name: movie, text: 'A saved report', saved: true } })
	expect((await requestMediaInfo<LibraryFilePage>('/files?type=video', 'GET')).result?.files).toMatchObject([
		{ path: movie, mediaInfo: { videoCodecs: ['AV1'] } },
	])
	await service?.close()
	service = undefined
	await rm(binary)
	expect(await probe({ ...target, preferSaved: true })).toEqual({ status: 200, result: { name: movie, text: 'A saved report' } })
	await writeFile(join(movies, movie), 'A changed file')
	expect(await probe({ ...target, preferSaved: true })).toMatchObject({ status: 409 })
})

it('rejects paths outside the inventory and indexed files replaced by symlinks', async () => {
	await writeFile(join(movies, 'Unindexed.wav'), movieContents)
	expect(await probe({ kind: 'file', root: 'movies', path: '../outside.wav' })).toMatchObject({ status: 400 })
	expect(await probe({ kind: 'file', root: 'movies', path: 'Unindexed.wav' })).toMatchObject({ status: 404 })

	const outside = join(scratch, 'outside.wav')
	await writeFile(outside, movieContents)
	await rm(join(movies, movie))
	await symlink(outside, join(movies, movie))
	expect(await probe({ kind: 'file', root: 'movies', path: movie })).toMatchObject({ status: 409 })
})

it('uses the current qBittorrent member index and configured storage mapping', async () => {
	await mkdir(join(downloads, 'Pack'))
	await writeFile(join(downloads, 'Pack', 'Second.wav'), movieContents)
	const paths = torrentFiles()
	expect(await probe({ kind: 'torrent', hash, index: 2 })).toEqual({
		status: 200,
		result: { name: 'Second.wav', text: `General\nComplete name : Second.wav\n${movieContents}`, saved: true },
	})
	expect(paths.map((url) => url.pathname + url.search)).toEqual([
		`/client/api/v2/torrents/info?hashes=${hash}`,
		`/client/api/v2/torrents/files?hash=${hash}`,
	])
	expect(await probe({ kind: 'torrent', hash, index: 1 })).toMatchObject({ status: 404 })
})

it('reuses a persisted torrent-only report until the mapped file fingerprint changes', async () => {
	await mkdir(join(downloads, 'Pack'))
	const path = join(downloads, 'Pack', 'Second.wav')
	await writeFile(path, movieContents)
	torrentFiles()
	const target = { kind: 'torrent', hash, index: 2, preferSaved: true }
	expect(await probe(target)).toMatchObject({ status: 200, result: { saved: true } })
	await service?.close()
	service = undefined
	await rm(join(env.PATH ?? '', 'mediainfo'))
	expect(await probe(target)).toEqual({
		status: 200,
		result: { name: 'Second.wav', text: `General\nComplete name : Second.wav\n${movieContents}` },
	})
	await writeFile(path, 'x'.repeat(movieContents.length))
	await utimes(path, 1, 1)
	expect(await probe(target)).toMatchObject({ status: 503 })
})

it('saves a torrent report against the indexed file at its verified current path', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn((url: URL) => {
			const path = `/movies/${movie}`
			return Promise.resolve(
				url.pathname.endsWith('/info')
					? Response.json([{ hash, name: movie, save_path: '/movies', root_path: '', content_path: path }])
					: Response.json([{ name: movie, size: movieContents.length, index: 0, progress: 1, priority: 1 }])
			)
		})
	)
	expect(await probe({ kind: 'torrent', hash, index: 0 })).toMatchObject({
		status: 200,
		result: { name: movie, saved: true },
	})
	await rm(join(env.PATH ?? '', 'mediainfo'))
	expect(await probe({ kind: 'file', root: 'movies', path: movie, preferSaved: true })).toMatchObject({
		status: 200,
		result: { name: movie, text: expect.stringContaining(movieContents) },
	})
})

it('rejects unfinished torrent files, unmapped paths and symlinked storage subfolders', async () => {
	torrentFiles({ progress: 0.9 })
	expect(await probe({ kind: 'torrent', hash, index: 2 })).toMatchObject({ status: 409 })
	torrentFiles({ storage: '/unmapped' })
	expect(await probe({ kind: 'torrent', hash, index: 2 })).toMatchObject({ status: 404 })
	torrentFiles()
	const outside = join(scratch, 'outside')
	await mkdir(outside)
	await writeFile(join(outside, 'Second.wav'), movieContents)
	await symlink(outside, join(downloads, 'Pack'))
	expect(await probe({ kind: 'torrent', hash, index: 2 })).toMatchObject({ status: 409 })
})

it('returns a clear error if MediaInfo is missing', async () => {
	await rm(join(env.PATH ?? '', 'mediainfo'))
	expect(await probe({ kind: 'file', root: 'movies', path: movie })).toEqual({
		status: 503,
		result: { error: 'MediaInfo is not installed on the QWB server.' },
	})
})

it('refreshes tags from compatible indexed files, persists them, and hides obsolete tags', async () => {
	const output = JSON.stringify({
		media: {
			track: [
				{
					'@type': 'Video',
					Format: 'HEVC',
					HDR_Format: 'Dolby Vision / SMPTE ST 2094 App 4',
					HDR_Format_Profile: 'dvhe.08',
					HDR_Format_Compatibility: 'HDR10',
				},
				{ '@type': 'Video', Format: 'AV1', HDR_Format: 'Dolby Vision', HDR_Format_Profile: 'Profile 5' },
				{ '@type': 'Video', Format: 'AVC', HDR_Format: 'Dolby Vision' },
				{ '@type': 'Audio', Language: 'eng' },
				{ '@type': 'Audio', Language: 'fr' },
				{ '@type': 'Audio', Language: 'en' },
				{ '@type': 'Text', Language: 'por-br' },
				{ '@type': 'Text', Language: 'fra' },
				{ '@type': 'Text' },
			],
		},
	})
	await writeFile(join(env.PATH ?? '', 'mediainfo'), `#!/bin/sh\n[ "$1" = "--Output=JSON" ] || exit 1\nprintf '%s' '${output}'\n`, {
		mode: 0o700,
	})
	const expected = {
		videoCodecs: ['H265', 'AV1', 'H264'],
		hdr: ['DVP8', 'HDR10+', 'HDR10', 'DV5', 'DV'],
		audio: ['en', 'fr'],
		subtitles: ['pt-BR', 'fr', 'und'],
	}
	const movieFolder = 'Example Movie (2024)'
	const moviePath = `${movieFolder}/${movie}`
	const subtitle = `${movieFolder}/Example Movie.2024.fr.srt`
	await mkdir(join(movies, movieFolder))
	await rename(join(movies, movie), join(movies, moviePath))
	const database = new DatabaseSync(env.QWB_LIBRARY_DATABASE ?? '')
	database.prepare('UPDATE files SET path = ? WHERE root = ? AND path = ?').run(moviePath, 'movies', movie)
	const insert = database.prepare(
		'INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)'
	)
	insert.run('movies', subtitle, 10, '2026-01-01T00:00:00.000Z', '', 'unassociated', '[]')
	database.close()

	const start = await requestMediaInfo<LibraryStatus>('/refresh/mediainfo', 'POST', { root: 'movies' })
	expect(start).toMatchObject({ status: 202, result: { mediainfo: { running: true, root: 'movies' } } })
	await vi.waitFor(async () => {
		expect((await requestMediaInfo<MediaInfoRefreshStatus>('/mediainfo/refresh', 'GET')).result).toMatchObject({
			running: false,
			processed: 1,
			total: 1,
			failed: 0,
			skipped: 0,
			lastRefreshedAt: expect.any(String),
		})
	})
	const files = () => requestMediaInfo<LibraryFilePage>('/files?type=video', 'GET')
	expect((await files()).result?.files).toMatchObject([{ path: moviePath, mediaInfo: expected }])
	const titles = await requestMediaInfo<{ titles: { key: string }[] }>('/media/titles?kind=movie', 'GET')
	const key = titles.result?.titles[0]?.key
	expect(key).toBeTruthy()
	expect((await requestMediaInfo(`/media/titles/${key}`, 'GET')).result).toMatchObject({
		files: [{ path: moviePath, mediaInfo: expected }],
	})
	const params = new URLSearchParams({ root: 'movies', path: movieFolder })
	expect((await requestMediaInfo(`/folders/children?${params}`, 'GET')).result).toMatchObject({
		entries: expect.arrayContaining([
			expect.objectContaining({ file: expect.objectContaining({ path: moviePath, mediaInfo: expected }) }),
		]),
	})

	await service?.close()
	service = undefined
	expect((await files()).result?.files).toMatchObject([{ path: moviePath, mediaInfo: expected }])
	const second = await requestMediaInfo<LibraryStatus>('/refresh/mediainfo', 'POST', {})
	expect(second).toMatchObject({ status: 202 })
	await vi.waitFor(async () => {
		expect((await requestMediaInfo<MediaInfoRefreshStatus>('/mediainfo/refresh', 'GET')).result).toMatchObject({
			running: false,
			total: 1,
			skipped: 1,
		})
	})

	const changed = new DatabaseSync(env.QWB_LIBRARY_DATABASE ?? '')
	changed.prepare('UPDATE files SET modified_at = ? WHERE root = ? AND path = ?').run('2027-01-01T00:00:00.000Z', 'movies', moviePath)
	changed.close()
	expect((await files()).result?.files[0].mediaInfo).toBeUndefined()
})

it('limits a show, season, or episode MediaInfo refresh to its indexed video files', async () => {
	const showKey = 'tvdb_67'
	const title = 'Harbor Lights'
	const tvshows = join(scratch, 'tvshows')
	const paths = [`${title}/Harbor.Lights.S01E01.mkv`, `${title}/Harbor.Lights.S01E02.mkv`, `${title}/Harbor.Lights.S02E01.mkv`]
	await mkdir(join(tvshows, title), { recursive: true })
	const root = await lstat(tvshows, { bigint: true })
	const database = new DatabaseSync(env.QWB_LIBRARY_DATABASE ?? '')
	database
		.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
		.run('tvshows', JSON.stringify([tvshows, '/tvshows', null]), `${root.dev}:${root.ino}`, new Date().toISOString())
	const insert = database.prepare(
		'INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)'
	)
	for (const path of paths) {
		await writeFile(join(tvshows, path), movieContents)
		const file = await lstat(join(tvshows, path), { bigint: true })
		insert.run('tvshows', path, Number(file.size), file.mtime.toISOString(), '', 'unassociated', '[]')
	}
	await writeFile(join(tvshows, title, 'Harbor.Lights.S02E02.mkv'), movieContents)
	const entry = legacyShowFolder(paths[0])
	if (!entry) {
		throw new Error('TV show fixture has no observed group.')
	}
	const match = {
		metadata: { id: 67, title, year: null, slug: null, aliases: [] },
		episodes: [
			{ id: 101, season: 1, number: 1, title: 'The Departure', airDate: null },
			{ id: 102, season: 1, number: 2, title: 'The Return', airDate: null },
			{ id: 201, season: 2, number: 1, title: 'The Next Day', airDate: null },
		],
		checkedAt: Date.now(),
		candidates: [],
	}
	database.prepare('INSERT INTO media_matches (entry_key, match_json) VALUES (?, ?)').run(entry.key, JSON.stringify(match))
	database.close()
	const mediaTags = { videoCodecs: ['H265'], hdr: [], audio: [], subtitles: [] }
	const output = JSON.stringify({ media: { track: [{ '@type': 'Video', Format: 'HEVC' }] } })
	await writeFile(join(env.PATH ?? '', 'mediainfo'), `#!/bin/sh\n[ "$1" = "--Output=JSON" ] || exit 1\nprintf '%s' '${output}'\n`, {
		mode: 0o700,
	})

	const start = async (scope: object, total: number) => {
		expect(await requestMediaInfo<LibraryStatus>('/refresh/mediainfo', 'POST', { showKey, ...scope })).toMatchObject({
			status: 202,
			result: { mediainfo: { running: true, root: 'tvshows', scope: { showKey, ...scope } } },
		})
		await vi.waitFor(async () => {
			expect((await requestMediaInfo<MediaInfoRefreshStatus>('/mediainfo/refresh', 'GET')).result).toMatchObject({
				running: false,
				total,
				processed: total,
				skipped: 0,
				failed: 0,
				lastRefreshedAt: null,
			})
		})
	}
	const readTagged = async () => {
		const detail = (await requestMediaInfo<MediaTitleDetail>(`/media/titles/${showKey}`, 'GET')).result
		return detail?.files.filter((file) => file.mediaInfo).map(({ path, mediaInfo }) => ({ path, mediaInfo }))
	}
	await start({ episodeId: 102 }, 1)
	expect(await readTagged()).toEqual([{ path: paths[1], mediaInfo: mediaTags }])
	await start({ season: 1 }, 2)
	expect(await readTagged()).toEqual(paths.slice(0, 2).map((path) => ({ path, mediaInfo: mediaTags })))
	await start({}, 3)
	expect(await readTagged()).toEqual(paths.map((path) => ({ path, mediaInfo: mediaTags })))
	expect(await requestMediaInfo('/refresh/mediainfo', 'POST', { showKey, season: 3 })).toMatchObject({ status: 404 })
})

it('analyzes selected indexed files and folders without falling back to a global refresh', async () => {
	const extra = 'Nested/Another Movie.mkv'
	const tvshows = join(scratch, 'tvshows')
	await mkdir(tvshows)
	await mkdir(join(movies, 'Nested'))
	await Promise.all([
		writeFile(join(movies, extra), movieContents),
		writeFile(join(movies, 'Excluded.mkv'), movieContents),
		writeFile(join(tvshows, movie), movieContents),
	])
	const database = new DatabaseSync(env.QWB_LIBRARY_DATABASE ?? '')
	const root = await lstat(tvshows, { bigint: true })
	database
		.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
		.run('tvshows', JSON.stringify([tvshows, '/tvshows', null]), `${root.dev}:${root.ino}`, new Date().toISOString())
	const insert = database.prepare(
		'INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)'
	)
	const nested = await lstat(join(movies, extra), { bigint: true })
	insert.run('movies', extra, Number(nested.size), nested.mtime.toISOString(), '', 'unassociated', '[]')
	const episode = await lstat(join(tvshows, movie), { bigint: true })
	insert.run('tvshows', movie, Number(episode.size), episode.mtime.toISOString(), '', 'unassociated', '[]')
	database.close()

	const output = JSON.stringify({ media: { track: [{ '@type': 'Video', Format: 'AVC' }] } })
	await writeFile(join(env.PATH ?? '', 'mediainfo'), `#!/bin/sh\n[ "$1" = "--Output=JSON" ] || exit 1\nprintf '%s' '${output}'\n`, {
		mode: 0o700,
	})
	const targets = [
		{ root: 'movies', path: '' },
		{ root: 'movies', path: movie, kind: 'file' },
		{ root: 'movies', path: 'Excluded.mkv', kind: 'file' },
		{ root: 'tvshows', path: movie, kind: 'file' },
	]
	expect(await requestMediaInfo('/refresh/mediainfo', 'POST', { targets, root: 'movies' })).toMatchObject({ status: 400 })
	expect(await requestMediaInfo('/refresh/mediainfo', 'POST', { targets: [] })).toMatchObject({ status: 400 })
	expect(await requestMediaInfo('/refresh/mediainfo', 'POST', { targets })).toMatchObject({
		status: 202,
		result: { mediainfo: { running: true, root: null, total: 2 } },
	})
	await vi.waitFor(async () => {
		expect((await requestMediaInfo<MediaInfoRefreshStatus>('/mediainfo/refresh', 'GET')).result).toMatchObject({
			running: false,
			processed: 2,
			total: 2,
			failed: 0,
			skipped: 0,
			lastRefreshedAt: null,
		})
	})
	const { result } = await requestMediaInfo<LibraryFilePage>('/files?type=video', 'GET')
	expect(result?.files.filter(({ mediaInfo }) => mediaInfo).map(({ root, path }) => `${root}/${path}`)).toEqual([
		`movies/${movie}`,
		`tvshows/${movie}`,
	])
})

it('only probes newly indexed files and invalid or changed cached analyses across refreshes and a restart', async () => {
	const databasePath = join(scratch, 'media-cache.sqlite')
	const file = (path: string): MediaInfoIndexedFile => ({
		root: 'movies',
		path,
		rootIdentity: 'root',
		identity: path,
		size: 1024,
		modifiedAt: '2026-01-01T00:00:00Z',
	})
	const unchanged = file('unchanged.mkv')
	const changedIdentity = file('changed-identity.mkv')
	const changedRoot = file('changed-root.mkv')
	const changedSize = file('changed-size.mkv')
	const changedTime = file('changed-time.mkv')
	const invalidTags = file('invalid-tags.mkv')
	const reportOnly = file('report-only.mkv')
	const newlyIndexed = file('new.mkv')
	let files = [unchanged, changedIdentity, changedRoot, changedSize, changedTime, invalidTags]
	const tags = { videoCodecs: [], hdr: [], audio: [], subtitles: [] }
	const probe = vi.fn(async (_file: Pick<MediaInfoIndexedFile, 'root' | 'path'>) => tags)
	const createRefresh = (database: DatabaseSync) =>
		createMediaInfoRefresh({
			database,
			listFiles: () => files,
			currentFile: ({ root, path }) => files.find((entry) => entry.root === root && entry.path === path),
			probe,
		})
	const firstDatabase = new DatabaseSync(databasePath)
	const first = createRefresh(firstDatabase)
	try {
		first.start(null)
		await vi.waitFor(() => expect(first.status()).toMatchObject({ running: false, processed: files.length, skipped: 0, failed: 0 }))
		expect(probe).toHaveBeenCalledTimes(files.length)
		files.push(reportOnly)
		expect(first.save(reportOnly, { report: 'Saved text report with no tags' })).toBe(true)
		firstDatabase
			.prepare('UPDATE media_info_tags SET tags = ? WHERE root = ? AND path = ?')
			.run('invalid-json', 'movies', invalidTags.path)
	} finally {
		await first.close()
		firstDatabase.close()
	}
	const staleOrNew = [
		{ ...changedIdentity, identity: 'new-id' },
		{ ...changedRoot, rootIdentity: 'new-root' },
		{ ...changedSize, size: 2048 },
		{ ...changedTime, modifiedAt: '2026-01-02T00:00:00Z' },
		invalidTags,
		reportOnly,
		newlyIndexed,
	]
	files = [unchanged, ...staleOrNew]
	probe.mockClear()
	const restartedDatabase = new DatabaseSync(databasePath)
	const restarted = createRefresh(restartedDatabase)
	try {
		restarted.start(null)
		await vi.waitFor(() =>
			expect(restarted.status()).toMatchObject({
				running: false,
				total: files.length,
				processed: files.length,
				skipped: 1,
				failed: 0,
			})
		)
		expect(probe.mock.calls.map(([file]) => file.path)).toEqual(staleOrNew.map(({ path }) => path))
		expect(restarted.report(reportOnly)).toBe('Saved text report with no tags')
		probe.mockClear()
		restarted.start(null)
		await vi.waitFor(() =>
			expect(restarted.status()).toMatchObject({
				running: false,
				total: files.length,
				processed: files.length,
				skipped: files.length,
			})
		)
		expect(probe).not.toHaveBeenCalled()
	} finally {
		await restarted.close()
		restartedDatabase.close()
	}
})

it('does not re-probe a file when an on-demand analysis saves its tags during a busy retry', async () => {
	const database = new DatabaseSync(':memory:')
	const indexed: MediaInfoIndexedFile = {
		root: 'movies',
		path: movie,
		rootIdentity: 'root',
		identity: 'file',
		size: 1,
		modifiedAt: '2026-01-01T00:00:00Z',
	}
	const tags = { videoCodecs: ['AV1'], hdr: [], audio: [], subtitles: [] }
	const probe = vi.fn(() => {
		refresh.save(indexed, { tags })
		return Promise.reject(new MediaCatalogError(429, 'MediaInfo is busy.'))
	})
	const refresh = createMediaInfoRefresh({ database, listFiles: () => [indexed], currentFile: () => indexed, probe })
	try {
		refresh.start(null)
		await vi.waitFor(() => expect(refresh.status()).toMatchObject({ running: false, processed: 1, skipped: 1, failed: 0 }))
		expect(probe).toHaveBeenCalledTimes(1)
		expect(refresh.tags(indexed)).toEqual(tags)
	} finally {
		await refresh.close()
		database.close()
	}
})
