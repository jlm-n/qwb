interface TorrentMember {
	hash: string
	name: string
	tracker?: string
	index: number
	path: string
	size: number
	progress: number
	priority: number
}

export interface TorrentInventory {
	complete: boolean
	members: TorrentMember[]
	unresolved?: { hash?: string; storagePaths?: string[] }[]
}

interface FileMetadata {
	index: number
	segments: string[]
	size: number
	progress: number
	priority: number
}

type InventoryProgress = (read: number, total: number) => void

const REQUEST_TIMEOUT_MS = 15_000
const INVENTORY_TIMEOUT_MS = 60_000
const FILE_REQUEST_CONCURRENCY = 6
const TORRENT_ID = /^(?:[\da-f]{40}|[\da-f]{64})$/i
const TRAILING_SLASHES = /\/+$/

export function torrentTrackerHostname(value: unknown): string | undefined {
	return typeof value === 'string' ? URL.parse(value)?.hostname || undefined : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonnegativeInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function relativeSegments(path: unknown): string[] | undefined {
	if (typeof path !== 'string' || path.includes('\\') || path.includes('\0')) {
		return
	}
	const segments = path.split('/')
	if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
		return
	}
	return segments
}

function absolutePath(path: unknown): string | undefined {
	if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
		return
	}
	const normalized = path.replace(TRAILING_SLASHES, '') || '/'
	if (normalized === '/' || relativeSegments(normalized.slice(1))) {
		return normalized
	}
}

function readManifest(value: unknown): FileMetadata[] | undefined {
	if (!Array.isArray(value) || value.length === 0) {
		return
	}
	const files: FileMetadata[] = []
	const indexes = new Set<number>()
	const paths = new Set<string>()
	for (const item of value) {
		if (!isRecord(item)) {
			return
		}
		const { index, name, size, progress, priority } = item
		const segments = relativeSegments(name)
		if (segments === undefined || !isNonnegativeInteger(index) || !isNonnegativeInteger(size) || !isNonnegativeInteger(priority)) {
			return
		}
		if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) {
			return
		}
		const path = segments.join('/')
		if (indexes.has(index) || paths.has(path)) {
			return
		}
		indexes.add(index)
		paths.add(path)
		files.push({ index, segments, size, progress, priority })
	}
	return files
}

function joinPath(base: string, relative: string): string {
	return `${base === '/' ? '' : base}/${relative}`
}

function storageLocation(content: string, torrent: Record<string, unknown>, files: FileMetadata[]): string | undefined {
	const first = files[0].segments
	const sharedRoot = files.every(({ segments }) => segments.length > 1 && segments[0] === first[0]) ? first[0] : undefined
	// qBittorrent's content path includes the entire single-file path or the
	// first shared directory of a pack, rooted at its current storage location.
	const contentSuffix = files.length === 1 ? first.join('/') : sharedRoot
	let base = content
	if (contentSuffix !== undefined) {
		const suffix = `/${contentSuffix}`
		if (!content.endsWith(suffix)) {
			return
		}
		base = content.slice(0, -suffix.length) || '/'
	}

	if (typeof torrent.root_path === 'string') {
		const expectedRoot = sharedRoot === undefined ? '' : joinPath(base, sharedRoot)
		const reportedRoot = torrent.root_path === '' ? '' : absolutePath(torrent.root_path)
		if (reportedRoot !== expectedRoot) {
			return
		}
	}

	const locations = [absolutePath(torrent.save_path), absolutePath(torrent.download_path)].filter(Boolean)
	if (locations.length > 0 && !locations.includes(base)) {
		return
	}
	return base
}

function unresolvedTorrent(value: unknown): NonNullable<TorrentInventory['unresolved']>[number] {
	const torrent = isRecord(value) ? value : undefined
	const hash = typeof torrent?.hash === 'string' && TORRENT_ID.test(torrent.hash) ? torrent.hash.toLowerCase() : undefined
	if (torrent?.has_metadata === false && torrent.state !== 'moving') {
		const save = absolutePath(torrent.save_path)
		const download = torrent.download_path === '' ? '' : absolutePath(torrent.download_path)
		if (save && download !== undefined) {
			// A metadata-less torrent has no renamed members and can only acquire files under these paths.
			return { hash, storagePaths: download && download !== save ? [save, download] : [save] }
		}
	}
	return { hash }
}

