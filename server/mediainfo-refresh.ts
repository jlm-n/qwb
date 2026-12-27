import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay, setImmediate as yieldTurn } from 'node:timers/promises'
import type { LibraryRootId } from '../src/types/library-inventory.ts'
import type { MediaInfoRefreshStatus, MediaInfoShowScope, MediaInfoTags } from '../src/types/media-info.ts'
import { MediaCatalogError } from './media-catalog.ts'

export interface MediaInfoIndexedFile {
	root: LibraryRootId
	path: string
	size: number
	modifiedAt: string
	identity: string
	rootIdentity: string
}

export interface MediaInfoTorrentFile {
	path: string
	fingerprint: string
}

type CachedAnalysis = MediaInfoIndexedFile & { tags: string; report: string | null }
type FileRef = Pick<MediaInfoIndexedFile, 'root' | 'path'>
type CachedKey = Pick<MediaInfoIndexedFile, 'rootIdentity' | 'identity' | 'size' | 'modifiedAt'>
const TAG_FIELDS: (keyof MediaInfoTags)[] = ['videoCodecs', 'hdr', 'audio', 'subtitles']

function readStoredTags(value: string): MediaInfoTags | null {
	try {
		const tags = JSON.parse(value) as Partial<MediaInfoTags> | null
		return tags &&
			TAG_FIELDS.every((field) => {
				const entries = tags[field]
				return Array.isArray(entries) && entries.every((entry) => typeof entry === 'string')
			})
			? (tags as MediaInfoTags)
			: null
	} catch {
		return null
	}
}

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

function readShowScope(body: Record<'showKey', unknown>): MediaInfoShowScope {
	const { showKey } = body
	const season = 'season' in body ? body.season : undefined
	const episodeId = 'episodeId' in body ? body.episodeId : undefined
	if (
		typeof showKey !== 'string' ||
		!showKey.trim() ||
		'root' in body ||
		!validScopeNumber(season, 0) ||
		!validScopeNumber(episodeId, 1)
	) {
		throw new MediaCatalogError(400, 'Select a TV show, season, or episode.')
	}
	if (season !== undefined && episodeId !== undefined) {
		throw new MediaCatalogError(400, 'Select a season or an episode.')
	}
	return { showKey, season, episodeId }
}

function validScopeNumber(value: unknown, min: number): value is number | undefined {
	return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= min)
}

