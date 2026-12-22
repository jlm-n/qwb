import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay, setImmediate as yieldTurn } from 'node:timers/promises'
import type { LibraryRootId } from '../src/types/library-inventory.ts'
import type { MediaInfoRefreshStatus, MediaInfoTags } from '../src/types/media-info.ts'
import { MediaCatalogError } from './media-catalog.ts'

export interface MediaInfoIndexedFile {
	root: LibraryRootId
	path: string
	size: number
	modifiedAt: string
	identity: string
	rootIdentity: string
}

type CachedAnalysis = MediaInfoIndexedFile & { tags: string }
type FileRef = Pick<MediaInfoIndexedFile, 'root' | 'path'>
type CachedKey = Pick<MediaInfoIndexedFile, 'rootIdentity' | 'identity' | 'size' | 'modifiedAt'>

function key({ root, path }: FileRef) {
	return `${root}/${path}`
}

function sameFile(previous: CachedKey | undefined, next: CachedKey) {
	return (
		previous?.rootIdentity === next.rootIdentity &&
		previous.identity === next.identity &&
		previous.modifiedAt === next.modifiedAt &&
		previous.size === next.size
	)
}

export function readMediaInfoRefreshScope(body: unknown): LibraryRootId | null {
	if (body === undefined || (body && typeof body === 'object' && !Array.isArray(body) && !('root' in body))) {
		return null
	}
	if (body && typeof body === 'object' && 'root' in body && (body.root === 'movies' || body.root === 'tvshows')) {
		return body.root
	}
	throw new MediaCatalogError(400, 'Select movies, TV shows, or the whole library.')
}

export function createMediaInfoRefresh({
	database,
	listFiles,
	currentFile,
	probe,
}: {
	database: DatabaseSync
	listFiles: (root: LibraryRootId | null) => MediaInfoIndexedFile[]
	currentFile: (file: FileRef) => MediaInfoIndexedFile | undefined
	probe: (file: FileRef & { kind: 'file' }) => Promise<MediaInfoTags>
}) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS media_info_tags (
			root TEXT NOT NULL, path TEXT NOT NULL, root_identity TEXT NOT NULL, identity TEXT NOT NULL,
			size INTEGER NOT NULL, modified_at TEXT NOT NULL, tags TEXT NOT NULL,
			PRIMARY KEY (root, path)
		);
		CREATE TABLE IF NOT EXISTS media_info_refresh (
			id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL
		);
	`)
	const rows = database
		.prepare(`
		SELECT root, path, root_identity AS rootIdentity, identity, size, modified_at AS modifiedAt, tags FROM media_info_tags
	`)
		.all() as unknown as CachedAnalysis[]
	const cached = new Map(rows.map(({ tags, ...file }) => [key(file), { ...file, tags: JSON.parse(tags) as MediaInfoTags }]))
	const writeTags = database.prepare(`
		INSERT INTO media_info_tags (root, path, root_identity, identity, size, modified_at, tags) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (root, path) DO UPDATE SET root_identity=excluded.root_identity, identity=excluded.identity,
			size=excluded.size, modified_at=excluded.modified_at, tags=excluded.tags
	`)
	const writeRefresh = database.prepare('INSERT OR REPLACE INTO media_info_refresh (id, state) VALUES (1, ?)')
	const saved = database.prepare('SELECT state FROM media_info_refresh WHERE id = 1').get()?.state
	let status: MediaInfoRefreshStatus =
		typeof saved === 'string'
			? (JSON.parse(saved) as MediaInfoRefreshStatus)
			: {
					running: false,
					root: null,
					processed: 0,
					total: 0,
					failed: 0,
					skipped: 0,
					startedAt: null,
					lastRefreshedAt: null,
					error: null,
				}
	const stop = new AbortController()
	let active: Promise<void> | undefined

	async function readTags(file: FileRef) {
		const target = { kind: 'file' as const, root: file.root, path: file.path }
		while (!stop.signal.aborted) {
			try {
				return await probe(target)
			} catch (error) {
				if (!(error instanceof MediaCatalogError && error.status === 429)) {
					throw error
				}
				await delay(200, undefined, { signal: stop.signal })
			}
		}
	}

	async function analyze(file: MediaInfoIndexedFile) {
		const k = key(file)
		if (sameFile(cached.get(k), file)) {
			status.skipped++
			return
		}
		const tags = await readTags(file)
		if (!tags || stop.signal.aborted || !sameFile(currentFile(file), file)) {
			status.skipped++
			return
		}
		const { root, path, rootIdentity, identity, size, modifiedAt } = file
		writeTags.run(root, path, rootIdentity, identity, size, modifiedAt, JSON.stringify(tags))
		cached.set(k, { ...file, tags })
	}

	async function processFile(file: MediaInfoIndexedFile) {
		try {
			await analyze(file)
		} catch (error) {
			status.failed++
			if (error instanceof MediaCatalogError && error.status === 503) {
				status.error = error.message
			}
		} finally {
			status.processed++
		}
	}

	async function run(root: LibraryRootId | null) {
		const files = listFiles(root)
		status.total = files.length
		for (const file of files) {
			if (stop.signal.aborted || status.error) {
				return
			}
			await processFile(file)
			if (status.processed % 128 === 0) {
				await yieldTurn()
			}
		}
		if (status.failed > 0) {
			status.error ??= `MediaInfo could not analyze ${status.failed} of ${status.total} files.`
		}
		if (status.failed === 0 || status.failed < status.total) {
			status.lastRefreshedAt = new Date().toISOString()
		}
	}

	return {
		tags(file: MediaInfoIndexedFile) {
			const entry = cached.get(key(file))
			return sameFile(entry, file) ? entry?.tags : undefined
		},
		status: () => ({ ...status }),
		start(root: LibraryRootId | null) {
			if (active || stop.signal.aborted) {
				throw new MediaCatalogError(409, 'Wait for the current MediaInfo refresh to finish.')
			}
			status = {
				...status,
				running: true,
				root,
				processed: 0,
				total: 0,
				failed: 0,
				skipped: 0,
				startedAt: new Date().toISOString(),
				error: null,
			}
			active = delay(0)
				.then(() => run(root))
				.catch(() => {
					if (!stop.signal.aborted) {
						status.error = 'Could not refresh the MediaInfo tags.'
					}
				})
				.finally(() => {
					status.running = false
					active = undefined
					if (!stop.signal.aborted) {
						try {
							writeRefresh.run(JSON.stringify(status))
						} catch {
							status.error = 'Could not save the MediaInfo refresh status.'
						}
					}
				})
		},
		async close() {
			stop.abort()
			await active
		},
	}
}
