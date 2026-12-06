import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import type {
	LibraryFolderRef,
	LibraryShowDeletePreview,
	LibraryShowDeleteResult,
	LibraryShowDeleteTorrent,
} from '../src/types/library-folder-actions.ts'
import { DELETION_PREVIEW_TTL, type createLibraryFolderDeletion, retainPreview } from './library-folder-deletion.ts'
import { MediaCatalogError } from './media-catalog.ts'
import type { createQbittorrentAcquisition } from './qbittorrent-acquisition.ts'

interface TitleScope {
	key: string
	fileRefs: () => LibraryFolderRef[]
	torrentHashes: () => string[]
}

interface TitlePreview {
	key: string
	expiresAt: number
	filesId?: string
	torrents: LibraryShowDeleteTorrent[]
}

type DeleteResult = Omit<LibraryShowDeleteResult, 'deleted'>
const NO_FILES = { deletedFiles: 0, deletedFolders: 0, errors: [] } satisfies DeleteResult

export function readTitleDeletionOptions(body: unknown) {
	if (body === undefined) {
		return { deleteFiles: true, removeTorrents: false }
	}
	if (
		!(body && typeof body === 'object' && 'deleteFiles' in body && 'removeTorrents' in body) ||
		typeof body.deleteFiles !== 'boolean' ||
		typeof body.removeTorrents !== 'boolean' ||
		!(body.deleteFiles || body.removeTorrents)
	) {
		throw new MediaCatalogError(400, 'Choose whether to delete local files or remove linked torrents.')
	}
	return { deleteFiles: body.deleteFiles, removeTorrents: body.removeTorrents }
}

function sameTorrents(live: LibraryShowDeleteTorrent[], expected: LibraryShowDeleteTorrent[]) {
	const byHash = new Map(live.map((record) => [record.hash, record.name]))
	return live.length === expected.length && expected.every(({ hash, name }) => byHash.get(hash) === name)
}

export function createLibraryTitleDeletion(
	files: ReturnType<typeof createLibraryFolderDeletion>,
	qb: Pick<ReturnType<typeof createQbittorrentAcquisition>, 'listTorrentEntries' | 'removeTorrents'>,
	forgetTorrents: (removed: Set<string>) => void
) {
	const previews = new Map<string, TitlePreview>()

	async function list(scope: TitleScope) {
		try {
			return await qb.listTorrentEntries(scope.torrentHashes())
		} catch {
			throw new MediaCatalogError(502, 'Could not verify the linked torrents in qBittorrent.')
		}
	}

	async function preview(scope: TitleScope, { deleteFiles, removeTorrents }: ReturnType<typeof readTitleDeletionOptions>) {
		if (!removeTorrents) {
			return files.previewTitle(scope.key, scope.fileRefs())
		}
		const [disk, torrents] = await Promise.all([deleteFiles ? files.previewTitle(scope.key, scope.fileRefs()) : undefined, list(scope)])
		const id = randomUUID()
		retainPreview(previews, id, { key: scope.key, expiresAt: Date.now() + DELETION_PREVIEW_TTL, filesId: disk?.id, torrents })
		const output: LibraryShowDeletePreview = { id, files: disk?.files ?? [], folders: disk?.folders ?? [], torrents }
		return output
	}

	async function verifyRemoved(hashes: string[]) {
		let remaining = await qb.listTorrentEntries(hashes)
		for (let attempt = 0; remaining.length > 0 && attempt < 2; attempt++) {
			await setTimeout(100)
			remaining = await qb.listTorrentEntries(hashes)
		}
		return remaining
	}

	async function removeConfirmedTorrents(torrents: LibraryShowDeleteTorrent[]) {
		const hashes = torrents.map(({ hash }) => hash)
		if (hashes.length === 0) {
			return { deletedTorrents: 0 }
		}
		// If a request times out after applying a batch, reconcile with the client before reporting the outcome.
		await qb.removeTorrents(hashes).catch(() => undefined)
		const remaining = await verifyRemoved(hashes).catch(() => undefined)
		if (remaining === undefined) {
			return {
				deletedTorrents: 0,
				torrentErrors: torrents.map((record) => ({ ...record, message: 'Could not verify removal in qBittorrent.' })),
			}
		}
		const stillPresent = new Set(remaining.map(({ hash }) => hash))
		const removed = new Set(hashes.filter((hash) => !stillPresent.has(hash)))
		if (removed.size > 0) {
			forgetTorrents(removed)
		}
		return {
			deletedTorrents: removed.size,
			torrentErrors: torrents
				.filter(({ hash }) => stillPresent.has(hash))
				.map((record) => ({ ...record, message: 'This torrent is still in qBittorrent.' })),
		}
	}

	async function applyPreview(scope: TitleScope, plan: TitlePreview): Promise<DeleteResult> {
		const [disk, live] = await Promise.all([
			plan.filesId ? files.prepareTitleConfirmation(scope.key, plan.filesId, scope.fileRefs()) : undefined,
			list(scope),
		])
		if (!sameTorrents(live, plan.torrents)) {
			throw new MediaCatalogError(409, 'The linked torrents changed. Review the current torrents before deleting.')
		}
		if (!disk && live.length === 0) {
			throw new MediaCatalogError(409, 'There are no linked torrents to remove.')
		}

		const removed = await removeConfirmedTorrents(plan.torrents)
		const removedFiles = disk && (removed.torrentErrors?.length ?? 0) === 0 ? await disk() : NO_FILES
		return { ...removedFiles, ...removed }
	}

	function confirm(scope: TitleScope, id: string): Promise<DeleteResult> {
		const plan = previews.get(id)
		if (!plan) {
			return files.confirmTitle(scope.key, id, scope.fileRefs())
		}
		if (plan.key !== scope.key || plan.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This deletion preview expired. Review the selection again.')
		}
		previews.delete(id)
		return applyPreview(scope, plan)
	}

	return { preview, confirm }
}
