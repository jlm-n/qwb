// @vitest-environment node

import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LibraryFilePage, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MediaInfoRefreshStatus } from '../src/types/media-info.ts'
import { createLibraryService } from './library-service.ts'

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
			.run('movies', movie, Number(file.size), date, `${file.dev}:${file.ino}`, 'unassociated', '[]')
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
	expect(result).toEqual({ status: 200, result: { name: movie, text: `General\nComplete name : ${movie}\n${movieContents}` } })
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
		result: { name: 'Second.wav', text: `General\nComplete name : Second.wav\n${movieContents}` },
	})
	expect(paths.map((url) => url.pathname + url.search)).toEqual([
		`/client/api/v2/torrents/info?hashes=${hash}`,
		`/client/api/v2/torrents/files?hash=${hash}`,
	])
	expect(await probe({ kind: 'torrent', hash, index: 1 })).toMatchObject({ status: 404 })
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
	const subtitle = 'Example Movie.2024.fr.srt'
	const database = new DatabaseSync(env.QWB_LIBRARY_DATABASE ?? '')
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
	expect((await files()).result?.files).toMatchObject([{ path: movie, mediaInfo: expected }])
	const titles = await requestMediaInfo<{ titles: { key: string }[] }>('/media/titles?kind=movie', 'GET')
	const key = titles.result?.titles[0]?.key
	expect(key).toBeTruthy()
	expect((await requestMediaInfo(`/media/titles/${key}`, 'GET')).result).toMatchObject({ files: [{ path: movie, mediaInfo: expected }] })
	expect((await requestMediaInfo('/folders/children?root=movies&path=', 'GET')).result).toMatchObject({
		entries: expect.arrayContaining([expect.objectContaining({ file: expect.objectContaining({ path: movie, mediaInfo: expected }) })]),
	})

	await service?.close()
	service = undefined
	expect((await files()).result?.files).toMatchObject([{ path: movie, mediaInfo: expected }])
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
	changed.prepare('UPDATE files SET modified_at = ? WHERE root = ? AND path = ?').run('2027-01-01T00:00:00.000Z', 'movies', movie)
	changed.close()
	expect((await files()).result?.files[0].mediaInfo).toBeUndefined()
})
