// @vitest-environment node

import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { type UnraidPreviewEntry, createUnraidPreviewResolver } from './storage-preview-unraid.ts'

const attribute = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ stdout: string }>>())
vi.mock('node:child_process', () => ({
	execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: attribute }),
}))

const tempPaths: string[] = []

async function fixture() {
	const temporary = await mkdtemp(join(tmpdir(), 'qwb-unraid-preview-'))
	tempPaths.push(temporary)
	const root = await realpath(temporary)
	const pools = [
		{ id: 'nvme', path: join(root, 'cache'), unraidDevice: 'cache' },
		{ id: 'ssd', path: join(root, 'cache-ssd'), unraidDevice: 'cache-ssd' },
	]
	await Promise.all(pools.map(({ path }) => mkdir(path)))
	return {
		pools,
		async entry(relativePath: string, poolIndexes: number[] = [], share: UnraidPreviewEntry['share'] = 'movies') {
			const localPath = join(root, 'logical', share, relativePath)
			const physicalPaths = poolIndexes.map((index) => join(pools[index].path, share, relativePath))
			for (const path of [localPath, ...physicalPaths]) {
				await mkdir(dirname(path), { recursive: true })
				await writeFile(path, 'payload')
			}
			return { torrentPath: `/${share}/${relativePath}`, localPath, relativePath, share, size: 7 }
		},
	}
}

afterEach(async () => {
	vi.useRealTimers()
	vi.resetAllMocks()
	await Promise.all(tempPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

it('checks only exact saved paths and queries the logical attribute only for an apparent SSD file', async () => {
	const { entry, pools } = await fixture()
	const cached = await entry('Title.with.spaces/episode [1].mkv', [1], 'tvshows')
	const arrayOnly = await entry('A.Little.Princess/film.mkv')
	attribute.mockResolvedValue({ stdout: 'cache-ssd\0' })
	const result = await createUnraidPreviewResolver('/usr/bin')([cached, arrayOnly, { ...cached }], pools)
	expect(result).toEqual({
		locations: new Map([[cached.torrentPath, { volumeId: 'ssd', verified: true }]]),
		checkedPaths: 2,
		totalPaths: 2,
		complete: true,
	})
	expect(attribute).toHaveBeenCalledExactlyOnceWith(
		'getfattr',
		['--absolute-names', '--only-values', '--no-dereference', '-n', 'system.LOCATION', '--', cached.localPath],
		expect.objectContaining({ env: { PATH: '/usr/bin', LANG: 'C' }, timeout: 800, maxBuffer: 4096 })
	)
})

it('keeps an SSD candidate unverified when Unraid serves the cached member from disk5', async () => {
	const { entry, pools } = await fixture()
	const cached = await entry('movie.mkv', [0])
	attribute.mockResolvedValue({ stdout: 'disk5' })
	const { locations } = await createUnraidPreviewResolver()([cached], pools)
	expect(locations.get(cached.torrentPath)).toEqual({ volumeId: 'nvme', verified: false })
})

it('blocks multiple physical copies and rejects a symlink outside the direct pool', async () => {
	const { entry, pools } = await fixture()
	const overlap = await entry('overlap.mkv', [0, 1])
	const redirected = await entry('redirected/moved.mkv')
	await symlink(dirname(redirected.localPath), join(pools[0].path, 'movies', 'redirected'))
	const { locations, complete } = await createUnraidPreviewResolver()([overlap, redirected], pools)
	expect(locations).toEqual(
		new Map([
			[overlap.torrentPath, { volumeId: 'nvme', verified: false }],
			[redirected.torrentPath, { volumeId: 'nvme', verified: false }],
		])
	)
	expect(complete).toBe(false)
	expect(attribute).not.toHaveBeenCalled()
})

it('keeps physical inode evidence for a hardlinked member', async () => {
	const { entry, pools } = await fixture()
	const cached = await entry('movie.mkv', [0])
	const physical = join(pools[0].path, 'movies', cached.relativePath)
	await link(physical, join(pools[0].path, 'movies', 'another-name.mkv'))
	const { dev, ino } = await lstat(physical, { bigint: true })
	attribute.mockResolvedValue({ stdout: 'cache' })
	const { locations } = await createUnraidPreviewResolver()([cached], pools)
	expect(locations.get(cached.torrentPath)).toEqual({ volumeId: 'nvme', verified: true, identity: `${dev}:${ino}` })
})

it('marks missing attribute tools and changing physical members unresolved', async () => {
	const { entry, pools } = await fixture()
	const cached = await entry('movie.mkv', [0])
	const read = createUnraidPreviewResolver()
	attribute.mockRejectedValueOnce(Object.assign(new Error('getfattr unavailable'), { code: 'ENOENT' }))
	expect(await read([cached], pools)).toMatchObject({
		locations: new Map([[cached.torrentPath, { volumeId: 'nvme', verified: false }]]),
		complete: false,
	})
	attribute.mockImplementationOnce(async () => {
		await writeFile(join(pools[0].path, 'movies', cached.relativePath), 'changed-size')
		return { stdout: 'cache' }
	})
	expect(await read([cached], pools)).toMatchObject({
		locations: new Map([[cached.torrentPath, { volumeId: 'nvme', verified: false }]]),
		complete: false,
	})
})

it('coalesces repeated requests and avoids a new batch while an expired probe is still pending', async () => {
	const { entry, pools } = await fixture()
	const cached = await entry('cached.mkv', [0])
	const other = await entry('other.mkv', [1])
	vi.useFakeTimers()
	let release: (result: { stdout: string }) => void = () => undefined
	const hanging = new Promise<{ stdout: string }>((done) => {
		release = done
	})
	let markStarted: () => void = () => undefined
	const started = new Promise<void>((done) => {
		markStarted = done
	})
	attribute.mockImplementationOnce(() => {
		markStarted()
		return hanging
	})
	const read = createUnraidPreviewResolver()
	const first = read([cached], pools)
	expect(read([{ ...cached }], [...pools])).toBe(first)
	await started
	await vi.advanceTimersByTimeAsync(8_000)
	expect(await first).toEqual({ locations: new Map(), checkedPaths: 0, totalPaths: 1, complete: false })
	try {
		expect(await read([other], pools)).toEqual({ locations: new Map(), checkedPaths: 0, totalPaths: 1, complete: false })
		expect(attribute).toHaveBeenCalledTimes(1)
	} finally {
		release({ stdout: 'cache' })
	}
})
