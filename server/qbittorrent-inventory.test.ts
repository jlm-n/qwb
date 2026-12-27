// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readTorrentDestinationInventory, readTorrentInventory } from './qbittorrent-inventory.ts'

const target = new URL('http://127.0.0.1:8080/client/')
const hash = 'a'.repeat(40)
const PRIVATE_TRACKER_PART = /fixture-user|fixture-password|path-private-key|fixture-passkey/

function member(name: string, index = 0) {
	return { index, name, size: 10, progress: 1, priority: 1 }
}

afterEach(() => vi.unstubAllGlobals())

describe('qBittorrent inventory', () => {
	it('uses the actual storage location for single, nested, rooted and rootless torrents', async () => {
		const torrents = [
			{
				hash,
				name: 'Movie',
				tracker: 'https://fixture-user:fixture-password@AITHER.cc:8443/path-private-key/announce?passkey=fixture-passkey',
				has_metadata: true,
				save_path: '/movies/',
				content_path: '/movies/Movie.mkv',
				root_path: '',
				files: [member('Movie.mkv')],
			},
			{
				hash: 'b'.repeat(40),
				name: 'Nested single',
				tracker: 'not a tracker URL',
				has_metadata: true,
				save_path: '/tvshows',
				download_path: '/incomplete',
				content_path: '/incomplete/Disc/E01.mkv',
				root_path: '/incomplete/Disc',
				files: [{ ...member('Disc/E01.mkv'), progress: 0.6 }],
			},
			{
				hash: 'c'.repeat(40),
				name: 'Pack',
				has_metadata: true,
				save_path: '/tvshows',
				content_path: '/tvshows/Show',
				root_path: '/tvshows/Show',
				files: [member('Show/Season/E01.mkv'), member('Show/Season/E02.mkv', 1)],
			},
			{
				hash: 'd'.repeat(40),
				name: 'Rootless',
				has_metadata: true,
				save_path: '/movies',
				content_path: '/movies',
				root_path: '',
				files: [member('Movie.mkv'), member('Subs/Movie.srt', 1)],
			},
		]
		const request = vi.fn().mockResolvedValue(Response.json(torrents))
		vi.stubGlobal('fetch', request)

		const inventory = await readTorrentInventory(target, 'test-token')

		expect(inventory.complete).toBe(true)
		expect(inventory.members.map(({ path }) => path).sort()).toEqual([
			'/incomplete/Disc/E01.mkv',
			'/movies/Movie.mkv',
			'/movies/Movie.mkv',
			'/movies/Subs/Movie.srt',
			'/tvshows/Show/Season/E01.mkv',
			'/tvshows/Show/Season/E02.mkv',
		])
		expect(inventory.members.find(({ name }) => name === 'Nested single')?.progress).toBe(0.6)
		expect(inventory.members.find(({ name }) => name === 'Movie')?.tracker).toBe('aither.cc')
		expect(inventory.members.find(({ name }) => name === 'Nested single')?.tracker).toBeUndefined()
		expect(JSON.stringify(inventory)).not.toMatch(PRIVATE_TRACKER_PART)
		expect(request).toHaveBeenCalledExactlyOnceWith(
			new URL('http://127.0.0.1:8080/client/api/v2/torrents/info?includeFiles=true'),
			expect.objectContaining({ headers: { Authorization: 'Bearer test-token' }, redirect: 'error' })
		)
	})

	it('requests missing file lists and retains resolved members when another manifest fails', async () => {
		const missingHash = 'b'.repeat(40)
		let finishMissingRequest!: (response: Response) => void
		const missingResponse = new Promise<Response>((resolve) => {
			finishMissingRequest = resolve
		})
		const request = vi.fn((url: URL) => {
			if (url.pathname.endsWith('/info')) {
				return Promise.resolve(
					Response.json([
						{ hash, name: 'Movie', save_path: '/movies', content_path: '/movies/Movie.mkv' },
						{ hash: missingHash, name: 'Removed during scan', save_path: '/movies', content_path: '/movies/Gone.mkv' },
						{ hash: 'c'.repeat(40), name: 'Pending metadata', has_metadata: false, content_path: '' },
					])
				)
			}
			return url.searchParams.get('hash') === hash ? Promise.resolve(Response.json([member('Movie.mkv')])) : missingResponse
		})
		vi.stubGlobal('fetch', request)

		const progress = vi.fn()
		const inventory = readTorrentInventory(target, 'test-token', progress)
		try {
			await vi.waitFor(() =>
				expect(progress.mock.calls).toEqual([
					[0, 3],
					[1, 3],
					[2, 3],
				])
			)
		} finally {
			finishMissingRequest(new Response(null, { status: 404 }))
		}
		expect(await inventory).toEqual({
			complete: false,
			members: [{ hash, name: 'Movie', index: 0, path: '/movies/Movie.mkv', size: 10, progress: 1, priority: 1 }],
			unresolved: expect.arrayContaining([{ hash: missingHash }, { hash: 'c'.repeat(40) }]),
		})
		expect(progress.mock.lastCall).toEqual([3, 3])
		expect(request).toHaveBeenCalledTimes(3)
	})

	it.each([
		{ content_path: '/movies/../Movie.mkv', files: [member('Movie.mkv')] },
		{ content_path: '/movies/Movie.mkv', files: [member('../Movie.mkv')] },
		{ content_path: '/movies/Different.mkv', files: [member('Movie.mkv')] },
		{ content_path: '/movies/Movie.mkv', files: [], has_metadata: false },
		{ content_path: '/movies/Movie.mkv', files: [member('Movie.mkv')], state: 'moving' },
	])('leaves unsafe or inconsistent torrent paths unresolved', async (torrent) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([{ hash, name: 'Movie', ...torrent }])))
		expect(await readTorrentInventory(target, 'test-token')).toEqual({ complete: false, members: [], unresolved: [{ hash }] })
	})

	it('retains explicit storage scope for metadata-less torrents that are not moving', async () => {
		const stoppedMagnet = { hash, has_metadata: false, save_path: '/downloads/', download_path: '/temporary/' }
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([stoppedMagnet])))
		expect(await readTorrentInventory(target, 'test-token')).toEqual({
			complete: false,
			members: [],
			unresolved: [{ hash, storagePaths: ['/downloads', '/temporary'] }],
		})
	})

	it('rejects a failed inventory request instead of reporting an empty client', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })))
		await expect(readTorrentInventory(target, 'test-token')).rejects.toThrow('HTTP 403')
	})

	it('checks only manifests with a possible overlap, including an incomplete torrent’s final paths', async () => {
		const incompleteHash = 'b'.repeat(40)
		const fixturePath = 'Show/Show.S01E02.mkv'
		const request = vi.fn((url: URL) => {
			if (url.pathname.endsWith('/info')) {
				expect(url.search).toBe('')
				return Promise.resolve(
					Response.json([
						{ hash, name: 'Same hash', save_path: '/tvshows', content_path: `/tvshows/${fixturePath}` },
						{
							hash: incompleteHash,
							name: 'Incomplete',
							save_path: '/tvshows',
							download_path: '/incomplete',
							content_path: `/incomplete/${fixturePath}`,
							root_path: '/incomplete/Show',
						},
						{ hash: 'c'.repeat(40), name: 'Other show', save_path: '/tvshows', content_path: '/tvshows/Other' },
					])
				)
			}
			expect(url.searchParams.get('hash')).toBe(incompleteHash)
			return Promise.resolve(Response.json([member(fixturePath)]))
		})
		vi.stubGlobal('fetch', request)

		const inventory = await readTorrentDestinationInventory(target, 'test-token', hash, (path) => path === `/tvshows/${fixturePath}`)
		expect(inventory.complete).toBe(true)
		expect(inventory.members.map(({ path }) => path).sort()).toEqual([`/incomplete/${fixturePath}`, `/tvshows/${fixturePath}`])
		expect(request).toHaveBeenCalledTimes(2)
	})

	it('retains unresolved storage when the content path may be moving or metadata is unavailable', async () => {
		const movingHash = 'b'.repeat(40)
		const pendingHash = 'c'.repeat(40)
		const request = vi.fn().mockResolvedValue(
			Response.json([
				{ hash: movingHash, state: 'moving', save_path: '/movies', content_path: '/movies/Other.mkv' },
				{ hash: pendingHash, has_metadata: false, save_path: '/tvshows/Show', download_path: '' },
				{ hash: 'd'.repeat(40), has_metadata: false, save_path: '/movies', download_path: '' },
			])
		)
		vi.stubGlobal('fetch', request)

		const inventory = await readTorrentDestinationInventory(target, 'test-token', hash, (path) => path === '/tvshows/Show')
		expect(inventory).toEqual({
			complete: false,
			members: [],
			unresolved: [{ hash: movingHash }, { hash: pendingHash, storagePaths: ['/tvshows/Show'] }],
		})
		expect(request).toHaveBeenCalledTimes(1)
	})
})
