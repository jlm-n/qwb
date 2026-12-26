// @vitest-environment node

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LibraryAssociation, LibraryRootId } from '../src/types/library-inventory.ts'
import { createInventoryFolderChildren, createInventoryFolderSearch, readFolderQuery } from './library-file-search.ts'
import { createSnapshotSchema } from './library-snapshot.ts'

describe('cached folder inventory', () => {
	let scratch: string
	let database: DatabaseSync
	let folders: ReturnType<typeof createInventoryFolderSearch>

	beforeEach(() => {
		scratch = mkdtempSync(join(tmpdir(), 'qwb-cached-folders-'))
		const path = join(scratch, 'inventory.sqlite')
		database = new DatabaseSync(path)
		database.exec(`
			CREATE TABLE roots (id TEXT PRIMARY KEY);
			INSERT INTO roots (id) VALUES ('movies'), ('tvshows');
			CREATE TABLE files (
				root TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, modified_at TEXT NOT NULL,
				identity TEXT NOT NULL, association TEXT NOT NULL, torrents TEXT NOT NULL, stale INTEGER NOT NULL
			);
		`)
		createSnapshotSchema(database)
		const insert = database.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		const movieTorrent = JSON.stringify([{ hash: 'fixture-hash', name: 'Drama torrent' }])
		const fixture: [LibraryRootId, string, number, string, LibraryAssociation, string, number][] = [
			['movies', 'Collection/Drama.mkv', 400, '2026-03-20T12:00:00.000Z', 'linked', movieTorrent, 0],
			['movies', 'Collection/Drama.srt', 10, '2026-03-23T12:00:00.000Z', 'unassociated', '[]', 1],
			['movies', 'Collection/Scenes/Clip.mkv', 100, '2026-03-21T12:00:00.000Z', 'unknown', '[]', 0],
			['movies', 'Collection/Scenes/Deleted/Extra.mkv', 30, '2026-03-21T12:00:00.000Z', 'unknown', '[]', 0],
			['tvshows', 'Collection/Episode.mkv', 80, '2026-03-21T12:00:00.000Z', 'linked', '[]', 0],
			['tvshows', 'Loose.mkv', 60, '2026-03-21T12:00:00.000Z', 'unassociated', '[]', 0],
		]
		for (const [root, file, size, modified, association, torrents, stale] of fixture) {
			insert.run(root, file, size, modified, root + file, association, torrents, stale)
		}
		folders = createInventoryFolderSearch(database, path)
	})

	afterEach(() => {
		database.close()
		rmSync(scratch, { recursive: true, force: true })
	})

	function read(params: Record<string, string>, linksValid = true, staleRoots: ReadonlySet<LibraryRootId> = new Set()) {
		const query = readFolderQuery(new URLSearchParams(params))
		if (!query) {
			throw new Error('Invalid test query')
		}
		return folders.read(query, linksValid, staleRoots, AbortSignal.timeout(2000))
	}

	it('aggregates an entire subtree under its top-level folder and keeps loose files apart', async () => {
		expect(await read({ sort: 'size', direction: 'desc' })).toMatchObject({
			total: 3,
			folders: [
				{
					root: 'movies',
					path: 'Collection',
					size: 540,
					fileCount: 4,
					modifiedAt: '2026-03-23T12:00:00.000Z',
					association: 'mixed',
					counts: { linked: 1, unassociated: 1, unknown: 2 },
					stale: true,
				},
				{ root: 'tvshows', path: 'Collection', size: 80, fileCount: 1, association: 'linked', stale: false },
				{ root: 'tvshows', path: '', size: 60, fileCount: 1, association: 'unassociated', stale: false },
			],
		})
	})

	it('finds matching files by type and query but includes the whole matching folder in totals', async () => {
		const params = { root: 'movies', type: 'video', association: 'mixed' }
		const folder = { path: 'Collection', size: 540, fileCount: 4, counts: { linked: 1, unassociated: 1, unknown: 2 } }
		expect(await read({ ...params, q: 'Drama torrent' })).toMatchObject({ total: 1, folders: [folder] })
		expect(await read({ ...params, q: '/^Drama\\.mkv$' })).toMatchObject({ total: 1, folders: [folder] })
		expect(await read({ ...params, q: '/^Collection$' })).toMatchObject({ total: 1, folders: [folder] })
		expect(await read({ ...params, q: '/^Clip\\.mkv$' })).toMatchObject({ total: 1, folders: [folder] })
		expect(await read({ ...params, q: '/^Extra\\.mkv$' })).toMatchObject({ total: 1, folders: [folder] })
		expect(await read({ ...params, q: '/^Drama\\.srt$' })).toEqual({ total: 0, folders: [] })
		expect(await read({ ...params, q: 'Drama torrent' }, false)).toEqual({ total: 0, folders: [] })
	})

	it('sorts filtered groups before limiting rows and reports the total on an out-of-range page', async () => {
		const params = { q: '/(Drama|Episode|Loose)', sort: 'size', direction: 'desc', limit: '1' }
		expect(await read({ ...params, offset: '1' })).toMatchObject({ total: 3, folders: [{ root: 'tvshows', path: 'Collection' }] })
		expect(await read({ ...params, offset: '9' })).toEqual({ total: 3, folders: [] })
		expect(await read({ root: 'tvshows', association: 'unknown' }, false, new Set(['tvshows']))).toMatchObject({
			total: 2,
			folders: [{ counts: { linked: 0, unassociated: 0, unknown: 1 }, stale: true }, { stale: true }],
		})
	})

	it('returns all matching root folders for explicit text and regex All queries while keeping numeric limits', async () => {
		const insert = database.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		const modifiedAt = '2026-03-20T12:00:00.000Z'
		const count = 205
		const paths = Array.from({ length: count }, (_, index) => `Batch Top ${String(index + 1).padStart(3, '0')}`)
		for (const [index, path] of paths.entries()) {
			insert.run('tvshows', `${path}/Episode.mkv`, index + 1, modifiedAt, path, 'unassociated', '[]', 0)
		}
		insert.run('movies', 'Batch Top 999/Movie.mkv', 300, modifiedAt, 'ignored root', 'unassociated', '[]', 0)
		const params = { root: 'tvshows', type: 'video', association: 'unassociated', sort: 'size', direction: 'desc' }
		const results = await Promise.all([
			read({ ...params, limit: 'all', offset: '0', q: 'Batch Top' }),
			read({ ...params, limit: 'all', q: '/^Batch Top [0-9]+$' }),
			read({ ...params, q: 'Batch Top' }),
			read({ ...params, limit: '200', q: 'Batch Top' }),
		])

		const orderedPaths = [...paths].reverse()
		const expectedLimits = [count, count, 50, 200]
		for (const [index, result] of results.entries()) {
			expect(result.total).toBe(count)
			expect(result.folders.map(({ path }) => path)).toEqual(orderedPaths.slice(0, expectedLimits[index]))
		}
		for (const limit of ['-1', 'Infinity', '0', '201']) {
			expect(readFolderQuery(new URLSearchParams({ limit }))).toBeUndefined()
		}
		expect(readFolderQuery(new URLSearchParams({ limit: 'all', offset: '1' }))).toBeUndefined()
	})

	it('pages only immediate child folders and direct files, while child folders summarize all descendants', () => {
		const children = createInventoryFolderChildren(database)
		const staleRoots = new Set<LibraryRootId>(['movies'])
		expect(children.read('movies', 'Collection', 0, 1, true, staleRoots)).toMatchObject({
			total: 3,
			entries: [
				{
					kind: 'folder',
					folder: {
						path: 'Collection/Scenes',
						size: 130,
						fileCount: 2,
						association: 'unknown',
						counts: { linked: 0, unassociated: 0, unknown: 2 },
						stale: true,
					},
				},
			],
		})
		expect(children.read('movies', 'Collection', 1, 2, true, staleRoots)).toMatchObject({
			total: 3,
			entries: [
				{ kind: 'file', file: { path: 'Collection/Drama.mkv', association: 'linked' } },
				{ kind: 'file', file: { path: 'Collection/Drama.srt', association: 'unassociated' } },
			],
		})
		expect(children.read('movies', 'Collection/Scenes', 0, 20, true, staleRoots)).toMatchObject({
			total: 2,
			entries: [
				{ kind: 'folder', folder: { path: 'Collection/Scenes/Deleted', size: 30, fileCount: 1 } },
				{ kind: 'file', file: { path: 'Collection/Scenes/Clip.mkv', association: 'unknown' } },
			],
		})
		expect(children.read('movies', 'Collection/Scenes/Deleted', 0, 20, true, staleRoots)).toMatchObject({
			total: 1,
			entries: [{ kind: 'file', file: { path: 'Collection/Scenes/Deleted/Extra.mkv' } }],
		})
		expect(children.read('movies', 'Collection', 7, 1, true, staleRoots)).toEqual({ total: 3, entries: [] })
		expect(children.read('tvshows', '', 0, 20, true, staleRoots)).toMatchObject({
			total: 1,
			entries: [{ kind: 'file', file: { path: 'Loose.mkv' } }],
		})
	})

	it('scopes child lookups to an exact path even with SQL wildcard characters', () => {
		const insert = database.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		const date = '2026-03-20T12:00:00.000Z'
		for (const path of ['A%_/Episode.mkv', 'A%_ Extra/Episode.mkv', 'A%_2/Episode.mkv', 'A*_/Episode.mkv']) {
			insert.run('movies', path, 1, date, path, 'unassociated', '[]', 0)
		}
		const children = createInventoryFolderChildren(database)
		expect(children.read('movies', 'A%_', 0, 10, true, new Set())).toMatchObject({
			total: 1,
			entries: [{ kind: 'file', file: { path: 'A%_/Episode.mkv' } }],
		})
	})
})
