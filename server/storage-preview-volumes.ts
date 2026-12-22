import { lstat, readFile, realpath, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, posix, resolve } from 'node:path'
import type { StoragePreviewVolume } from '../src/types/storage-preview.ts'
import type { PreviewVolume } from './storage-preview.ts'

type VolumeConfig = Omit<StoragePreviewVolume, 'availableBytes' | 'torrentPath'> & {
	path: string
	capacityGroup?: string
	unraidDevice?: string
	torrentPath: string | null
}
const DEFAULT_RESERVE_BYTES = 200 * 1024 ** 3
const STAT_TIMEOUT_MS = 1_000
const VOLUME_ID = /^[a-zA-Z0-9_-]+$/
const MOUNTINFO_ESCAPE = /\\([0-7]{3})/g
const AGGREGATED_FILESYSTEMS = new Set(['aufs', 'mergerfs', 'overlay', 'overlayfs', 'shfs', 'unionfs'])
const FUSE_MAGIC = 0x65735546n
const OVERLAY_MAGIC = 0x794c7630n

function validTorrentPath(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		posix.isAbsolute(path) &&
		path === posix.resolve(path) &&
		path !== '/' &&
		!path.includes('\\') &&
		!path.includes('\0')
	)
}

export function readStoragePreviewVolumes(value?: string): VolumeConfig[] {
	const parsed: unknown = JSON.parse(value?.trim() || '[]')
	if (!Array.isArray(parsed)) {
		throw new Error('Storage preview volumes must be a JSON array.')
	}
	const ids = new Set<string>()
	const torrentPaths = new Set<string>()
	const unraidDevices = new Set<string>()
	const unraidPaths = new Set<string>()
	function addUnraidSource(device: unknown, path: string, role: VolumeConfig['role'], torrentPath: unknown) {
		if (
			!(
				role === 'source' &&
				torrentPath === undefined &&
				typeof device === 'string' &&
				VOLUME_ID.test(device) &&
				!unraidDevices.has(device) &&
				!unraidPaths.has(path)
			)
		) {
			throw new Error('Invalid Unraid storage preview source.')
		}
		unraidDevices.add(device)
		unraidPaths.add(path)
		return device
	}

	return parsed.map((entry: unknown): VolumeConfig => {
		if (typeof entry !== 'object' || entry === null) {
			throw new Error('Each storage preview volume must be an object.')
		}
		const {
			id,
			label,
			role,
			path,
			torrentPath,
			unraidDevice,
			capacityGroup,
			reserveBytes = DEFAULT_RESERVE_BYTES,
		} = entry as Partial<VolumeConfig>
		if (
			typeof id !== 'string' ||
			!VOLUME_ID.test(id) ||
			ids.has(id) ||
			typeof label !== 'string' ||
			!label.trim() ||
			(role !== 'source' && role !== 'target') ||
			typeof path !== 'string' ||
			!isAbsolute(path) ||
			resolve(path) === dirname(resolve(path)) ||
			path.includes('\0') ||
			(capacityGroup !== undefined && (typeof capacityGroup !== 'string' || !capacityGroup.trim())) ||
			!Number.isSafeInteger(reserveBytes) ||
			reserveBytes < 0
		) {
			throw new Error('Invalid storage preview volume.')
		}
		ids.add(id)
		const localPath = resolve(path)
		const volume = { id, label: label.trim(), role, path: localPath, reserveBytes, capacityGroup: capacityGroup?.trim() }
		if (unraidDevice !== undefined) {
			return { ...volume, torrentPath: null, unraidDevice: addUnraidSource(unraidDevice, localPath, role, torrentPath) }
		}
		if (!validTorrentPath(torrentPath) || torrentPaths.has(torrentPath)) {
			throw new Error('Invalid storage preview torrent path.')
		}
		torrentPaths.add(torrentPath)
		return { ...volume, torrentPath }
	})
}

function isDirectFilesystem(type: string) {
	return !(type.startsWith('fuse') || AGGREGATED_FILESYSTEMS.has(type))
}

