// @vitest-environment node

import type { BigIntStats, BigIntStatsFs } from 'node:fs'
import { lstat, readFile, realpath, statfs } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readStoragePreviewVolumes, storagePreviewVolumeReader } from './storage-preview-volumes.ts'
import { planStoragePreview } from './storage-preview.ts'

vi.mock('node:fs/promises', () => ({ lstat: vi.fn(), readFile: vi.fn(), realpath: vi.fn(), statfs: vi.fn() }))

function platform(value: typeof process.platform) {
	vi.stubGlobal(
		'process',
		new Proxy(process, {
			get: (target, key, receiver) => (key === 'platform' ? value : Reflect.get(target, key, receiver)),
		})
	)
}

function mounts(...lines: string[]) {
	vi.mocked(readFile).mockResolvedValue(lines.join('\n'))
}

function directory(dev: bigint, ino = 1n): BigIntStats {
	return { isDirectory: () => true, dev, ino } as BigIntStats
}

function space(bavail: bigint, type = 0xef53n): BigIntStatsFs {
	return { bsize: 1n, bavail, type } as BigIntStatsFs
}

function config(id: string, options: { role?: 'source' | 'target'; path?: string; capacityGroup?: string; reserveBytes?: number } = {}) {
	const { role = 'target', path = `/storage/${id}`, capacityGroup, reserveBytes = 0 } = options
	return { id, label: id, role, path, torrentPath: `/qbit/${id}`, capacityGroup, reserveBytes }
}

function reader(...volumes: ReturnType<typeof config>[]) {
	return storagePreviewVolumeReader(readStoragePreviewVolumes(JSON.stringify(volumes)))
}

beforeEach(() => {
	platform('linux')
	vi.mocked(realpath).mockImplementation(async (path) => String(path))
	vi.mocked(lstat).mockResolvedValue(directory(123n))
	vi.mocked(statfs).mockResolvedValue(space(200n))
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.resetAllMocks()
})

it('allows a named Unraid pool as a source without treating the shared torrent path as its root', async () => {
	mounts('41 20 8:1 / /storage/pool rw - zfs cache rw')
	const { torrentPath: _torrentPath, ...source } = config('pool', { role: 'source' })
	const unraid = { ...source, unraidDevice: 'cache-ssd' }
	const parse = (...volumes: unknown[]) => readStoragePreviewVolumes(JSON.stringify(volumes))
	const configEntries = parse(unraid)
	expect(configEntries).toMatchObject([{ unraidDevice: 'cache-ssd', torrentPath: null }])
	expect(await storagePreviewVolumeReader(configEntries)()).toMatchObject([{ torrentPath: null, availableBytes: 200 }])
	expect(() => parse({ ...unraid, role: 'target' })).toThrow('Invalid Unraid storage preview source.')
	expect(() => parse({ ...unraid, torrentPath: '/movies' })).toThrow('Invalid Unraid storage preview source.')
	expect(() => parse({ ...unraid, unraidDevice: '../disk5' })).toThrow('Invalid Unraid storage preview source.')
	expect(() => parse(unraid, { ...unraid, id: 'alias', path: '/storage/alias' })).toThrow('Invalid Unraid storage preview source.')
})

it('rejects logical Unraid and FUSE aliases before touching them, even on a different configured path', async () => {
	mounts(
		'31 20 9:0 /media /storage/not-named-user rw shared:42 - fuse.shfs shfs rw',
		'32 20 0:44 / /storage/pool rw - fuse.mergerfs data rw',
		'33 20 0:45 / /storage/fuse rw - fuseblk /dev/sdc rw',
		'34 20 8:4 / /storage/disk\\040one rw shared:30 - xfs /dev/sdd rw',
		'35 20 8:5 / /storage/covered rw - xfs /dev/sde rw',
		'36 20 0:46 /media /storage/covered rw - fuse.shfs shfs rw',
		'37 20 8:6 / /storage/replaced rw - xfs /dev/sdf rw'
	)
	vi.mocked(statfs).mockImplementation(async (path) => space(200n, path === '/storage/replaced' ? 0x65735546n : 0xef53n))
	const read = reader(
		config('not-named-user'),
		config('pool'),
		config('fuse'),
		config('disk-one', { path: '/storage/disk one' }),
		config('covered'),
		config('absent'),
		config('replaced')
	)
	expect((await read()).map(({ availableBytes }) => availableBytes)).toEqual([null, null, null, 200, null, null, null])
	expect(realpath).toHaveBeenCalledTimes(2)
	expect(realpath).toHaveBeenCalledWith('/storage/disk one')
	expect(realpath).toHaveBeenCalledWith('/storage/replaced')
})