function reportedStoragePaths(torrent: Record<string, unknown>) {
	const save = absolutePath(torrent.save_path)
	const download = absolutePath(torrent.download_path)
	if (!save || (torrent.download_path !== undefined && torrent.download_path !== '' && !download)) {
		return
	}
	return download && download !== save ? [save, download] : [save]
}

function relativeContentPath(base: string, content: string) {
	const prefix = base === '/' ? '/' : `${base}/`
	return content === base ? '' : content.startsWith(prefix) ? content.slice(prefix.length) : undefined
}

function reportsConsistentRoot(torrent: Record<string, unknown>, content: string) {
	if (torrent.root_path === undefined || torrent.root_path === '') {
		return true
	}
	const root = absolutePath(torrent.root_path)
	return root !== undefined && relativeContentPath(root, content) !== undefined
}

function destinationScopes(torrent: unknown): string[] | undefined {
	if (!isRecord(torrent) || torrent.state === 'moving') {
		return
	}
	if (torrent.has_metadata === false) {
		return unresolvedTorrent(torrent).storagePaths
	}
	const content = absolutePath(torrent.content_path)
	const bases = reportedStoragePaths(torrent)
	if (!(content && bases && reportsConsistentRoot(torrent, content))) {
		return
	}
	const relativePaths = bases.map((base) => relativeContentPath(base, content)).filter((path): path is string => path !== undefined)
	if (relativePaths.length === 0) {
		return
	}
	// content_path covers the file, the common torrent directory, or the entire
	// storage location for a rootless torrent. Check its scope under every
	// reported location so an incomplete torrent's final destination is covered.
	return bases.flatMap((base) => relativePaths.map((relative) => (relative ? joinPath(base, relative) : base)))
}

function requestTorrentData(base: URL, endpoint: string, apiKey: string, signal: AbortSignal) {
	return fetch(new URL(endpoint, base), {
		headers: { Authorization: `Bearer ${apiKey}` },
		redirect: 'error',
		signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
	})
}

async function readFileList(base: URL, hash: string, apiKey: string, signal: AbortSignal): Promise<unknown> {
	try {
		const response = await requestTorrentData(base, `files?${new URLSearchParams({ hash })}`, apiKey, signal)
		if (response.ok) {
			return await response.json()
		}
		await response.body?.cancel()
	} catch {
		// A failed member request leaves that torrent unresolved for this scan.
	}
}

async function readMembers(
	torrent: unknown,
	base: URL,
	apiKey: string,
	signal: AbortSignal,
	includeDestinationPaths: boolean
): Promise<TorrentMember[] | undefined> {
	if (!isRecord(torrent) || torrent.has_metadata === false || torrent.state === 'moving') {
		return
	}
	const { hash, name } = torrent
	if (typeof hash !== 'string' || !TORRENT_ID.test(hash) || typeof name !== 'string') {
		return
	}
	const content = absolutePath(torrent.content_path)
	if (content === undefined) {
		return
	}
	const payload = torrent.files === undefined ? await readFileList(base, hash, apiKey, signal) : torrent.files
	const files = readManifest(payload)
	if (files === undefined) {
		return
	}
	const storage = storageLocation(content, torrent, files)
	if (storage === undefined) {
		return
	}
	const destinations = includeDestinationPaths ? reportedStoragePaths(torrent) : [storage]
	const tracker = torrentTrackerHostname(torrent.tracker)
	return destinations?.flatMap((base) =>
		files.map(({ segments, ...file }) => ({ hash, name, tracker, ...file, path: joinPath(base, segments.join('/')) }))
	)
}