async function mountedPaths(): Promise<Map<string, boolean> | null> {
	if (process.platform !== 'linux') {
		return null
	}
	const mountInfo = await readFile('/proc/self/mountinfo', 'utf8')
	const mounts = new Map<string, boolean>()
	for (const line of mountInfo.split('\n')) {
		const [fields, filesystem] = line.split(' - ')
		const encodedPath = fields.split(' ')[4]
		const type = filesystem?.split(' ')[0]
		if (encodedPath && type) {
			const path = encodedPath.replace(MOUNTINFO_ESCAPE, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
			// A covered or ambiguous mount point must not claim safe direct capacity.
			mounts.set(path, mounts.get(path) !== false && isDirectFilesystem(type))
		}
	}
	return mounts
}

async function sampleVolume(path: string, mounts: ReadonlyMap<string, boolean> | null) {
	try {
		if ((mounts && mounts.get(path) !== true) || (await realpath(path)) !== path) {
			return null
		}
		const before = await lstat(path, { bigint: true })
		if (!before.isDirectory() || (!mounts && before.dev === (await lstat(dirname(path), { bigint: true })).dev)) {
			return null
		}
		const { bsize, bavail, type } = await statfs(path, { bigint: true })
		if (mounts && (type === FUSE_MAGIC || type === OVERLAY_MAGIC)) {
			return null
		}
		const after = await lstat(path, { bigint: true })
		const availableBytes = Number(bsize * bavail)
		return before.dev === after.dev && before.ino === after.ino && Number.isSafeInteger(availableBytes) && availableBytes >= 0
			? { availableBytes, device: String(after.dev) }
			: null
	} catch {
		return null
	}
}

export function storagePreviewVolumeReader(config: readonly VolumeConfig[]) {
	let pending: Promise<PreviewVolume[]> | undefined
	let cached: { until: number; volumes: PreviewVolume[] } | undefined
	let mountsPending: ReturnType<typeof mountedPaths> | undefined
	const probes = new Map<string, ReturnType<typeof sampleVolume>>()

	function getProbe(path: string) {
		let probe = probes.get(path)
		if (!probe) {
			mountsPending ??= mountedPaths().finally(() => {
				mountsPending = undefined
			})
			probe = mountsPending
				.then((mounts) => sampleVolume(path, mounts))
				.catch(() => null)
				.finally(() => probes.delete(path))
			probes.set(path, probe)
		}
		return probe
	}

	async function readVolume(path: string) {
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			return await Promise.race([
				getProbe(path),
				new Promise<null>((done) => {
					timer = setTimeout(() => done(null), STAT_TIMEOUT_MS)
				}),
			])
		} finally {
			clearTimeout(timer)
		}
	}

	async function readVolumes(): Promise<PreviewVolume[]> {
		const samples = await Promise.all(config.map(({ path }) => readVolume(path)))
		const capacityIds = new Map<string, string>()
		function root(id: string): string {
			const parent = capacityIds.get(id)
			return parent ? root(parent) : id
		}
		for (const [index, { capacityGroup }] of config.entries()) {
			const sample = samples[index]
			if (sample && capacityGroup) {
				const device = root(`device:${sample.device}`)
				const group = root(`group:${capacityGroup}`)
				if (device !== group) {
					capacityIds.set(device, group)
				}
			}
		}
		return config.map(({ id, role, label, torrentPath, reserveBytes }, index) => {
			const sample = samples[index]
			return {
				id,
				role,
				label,
				torrentPath,
				reserveBytes,
				availableBytes: sample?.availableBytes ?? null,
				capacityId: sample ? root(`device:${sample.device}`) : null,
			}
		})
	}

	return () => {
		if (cached && Date.now() < cached.until) {
			return Promise.resolve(cached.volumes)
		}
		pending ??= readVolumes()
			.then((volumes) => {
				cached = { until: Date.now() + 10_000, volumes }
				return volumes
			})
			.finally(() => {
				pending = undefined
			})
		return pending
	}
}
