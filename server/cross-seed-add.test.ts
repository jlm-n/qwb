// @vitest-environment node

import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TorrentAddOutcome, TorrentAddPreview, TrackerSearchResponse } from '../src/types/library-acquisition.ts'
import { createLibraryService } from './library-service.ts'

const sourceHash = 'a'.repeat(40)
const candidateHash = 'b'.repeat(40)
const releaseName = 'The.Show.2025.1080p-GROUP'
const releaseFile = `${releaseName}.mkv`
const sourcePath = '/remote/library/Original Folder'
const outerFolder = 'Candidate Package'
const qbUrl = new URL('http://qbittorrent.example/qb/')
const rssToken = 'fixture-rss-token'
const sourceMembers = [
	{ name: releaseFile, size: 20, progress: 1, priority: 1 },
	{ name: 'readme.txt', size: 4, progress: 1, priority: 1 },
]
const totalSize = 24
type Service = ReturnType<typeof createLibraryService>

async function post<T>(service: Service, url: string, data: object): Promise<{ status: number; body: T }> {
	let status = 0
	let serialized = ''
	const response = {
		writeHead(code: number) {
			status = code
		},
		end(payload: string) {
			serialized = payload
		},
	}
	const input = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
		method: 'POST',
		url,
		headers: { 'content-type': 'application/json' },
	})
	await service.handle(input as IncomingMessage, response as unknown as ServerResponse)
	return { status, body: JSON.parse(serialized) as T }
}

function trackerResponse(url: URL) {
	if (url.pathname.endsWith(rssToken)) {
		return new Response('d4:infodee')
	}
	if (url.pathname !== '/api/torrents/filter') {
		throw new Error('Unexpected tracker fixture endpoint')
	}
	return Response.json({
		data: [
			{
				id: 42,
				attributes: {
					name: releaseName,
					size: totalSize,
					info_hash: candidateHash,
					details_link: 'https://blutopia.cc/torrents/42',
					download_link: `https://blutopia.cc/torrents/download/42.${rssToken}`,
				},
			},
		],
	})
}

function installQbittorrentFixture() {
	const candidate = {
		installed: false,
		recheckState: 'checkingUP',
		state: 'stoppedUP',
		savePath: sourcePath,
		progress: 1,
		files: sourceMembers,
		inlineFiles: true,
		inlineFilesAfterRecheck: true,
		shareLimitAction: 'Stop',
		manifest: sourceMembers.map(({ name, size }) => ({ path: `${outerFolder}/${name}`, length: size })),
	}
	const actions: string[] = []
	const uploads: Record<string, FormDataEntryValue>[] = []
	const rechecked: (string | null)[] = []
	const started: (string | null)[] = []
	const preferences = { incomplete_files_ext: false, preallocate_all: false, merge_trackers: false }
	const trackers = [{ url: 'https://announce.aither.cc/fixture-source-passkey/announce' }]
	let lastSourceConfirmed = true

	function sourceRow() {
		return {
			hash: sourceHash,
			name: releaseName,
			size: totalSize,
			total_size: totalSize,
			progress: lastSourceConfirmed ? 1 : 0.9,
			amount_left: lastSourceConfirmed ? 0 : 5,
			completed: lastSourceConfirmed ? totalSize : totalSize - 5,
			save_path: sourcePath,
			download_path: '',
			content_path: sourcePath,
			root_path: '',
			state: 'uploading',
			auto_tmm: false,
			has_metadata: true,
			tracker: 'https://announce.aither.cc/fixture-source-passkey/announce',
			trackers,
			files: sourceMembers,
		}
	}

	function candidateRow() {
		const complete = candidate.progress === 1
		return {
			hash: candidateHash,
			save_path: candidate.savePath,
			download_path: '',
			content_path: candidate.savePath,
			root_path: '',
			progress: candidate.progress,
			amount_left: complete ? 0 : 6,
			completed: complete ? totalSize : totalSize - 6,
			total_size: totalSize,
			auto_tmm: false,
			share_limit_action: candidate.shareLimitAction,
			has_metadata: true,
			state: candidate.state,
			files: candidate.inlineFiles ? candidate.files : undefined,
		}
	}

	function torrentsInfo(url: URL) {
		const hash = url.searchParams.get('hashes')
		if (!hash) {
			return Response.json(url.searchParams.get('filter') === 'completed' ? [sourceRow()] : [])
		}
		if (hash === sourceHash) {
			return Response.json([sourceRow()])
		}
		if (hash !== candidateHash) {
			throw new Error('Unexpected fixture torrent ID')
		}
		return Response.json(candidate.installed ? [candidateRow()] : [])
	}

	function mutate(action: string, body: RequestInit['body']) {
		switch (action) {
			case 'add': {
				uploads.push(Object.fromEntries((body as FormData).entries()))
				candidate.installed = true
				actions.push(action)
				return Response.json({ success_count: 1, added_torrent_ids: [candidateHash] })
			}
			case 'recheck': {
				rechecked.push((body as URLSearchParams).get('hashes'))
				candidate.state = candidate.recheckState
				candidate.inlineFiles = candidate.inlineFilesAfterRecheck
				actions.push(action)
				return new Response(null)
			}
			case 'start': {
				started.push((body as URLSearchParams).get('hashes'))
				actions.push(action)
				return new Response(null)
			}
			default:
				throw new Error(`Unexpected fixture action: ${action}`)
		}
	}

	function respond(input: URL | string, init?: RequestInit): Response {
		const url = new URL(input)
		if (url.hostname === 'blutopia.cc') {
			return trackerResponse(url)
		}
		if (url.hostname !== qbUrl.hostname) {
			throw new Error('Unmocked fixture host')
		}
		if (url.pathname === '/qb/api/v2/app/preferences') {
			return Response.json(preferences)
		}
		const endpoint = url.pathname.slice('/qb/api/v2/torrents/'.length)
		switch (endpoint) {
			case 'info':
				return torrentsInfo(url)
			case 'files':
				return Response.json(url.searchParams.get('hash') === sourceHash ? sourceMembers : candidate.files)
			case 'trackers':
				return Response.json(trackers)
			case 'parseMetadata':
				return Response.json([{ hash: candidateHash, info: { files: candidate.manifest } }])
			default:
				return mutate(endpoint, init?.body)
		}
	}

	vi.stubGlobal(
		'fetch',
		vi.fn((input: URL | string, init?: RequestInit) => Promise.resolve(respond(input, init)))
	)
	return {
		actions,
		candidate,
		preferences,
		uploads,
		rechecked,
		started,
		trackers,
		invalidateSource() {
			lastSourceConfirmed = false
		},
	}
}