function torrentsEndpoint(target: URL) {
	const base = new URL(target)
	base.pathname = `${base.pathname.replace(TRAILING_SLASHES, '')}/api/v2/torrents/`
	return base
}

async function readTorrentList(base: URL, apiKey: string, signal: AbortSignal, includeFiles: boolean): Promise<unknown[]> {
	let response = await requestTorrentData(base, includeFiles ? 'info?includeFiles=true' : 'info', apiKey, signal)
	if (includeFiles && response.status === 400) {
		await response.body?.cancel()
		response = await requestTorrentData(base, 'info', apiKey, signal)
	}
	if (!response.ok) {
		await response.body?.cancel()
		throw new Error(`qBittorrent torrent list request failed (HTTP ${response.status})`)
	}
	const torrents: unknown = await response.json()
	if (!Array.isArray(torrents)) {
		throw new Error('qBittorrent returned an invalid torrent list')
	}
	return torrents
}

async function readInventoryMembers(
	torrents: unknown[],
	base: URL,
	apiKey: string,
	signal: AbortSignal,
	includeDestinationPaths = false,
	onProgress?: InventoryProgress
): Promise<TorrentInventory> {
	const inventory: TorrentInventory = { complete: true, members: [] }
	const pending = torrents.values()
	let read = 0
	onProgress?.(read, torrents.length)
	const worker = async () => {
		for (const torrent of pending) {
			const members = await readMembers(torrent, base, apiKey, signal, includeDestinationPaths)
			if (members === undefined) {
				inventory.complete = false
				inventory.unresolved ??= []
				inventory.unresolved.push(unresolvedTorrent(torrent))
			} else {
				for (const member of members) {
					inventory.members.push(member)
				}
			}
			onProgress?.(++read, torrents.length)
		}
	}
	await Promise.all(Array.from({ length: Math.min(torrents.length, FILE_REQUEST_CONCURRENCY) }, worker))
	return inventory
}

export async function readTorrentInventory(target: URL, apiKey: string, onProgress?: InventoryProgress): Promise<TorrentInventory> {
	const base = torrentsEndpoint(target)
	const signal = AbortSignal.timeout(INVENTORY_TIMEOUT_MS)
	const torrents = await readTorrentList(base, apiKey, signal, true)
	return readInventoryMembers(torrents, base, apiKey, signal, false, onProgress)
}

export async function readTorrentMember(target: URL, apiKey: string, hash: string, index: number) {
	const base = torrentsEndpoint(target)
	const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	const response = await requestTorrentData(base, `info?${new URLSearchParams({ hashes: hash })}`, apiKey, signal)
	if (!response.ok) {
		await response.body?.cancel()
		throw new Error('Could not read the selected torrent.')
	}
	const torrents: unknown = await response.json()
	if (!Array.isArray(torrents)) {
		throw new Error('qBittorrent returned an invalid torrent list.')
	}
	const torrent = torrents.find((row: unknown) => unresolvedTorrent(row).hash === hash)
	if (torrent === undefined) {
		return { status: 'missing' } as const
	}
	const members = await readMembers(torrent, base, apiKey, signal, false)
	if (!members) {
		return { status: 'unresolved' } as const
	}
	const member = members.find((entry) => entry.index === index)
	return member ? ({ status: 'found', member } as const) : ({ status: 'missing' } as const)
}

export async function readTorrentDestinationInventory(
	target: URL,
	apiKey: string,
	hash: string,
	overlaps: (path: string) => boolean
): Promise<TorrentInventory> {
	const base = torrentsEndpoint(target)
	const signal = AbortSignal.timeout(INVENTORY_TIMEOUT_MS)
	const torrents = await readTorrentList(base, apiKey, signal, false)
	const candidates = torrents.filter((torrent) => {
		if (unresolvedTorrent(torrent).hash === hash) {
			return false
		}
		const scopes = destinationScopes(torrent)
		return scopes === undefined || scopes.some(overlaps)
	})
	return readInventoryMembers(candidates, base, apiKey, signal, true)
}
