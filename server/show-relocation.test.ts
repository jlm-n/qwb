import { expect, test, vi } from 'vitest'
import type { MediaTitleDetail } from '../src/types/library-media.ts'
import { createShowRelocation } from './show-relocation.ts'

const root = { id: 'tvshows' as const, localPath: '/tvshows', torrentPath: '/media/series' }
const first = '1'.repeat(40)
const second = '2'.repeat(40)
const third = '3'.repeat(40)
const PREVIEW_TOKEN = /^[a-f0-9]{64}$/

function fixture(paths: Record<string, string>, existing = 'Old', files = ['Episode.mkv']) {
	const detail: MediaTitleDetail = {
		title: {
			key: 'tvdb_23',
			kind: 'show',
			title: 'Fixture show',
			year: null,
			folder: existing,
			observedFolders: [existing],
			matchStatus: 'matched',
			metadata: { id: 23, title: 'Fixture show', year: null, slug: null, aliases: [] },
			localStatus: 'present',
			torrentStatus: 'complete',
			fileCount: 1,
		},
		files: [],
		episodes: [],
	}
	const catalog = {
		detail: () => detail,
		validatePreferredFolder: vi.fn(),
		setPreferredFolder: vi.fn((_key: string, folder: string | null) => {
			detail.title.preferredFolder = folder
			return detail
		}),
		showRelocationTorrents: () => Object.keys(paths).map((hash) => ({ hash, name: hash, indexes: new Set([0]), explicit: false })),
	}
	const qb = {
		find: vi.fn(async (hash: string) => ({ hash, savePath: paths[hash], files, state: 'stoppedUP' })),
		setLocation: vi.fn((hash: string, location: string) => {
			paths[hash] = location
			return Promise.resolve()
		}),
	}
	const done = vi.fn()
	return { catalog, qb, done, service: createShowRelocation(root, catalog, qb, () => undefined, done) }
}

test('stores a new path and waits for each torrent before relocating the next one', async () => {
	const { service, qb, done } = fixture({ [first]: '/media/series/Old/Season.01', [second]: '/media/series/Old/Specials' })
	let releaseFirst: (() => void) | undefined
	qb.setLocation.mockImplementationOnce(
		async () =>
			new Promise<void>((resolve) => {
				releaseFirst = resolve
			})
	)
	qb.find.mockResolvedValueOnce({ hash: first, savePath: '/media/series/Old/Season.01', files: ['Episode.mkv'], state: 'stoppedUP' })
	qb.find.mockResolvedValueOnce({
		hash: first,
		savePath: '/media/series/Archive/New/Season.01',
		files: ['Episode.mkv'],
		state: 'stoppedUP',
	})
	try {
		await service.save('tvdb_23', '/media/series/Archive/New', true)
		await vi.waitFor(() => expect(qb.setLocation).toHaveBeenCalledExactlyOnceWith(first, '/media/series/Archive/New/Season.01'))
		expect(service.read('tvdb_23')).toMatchObject({
			folder: 'Archive/New',
			refreshing: true,
			relocation: { completed: 0, total: 2, current: first },
		})
		await expect(service.save('tvdb_23', 'Different', false)).rejects.toThrow('Wait for the current torrent relocation')
		releaseFirst?.()
		await vi.waitFor(() => expect(done).toHaveBeenCalledExactlyOnceWith('tvdb_23', 2))
		expect(qb.setLocation).toHaveBeenNthCalledWith(2, second, '/media/series/Archive/New/Specials')
		expect(service.read('tvdb_23').relocation).toMatchObject({ state: 'complete', completed: 2, moved: 2, failed: [] })
	} finally {
		releaseFirst?.()
		await service.close()
	}
})

test('keeps already relocated torrents in place and reports a failure without undoing successful changes', async () => {
	const { service, qb } = fixture({
		[first]: '/media/series/Old/Archive/Season.01',
		[second]: '/media/series/Old/Season.02',
		[third]: '/media/series/Old/Season.03',
	})
	qb.setLocation.mockRejectedValueOnce(new Error('qBittorrent request failed'))
	await service.save('tvdb_23', 'Old/Archive', true)
	await vi.waitFor(() =>
		expect(service.read('tvdb_23')).toMatchObject({
			folder: 'Old/Archive',
			relocation: { state: 'complete', total: 3, completed: 3, skipped: 1, moved: 1, failed: [{ name: second }] },
		})
	)
	expect(qb.setLocation).toHaveBeenNthCalledWith(1, second, '/media/series/Old/Archive/Season.02')
	expect(qb.setLocation).toHaveBeenNthCalledWith(2, third, '/media/series/Old/Archive/Season.03')
})