export function readMediaInfoRefreshScope(body: unknown): LibraryRootId | MediaInfoShowScope | null {
	if (body && typeof body === 'object' && 'showKey' in body) {
		return readShowScope(body)
	}
	if (body && typeof body === 'object' && ('season' in body || 'episodeId' in body)) {
		throw new MediaCatalogError(400, 'Select a TV show, season, or episode.')
	}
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
			size INTEGER NOT NULL, modified_at TEXT NOT NULL, tags TEXT NOT NULL, report TEXT,
			PRIMARY KEY (root, path)
		);
		CREATE TABLE IF NOT EXISTS media_info_refresh (
			id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS media_info_torrent_reports (
			path TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL, report TEXT NOT NULL
		);
	`)
	if (
		!database
			.prepare('PRAGMA table_info(media_info_tags)')
			.all()
			.some(({ name }) => name === 'report')
	) {
		database.exec('ALTER TABLE media_info_tags ADD COLUMN report TEXT')
	}
	const rows = database
		.prepare(`
		SELECT root, path, root_identity AS rootIdentity, identity, size, modified_at AS modifiedAt, tags, report FROM media_info_tags
	`)
		.all() as unknown as CachedAnalysis[]
	const analyses = new Map(rows.map(({ tags, ...file }) => [key(file), { ...file, tags: readStoredTags(tags) }]))
	const writeTags = database.prepare(`
		INSERT INTO media_info_tags (root, path, root_identity, identity, size, modified_at, tags, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (root, path) DO UPDATE SET root_identity=excluded.root_identity, identity=excluded.identity,
			size=excluded.size, modified_at=excluded.modified_at, tags=excluded.tags, report=excluded.report
	`)
	const writeRefresh = database.prepare('INSERT OR REPLACE INTO media_info_refresh (id, state) VALUES (1, ?)')
	const readTorrentReport = database.prepare('SELECT report FROM media_info_torrent_reports WHERE path = ? AND fingerprint = ?')
	const writeTorrentReport = database.prepare(`
		INSERT INTO media_info_torrent_reports (path, fingerprint, report) VALUES (?, ?, ?)
		ON CONFLICT (path) DO UPDATE SET fingerprint=excluded.fingerprint, report=excluded.report
	`)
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
	type ScopedFiles = { scope?: MediaInfoShowScope; files: MediaInfoIndexedFile[] }

	function cached(file: MediaInfoIndexedFile) {
		const entry = analyses.get(key(file))
		return sameFile(entry, file) ? entry : undefined
	}

	function save(file: MediaInfoIndexedFile, updates: { tags?: MediaInfoTags; report?: string }) {
		if (stop.signal.aborted || !sameFile(currentFile(file), file)) {
			return false
		}
		const previous = cached(file)
		const tags = updates.tags ?? previous?.tags ?? null
		const report = updates.report ?? previous?.report ?? null
		const { root, path, rootIdentity, identity, size, modifiedAt } = file
		writeTags.run(root, path, rootIdentity, identity, size, modifiedAt, JSON.stringify(tags), report)
		analyses.set(key(file), { ...file, tags, report })
		return true
	}

	async function readTags(file: MediaInfoIndexedFile, force: boolean) {
		const target = { kind: 'file' as const, root: file.root, path: file.path }
		while (!stop.signal.aborted && (force || !cached(file)?.tags) && sameFile(currentFile(file), file)) {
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

	async function processFile(file: MediaInfoIndexedFile, force: boolean) {
		try {
			const tags = await readTags(file, force)
			if (!(tags && save(file, { tags }))) {
				status.skipped++
			}
		} catch (error) {
			status.failed++
			if (error instanceof MediaCatalogError && error.status === 503) {
				status.error = error.message
			}
		}
	}

	async function run(files: MediaInfoIndexedFile[], force: boolean) {
		status.total = files.length
		for (const file of files) {
			if (stop.signal.aborted || status.error) {
				return
			}
			if (!force && cached(file)?.tags) {
				status.skipped++
			} else {
				await processFile(file, force)
			}
			status.processed++
			if (status.processed % 128 === 0) {
				await yieldTurn()
			}
		}
		if (status.failed > 0) {
			status.error ??= `MediaInfo could not analyze ${status.failed} of ${status.total} files.`
		}
	}

	return {
		tags(file: MediaInfoIndexedFile) {
			return cached(file)?.tags ?? undefined
		},
		report: (file: MediaInfoIndexedFile) => cached(file)?.report ?? undefined,
		save,
		torrentReport: ({ path, fingerprint }: MediaInfoTorrentFile) =>
			readTorrentReport.get(path, fingerprint)?.report as string | undefined,
		saveTorrentReport({ path, fingerprint }: MediaInfoTorrentFile, report: string) {
			if (stop.signal.aborted) {
				return false
			}
			writeTorrentReport.run(path, fingerprint, report)
			return true
		},
		status: () => ({ ...status }),
		start(root: LibraryRootId | null, scoped?: ScopedFiles) {
			if (active || stop.signal.aborted) {
				throw new MediaCatalogError(409, 'Wait for the current MediaInfo refresh to finish.')
			}
			status = {
				...status,
				running: true,
				root,
				scope: scoped?.scope,
				processed: 0,
				total: scoped?.files.length ?? 0,
				failed: 0,
				skipped: 0,
				startedAt: new Date().toISOString(),
				error: null,
			}
			active = delay(0)
				.then(async () => {
					await run(scoped?.files ?? listFiles(root), scoped !== undefined)
					const refreshed = status.failed === 0 || status.failed < status.total
					if (!(scoped || stop.signal.aborted) && refreshed) {
						status.lastRefreshedAt = new Date().toISOString()
					}
				})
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
