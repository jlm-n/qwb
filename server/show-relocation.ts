import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { ShowRelocationPreview, ShowRelocationPreviewItem, ShowRelocationProgress } from '../src/types/library-media.ts'
import type { LibraryRoot } from './library-files.ts'
import { isLibraryFolderPath } from './library-folder-path.ts'
import { MediaCatalogError, type createMediaCatalog } from './media-catalog.ts'
import { isMediaVideo } from './media-matching.ts'
import {
	type QbittorrentAddedTorrent,
	TorrentDestinationError,
	type createQbittorrentAcquisition,
	libraryTorrentFolder,
} from './qbittorrent-acquisition.ts'

type Catalog = Pick<
	ReturnType<typeof createMediaCatalog>,
	'detail' | 'validatePreferredFolder' | 'setPreferredFolder' | 'showRelocationTorrents'
>
type Client = Pick<ReturnType<typeof createQbittorrentAcquisition>, 'find' | 'setLocation'>
type LinkedTorrent = ReturnType<Catalog['showRelocationTorrents']>[number]

const SEASON_FOLDER = /^(?:(?:season[ ._-]*|s)\d{1,4}|specials)$/i
const TRAILING_SLASHES = /\/+$/
const MOVE_TIMEOUT_MS = 30 * 60 * 1000
const PREVIEW_CONCURRENCY = 4
const STALE_PREVIEW = 'The relocation plan changed. Review the current paths before relocating torrents.'

interface RelocationContext {
	key: string
	folder: string
	preferredFolder: string | null
	sources: string[]
	destination: string
	torrents: LinkedTorrent[]
}

function below(folder: string, path: string): string | undefined {
	if (path === folder) {
		return ''
	}
	const prefix = folder === '/' ? '/' : `${folder}/`
	return path.startsWith(prefix) ? path.slice(prefix.length) : undefined
}

function relativeShowFolder(root: LibraryRoot, input: string | null): string | null {
	if (input === null) {
		return null
	}
	const path = input.trim().replace(TRAILING_SLASHES, '')
	const relative = path.startsWith('/') ? below(libraryTorrentFolder(root, ''), path) : path
	if (!(relative && isLibraryFolderPath(relative))) {
		throw new MediaCatalogError(400, 'Choose a show folder under the configured TV shows root.')
	}
	try {
		libraryTorrentFolder(root, relative)
	} catch (error) {
		if (error instanceof TorrentDestinationError) {
			throw new MediaCatalogError(400, error.message)
		}
		throw error
	}
	return relative
}

function newTorrentLocation(torrent: QbittorrentAddedTorrent, sources: string[], destination: string) {
	const sourceFolder = sources.find((source) => below(source, torrent.savePath) !== undefined)
	if (below(destination, torrent.savePath) !== undefined && (!sourceFolder || destination.length >= sourceFolder.length)) {
		return torrent.savePath
	}
	if (sourceFolder) {
		return posix.join(destination, posix.relative(sourceFolder, torrent.savePath))
	}
	for (const source of sources) {
		const embedded = below(torrent.savePath, source)
		if (embedded && torrent.files?.every((file) => file.startsWith(`${embedded}/`))) {
			const suffix = `/${embedded}`
			if (destination.endsWith(suffix)) {
				return destination.slice(0, -suffix.length) || '/'
			}
			throw new TorrentDestinationError(
				`The torrent itself contains the ${embedded} folder. Move it manually to change that folder name.`
			)
		}
	}
	// An episode saved outside the library can still have an explicit season directory.
	const leaf = posix.basename(torrent.savePath)
	return SEASON_FOLDER.test(leaf) ? posix.join(destination, leaf) : destination
}

function validateMove(torrent: QbittorrentAddedTorrent, { indexes, explicit }: LinkedTorrent) {
	if (torrent.state === 'moving') {
		throw new TorrentDestinationError('The torrent is already moving in qBittorrent. Try again after it finishes.')
	}
	if (!torrent.files || (!explicit && torrent.files.some((file, index) => isMediaVideo(file) && !indexes.has(index)))) {
		throw new TorrentDestinationError('Could not verify that all video files in this torrent belong to this show.')
	}
}