describe('Cross-seed add API', () => {
	let scratch: string
	let service: Service
	let fixture: ReturnType<typeof installQbittorrentFixture>

	function libraryService() {
		return createLibraryService(qbUrl, 'fixture-qb-api-token', {
			QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tvshows'),
			QWB_LIBRARY_MOVIES_DIR: join(scratch, 'movies'),
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
			QWB_AITHER_TOKEN: 'fixture-aither-api-token',
			QWB_BLUTOPIA_TOKEN: 'fixture-blutopia-api-token',
		})
	}

	beforeEach(async () => {
		scratch = await mkdtemp(join(tmpdir(), 'qwb-cross-seed-add-'))
		fixture = installQbittorrentFixture()
		service = libraryService()
	})

	afterEach(async () => {
		await service?.close()
		vi.unstubAllGlobals()
		await rm(scratch, { recursive: true, force: true })
	})

	async function preview() {
		const search = await post<TrackerSearchResponse>(service, '/media/tracker-search', {
			target: { kind: 'cross-seed', hash: sourceHash },
		})
		const resultId = search.body.releases?.[0]?.id
		if (search.status !== 200 || !resultId) {
			throw new Error(`The mock search didn't return a candidate (HTTP ${search.status})`)
		}
		return post<TorrentAddPreview>(service, '/media/add-previews', { resultId })
	}

	function add(previewId: string) {
		return post<TorrentAddOutcome>(service, '/media/adds', { previewId })
	}

	it('cross-seeds with the incomplete-file extension enabled and starts only after verification', async () => {
		fixture.preferences.incomplete_files_ext = true
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		expect(prepared.body).toMatchObject({
			savePath: sourcePath,
			paths: sourceMembers.map(({ name }) => `${sourcePath}/${name}`),
			existing: false,
		})
		expect(fixture.actions).toEqual([])

		const initial = await add(prepared.body.id)
		expect(initial.body).toMatchObject({ status: 'pending', hash: candidateHash, savePath: sourcePath })
		expect(fixture.actions).toEqual(['add', 'recheck'])
		expect((await add(prepared.body.id)).body.status).toBe('pending')
		expect(fixture.actions).toEqual(['add', 'recheck'])

		await service.close()
		service = libraryService()
		fixture.candidate.state = 'stoppedUP'
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		try {
			service.start()
			await vi.advanceTimersByTimeAsync(3_000)
			expect(fixture.actions).toEqual(['add', 'recheck', 'start'])
		} finally {
			vi.useRealTimers()
		}
		const completed = await add(prepared.body.id)
		expect(completed.body).toMatchObject({ status: 'added', hash: candidateHash, savePath: sourcePath })
		expect((await add(prepared.body.id)).body).toEqual(completed.body)
		expect(fixture.actions).toEqual(['add', 'recheck', 'start'])
		expect(fixture.uploads).toMatchObject([
			{
				savepath: sourcePath,
				stopped: 'true',
				autoTMM: 'false',
				useDownloadPath: 'false',
				contentLayout: 'NoSubfolder',
				shareLimitAction: 'Stop',
			},
		])
		expect(fixture.rechecked).toEqual([candidateHash])
		expect(fixture.started).toEqual([candidateHash])
	})

	it('can cross-seed a source already recorded as a QWB download', async () => {
		const files = sourceMembers.map(({ name }) => name)
		const record = {
			plan: {
				hash: sourceHash,
				savePath: sourcePath,
				contentLayout: 'Original',
				files,
				paths: files.map((name) => `${sourcePath}/${name}`),
				warnings: [],
			},
			clientDefaults: true,
			start: false,
			acknowledged: true,
			outcome: { status: 'added', hash: sourceHash, savePath: sourcePath },
		}
		const database = new DatabaseSync(join(scratch, 'inventory.sqlite'))
		try {
			database
				.prepare('INSERT INTO torrent_add_requests (id, hash, release_name, record) VALUES (?, ?, ?, ?)')
				.run('fixture-source-job', sourceHash, releaseName, JSON.stringify(record))
		} finally {
			database.close()
		}

		const prepared = await preview()
		expect(prepared.status).toBe(200)
		expect(await add(prepared.body.id)).toMatchObject({
			status: 200,
			body: { status: 'pending', hash: candidateHash, savePath: sourcePath },
		})
		expect(fixture.actions).toEqual(['add', 'recheck'])
	})

	it('rejects a matching filename with the wrong length before upload', async () => {
		fixture.candidate.manifest[0].length += 1
		const prepared = await preview()
		expect(prepared.status).toBe(409)
		expect(fixture.actions).toEqual([])
	})

	it.each([
		{ state: 'stoppedDL', progress: 0.75 },
		{ state: 'stoppedUP', progress: 1 },
	])('leaves the payload stopped if an individual file fails its recheck in $state', async ({ state, progress }) => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		expect((await add(prepared.body.id)).body.status).toBe('pending')
		fixture.candidate.state = state
		fixture.candidate.progress = progress
		fixture.candidate.files = sourceMembers.map((file, index) => ({ ...file, progress: index === 0 ? 0.7 : 1 }))

		const failed = await add(prepared.body.id)
		expect(failed.body).toMatchObject({ status: 'stopped', hash: candidateHash, savePath: sourcePath })
		expect(fixture.actions).toEqual(['add', 'recheck'])
	})

	it('leaves the candidate stopped if qBittorrent reports a different destination', async () => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		fixture.candidate.savePath = '/remote/changed'
		const failed = await add(prepared.body.id)
		expect(failed.body).toMatchObject({ status: 'stopped', hash: candidateHash })
		expect(fixture.actions).toEqual(['add'])
	})

	it('does not upload a candidate when the source has become incomplete after preview', async () => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		fixture.invalidateSource()
		const failed = await add(prepared.body.id)
		expect(failed.status).toBeGreaterThanOrEqual(400)
		expect(fixture.actions).toEqual([])
	})

	it('checks whether the selected tracker was added to the source after preview', async () => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		fixture.trackers.push({ url: 'https://announce.blutopia.cc/fixture-source-passkey/announce' })
		const failed = await add(prepared.body.id)
		expect(failed.status).toBe(409)
		expect(fixture.actions).toEqual([])
	})

	it('starts after a fast recheck reports an atomic complete payload', async () => {
		fixture.candidate.recheckState = 'stoppedUP'
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		expect((await add(prepared.body.id)).body.status).toBe('added')
		expect(fixture.actions).toEqual(['add', 'recheck', 'start'])
	})

	it('does not start when the completed torrent and files need separate requests', async () => {
		fixture.candidate.recheckState = 'stoppedUP'
		fixture.candidate.inlineFilesAfterRecheck = false
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		expect(['pending', 'stopped']).toContain((await add(prepared.body.id)).body.status)
		expect(fixture.actions).toEqual(['add', 'recheck'])
	})

	it('refuses to upload when disk preallocation is enabled after preview', async () => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		fixture.preferences.preallocate_all = true
		const failed = await add(prepared.body.id)
		expect(failed.status).toBe(409)
		expect(failed.body).toMatchObject({ error: expect.stringContaining('preallocation') })
		expect(fixture.actions).toEqual([])
	})

	it('rejects a partial-download filename with the incomplete-file extension enabled', async () => {
		fixture.preferences.incomplete_files_ext = true
		fixture.candidate.manifest[0].path += '.!qB'
		const prepared = await preview()
		expect(prepared.status).toBe(409)
		expect(prepared.body).toMatchObject({ error: expect.stringContaining('partial download') })
		expect(fixture.actions).toEqual([])
	})

	it('keeps the cross-seed stopped if qBittorrent reports a deleting share-limit action', async () => {
		const prepared = await preview()
		expect(prepared.status).toBe(200)
		fixture.candidate.shareLimitAction = 'RemoveWithContent'
		const result = await add(prepared.body.id)
		expect(result.body.status).toBe('stopped')
		expect(result.body.message).toContain('share-limit action to Stop')
		expect(fixture.actions).toEqual(['add'])
	})
})
