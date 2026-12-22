// @vitest-environment node

import { mkdir, mkdtemp, opendir, realpath, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { StoragePreview } from '../src/types/storage-preview.ts'
import { createInventoryRefreshStore } from './library-refresh-store.ts'
import { createLibraryService } from './library-service.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
	const filesystem = await importOriginal<typeof import('node:fs/promises')>()
	return { ...filesystem, opendir: vi.fn(filesystem.opendir) }
})

vi.mock('./storage-preview-volumes.ts', async (importOriginal) => {
	const volumes = await importOriginal<typeof import('./storage-preview-volumes.ts')>()
	return {
		...volumes,
		storagePreviewVolumeReader: (config: ReturnType<typeof volumes.readStoragePreviewVolumes>) => async () =>
			config.map(({ id, role, label, torrentPath, reserveBytes }) => ({
				id,
				role,
				label,
				torrentPath,
				reserveBytes,
				capacityId: id,
				availableBytes: 1_000,
			})),
	}
})

async function preview(service: ReturnType<typeof createLibraryService>, method = 'GET') {
	let body = ''
	const writeHead = vi.fn()
	const response = {
		writeHead,
		end: (json: string) => {
			body = json
		},
	}
	await service.handle({ method, url: '/storage/preview' } as IncomingMessage, response as unknown as ServerResponse)
	return { status: writeHead.mock.calls[0]?.[0], body: JSON.parse(body) as StoragePreview }
}

afterEach(() => vi.unstubAllGlobals())

it('plans from saved manifests and file rows without reading media directories or requesting qBittorrent', async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-storage-preview-'))
	const target = new URL('http://127.0.0.1:8080')
	const databasePath = join(scratch, 'inventory.sqlite')
	const cache = join(scratch, 'cache')
	const tv = join(cache, 'tv')
	const movies = join(scratch, 'movies')
	const env = {
		QWB_LIBRARY_TVSHOWS_DIR: tv,
		QWB_LIBRARY_TVSHOWS_QBITTORRENT_PATH: '/incoming/tv',
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		QWB_STORAGE_PREVIEW_VOLUMES: JSON.stringify([
			{ id: 'cache', label: 'Cache', role: 'source', path: cache, torrentPath: '/incoming', reserveBytes: 0 },
			{ id: 'disk', label: 'Disk', role: 'target', path: join(scratch, 'disk'), torrentPath: '/archive', reserveBytes: 10 },
		]),
	}
	const queryQb = vi.fn(() => {
		throw new Error('Unexpected qBittorrent call')
	})
	vi.stubGlobal('fetch', queryQb)
	vi.mocked(opendir).mockClear()
	let service = createLibraryService(target, 'fixture', env)
	try {
		expect(await preview(service)).toMatchObject({ status: 200, body: { status: 'inventory-unavailable' } })
		await service.close()

		const at = new Date().toISOString()
		const hash = 'a'.repeat(40)
		const direct = { hash, name: 'Indexed torrent', index: 0, priority: 1, progress: 1 }
		const missing = { ...direct, hash: 'b'.repeat(40), name: 'Unindexed torrent' }
		const database = new DatabaseSync(databasePath)
		try {
			database
				.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
				.run('tvshows', JSON.stringify([tv, '/incoming/tv', null]), '1:1', at)
			database
				.prepare('INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)')
				.run('tvshows', 'indexed.mkv', 80, at, '', 'linked', JSON.stringify([{ ...direct, evidence: 'path' }]))
			createInventoryRefreshStore(database).writeTorrents(target.origin, {
				lastRefreshedAt: at,
				error: null,
				inventory: {
					complete: true,
					members: [
						{ ...direct, path: '/incoming/tv/indexed.mkv', size: 80 },
						{ ...missing, path: '/incoming/tv/unindexed.mkv', size: 50 },
					],
				},
			})
		} finally {
			database.close()
		}

		service = createLibraryService(target, 'fixture', env)
		const result = await preview(service)
		expect(result).toMatchObject({
			status: 200,
			body: {
				status: 'ready',
				inventory: { torrentsAt: at, filesystemAt: at },
				totals: { reclaimableBytes: 80, blockedBytes: 0, unknownBytes: 50 },
			},
		})
		expect(result.body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: 'Indexed torrent', targetId: 'disk', reasons: [] }),
				expect.objectContaining({ name: 'Unindexed torrent', targetId: null, reasons: ['unverified-files'] }),
			])
		)
		expect((await preview(service, 'POST')).status).toBe(404)
		expect(queryQb).not.toHaveBeenCalled()
		expect(opendir).not.toHaveBeenCalled()
	} finally {
		await service.close()
		await rm(scratch, { recursive: true, force: true })
	}
})