async function previewTorrent(qb: Client, linked: LinkedTorrent, context: RelocationContext): Promise<ShowRelocationPreviewItem> {
	const { hash, name } = linked
	let currentPath: string | null = null
	let newPath: string | null = null
	try {
		const torrent = await qb.find(hash)
		if (!torrent) {
			return { hash, name, currentPath, newPath, state: 'skip', reason: 'The torrent is no longer in qBittorrent.' }
		}
		currentPath = torrent.savePath
		newPath = newTorrentLocation(torrent, context.sources, context.destination)
		if (currentPath === newPath) {
			return { hash, name, currentPath, newPath, state: 'skip', reason: 'The torrent is already at the proposed save path.' }
		}
		validateMove(torrent, linked)
		return { hash, name, currentPath, newPath, state: 'move' }
	} catch (error) {
		const reason = error instanceof TorrentDestinationError ? error.message : 'Could not verify the torrent in qBittorrent.'
		return { hash, name, currentPath, newPath, state: 'blocked', reason }
	}
}

export function createShowRelocation(
	root: LibraryRoot,
	catalog: Catalog,
	qb: Client,
	assertCanStart: () => void,
	onFinished: (key: string, moved: number) => void | Promise<void>
) {
	const jobs = new Map<string, ShowRelocationProgress>()
	const controller = new AbortController()
	const previewSecret = randomBytes(32)
	let active: Promise<void> | undefined
	const rootPath = libraryTorrentFolder(root, '')

	function read(key: string) {
		const { title } = catalog.detail(key)
		const relocation = jobs.get(title.key) ?? null
		return { root: rootPath, folder: title.preferredFolder ?? null, relocation, refreshing: relocation?.state === 'running' }
	}

	function contextFor(detail: ReturnType<Catalog['detail']>, folder: string): RelocationContext {
		const { title } = detail
		catalog.validatePreferredFolder(title.key, folder, true)
		const sources = [...new Set([title.preferredFolder, ...(title.observedFolders ?? []), title.folder])]
			.filter((path): path is string => Boolean(path) && isLibraryFolderPath(path))
			.map((path) => libraryTorrentFolder(root, path))
			.sort((a, b) => b.length - a.length)
		return {
			key: title.key,
			folder,
			preferredFolder: title.preferredFolder ?? null,
			sources,
			destination: libraryTorrentFolder(root, folder),
			torrents: catalog.showRelocationTorrents(detail),
		}
	}

	function previewToken(
		{ key, folder, preferredFolder, sources, destination, torrents }: RelocationContext,
		rows: ShowRelocationPreviewItem[]
	) {
		const evidence = torrents.map(({ hash, name, explicit, indexes }) => [hash, name, explicit, [...indexes].sort((a, b) => a - b)])
		const payload = JSON.stringify([key, folder, preferredFolder, sources, destination, evidence, rows])
		return createHmac('sha256', previewSecret).update(payload).digest('hex')
	}

	async function review(context: RelocationContext): Promise<ShowRelocationPreview> {
		const rows: ShowRelocationPreviewItem[] = []
		for (let start = 0; start < context.torrents.length; start += PREVIEW_CONCURRENCY) {
			controller.signal.throwIfAborted()
			const batch = context.torrents.slice(start, start + PREVIEW_CONCURRENCY)
			rows.push(...(await Promise.all(batch.map((linked) => previewTorrent(qb, linked, context)))))
		}
		controller.signal.throwIfAborted()
		const token = previewToken(context, rows)
		// Library operations can complete while the live qBittorrent paths are being read.
		const latest = contextFor(catalog.detail(context.key), context.folder)
		if (token !== previewToken(latest, rows)) {
			throw new MediaCatalogError(409, STALE_PREVIEW)
		}
		return { token, torrents: rows }
	}

	function explicitFolder(folder: string | null): string {
		if (!folder) {
			throw new MediaCatalogError(400, 'Choose an explicit save path to relocate linked torrents.')
		}
		return folder
	}

	function preview(key: string, input: string) {
		const detail = catalog.detail(key)
		const folder = explicitFolder(relativeShowFolder(root, input))
		return review(contextFor(detail, folder))
	}

	async function waitForLocation(hash: string, location: string) {
		const deadline = Date.now() + MOVE_TIMEOUT_MS
		do {
			controller.signal.throwIfAborted()
			const current = await qb.find(hash)
			if (!current) {
				throw new TorrentDestinationError('The torrent is no longer in qBittorrent.')
			}
			if (current.state === 'error' || current.state === 'missingFiles') {
				throw new TorrentDestinationError('qBittorrent reported an error while moving the torrent.')
			}
			if (current.savePath === location && current.state !== 'moving') {
				return
			}
			await wait(1000, undefined, { signal: controller.signal, ref: false })
		} while (Date.now() < deadline)
		throw new TorrentDestinationError('qBittorrent did not confirm the new save path before the timeout.')
	}

	async function relocateTorrent(linked: LinkedTorrent, context: RelocationContext, reviewed?: ShowRelocationPreviewItem) {
		const plan = reviewed && reviewed.state !== 'move' ? reviewed : await previewTorrent(qb, linked, context)
		if (reviewed && (reviewed.state !== plan.state || reviewed.currentPath !== plan.currentPath || reviewed.newPath !== plan.newPath)) {
			throw new TorrentDestinationError(STALE_PREVIEW)
		}
		if (plan.state === 'skip') {
			return false
		}
		if (plan.state !== 'move' || !plan.newPath) {
			throw new TorrentDestinationError(plan.reason ?? 'Could not verify the new save path.')
		}
		controller.signal.throwIfAborted()
		await qb.setLocation(linked.hash, plan.newPath)
		await waitForLocation(linked.hash, plan.newPath)
		return true
	}

	async function relocate(context: RelocationContext, job: ShowRelocationProgress, reviewed?: ShowRelocationPreviewItem[]) {
		for (const [index, linked] of context.torrents.entries()) {
			if (controller.signal.aborted) {
				break
			}
			job.current = linked.name
			try {
				if (await relocateTorrent(linked, context, reviewed?.[index])) {
					job.moved += 1
				} else {
					job.skipped += 1
				}
			} catch (error) {
				const message = error instanceof TorrentDestinationError ? error.message : 'qBittorrent could not confirm the move.'
				job.failed.push({ name: linked.name, message })
			} finally {
				job.completed += 1
			}
		}
	}

	function assertCanMove() {
		if (active) {
			throw new MediaCatalogError(409, 'Wait for the current torrent relocation to finish.')
		}
		assertCanStart()
	}

	function assertCurrentPreview(context: RelocationContext, reviewed: ShowRelocationPreview, token: string | undefined) {
		assertCanMove()
		const latest = contextFor(catalog.detail(context.key), context.folder)
		if (token !== reviewed.token || token !== previewToken(latest, reviewed.torrents)) {
			throw new MediaCatalogError(409, STALE_PREVIEW)
		}
	}

	async function save(key: string, input: string | null, move: boolean, token?: string) {
		const detail = catalog.detail(key)
		const { title } = detail
		if (jobs.get(title.key)?.state === 'running') {
			throw new MediaCatalogError(409, 'Wait for the current torrent relocation to finish.')
		}
		const folder = relativeShowFolder(root, input)
		if (!move) {
			const saved = catalog.setPreferredFolder(title.key, folder, true)
			jobs.delete(title.key)
			return saved
		}
		const targetFolder = explicitFolder(folder)
		assertCanMove()
		const context = contextFor(detail, targetFolder)
		const reviewed = token === undefined ? undefined : await review(context)
		if (reviewed) {
			assertCurrentPreview(context, reviewed, token)
		}
		const saved = catalog.setPreferredFolder(title.key, targetFolder, true)
		const total = context.torrents.length
		const job: ShowRelocationProgress = {
			id: randomUUID(),
			state: total > 0 ? 'running' : 'complete',
			total,
			completed: 0,
			moved: 0,
			skipped: 0,
			failed: [],
		}
		jobs.set(title.key, job)
		if (total > 0) {
			active = relocate(context, job, reviewed?.torrents).finally(() => {
				job.state = 'complete'
				job.current = undefined
				active = undefined
				return onFinished(title.key, job.moved)
			})
		}
		return { ...saved, relocation: job }
	}

	return {
		read,
		preview,
		save,
		busy: () => active !== undefined,
		async close() {
			controller.abort()
			await active
		},
	}
}