it('keeps the mounted root and stable file identity checks', async () => {
	mounts(
		'41 20 8:1 / /storage/direct rw - xfs /dev/sda rw',
		'42 20 8:2 / /storage/symlink rw - xfs /dev/sdb rw',
		'43 20 8:3 / /storage/remounted rw - xfs /dev/sdc rw'
	)
	vi.mocked(realpath).mockImplementation(async (path) => (path === '/storage/symlink' ? '/somewhere-else' : String(path)))
	let probes = 0
	vi.mocked(lstat).mockImplementation(async (path) => directory(123n, path === '/storage/remounted' ? BigInt(++probes) : 1n))
	const read = reader(config('direct'), config('symlink'), config('remounted'), config('directory-only'))
	expect((await read()).map(({ availableBytes }) => availableBytes)).toEqual([200, null, null, null])
	expect(statfs).toHaveBeenCalledTimes(2)
})

it('requires a device boundary when Linux mountinfo is unavailable on another platform', async () => {
	platform('darwin')
	vi.mocked(lstat).mockImplementation(async (path) => directory(path === '/storage/mounted' ? 2n : 1n))
	expect((await reader(config('mounted'), config('directory-only'))()).map(({ availableBytes }) => availableBytes)).toEqual([200, null])
	expect(readFile).not.toHaveBeenCalled()
	expect(statfs).toHaveBeenCalledOnce()
})

it('uses a shared physical budget for device aliases and explicitly joined capacity groups', async () => {
	mounts(
		'41 20 8:1 / /storage/source rw - xfs /dev/sda rw',
		'42 20 8:2 /archive /storage/target rw - xfs /dev/sdb rw',
		'43 20 8:2 /aliases /storage/alias rw - xfs /dev/sdb rw',
		'44 20 8:3 / /storage/dataset rw - zfs pool/dataset rw'
	)
	vi.mocked(lstat).mockImplementation(async (path) => directory(path === '/storage/source' ? 1n : path === '/storage/dataset' ? 3n : 2n))
	vi.mocked(statfs).mockImplementation(async (path) => space(path === '/storage/alias' ? 110n : 150n))
	const volumes = await reader(
		config('source', { role: 'source' }),
		config('target', { capacityGroup: 'shared', reserveBytes: 10 }),
		config('alias', { reserveBytes: 30 }),
		config('dataset', { capacityGroup: 'shared', reserveBytes: 20 })
	)()
	expect(volumes.map(({ capacityId }) => capacityId)).toEqual(['device:1', 'group:shared', 'group:shared', 'group:shared'])
	const members = [
		{ hash: 'large', name: 'Large', path: '/qbit/source/a', size: 60, progress: 1, priority: 1, index: 0 },
		{ hash: 'small', name: 'Small', path: '/qbit/source/b', size: 30, progress: 1, priority: 1, index: 0 },
	]
	const preview = planStoragePreview({
		volumes,
		inventory: { complete: true, members },
		torrentsAt: null,
		filesystemAt: null,
		torrentsStale: false,
		files: members.map((member) => ({
			torrentPath: member.path,
			identity: '',
			size: member.size,
			stale: false,
			incomplete: false,
			torrents: [{ ...member, evidence: 'path' }],
		})),
	})
	expect(preview.items).toMatchObject([
		{ id: 'large', targetId: 'target', reasons: [] },
		{ id: 'small', targetId: null, reasons: ['insufficient-space'] },
	])
})

it('reuses a timed-out probe until it settles, then refreshes after the cache interval', async () => {
	vi.useFakeTimers()
	mounts('41 20 8:1 / /storage/direct rw - xfs /dev/sda rw')
	let finish: (sample: BigIntStatsFs) => void = () => undefined
	const pending = new Promise<BigIntStatsFs>((resolve) => {
		finish = resolve
	})
	vi.mocked(statfs).mockReturnValueOnce(pending)
	const read = reader(config('direct'))

	const first = read()
	await vi.advanceTimersByTimeAsync(1_000)
	expect(await first).toMatchObject([{ availableBytes: null }])
	await vi.advanceTimersByTimeAsync(10_000)
	const second = read()
	await vi.advanceTimersByTimeAsync(1_000)
	expect(await second).toMatchObject([{ availableBytes: null }])
	expect(statfs).toHaveBeenCalledOnce()
	expect(readFile).toHaveBeenCalledOnce()

	finish(space(125n))
	await vi.advanceTimersByTimeAsync(10_000)
	expect(await read()).toMatchObject([{ availableBytes: 200 }])
	expect(statfs).toHaveBeenCalledTimes(2)
})