it('attributes saved Unraid media paths to the SSD only when the visible backing branch agrees', async () => {
	const scratch = await realpath(await mkdtemp(join(tmpdir(), 'qwb-unraid-storage-preview-')))
	const target = new URL('http://127.0.0.1:8080')
	const databasePath = join(scratch, 'inventory.sqlite')
	const cache = join(scratch, 'cache')
	const movies = join(scratch, 'movies')
	const bin = join(scratch, 'bin')
	await Promise.all([mkdir(join(cache, 'movies'), { recursive: true }), mkdir(movies), mkdir(bin)])
	await writeFile(
		join(bin, 'getfattr'),
		`#!/bin/sh
for path do :; done
case "$path" in
  */ssd.mkv) printf cache ;;
  */hidden-copy.mkv) printf disk5 ;;
  *) exit 1 ;;
esac`,
		{ mode: 0o700 }
	)
	const paths = ['ssd.mkv', 'hidden-copy.mkv', 'disk5-only.mkv']
	for (const path of paths) {
		await writeFile(join(movies, path), Buffer.alloc(80))
	}
	for (const path of paths.slice(0, 2)) {
		await writeFile(join(cache, 'movies', path), Buffer.alloc(80))
	}
	const env = {
		PATH: bin,
		QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tv'),
		QWB_LIBRARY_MOVIES_DIR: movies,
		QWB_LIBRARY_DATABASE: databasePath,
		QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
		QWB_STORAGE_PREVIEW_VOLUMES: JSON.stringify([
			{ id: 'cache', label: 'Cache', role: 'source', path: cache, unraidDevice: 'cache', reserveBytes: 0 },
			{ id: 'disk', label: 'Disk 16', role: 'target', path: join(scratch, 'disk'), torrentPath: '/archive/disk16', reserveBytes: 10 },
		]),
	}
	const queryQb = vi.fn(() => {
		throw new Error('Unexpected qBittorrent call')
	})
	vi.stubGlobal('fetch', queryQb)
	vi.mocked(opendir).mockClear()
	let service = createLibraryService(target, 'fixture', env)
	try {
		await service.close()
		const at = new Date().toISOString()
		const members = paths.map((path, index) => ({
			hash: String(index + 1).repeat(40),
			name: path,
			path: `/movies/${path}`,
			index: 0,
			priority: 1,
			progress: 1,
			size: 80,
		}))
		const database = new DatabaseSync(databasePath)
		try {
			database
				.prepare('INSERT INTO roots (id, configuration, identity, last_scan_at) VALUES (?, ?, ?, ?)')
				.run('movies', JSON.stringify([movies, '/movies', null]), '1:1', at)
			const insert = database.prepare(
				'INSERT INTO files (root, path, size, modified_at, identity, association, torrents) VALUES (?, ?, ?, ?, ?, ?, ?)'
			)
			for (const member of members) {
				insert.run('movies', member.name, member.size, at, '', 'linked', JSON.stringify([{ ...member, evidence: 'path' }]))
			}
			createInventoryRefreshStore(database).writeTorrents(target.origin, {
				lastRefreshedAt: at,
				error: null,
				inventory: { complete: true, members },
			})
		} finally {
			database.close()
		}

		service = createLibraryService(target, 'fixture', env)
		const { status, body } = await preview(service)
		expect(status).toBe(200)
		expect(body.unraid).toEqual({ checkedPaths: 3, totalPaths: 3, complete: true })
		expect(body.totals).toEqual({ reclaimableBytes: 80, blockedBytes: 0, unknownBytes: 80 })
		expect(body.items).toHaveLength(2)
		expect(body.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: 'ssd.mkv', targetId: 'disk', reasons: [] }),
				expect.objectContaining({ name: 'hidden-copy.mkv', targetId: null, reasons: ['unraid-location-unverified'] }),
			])
		)
		expect(queryQb).not.toHaveBeenCalled()
		expect(opendir).not.toHaveBeenCalled()
	} finally {
		await service.close()
		await rm(scratch, { recursive: true, force: true })
	}
})
