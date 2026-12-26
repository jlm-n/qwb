// @vitest-environment node

import { mkdirSync, renameSync } from 'node:fs'
import { link, mkdir, mkdtemp, opendir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type LibraryRoot, reconcileFiles, scanLibrarySubfolders, scanRoot } from './library-files.ts'
import type { TorrentInventory } from './qbittorrent-inventory.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
	const filesystem = await importOriginal<typeof import('node:fs/promises')>()
	return { ...filesystem, opendir: vi.fn(filesystem.opendir) }
})

function member(overrides: Partial<TorrentInventory['members'][number]> = {}): TorrentInventory['members'][number] {
	return {
		hash: 'torrent-a',
		name: 'Season',
		index: 0,
		path: '/tvshows/Season/episode.mkv',
		progress: 1,
		priority: 1,
		size: 5,
		...overrides,
	}
}

describe('media file inventory', () => {
	let scratch: string
	let tv: LibraryRoot
	let movies: LibraryRoot

	beforeEach(async () => {
		scratch = await mkdtemp(join(tmpdir(), 'qwb-library-files-'))
		tv = { id: 'tvshows', localPath: join(scratch, 'shows'), torrentPath: '/tvshows' }
		movies = { id: 'movies', localPath: join(scratch, 'films'), torrentPath: '/movies' }
		await Promise.all([mkdir(join(tv.localPath, 'Season'), { recursive: true }), mkdir(movies.localPath)])
	})

	afterEach(async () => {
		vi.mocked(opendir).mockReset()
		await rm(scratch, { recursive: true, force: true })
	})

	it('keeps both torrents for a cross-seeded file and identifies independent files by root', async () => {
		await Promise.all([
			writeFile(join(tv.localPath, 'Season', 'episode.mkv'), 'movie'),
			writeFile(join(movies.localPath, 'episode.mkv'), 'movie'),
		])
		const onFileFound = vi.fn()
		const onMemberChecked = vi.fn()
		const [tvSnapshot, movieSnapshot] = await Promise.all([
			scanRoot(tv, undefined, onFileFound),
			scanRoot(movies, undefined, onFileFound),
		])
		expect(onFileFound).toHaveBeenCalledTimes(2)
		const rows = await reconcileFiles(
			[
				{ root: tv, snapshot: tvSnapshot, stale: false },
				{ root: movies, snapshot: movieSnapshot, stale: false },
			],
			[tv, movies],
			{
				complete: true,
				members: [member(), member({ hash: 'torrent-b', index: 2 }), member({ path: '/tvshows-other/episode.mkv' })],
			},
			onMemberChecked
		)
		expect(onMemberChecked).toHaveBeenCalledTimes(3)
		expect(rows).toEqual([
			expect.objectContaining({
				path: 'Season/episode.mkv',
				root: 'tvshows',
				association: 'linked',
				torrents: [
					expect.objectContaining({ hash: 'torrent-a', index: 0, evidence: 'path' }),
					expect.objectContaining({ hash: 'torrent-b', index: 2, evidence: 'path' }),
				],
			}),
			expect.objectContaining({ path: 'episode.mkv', root: 'movies', association: 'unassociated', torrents: [] }),
		])
	})

	it('uses a visible seeding directory to verify hardlinks and skips symlinked directories and files', async () => {
		const seededPath = join(scratch, 'seeding', 'video.mkv')
		await mkdir(join(scratch, 'seeding'))
		await writeFile(seededPath, 'movie')
		await symlink('loop', join(scratch, 'seeding', 'loop'), 'dir')
		await link(seededPath, join(movies.localPath, 'renamed.mkv'))
		await symlink(seededPath, join(movies.localPath, 'symlink.mkv'))
		await symlink(join(scratch, 'seeding'), join(movies.localPath, 'other-directory'), 'dir')
		const onFileFound = vi.fn()
		const onMemberChecked = vi.fn()
		const snapshot = await scanRoot(movies, undefined, onFileFound)
		expect(onFileFound).toHaveBeenCalledTimes(1)
		const rows = await reconcileFiles(
			[{ root: movies, snapshot, stale: false }],
			[
				movies,
				{ localPath: scratch, torrentPath: '/downloads' },
				{ localPath: join(scratch, 'seeding'), torrentPath: '/downloads/active' },
			],
			{
				complete: true,
				members: [member({ path: '/downloads/active/video.mkv' }), member({ path: '/downloads/active/loop/unreadable.mkv' })],
			},
			onMemberChecked
		)
		expect(onMemberChecked).toHaveBeenCalledTimes(2)
		expect(rows).toEqual([
			expect.objectContaining({
				path: 'renamed.mkv',
				association: 'linked',
				torrents: [expect.objectContaining({ evidence: 'hardlink' })],
			}),
		])
		await rename(join(scratch, 'seeding'), join(scratch, 'seeding-offline'))
		const unavailable = await reconcileFiles(
			[{ root: movies, snapshot, stale: false }],
			[movies, { localPath: join(scratch, 'seeding'), torrentPath: '/downloads/active' }],
			{ complete: true, members: [member({ path: '/downloads/active/video.mkv' })] }
		)
		expect(unavailable).toMatchObject([{ path: 'renamed.mkv', association: 'unknown', torrents: [] }])
	})

	it('marks unconfirmed associations unknown when a source is stale or qBittorrent inventory is incomplete', async () => {
		await writeFile(join(tv.localPath, 'Season', 'episode.mkv'), 'movie')
		const snapshot = await scanRoot(tv)
		await rename(tv.localPath, `${tv.localPath}-offline`)
		await mkdir(tv.localPath)
		await expect(scanRoot(tv, snapshot.identity)).rejects.toThrow('Library root identity changed')
		const staleRows = await reconcileFiles([{ root: tv, snapshot, stale: true }], [tv], { complete: true, members: [] })
		expect(staleRows).toEqual([expect.objectContaining({ association: 'unknown', stale: true })])
		const incompleteRows = await reconcileFiles([{ root: tv, snapshot, stale: false }], [tv], { complete: false, members: [] })
		expect(incompleteRows).toEqual([expect.objectContaining({ association: 'unknown', stale: false })])
	})

	it('validates a mount marker and allows a marked remount', async () => {
		tv.marker = '.qwb-root'
		await expect(scanRoot(tv)).rejects.toThrow()
		await writeFile(join(tv.localPath, tv.marker), '')
		const onFileFound = vi.fn()
		const snapshot = await scanRoot(tv, undefined, onFileFound)
		expect(onFileFound).not.toHaveBeenCalled()
		expect(snapshot.files).toEqual([])
		await rename(tv.localPath, `${tv.localPath}-offline`)
		await mkdir(tv.localPath)
		await writeFile(join(tv.localPath, tv.marker), '')
		await expect(scanLibrarySubfolders(tv, ['Season'], snapshot.identity)).rejects.toThrow('Library root identity changed')
		await expect(scanRoot(tv, snapshot.identity)).resolves.toEqual({
			identity: expect.not.stringMatching(snapshot.identity),
			files: [],
		})
	})

	it('revalidates a changed device from cached files before a full or scoped scan', async () => {
		const episode = 'Season/episode.mkv'
		await writeFile(join(tv.localPath, episode), 'movie')
		const snapshot = await scanRoot(tv)
		const [device, inode] = snapshot.identity.split(':')
		const previousIdentity = `${BigInt(device) + 1n}:${inode}`
		const samples = vi.fn(() => snapshot.files)
		await expect(scanRoot(tv, previousIdentity, undefined, samples)).resolves.toEqual(snapshot)

		vi.mocked(opendir).mockClear()
		await expect(scanLibrarySubfolders(tv, ['Season'], previousIdentity, undefined, samples)).resolves.toEqual(snapshot)
		expect(vi.mocked(opendir).mock.calls.map(([path]) => path)).toEqual([await realpath(join(tv.localPath, 'Season'))])
		expect(samples).toHaveBeenCalledTimes(2)
	})

	it('keeps blocking a device change when the saved root or file evidence cannot be verified', async () => {
		const episode = join(tv.localPath, 'Season', 'episode.mkv')
		await writeFile(episode, 'movie')
		const snapshot = await scanRoot(tv)
		const [device, inode] = snapshot.identity.split(':')
		const previousDevice = BigInt(device) + 1n
		const previousIdentity = `${previousDevice}:${inode}`
		const samples = vi.fn(() => snapshot.files)
		vi.mocked(opendir).mockClear()

		await expect(scanRoot(tv, `${previousDevice}:${BigInt(inode) + 1n}`, undefined, samples)).rejects.toThrow(
			'Library root identity changed'
		)
		expect(samples).not.toHaveBeenCalled()
		await expect(scanRoot(tv, previousIdentity)).rejects.toThrow('Library root identity changed')
		await writeFile(episode, 'replacement')
		await expect(scanLibrarySubfolders(tv, ['Season'], previousIdentity, undefined, samples)).rejects.toThrow(
			'Library root identity changed'
		)
		expect(opendir).not.toHaveBeenCalled()
	})

	it('opens only the selected directory trees and keeps root-relative paths', async () => {
		const selected = join(tv.localPath, 'Season', 'Selected')
		const nested = join(selected, 'Nested')
		const sibling = join(tv.localPath, 'Season', 'Sibling')
		await Promise.all([mkdir(nested, { recursive: true }), mkdir(sibling)])
		await Promise.all([
			writeFile(join(selected, 'one.mkv'), 'movie'),
			writeFile(join(nested, 'two.mkv'), 'movie'),
			writeFile(join(sibling, 'untouched.mkv'), 'movie'),
		])
		const onFileFound = vi.fn()
		const snapshot = await scanLibrarySubfolders(tv, ['Season/Selected', 'Season/Selected/Nested'], undefined, onFileFound)
		expect(snapshot.files.map(({ path }) => path).sort()).toEqual(['Season/Selected/Nested/two.mkv', 'Season/Selected/one.mkv'])
		expect(snapshot.unreadablePaths).toBeUndefined()
		expect(onFileFound).toHaveBeenCalledTimes(2)
		expect(vi.mocked(opendir).mock.calls.map(([path]) => path)).toEqual([await realpath(selected), await realpath(nested)])
	})

	it('distinguishes missing folders from symlinks and inaccessible folders', async () => {
		const outside = join(scratch, 'outside')
		const blocked = join(tv.localPath, 'Season', 'Blocked')
		await Promise.all([mkdir(outside), mkdir(blocked)])
		await writeFile(join(outside, 'external.mkv'), 'movie')
		await symlink(outside, join(tv.localPath, 'Season', 'Symlink'), 'dir')
		await symlink(outside, join(tv.localPath, 'Alias'), 'dir')
		const { opendir: openDirectory } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
		const deniedPath = await realpath(blocked)
		vi.mocked(opendir).mockImplementation((path, options) => {
			if (path === deniedPath) {
				return Promise.reject(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
			}
			return openDirectory(path, options)
		})
		const snapshot = await scanLibrarySubfolders(tv, ['Season', 'Alias/Missing', 'Missing'])
		expect(snapshot.files).toEqual([])
		expect(snapshot.unreadablePaths).toEqual(['Alias/Missing', 'Season/Blocked', 'Season/Symlink'])
		expect(vi.mocked(opendir).mock.calls.map(([path]) => path)).toEqual([await realpath(join(tv.localPath, 'Season')), deniedPath])
	})

	it('discards scoped files when the selected folder moves during scanning', async () => {
		const parent = join(tv.localPath, 'Season')
		const folder = join(parent, 'Selected')
		await mkdir(folder)
		await writeFile(join(folder, 'original.mkv'), 'movie')
		const snapshot = await scanLibrarySubfolders(tv, ['Season/Selected'], undefined, () => {
			renameSync(parent, join(scratch, 'old-season'))
			mkdirSync(folder, { recursive: true })
		})
		expect(snapshot.files).toEqual([])
		expect(snapshot.unreadablePaths).toEqual(['Season/Selected'])
	})

	it('rejects empty or escaping selections without opening a directory', async () => {
		for (const folders of [[], [''], ['/'], ['../outside'], ['Season/../outside']]) {
			await expect(scanLibrarySubfolders(tv, folders)).rejects.toThrow('Select a folder inside the library root')
		}
		expect(opendir).not.toHaveBeenCalled()
	})

	it('reports the unreadable subtree and inventories readable neighbors, while a failed root read rejects', async () => {
		const blocked = join(tv.localPath, 'Season', 'Blocked')
		await mkdir(blocked)
		await Promise.all([
			writeFile(join(blocked, 'old.mkv'), 'movie'),
			writeFile(join(tv.localPath, 'Season', 'readable.mkv'), 'movie'),
			writeFile(join(tv.localPath, 'root.mkv'), 'movie'),
		])
		const { opendir: openDirectory } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
		let deniedPath = await realpath(blocked)
		vi.mocked(opendir).mockImplementation((path, options) => {
			if (path === deniedPath) {
				return Promise.reject(Object.assign(new Error('Permission denied'), { code: 'EACCES' }))
			}
			return openDirectory(path, options)
		})

		const snapshot = await scanRoot(tv)
		expect(snapshot.unreadablePaths).toEqual(['Season/Blocked'])
		expect(snapshot.files.map(({ path }) => path)).toEqual(['root.mkv', 'Season/readable.mkv'])
		deniedPath = await realpath(tv.localPath)
		await expect(scanRoot(tv, snapshot.identity)).rejects.toMatchObject({ code: 'EACCES' })
	})

	it('reports a replaced directory and discards the observations gathered from it', async () => {
		const season = join(tv.localPath, 'Season')
		await writeFile(join(season, 'before.mkv'), 'movie')
		const snapshot = await scanRoot(tv, undefined, () => {
			renameSync(season, join(scratch, 'old-season'))
			mkdirSync(season)
		})
		expect(snapshot.files).toEqual([])
		expect(snapshot.unreadablePaths).toEqual(['Season'])
	})

	it('walks sibling folders concurrently with a bounded number of branches', async () => {
		await Promise.all(Array.from({ length: 20 }, (_, index) => mkdir(join(tv.localPath, `Show ${index}`))))
		const { opendir: openDirectory } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
		let active = 0
		let peak = 0
		vi.mocked(opendir).mockImplementation(async (path, options) => {
			active += 1
			peak = Math.max(peak, active)
			try {
				await setTimeout(5)
				return await openDirectory(path, options)
			} finally {
				active -= 1
			}
		})
		const snapshot = await scanRoot(tv)
		expect(snapshot.unreadablePaths).toBeUndefined()
		expect(peak).toBeGreaterThan(1)
		expect(peak).toBeLessThanOrEqual(8)
	})

	it('recognizes a short partial file but marks competing storage paths and complete size mismatches unknown', async () => {
		const path = join(tv.localPath, 'Season', 'episode.mkv')
		await writeFile(`${path}.!qB`, 'mo')
		const incompleteTorrent = { complete: true, members: [member({ progress: 0.4 })] }
		const firstRows = await reconcileFiles([{ root: tv, snapshot: await scanRoot(tv), stale: false }], [tv], incompleteTorrent)
		expect(firstRows).toEqual([expect.objectContaining({ path: 'Season/episode.mkv.!qB', association: 'linked' })])
		await writeFile(path, 'mo')
		const snapshot = await scanRoot(tv)
		const bothRows = await reconcileFiles([{ root: tv, snapshot, stale: false }], [tv], incompleteTorrent)
		expect(bothRows.map(({ association }) => association)).toEqual(['unknown', 'unknown'])
		const completeRows = await reconcileFiles([{ root: tv, snapshot, stale: false }], [tv], { complete: true, members: [member()] })
		expect(completeRows.find((file) => file.path === 'Season/episode.mkv')?.association).toBe('unknown')
	})
})