test('keeps a torrent’s embedded show directory and rejects mixed-video packs', async () => {
	const { service, qb } = fixture({ [first]: '/media/series', [second]: '/downloads' }, 'Old', ['Old/Episode.mkv'])
	qb.find.mockImplementation(async (hash) =>
		hash === first
			? {
					hash,
					savePath: qb.setLocation.mock.calls.length > 0 ? '/media/series/Archive' : '/media/series',
					files: ['Old/Episode.mkv'],
					state: 'stoppedUP',
				}
			: { hash, savePath: '/downloads', files: ['Episode.mkv', 'Different.Show.mkv'], state: 'stoppedUP' }
	)
	await service.save('tvdb_23', 'Archive/Old', true)
	await vi.waitFor(() =>
		expect(service.read('tvdb_23').relocation).toMatchObject({ state: 'complete', moved: 1, failed: [{ name: second }] })
	)
	expect(qb.setLocation).toHaveBeenCalledExactlyOnceWith(first, '/media/series/Archive')
})

test('can set or clear a path without moving and rejects paths outside the TV root', async () => {
	const { service, qb } = fixture({ [first]: '/media/series/Old' })
	for (const path of ['/downloads/Show', '/media/series-other/Show', 'Old/../Other', 'Old\\Other']) {
		await expect(service.save('tvdb_23', path, false)).rejects.toThrow()
	}
	await service.save('tvdb_23', 'Ready/New', false)
	expect(service.read('tvdb_23')).toMatchObject({ folder: 'Ready/New', relocation: null })
	await service.save('tvdb_23', null, false)
	expect(service.read('tvdb_23').folder).toBeNull()
	expect(qb.setLocation).not.toHaveBeenCalled()
})

test('previews live paths and individual skip or block reasons without changing anything', async () => {
	const paths = {
		[first]: '/media/series/Old/S01',
		[second]: '/media/series/New/S02',
		[third]: '/downloads/S03',
	}
	const { service, catalog, qb } = fixture(paths)
	qb.find.mockImplementation(async (hash) => ({
		hash,
		savePath: paths[hash],
		files: hash === third ? ['Episode.mkv', 'Different.Show.mkv'] : ['Episode.mkv'],
		state: 'stoppedUP',
	}))
	const preview = await service.preview('tvdb_23', '/media/series/New')
	expect(preview.token).toMatch(PREVIEW_TOKEN)
	expect(preview.torrents).toEqual([
		{ hash: first, name: first, currentPath: paths[first], newPath: '/media/series/New/S01', state: 'move' },
		{
			hash: second,
			name: second,
			currentPath: paths[second],
			newPath: paths[second],
			state: 'skip',
			reason: 'The torrent is already at the proposed save path.',
		},
		{
			hash: third,
			name: third,
			currentPath: paths[third],
			newPath: '/media/series/New/S03',
			state: 'blocked',
			reason: 'Could not verify that all video files in this torrent belong to this show.',
		},
	])
	expect(catalog.setPreferredFolder).not.toHaveBeenCalled()
	expect(qb.setLocation).not.toHaveBeenCalled()
	expect(service.read('tvdb_23')).toMatchObject({ folder: null, relocation: null })

	await service.save('tvdb_23', 'New', true, preview.token)
	await vi.waitFor(() =>
		expect(service.read('tvdb_23').relocation).toMatchObject({
			state: 'complete',
			total: 3,
			moved: 1,
			skipped: 1,
			failed: [{ name: third, message: preview.torrents[2].reason }],
		})
	)
	expect(qb.setLocation).toHaveBeenCalledExactlyOnceWith(first, '/media/series/New/S01')
})

test('rejects confirmations when the reviewed folder or live paths changed', async () => {
	const paths = { [first]: '/media/series/Old/S01' }
	const { service, qb, catalog } = fixture(paths)
	const { token } = await service.preview('tvdb_23', 'New')

	await expect(service.save('tvdb_23', 'Other', true, token)).rejects.toMatchObject({ status: 409 })
	paths[first] = '/media/series/Old/S02'
	await expect(service.save('tvdb_23', 'New', true, token)).rejects.toMatchObject({
		status: 409,
		message: 'The relocation plan changed. Review the current paths before relocating torrents.',
	})
	expect(catalog.setPreferredFolder).not.toHaveBeenCalled()
	expect(qb.setLocation).not.toHaveBeenCalled()
})

test('does not move another torrent to a path that changed since confirmation', async () => {
	const paths = { [first]: '/media/series/Old/S01', [second]: '/media/series/Old/S02' }
	const { service, qb } = fixture(paths)
	const { token } = await service.preview('tvdb_23', 'New')
	qb.setLocation.mockImplementationOnce((hash, location) => {
		paths[hash] = location
		paths[second] = '/media/series/Old/S03'
		return Promise.resolve()
	})
	await service.save('tvdb_23', 'New', true, token)
	await vi.waitFor(() =>
		expect(service.read('tvdb_23').relocation).toMatchObject({
			state: 'complete',
			moved: 1,
			failed: [{ name: second, message: 'The relocation plan changed. Review the current paths before relocating torrents.' }],
		})
	)
	expect(qb.setLocation).toHaveBeenCalledExactlyOnceWith(first, '/media/series/New/S01')
})
