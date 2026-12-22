import { mkdirSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { compileSearch } from '../src/lib/search.ts'
import type { LibraryFolderDeleteResult, LibraryFolderRef, LibraryShowDeleteResult } from '../src/types/library-folder-actions.ts'
import type { LibraryFile, LibraryRootId, LibraryScanProgress, LibraryStatus, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { MediaTitle, MediaTitleDetail, ShowFilesystemRefreshResult } from '../src/types/library-media.ts'
import type { MediaInfoShowScope } from '../src/types/media-info.ts'
import type { MonitoringUnassociated } from '../src/types/monitoring.ts'
import type { StoragePreview } from '../src/types/storage-preview.ts'
import type { TorrentAddPlan } from './cross-seed-add.ts'
import { createHdrPlot } from './hdr-plot.ts'
import { type InventorySearchRef, createLibraryAcquisition } from './library-acquisition.ts'
import {
	FILE_ORDERS,
	type InventoryFileRow,
	TEXT_SEARCH_FILES,
	createInventoryFolderChildren,
	createInventoryFolderSearch,
	inventoryFilterArgs,
	readFolderQuery,
	searchInventoryPattern,
} from './library-file-search.ts'
import {
	type LibraryRoot,
	type MappedPathObservation,
	type ObservedFile,
	type PathMapping,
	type RootSnapshot,
	inspectMappedPath,
	isUnreadablePath,
	libraryScanLocation,
	mapTorrentPath,
	reconcileFiles,
	scanLibrarySubfolders,
	scanRoot,
} from './library-files.ts'
import { createLibraryFolderDeletion } from './library-folder-deletion.ts'
import { isLibraryFolderPath, libraryFolderContainsFile } from './library-folder-path.ts'
import {
	FILESYSTEM_MAX_AGE,
	type FilesystemSnapshot,
	TORRENTS_MAX_AGE,
	type TorrentSnapshot,
	createInventoryRefreshStore,
	refreshStatus,
} from './library-refresh-store.ts'
import { ACTIVE_LIBRARY_FILES, createSnapshotSchema, replaceIndexedFolders, stageLibrarySnapshot } from './library-snapshot.ts'
import { createLibraryTitleDeletion, readTitleDeletionOptions } from './library-title-deletion.ts'
import { mediaResponse, readJsonBody } from './media-api.ts'
import { MediaCatalogError, createMediaCatalog } from './media-catalog.ts'
import { type MediaTorrentFile, isMediaVideo } from './media-matching.ts'
import { createMediaProviders } from './media-providers.ts'
import { type MediaInfoIndexedFile, createMediaInfoRefresh, readMediaInfoRefreshScope } from './mediainfo-refresh.ts'
import { createMediaInfo } from './mediainfo.ts'
import { createQbittorrentAcquisition } from './qbittorrent-acquisition.ts'
import { type TorrentInventory, readTorrentDestinationInventory, readTorrentInventory } from './qbittorrent-inventory.ts'
import { createShowRelocation } from './show-relocation.ts'
import { type UnraidPreviewEntry, createUnraidPreviewResolver } from './storage-preview-unraid.ts'
import { type PreviewFile, type PreviewVolume, planStoragePreview } from './storage-preview.ts'
import { readStoragePreviewVolumes, storagePreviewVolumeReader } from './storage-preview-volumes.ts'
import { createTrackerSearch } from './tracker-search.ts'

interface LibraryConfig {
	roots: LibraryRoot[]
	mappings: PathMapping[]
	database: string
	intervals: Record<InventorySource, number>
	metadataIntervals: Partial<Record<MetadataProvider, number>>
}

interface StoredRoot {
	identity: string
	last_scan_at: string
	generation: string | null
}

interface RootScan {
	root: LibraryRoot
	snapshot: RootSnapshot | undefined
	retainedFiles: ObservedFile[]
	lastScanAt: string | null
	stale: boolean
	error: string | null
}

type StoredFile = InventoryFileRow & ObservedFile

type InventorySource = LibraryRootId | 'torrents'
type RefreshKind = InventorySource | 'filesystem' | 'combined'
type RefreshTrigger = 'scheduled' | 'manual'

interface ScanRun {
	number: number
	progress: LibraryScanProgress
}

const ROOT_IDS = ['tvshows', 'movies'] as const
const INVENTORY_SOURCES = [...ROOT_IDS, 'torrents'] as const
const METADATA_PROVIDERS = ['tvdb', 'tmdb'] as const
type MetadataProvider = (typeof METADATA_PROVIDERS)[number]
const DEFAULT_SCAN_INTERVAL = 'QWB_LIBRARY_SCAN_INTERVAL_SECONDS'
const MEDIA_ROOTS = { show: 'tvshows', movie: 'movies' } as const
const TITLE_FILES_REFRESH = /^\/media\/titles\/([A-Za-z0-9_-]+)\/refresh-filesystem$/
const TITLE_FILES_DELETE = /^\/media\/titles\/([A-Za-z0-9_-]+)\/(delete-preview|delete-files)$/
const NO_TORRENTS: TorrentInventory = { complete: false, members: [] }
const LOG_INTERVAL_MS = 10_000
const TRAILING_SLASHES = /\/+$/
const FILE_SEARCH_TIMEOUT_MS = 2_000
const MAX_FILE_SEARCHES = 2
const SEASON_FOLDER_NAME = /^(?:(?:season[ ._-]*|s)(\d{1,4})|specials)$/i
const INCOMPLETE_FILE_SUFFIX = /\.!qb$/i
const MEDIAINFO_VIDEO_SUFFIX = /\.(?:mkv|mp4|m4v|avi|mov|wmv|webm|mpg|mpeg|ts|m2ts|mts|vob|ogm|flv)$/i

function logScan(scan: ScanRun, message: string, level: 'info' | 'warn' | 'error' = 'info') {
	const stream = level === 'info' ? process.stdout : process.stderr
	stream.write(`${new Date().toISOString()} [library] [${level}] [scan ${scan.number}] ${message}\n`)
}

function logProgress(scan: ScanRun) {
	const { phase, filesFound, torrentFilesChecked, torrentFilesTotal } = scan.progress
	const messages = {
		discovering: `Scanning media folders. Found ${filesFound} files so far`,
		'reading-torrents': `Waiting for qBittorrent. Found ${filesFound} files on disk`,
		matching: `Checked ${torrentFilesChecked} of ${torrentFilesTotal} torrent files`,
		saving: `Staged ${scan.progress.filesSaved ?? 0} of ${scan.progress.filesToSave ?? 0} inventory files`,
	}
	logScan(scan, messages[phase])
}

function logUnreadablePaths(scan: ScanRun, root: LibraryRootId, paths: string[], retainedCount: number) {
	if (paths.length === 0) {
		return
	}
	const examples = paths
		.slice(0, 5)
		.map((path) => JSON.stringify(`/${root}/${path}`))
		.join(', ')
	const pathLabel = paths.length === 1 ? 'path' : 'paths'
	const fileLabel = retainedCount === 1 ? 'file' : 'files'
	logScan(
		scan,
		`Skipped ${paths.length} unreadable ${pathLabel} under /${root} (${examples}). Retaining ${retainedCount} cached ${fileLabel}`,
		'warn'
	)
}

function parseMapping(value: unknown): PathMapping {
	if (typeof value !== 'object' || value === null || !('localPath' in value) || !('torrentPath' in value)) {
		throw new Error('Each library path mapping needs localPath and torrentPath')
	}
	const { localPath, torrentPath } = value
	if (typeof localPath !== 'string' || typeof torrentPath !== 'string' || !isAbsolute(localPath) || !posix.isAbsolute(torrentPath)) {
		throw new Error('Library paths must be absolute')
	}
	return { localPath: resolve(localPath), torrentPath: posix.resolve(torrentPath) }
}

function readInterval(value: string, name: string) {
	const interval = Number(value) * 1000
	if (!Number.isSafeInteger(interval) || interval < 0 || interval > 2_147_483_647) {
		throw new Error(`${name} must specify a valid nonnegative interval`)
	}
	return interval
}

function includesSource(kind: RefreshKind, source: InventorySource) {
	return kind === source || kind === 'combined' || (kind === 'filesystem' && source !== 'torrents')
}

function readConfig(env: NodeJS.ProcessEnv): LibraryConfig {
	const roots = ROOT_IDS.map((id) => {
		const prefix = `QWB_LIBRARY_${id.toUpperCase()}`
		return {
			id,
			...parseMapping({
				localPath: env[`${prefix}_DIR`] || `/${id}`,
				torrentPath: env[`${prefix}_QBITTORRENT_PATH`] || `/${id}`,
			}),
			marker: env[`${prefix}_MARKER`] || undefined,
		}
	})
	const extraMappings: unknown = JSON.parse(env.QWB_LIBRARY_PATH_MAPPINGS || '[]')
	if (!Array.isArray(extraMappings)) {
		throw new Error('QWB_LIBRARY_PATH_MAPPINGS must be a JSON array')
	}
	const mappings = [...roots, ...extraMappings.map(parseMapping)]
	if (new Set(roots.map((root) => root.localPath)).size !== roots.length) {
		throw new Error('TV and movie directories must be distinct')
	}
	const mappedPaths = new Map<string, string>()
	for (const mapping of mappings) {
		const existing = mappedPaths.get(mapping.torrentPath)
		if (existing && existing !== mapping.localPath) {
			throw new Error(`Conflicting mappings for ${mapping.torrentPath}`)
		}
		mappedPaths.set(mapping.torrentPath, mapping.localPath)
	}
	const torrentInterval = readInterval(env[DEFAULT_SCAN_INTERVAL] ?? '300', DEFAULT_SCAN_INTERVAL)
	function rootInterval(id: LibraryRootId) {
		const name = `QWB_LIBRARY_${id.toUpperCase()}_SCAN_INTERVAL_SECONDS`
		const value = env[name]
		return value === undefined ? torrentInterval : readInterval(value, name)
	}
	function metadataInterval(provider: MetadataProvider) {
		const name = `QWB_LIBRARY_${provider.toUpperCase()}_REFRESH_INTERVAL_SECONDS`
		const value = env[name]
		return value === undefined ? undefined : readInterval(value, name)
	}
	return {
		roots,
		mappings,
		intervals: { torrents: torrentInterval, tvshows: rootInterval('tvshows'), movies: rootInterval('movies') },
		metadataIntervals: { tvdb: metadataInterval('tvdb'), tmdb: metadataInterval('tmdb') },
		database: resolve(env.QWB_LIBRARY_DATABASE || '.qwb-library/inventory.sqlite'),
	}
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
	response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
	response.end(JSON.stringify(body))
}

function unreachedFiles(snapshot: RootSnapshot, previous: ObservedFile[]): ObservedFile[] {
	const unreadable = new Set(snapshot.unreadablePaths)
	const scanned = new Set(snapshot.files.map((file) => file.path))
	return previous.filter(({ path }) => !scanned.has(path) && isUnreadablePath(path, unreadable))
}

function cachedFile(row: InventoryFileRow, stale: boolean, associationsValid: boolean): LibraryFile {
	return {
		root: row.root,
		path: row.path,
		size: row.size,
		modifiedAt: row.modifiedAt,
		association: associationsValid ? row.association : 'unknown',
		torrents: associationsValid ? (JSON.parse(row.torrents) as LibraryTorrentLink[]) : [],
		stale: stale || row.stale === 1,
		incompleteEvidence: associationsValid && row.incomplete === 1 && row.association === 'unknown' ? true : undefined,
	}
}

function mediaTorrentFiles(inventory: TorrentInventory, roots: LibraryRoot[], mappings: PathMapping[]): MediaTorrentFile[] {
	const orderedMappings = [...mappings].sort((a, b) => b.torrentPath.length - a.torrentPath.length)
	return inventory.members.map(({ path, hash, name, tracker, index, size, progress, priority }) => {
		const mapped = mapTorrentPath(path, orderedMappings)
		const torrent: LibraryTorrentLink = { hash, name, tracker, index, progress, priority, evidence: 'path' }
		if (mapped) {
			const local = resolve(mapped.root, mapped.relativePath)
			for (const root of roots) {
				const pathInRoot = relative(root.localPath, local)
				if (pathInRoot && pathInRoot !== '..' && !pathInRoot.startsWith(`..${sep}`) && !isAbsolute(pathInRoot)) {
					return { root: root.id, path: pathInRoot.split(sep).join('/'), size, torrent }
				}
			}
		}
		return { root: null, path, size, torrent }
	})
}

function stageFile(root: LibraryRootId, file: ObservedFile, match: LibraryFile | undefined, previous: StoredFile | undefined) {
	const association = match?.association ?? 'unknown'
	const torrents = match?.torrents ?? []
	const usedToBeIncomplete =
		previous &&
		(previous.incomplete === 1 ||
			(previous.torrents !== '[]' && (JSON.parse(previous.torrents) as LibraryTorrentLink[]).every(({ progress }) => progress < 1)))
	return {
		...file,
		root,
		association,
		torrents,
		stale: match?.stale ?? false,
		incompleteEvidence:
			(association === 'unknown' && usedToBeIncomplete) || (torrents.length > 0 && torrents.every(({ progress }) => progress < 1)),
	}
}

function sameFile(previous: StoredFile | undefined, current: ObservedFile) {
	return previous?.identity === current.identity && previous.size === current.size && previous.modifiedAt === current.modifiedAt
}

function updatedTorrents(previous: TorrentSnapshot, received: TorrentInventory | undefined): TorrentSnapshot {
	if (!received) {
		return { ...previous, error: 'Could not refresh the qBittorrent inventory.' }
	}
	if (received.complete) {
		return { inventory: received, lastRefreshedAt: new Date().toISOString(), error: null }
	}
	const error = 'qBittorrent returned an incomplete inventory.'
	if (previous.inventory?.complete) {
		return { ...previous, error }
	}
	const current = new Set(received.members.map(({ hash }) => hash))
	const unresolved = new Set(received.unresolved?.map(({ hash }) => hash))
	const retained =
		previous.inventory?.members.filter(({ hash }) => !current.has(hash) && (unresolved.has(hash) || unresolved.has(undefined))) ?? []
	return {
		inventory: { ...received, members: [...received.members, ...retained] },
		lastRefreshedAt: new Date().toISOString(),
		error,
	}
}

function readFileQuery(params: URLSearchParams) {
	const association = params.get('association') ?? 'all'
	const root = params.get('root') ?? 'all'
	const type = params.get('type') ?? 'all'
	const q = params.get('q') ?? ''
	const pattern = q.startsWith('/')
	const search = pattern ? q : q.trim().normalize('NFC').toLowerCase()
	const order = `${params.get('sort') ?? 'path'}:${params.get('direction') ?? 'asc'}`
	const offset = Number(params.get('offset') ?? '0')
	const limit = Number(params.get('limit') ?? '50')
	const validFilters =
		['all', 'linked', 'unknown', 'unassociated'].includes(association) &&
		['all', ...ROOT_IDS].includes(root) &&
		['all', 'video', 'subtitle', 'other'].includes(type) &&
		search.length <= 200
	const validPage = Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200
	if (validFilters && validPage) {
		return { association, root, type, q: search, pattern, order, offset, limit }
	}
}

function readFolderRef(body: unknown): LibraryFolderRef {
	if (!(body && typeof body === 'object' && 'root' in body && 'path' in body && isLibraryFolderPath(body.path))) {
		throw new MediaCatalogError(400, 'Select an indexed library folder.')
	}
	const root = ROOT_IDS.find((id) => id === body.root)
	if (!root) {
		throw new MediaCatalogError(400, 'Select an indexed library folder.')
	}
	if ('kind' in body && body.kind !== undefined) {
		if (body.kind !== 'file' || !body.path) {
			throw new MediaCatalogError(400, 'Select an indexed library file.')
		}
		return { root, path: body.path, kind: 'file' }
	}
	return { root, path: body.path }
}

function foldedPath(path: string) {
	return path.normalize('NFC').toLowerCase()
}

function pathsOverlap(first: string, second: string) {
	return first === '/' || second === '/' || first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`)
}

export function createLibraryService(target: URL, apiKey: string, env: NodeJS.ProcessEnv = process.env) {
	const config = readConfig(env)
	mkdirSync(dirname(config.database), { recursive: true, mode: 0o700 })
	const database = new DatabaseSync(config.database)
	database.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 100;
		PRAGMA foreign_keys = ON;
		CREATE TABLE IF NOT EXISTS roots (
			id TEXT PRIMARY KEY,
			configuration TEXT NOT NULL,
			identity TEXT NOT NULL,
			last_scan_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS files (
			root TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
			path TEXT NOT NULL,
			size INTEGER NOT NULL,
			modified_at TEXT NOT NULL,
			identity TEXT NOT NULL,
			association TEXT NOT NULL,
			torrents TEXT NOT NULL,
			stale INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (root, path)
		);
		CREATE INDEX IF NOT EXISTS files_by_association ON files(association, root, path);
	`)
	const fileColumns = database.prepare('PRAGMA table_info(files)').all()
	if (!fileColumns.some(({ name }) => name === 'stale')) {
		database.exec('ALTER TABLE files ADD COLUMN stale INTEGER NOT NULL DEFAULT 0')
	}
	createSnapshotSchema(database)
	const folderSearch = createInventoryFolderSearch(database, config.database)
	const folderChildren = createInventoryFolderChildren(database)

	const rootSelect = database.prepare('SELECT identity, last_scan_at, generation FROM roots WHERE id = ?')
	const cachedFileColumns = 'root, path, size, modified_at AS modifiedAt, identity, association, torrents, stale, incomplete'
	const rootFiles = database.prepare(`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES}) WHERE root = ?`)
	const cachedFiles = database.prepare(`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES}) ORDER BY root, path`)
	const storagePreviewFiles = database.prepare(`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES}) WHERE torrents != '[]'`)
	const selectUnassociatedTotals = database.prepare(`
		SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS fileCount FROM (
			SELECT f.size FROM roots r JOIN inventory_files f ON f.root=r.id AND f.generation=r.generation
			WHERE r.id IN (?, ?) AND f.association='unassociated' AND f.stale=0
			UNION ALL
			SELECT f.size FROM roots r JOIN files f ON f.root=r.id WHERE r.generation IS NULL
			AND r.id IN (?, ?) AND f.association='unassociated' AND f.stale=0
		)
	`)
	const selectIndexedFile = database.prepare(`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES}) WHERE root = ? AND path = ?`)
	const selectMediaInfoFiles = database.prepare(`
		SELECT f.root, f.path, f.size, f.modified_at AS modifiedAt, f.identity, r.identity AS rootIdentity
		FROM (${ACTIVE_LIBRARY_FILES}) f JOIN roots r ON f.root = r.id
		WHERE (? IS NULL OR f.root = ?) AND f.type = 'video' AND f.size > 0 AND f.stale = 0 AND f.incomplete = 0
		ORDER BY f.root, f.path
	`)
	const selectFolderFiles = database.prepare(
		`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES})
		WHERE root = ? AND path >= ? AND path < ? ORDER BY path LIMIT ?`
	)
	const selectRootFolderFiles = database.prepare(
		`SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES}) WHERE root = ? AND instr(path, '/') = 0 ORDER BY path LIMIT ?`
	)
	const removeIndexedFile = database.prepare(
		'DELETE FROM inventory_files WHERE root = ? AND path = ? AND generation = (SELECT generation FROM roots WHERE id = ?)'
	)
	const removeLegacyFile = database.prepare('DELETE FROM files WHERE root = ? AND path = ?')
	const affectedTorrentLinks = database.prepare(`
		SELECT ${cachedFileColumns} FROM (${ACTIVE_LIBRARY_FILES})
		WHERE torrents != '[]' AND EXISTS (
			SELECT 1 FROM json_each(torrents) AS linked
			WHERE lower(json_extract(linked.value, '$.hash')) IN (SELECT value FROM json_each(?))
		)
	`)
	const updateIndexedTorrentLinks = database.prepare(`
		UPDATE inventory_files SET association = ?, incomplete = ?, torrents = ?, search_text = qwb_search_text(root, path, ?)
		WHERE root = ? AND path = ? AND generation = (SELECT generation FROM roots WHERE id = ?)
	`)
	const updateLegacyTorrentLinks = database.prepare('UPDATE files SET association = ?, torrents = ? WHERE root = ? AND path = ?')
	const rootUpsert = database.prepare(`
		INSERT INTO roots (id, configuration, identity, last_scan_at, generation) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET configuration=excluded.configuration, identity=excluded.identity,
			last_scan_at=excluded.last_scan_at, generation=excluded.generation
	`)
	const deleteChangedRoot = database.prepare('DELETE FROM roots WHERE id = ? AND configuration != ?')
	const markPublished = database.prepare('UPDATE inventory_generations SET published=1 WHERE id=?')
	const countFiles = database.prepare(`SELECT count(*) AS total FROM (${TEXT_SEARCH_FILES})`)
	const fileStatements = new Map<string, StatementSync>(
		[...FILE_ORDERS].map(([key, order]) => [key, database.prepare(`${TEXT_SEARCH_FILES} ORDER BY ${order} LIMIT ? OFFSET ?`)])
	)
	const rootConfiguration = (root: LibraryRoot) => JSON.stringify([root.localPath, root.torrentPath, root.marker])
	const filesystemConfiguration = JSON.stringify([config.roots.map(rootConfiguration), config.mappings])
	const torrentConfiguration = `${target.origin}${target.pathname.replace(TRAILING_SLASHES, '')}`
	const linkConfiguration = JSON.stringify([filesystemConfiguration, torrentConfiguration])
	const store = createInventoryRefreshStore(database)
	const providers = createMediaProviders(env)
	const trackerSearch = createTrackerSearch(env, { database, findSeriesTmdbId: providers.tvdb?.seriesTmdbId })
	const catalog = createMediaCatalog(
		database,
		providers,
		trackerSearch.trackers.length > 0 ? trackerSearch.lookupMovieTmdbId : undefined,
		{
			tvdb: config.metadataIntervals.tvdb || undefined,
			tmdb: config.metadataIntervals.tmdb || undefined,
		},
		trackerSearch.mediaLinks
	)
	const status: LibraryStatus = { scanning: false, progress: null, lastScanAt: null, roots: [], torrentInventory: 'unavailable' }
	const storedRoots = config.roots.map((root) => {
		deleteChangedRoot.run(root.id, rootConfiguration(root))
		const stored = rootSelect.get(root.id) as StoredRoot | undefined
		return { id: root.id, lastScanAt: stored?.last_scan_at ?? null, stale: !stored, error: null }
	})
	const lastScan =
		storedRoots
			.flatMap(({ lastScanAt }) => lastScanAt ?? [])
			.sort()
			.at(-1) ?? null
	let filesystem: FilesystemSnapshot = store.readFilesystem(filesystemConfiguration) ?? {
		roots: storedRoots,
		mappedFiles: [],
		lastRefreshedAt: lastScan,
		error: null,
	}
	let torrents: TorrentSnapshot = store.readTorrents(torrentConfiguration) ?? { inventory: null, lastRefreshedAt: null, error: null }
	let linksValid = store.validLinks(linkConfiguration, torrentConfiguration)
	let addedSinceTorrentRefresh = store.readPendingMembers(torrentConfiguration)

	function addTorrentMembers(plan: TorrentAddPlan, name: string, verified = false) {
		const members = plan.paths.map((path, index) => ({
			hash: plan.hash,
			name,
			path,
			index,
			size: 0,
			progress: verified ? 1 : 0,
			priority: 1,
		}))
		addedSinceTorrentRefresh = [...addedSinceTorrentRefresh.filter(({ hash }) => hash !== plan.hash), ...members]
		store.writePendingMembers(torrentConfiguration, addedSinceTorrentRefresh)
		catalog.addTorrentMembers(mediaTorrentFiles({ complete: false, members }, config.roots, config.mappings))
	}

	function findIndexedFile(root: LibraryRootId, path: string) {
		return selectIndexedFile.get(root, path) as StoredFile | undefined
	}

	function currentMediaInfoFile(root: LibraryRootId, path: string): MediaInfoIndexedFile | undefined {
		const file = findIndexedFile(root, path)
		const snapshot = rootSelect.get(root) as StoredRoot | undefined
		return file && snapshot && !file.stale && !file.incomplete ? { ...file, rootIdentity: snapshot.identity } : undefined
	}

	async function indexedTorrentMediaInfoFile(path: string) {
		const candidates = config.roots.flatMap((root) => {
			const indexedPath = relative(root.localPath, path).split(sep).join('/')
			if (!(indexedPath && isLibraryFolderPath(indexedPath))) {
				return []
			}
			const file = currentMediaInfoFile(root.id, indexedPath)
			return file ? [{ root, file }] : []
		})
		const candidate = candidates.length === 1 ? candidates[0] : undefined
		if (candidate) {
			const location = await libraryScanLocation(candidate.root).catch(() => undefined)
			if (location?.rootIdentity === candidate.file.rootIdentity) {
				return candidate.file
			}
		}
	}

	const mediaInfo = createMediaInfo({
		target,
		apiKey,
		mappings: config.mappings,
		binaryPath: env.PATH ?? process.env.PATH,
		currentIndexedFile: currentMediaInfoFile,
		indexedTorrentFile: indexedTorrentMediaInfoFile,
		canReadTags: (path) => MEDIAINFO_VIDEO_SUFFIX.test(path),
		indexedFile(root, path) {
			const mapping = config.roots.find(({ id }) => id === root)
			const snapshot = rootSelect.get(root) as StoredRoot | undefined
			const file = findIndexedFile(root, path)
			return mapping && snapshot && file ? { root: mapping, rootIdentity: snapshot.identity, file } : undefined
		},
	})
	const mediaPlot = createHdrPlot(mediaInfo.withFile, env.PATH ?? process.env.PATH)
	const mediaInfoRefresh = createMediaInfoRefresh({
		database,
		listFiles(root) {
			return (selectMediaInfoFiles.all(root, root) as unknown as MediaInfoIndexedFile[]).filter(({ path }) =>
				MEDIAINFO_VIDEO_SUFFIX.test(path)
			)
		},
		currentFile: ({ root, path }) => currentMediaInfoFile(root, path),
		probe: mediaInfo.tags,
	})
	const indexedFileIdentities = new WeakMap<LibraryFile, MediaInfoIndexedFile>()

	function rootIdentities() {
		return new Map(config.roots.map(({ id }) => [id, (rootSelect.get(id) as StoredRoot | undefined)?.identity]))
	}

	function mediaInfoIdentity(
		{ root, path, size, modifiedAt, identity, stale, incomplete }: InventoryFileRow,
		roots: ReturnType<typeof rootIdentities>
	) {
		const rootIdentity = roots.get(root)
		return rootIdentity && !stale && !incomplete && MEDIAINFO_VIDEO_SUFFIX.test(path)
			? { root, path, size, modifiedAt, identity, rootIdentity }
			: undefined
	}

	function attachMediaInfo(file: LibraryFile, indexed: MediaInfoIndexedFile | undefined) {
		const mediaInfo = indexed && !file.stale ? mediaInfoRefresh.tags(indexed) : undefined
		return mediaInfo ? { ...file, mediaInfo } : file
	}

	function titleMediaInfo(detail: MediaTitleDetail) {
		const withTags = (file: LibraryFile) => attachMediaInfo(file, indexedFileIdentities.get(file))
		return {
			...detail,
			files: detail.files.map(withTags),
			episodes: detail.episodes.map((episode) => ({ ...episode, files: episode.files.map(withTags) })),
		}
	}

	function folderRows(root: LibraryRootId, path: string, limit = -1) {
		// In the binary path order, '/' and '0' bound the complete subtree.
		const rows = path ? selectFolderFiles.all(root, `${path}/`, `${path}0`, limit) : selectRootFolderFiles.all(root, limit)
		return rows as unknown as StoredFile[]
	}

	function fileSearchTitle(path: string) {
		const base = posix.basename(path).replace(INCOMPLETE_FILE_SUFFIX, '')
		return base.slice(0, base.length - posix.extname(base).length) || base
	}

	function findFolderTitle(root: LibraryRootId, path: string) {
		const rows = folderRows(root, path, path ? 1 : 50)
		if (rows.length === 0) {
			return
		}
		const parent = posix.dirname(path)
		const name = posix.basename(path)
		const season = SEASON_FOLDER_NAME.exec(name)
		if (name && !season) {
			return name
		}
		if (season && parent !== '.') {
			const number = String(Number(season[1] ?? 0)).padStart(2, '0')
			return `${posix.basename(parent)} S${number}`
		}
		return fileSearchTitle((rows.find((entry) => isMediaVideo(entry.path)) ?? rows[0]).path)
	}

	function findInventoryTitle({ kind, root, path }: InventorySearchRef) {
		if (kind === 'folder') {
			return findFolderTitle(root, path)
		}
		return findIndexedFile(root, path) ? fileSearchTitle(path) : undefined
	}

	async function isOccupied(plan: Pick<TorrentAddPlan, 'hash' | 'paths'>) {
		const planned = plan.paths.map(foldedPath)
		const overlaps = (path: string) => {
			const normalized = foldedPath(path)
			return planned.some((file) => pathsOverlap(file, normalized))
		}
		const inventory = await readTorrentDestinationInventory(target, apiKey, plan.hash, overlaps).catch(() => {
			throw new MediaCatalogError(502, 'Could not verify the current torrent destinations in qBittorrent.')
		})
		const occupied = inventory.members.some(({ hash, path }) => hash.toLowerCase() !== plan.hash && overlaps(path))
		const uncertain =
			!inventory.complete &&
			(inventory.unresolved?.some(({ hash, storagePaths }) => hash !== plan.hash && (!storagePaths || storagePaths.some(overlaps))) ??
				true)
		if (uncertain && !occupied) {
			throw new MediaCatalogError(502, 'qBittorrent did not return enough file information to verify this destination.')
		}
		return occupied
	}

	const acquisition = createLibraryAcquisition(
		database,
		catalog,
		providers,
		config.roots,
		target,
		apiKey,
		trackerSearch,
		addTorrentMembers,
		isOccupied,
		findInventoryTitle
	)
	status.crossSeedAvailable = acquisition.crossSeedAvailable
	status.trackerSearchAvailable = acquisition.crossSeedAvailable
	status.providers = { tmdb: Boolean(providers.tmdb), tvdb: Boolean(providers.tvdb) }
	const timers: ReturnType<typeof setInterval>[] = []
	let activeScan: Promise<void> | undefined
	let activeKind: RefreshKind | undefined
	let activeFolderDeletion: Promise<LibraryFolderDeleteResult | LibraryShowDeleteResult> | undefined
	let activeTitleRefresh: Promise<ShowFilesystemRefreshResult> | undefined
	let activeFileSearches = 0
	const queued = new Map<InventorySource, RefreshTrigger>()
	let scanNumber = 0

	function sourceRunning(source: InventorySource) {
		return (activeKind !== undefined && includesSource(activeKind, source)) || queued.has(source)
	}

	function rootRefreshStatus(id: LibraryRootId) {
		const root = filesystem.roots.find((entry) => entry.id === id)
		const error = root?.error ?? ((root?.unreadablePaths?.length ?? 0) > 0 ? 'Some media paths could not be read.' : null)
		const refresh = refreshStatus({ lastRefreshedAt: root?.lastScanAt ?? null, error }, sourceRunning(id), FILESYSTEM_MAX_AGE)
		return { ...refresh, stale: refresh.stale || root?.stale === true }
	}

	let unassociatedCache: { key: string; until: number; bytes: number; fileCount: number } | undefined
	function unassociatedTotals(): MonitoringUnassociated | null {
		const indexedRoots = filesystem.roots.filter(({ lastScanAt }) => lastScanAt)
		if (!(linksValid && torrents.inventory?.complete && torrents.lastRefreshedAt) || indexedRoots.length === 0) {
			return null
		}

		const key = JSON.stringify([torrents.lastRefreshedAt, ...indexedRoots.map(({ id, lastScanAt }) => [id, lastScanAt])])
		const now = Date.now()
		if (!unassociatedCache || unassociatedCache.key !== key || unassociatedCache.until <= now) {
			const [first = '', second = ''] = indexedRoots.map(({ id }) => id)
			const totals = selectUnassociatedTotals.get(first, second, first, second) as { bytes: number; fileCount: number }
			unassociatedCache = { ...totals, key, until: now + 15_000 }
		}

		const { bytes, fileCount } = unassociatedCache
		const asOf = Math.min(Date.parse(torrents.lastRefreshedAt), ...indexedRoots.map(({ lastScanAt }) => Date.parse(lastScanAt ?? '')))
		return {
			bytes,
			fileCount,
			asOf: Number.isFinite(asOf) ? asOf : null,
			stale:
				indexedRoots.length !== config.roots.length ||
				indexedRoots.some(({ id }) => rootRefreshStatus(id).stale) ||
				refreshStatus(torrents, false, TORRENTS_MAX_AGE).stale,
		}
	}

	function currentStatus(): LibraryStatus {
		const movies = rootRefreshStatus('movies')
		const tvshows = rootRefreshStatus('tvshows')
		const files = refreshStatus(filesystem, movies.running || tvshows.running, FILESYSTEM_MAX_AGE)
		const mediaInfo = mediaInfoRefresh.status()
		return {
			...status,
			scanning: Boolean(activeKind),
			lastScanAt: filesystem.lastRefreshedAt,
			roots: filesystem.roots,
			torrentInventory: torrents.inventory ? (torrents.inventory.complete ? 'ready' : 'incomplete') : 'unavailable',
			mediainfo: mediaInfo,
			refreshes: {
				filesystem: { ...files, stale: files.stale || movies.stale || tvshows.stale },
				movies,
				tvshows,
				torrents: refreshStatus(torrents, sourceRunning('torrents'), TORRENTS_MAX_AGE),
				metadata: catalog.refreshStatus(),
				tmdb: catalog.refreshStatus('tmdb'),
				mediainfo: refreshStatus(mediaInfo, mediaInfo.running, Number.POSITIVE_INFINITY),
				tvdb: catalog.refreshStatus('tvdb'),
			},
		}
	}

	const storageVolumes = (() => {
		try {
			const volumes = readStoragePreviewVolumes(env.QWB_STORAGE_PREVIEW_VOLUMES)
			const unraidSources = volumes.flatMap(({ id, path, unraidDevice }) => (unraidDevice ? [{ id, path, unraidDevice }] : []))
			const overlapsSharedRoot = volumes.some(
				({ torrentPath: path }) =>
					path &&
					config.roots.some(
						({ torrentPath: prefix }) =>
							prefix === '/' || path === prefix || path.startsWith(`${prefix}/`) || prefix.startsWith(`${path}/`)
					)
			)
			if (unraidSources.length > 0 && overlapsSharedRoot) {
				throw new Error('Unraid storage preview cannot assign a shared library prefix to a direct volume.')
			}
			return {
				error: false,
				unraidSources,
				read:
					volumes.some(({ role }) => role === 'source') && volumes.some(({ role }) => role === 'target')
						? storagePreviewVolumeReader(volumes)
						: null,
			}
		} catch {
			return { error: true, read: null, unraidSources: [] }
		}
	})()
	const storagePathMappings = [...config.mappings].sort((a, b) => b.torrentPath.length - a.torrentPath.length)
	const locateUnraidFiles = createUnraidPreviewResolver(env.PATH ?? process.env.PATH)

	function mappedStorageEvidence(members: TorrentInventory['members']): PreviewFile[] {
		if (filesystem.mappedFiles.length === 0) {
			return []
		}
		const mappedFiles = new Map(filesystem.mappedFiles)
		return members.flatMap(({ path, hash, name, index, size, progress, priority }) => {
			const mapping = mapTorrentPath(path, storagePathMappings)
			const observation = mapping && mappedFiles.get(resolve(mapping.root, mapping.relativePath))
			if (!(observation?.identity && observation.size === size)) {
				return []
			}
			return [
				{
					torrentPath: path,
					identity: observation.identity,
					size,
					// These cached hardlink observations have no per-path refresh timestamp.
					stale: true,
					incomplete: progress !== 1,
					torrents: [{ hash, name, index, progress, priority, evidence: 'path' }],
				},
			]
		})
	}

	function previewFileEvidence(members: TorrentInventory['members']) {
		const files: PreviewFile[] = []
		const unraidEntries: UnraidPreviewEntry[] = []
		if (!linksValid) {
			return { files, unraidEntries }
		}
		const membersByPath = storageVolumes.unraidSources.length > 0 ? new Set(members.map(({ path }) => path)) : undefined
		const roots = new Map(config.roots.map((root) => [root.id, { root, stale: rootRefreshStatus(root.id).stale }]))
		for (const row of storagePreviewFiles.all() as unknown as StoredFile[]) {
			const entry = roots.get(row.root)
			if (!(entry && row.path && isLibraryFolderPath(row.path))) {
				continue
			}
			const file = cachedFile(row, entry.stale, true)
			const torrentPath = posix.join(entry.root.torrentPath, row.path)
			files.push({
				torrentPath,
				identity: row.identity,
				size: row.size,
				stale: file.stale,
				incomplete: row.incomplete === 1,
				torrents: file.torrents,
			})
			if (membersByPath?.has(torrentPath)) {
				unraidEntries.push({
					torrentPath,
					localPath: resolve(entry.root.localPath, row.path),
					share: row.root,
					relativePath: row.path,
					size: row.size,
				})
			}
		}
		return { files: files.concat(mappedStorageEvidence(members)), unraidEntries }
	}

	function inventoryWithPendingStorageMembers(inventory: TorrentInventory | null): TorrentInventory | null {
		if (!inventory || addedSinceTorrentRefresh.length === 0) {
			return inventory
		}
		const known = new Set(inventory.members.map(({ hash }) => hash.toLowerCase()))
		return {
			...inventory,
			complete: false,
			members: [...inventory.members, ...addedSinceTorrentRefresh.filter(({ hash }) => !known.has(hash.toLowerCase()))],
		}
	}

	async function checkUnraidStorage(volumes: PreviewVolume[], entries: UnraidPreviewEntry[]) {
		if (storageVolumes.unraidSources.length === 0) {
			return undefined
		}
		const available = new Set(volumes.filter(({ capacityId }) => capacityId !== null).map(({ id }) => id))
		const sources = storageVolumes.unraidSources.filter(({ id }) => available.has(id))
		if (sources.length === 0) {
			return { locations: undefined, coverage: { checkedPaths: 0, totalPaths: entries.length, complete: false } }
		}
		const physical = await locateUnraidFiles(entries, sources)
		const allSourcesAvailable = sources.length === storageVolumes.unraidSources.length
		const locations = allSourcesAvailable
			? physical.locations
			: new Map([...physical.locations].map(([path, location]) => [path, { ...location, verified: false }]))
		return {
			locations,
			coverage: {
				checkedPaths: physical.checkedPaths,
				totalPaths: physical.totalPaths,
				complete: physical.complete && allSourcesAvailable,
			},
		}
	}

	async function storagePreview(): Promise<StoragePreview> {
		const read = storageVolumes.read
		if (!read) {
			return {
				status: storageVolumes.error ? 'configuration-error' : 'unconfigured',
				inventory: { torrentsAt: torrents.lastRefreshedAt, filesystemAt: filesystem.lastRefreshedAt },
				volumes: [],
				totals: { reclaimableBytes: 0, blockedBytes: 0, unknownBytes: 0 },
				items: [],
			}
		}
		const volumes = await read()
		const torrentSnapshot = torrents
		const filesystemAt = filesystem.lastRefreshedAt
		const previewInventory = inventoryWithPendingStorageMembers(torrentSnapshot.inventory)
		const evidence = previewInventory ? previewFileEvidence(previewInventory.members) : { files: [], unraidEntries: [] }
		const physical = previewInventory ? await checkUnraidStorage(volumes, evidence.unraidEntries) : undefined
		const result = planStoragePreview({
			volumes,
			inventory: previewInventory,
			torrentsAt: torrentSnapshot.lastRefreshedAt,
			filesystemAt,
			torrentsStale: refreshStatus(torrentSnapshot, false, TORRENTS_MAX_AGE).stale,
			files: evidence.files,
			unraidLocations: physical?.locations,
		})
		if (physical) {
			result.unraid = physical.coverage
		}
		return result
	}

	function updateCatalog(refreshMetadata = false, removedTorrentHashes?: ReadonlySet<string>) {
		const available = new Set(filesystem.roots.filter(({ lastScanAt }) => lastScanAt).map(({ id }) => id))
		const members = torrents.inventory?.members ?? []
		const recentlyAdded = new Set(addedSinceTorrentRefresh.map(({ hash }) => hash))
		const roots = rootIdentities()
		catalog.update({
			files: (cachedFiles.all() as unknown as StoredFile[]).map((row) => {
				const file = cachedFile(row, false, linksValid)
				const indexed = mediaInfoIdentity(row, roots)
				if (indexed) {
					indexedFileIdentities.set(file, indexed)
				}
				return file
			}),
			torrentFiles: mediaTorrentFiles(
				{ complete: false, members: [...members.filter(({ hash }) => !recentlyAdded.has(hash)), ...addedSinceTorrentRefresh] },
				config.roots,
				config.mappings
			),
			readyRoots: available,
			unreadablePaths: Object.fromEntries(filesystem.roots.map(({ id, unreadablePaths }) => [id, unreadablePaths])),
			torrentHealthy: torrents.inventory?.complete === true,
			torrentStale: refreshStatus(torrents, false, TORRENTS_MAX_AGE).stale,
			resetTorrentEvidence: !linksValid,
			removedTorrentHashes,
			refreshMetadata,
		})
	}
	updateCatalog()

	function indexedFolder({ root, path, kind }: LibraryFolderRef) {
		const mapping = config.roots.find(({ id }) => id === root)
		const snapshot = rootSelect.get(root) as StoredRoot | undefined
		if (!(mapping && snapshot)) {
			return
		}
		const stale = filesystem.roots.some((entry) => entry.id === root && entry.stale)
		const selected = kind === 'file' ? findIndexedFile(root, path) : undefined
		const rows = kind === 'file' ? (selected ? [selected] : []) : folderRows(root, path)
		const files = rows.map(({ path, size, modifiedAt, identity, association, stale: fileStale }) => ({
			path,
			size,
			modifiedAt,
			identity,
			association: linksValid ? association : ('unknown' as const),
			stale: stale || Boolean(fileStale),
		}))
		return { root: mapping, rootIdentity: snapshot.identity, files }
	}

	function removeFolderFiles({ root }: LibraryFolderRef, paths: string[]) {
		const mapping = config.roots.find(({ id }) => id === root)
		const absolutePaths = new Set(mapping ? paths.map((path) => resolve(mapping.localPath, path)) : [])
		const next = { ...filesystem, mappedFiles: filesystem.mappedFiles.filter(([path]) => !absolutePaths.has(path)) }
		database.exec('BEGIN IMMEDIATE')
		try {
			for (const path of paths) {
				removeIndexedFile.run(root, path, root)
				removeLegacyFile.run(root, path)
			}
			store.writeFilesystem(filesystemConfiguration, next)
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
		filesystem = next
		updateCatalog()
	}

	const folderDeletion = createLibraryFolderDeletion(indexedFolder, removeFolderFiles)

	function refreshFileTorrentLinks({ root, path, association, incomplete, torrents: links }: StoredFile, hashes: Set<string>) {
		const remaining = (JSON.parse(links) as LibraryTorrentLink[]).filter(({ hash }) => !hashes.has(hash.toLowerCase()))
		const hasIncomplete = remaining.length > 0 ? remaining.every(({ progress }) => progress < 1) : incomplete === 1
		const unlinked = torrents.inventory?.complete && !hasIncomplete ? 'unassociated' : 'unknown'
		const state = remaining.length > 0 ? association : unlinked
		const serialized = JSON.stringify(remaining)
		updateIndexedTorrentLinks.run(state, Number(hasIncomplete), serialized, serialized, root, path, root)
		updateLegacyTorrentLinks.run(state, serialized, root, path)
	}

	function forgetTorrentLinks(hashes: Set<string>) {
		const keep = ({ hash }: { hash: string }) => !hashes.has(hash.toLowerCase())
		const liveInventory = torrents.inventory
		const next = liveInventory
			? {
					...torrents,
					inventory: {
						...liveInventory,
						members: liveInventory.members.filter(keep),
						unresolved: liveInventory.unresolved?.filter(({ hash }) => !hashes.has(hash?.toLowerCase() ?? '')),
					},
				}
			: torrents
		const pending = addedSinceTorrentRefresh.filter(keep)
		const affected = affectedTorrentLinks.all(JSON.stringify([...hashes])) as unknown as StoredFile[]
		database.exec('BEGIN IMMEDIATE')
		try {
			for (const file of affected) {
				refreshFileTorrentLinks(file, hashes)
			}
			saveRefreshStates(filesystem, next)
			store.writePendingMembers(torrentConfiguration, pending)
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
		torrents = next
		addedSinceTorrentRefresh = pending
		updateCatalog(false, hashes)
	}

	const qb = createQbittorrentAcquisition(target, apiKey)
	const titleDeletion = createLibraryTitleDeletion(folderDeletion, qb, forgetTorrentLinks)
	const tvRoot = config.roots.find(({ id }) => id === 'tvshows')
	if (!tvRoot) {
		throw new Error('TV shows root is not configured.')
	}
	const showRelocation = createShowRelocation(
		tvRoot,
		catalog,
		qb,
		() => {
			if (closing || inventoryBusy()) {
				throw new MediaCatalogError(409, 'Wait for the current library operation to finish before relocating torrents.')
			}
		},
		finishRelocation
	)

	function onTitleDeleted(title: MediaTitle) {
		if (title.kind === 'show' && title.metadata) {
			acquisition.forgetWatchedShow(title.metadata.id)
		}
	}

	async function scanLibraryRoot(root: LibraryRoot, scan: ScanRun): Promise<RootScan> {
		const startedAt = performance.now()
		logScan(scan, `Scanning /${root.id} at ${root.localPath}`)
		const previous = rootSelect.get(root.id) as StoredRoot | undefined
		try {
			const snapshot = await scanRoot(root, previous?.identity, () => {
				scan.progress.filesFound += 1
			})
			const count = snapshot.files.length
			const elapsed = Math.round(performance.now() - startedAt)
			const unreadable = snapshot.unreadablePaths ?? []
			const retainedFiles =
				previous && unreadable.length > 0 ? unreachedFiles(snapshot, rootFiles.all(root.id) as unknown as ObservedFile[]) : []
			logScan(scan, `Finished scanning /${root.id} in ${elapsed} ms. Found ${count} ${count === 1 ? 'file' : 'files'}`)
			logUnreadablePaths(scan, root.id, unreadable, retainedFiles.length)
			return { root, snapshot, retainedFiles, lastScanAt: new Date().toISOString(), stale: false, error: null }
		} catch (error) {
			const snapshot = previous && { identity: previous.identity, files: rootFiles.all(root.id) as unknown as RootSnapshot['files'] }
			const reason = (error as Error).message
			logScan(scan, `Could not scan /${root.id} (${reason}). Keeping ${snapshot?.files.length ?? 0} files from the last scan`, 'warn')
			return { root, snapshot, retainedFiles: [], lastScanAt: previous?.last_scan_at ?? null, stale: true, error: reason }
		}
	}

	function storedRoot(root: LibraryRoot): RootScan {
		const previous = rootSelect.get(root.id) as StoredRoot | undefined
		const persisted = filesystem.roots.find(({ id }) => id === root.id)
		const files = previous ? (rootFiles.all(root.id) as unknown as StoredFile[]) : []
		return {
			root,
			snapshot: previous && {
				identity: previous.identity,
				files: files.filter(({ stale }) => !stale),
				unreadablePaths: persisted?.unreadablePaths,
			},
			retainedFiles: files.filter(({ stale }) => stale === 1),
			lastScanAt: previous?.last_scan_at ?? null,
			stale: persisted?.stale ?? !previous,
			error: persisted?.error ?? null,
		}
	}

	function previousFiles(root: LibraryRoot, identity: string) {
		const previous = rootSelect.get(root.id) as StoredRoot | undefined
		const cached = linksValid && previous?.identity === identity ? (rootFiles.all(root.id) as unknown as StoredFile[]) : []
		return new Map(cached.map((file) => [file.path, file]))
	}

	function* rootRows(
		{ root, snapshot, retainedFiles }: RootScan,
		byPath: Map<string, LibraryFile>,
		complete: boolean,
		previous?: Map<string, StoredFile>
	) {
		if (!snapshot) {
			return
		}
		const cached = previous ?? previousFiles(root, snapshot.identity)
		const retained = new Set(retainedFiles.map(({ path }) => path))
		for (const file of [...snapshot.files, ...retainedFiles]) {
			const prior = cached.get(file.path)
			const same = sameFile(prior, file) ? prior : undefined
			const stale = retained.has(file.path)
			const match = byPath.get(`${root.id}/${file.path}`)
			const preserve = same && !complete && match?.association === 'unknown'
			const evidence = preserve ? cachedFile(same, stale, true) : match
			yield { ...stageFile(root.id, file, evidence, same), stale }
		}
	}

	function* snapshotRows(scans: RootScan[], files: LibraryFile[], inventory: TorrentInventory | null) {
		const byPath = new Map(files.map((file) => [`${file.root}/${file.path}`, file]))
		for (const scan of scans) {
			yield* rootRows(scan, byPath, inventory?.complete === true)
		}
	}

	function publishGeneration(scans: RootScan[], generation: string) {
		for (const { root, snapshot, lastScanAt } of scans) {
			if (snapshot && lastScanAt) {
				rootUpsert.run(root.id, rootConfiguration(root), snapshot.identity, lastScanAt, generation)
			}
		}
		markPublished.run(generation)
	}

	function saveRefreshStates(nextFilesystem: FilesystemSnapshot, nextTorrents: TorrentSnapshot) {
		if (nextFilesystem !== filesystem) {
			store.writeFilesystem(filesystemConfiguration, nextFilesystem)
		}
		if (nextTorrents !== torrents) {
			store.writeTorrents(torrentConfiguration, nextTorrents)
		}
	}

	async function publish(
		scans: RootScan[],
		files: LibraryFile[],
		scan: ScanRun,
		nextFilesystem: FilesystemSnapshot,
		nextTorrents: TorrentSnapshot,
		confirmedBeforeRead: ReadonlySet<TorrentInventory['members'][number]>
	) {
		scan.progress.filesSaved = 0
		scan.progress.filesToSave = scans.reduce((count, root) => count + (root.snapshot?.files.length ?? 0) + root.retainedFiles.length, 0)
		const generation =
			scans.length > 0
				? await stageLibrarySnapshot(config.database, snapshotRows(scans, files, nextTorrents.inventory), (saved) => {
						scan.progress.filesSaved = (scan.progress.filesSaved ?? 0) + saved
					})
				: undefined
		const remaining = addedSinceTorrentRefresh.filter((member) => !confirmedBeforeRead.has(member))
		database.exec('BEGIN IMMEDIATE')
		try {
			if (generation) {
				publishGeneration(scans, generation)
			}
			saveRefreshStates(nextFilesystem, nextTorrents)
			if (remaining.length !== addedSinceTorrentRefresh.length) {
				store.writePendingMembers(torrentConfiguration, remaining)
			}
			if (generation || nextTorrents !== torrents) {
				store.writeLinks(linkConfiguration)
			}
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
		linksValid ||= Boolean(generation) || nextTorrents !== torrents
		filesystem = nextFilesystem
		torrents = nextTorrents
		addedSinceTorrentRefresh = remaining
	}

	async function readInventory(scan: ScanRun) {
		const startedAt = performance.now()
		logScan(scan, 'Reading the qBittorrent inventory')
		try {
			const inventory = await readTorrentInventory(target, apiKey)
			const elapsed = Math.round(performance.now() - startedAt)
			if (inventory.complete) {
				logScan(scan, `Read ${inventory.members.length} torrent files in ${elapsed} ms`)
			} else {
				logScan(
					scan,
					`qBittorrent inventory incomplete after reading ${inventory.members.length} torrent files in ${elapsed} ms`,
					'warn'
				)
			}
			return inventory
		} catch (error) {
			logScan(scan, `qBittorrent inventory unavailable (${(error as Error).message})`, 'warn')
			return undefined
		}
	}

	function filesystemSnapshot(scans: RootScan[], mappedFiles: Map<string, MappedPathObservation>): FilesystemSnapshot {
		const roots = filesystem.roots.map((previous) => {
			const scan = scans.find(({ root }) => root.id === previous.id)
			return scan
				? {
						id: previous.id,
						stale: scan.stale,
						lastScanAt: scan.lastScanAt,
						error: scan.error,
						unreadablePaths: scan.stale ? previous.unreadablePaths : scan.snapshot?.unreadablePaths,
					}
				: previous
		})
		const failed = roots.some(({ error, unreadablePaths }) => error || (unreadablePaths?.length ?? 0) > 0)
		return {
			roots,
			mappedFiles: [...mappedFiles],
			lastRefreshedAt: scans.some(({ stale }) => !stale) ? new Date().toISOString() : filesystem.lastRefreshedAt,
			error: failed ? 'Some media locations could not be refreshed.' : null,
		}
	}

	function refreshRoots(scans: RootScan[], torrentChanged: boolean) {
		return config.roots.flatMap((root) => {
			const scanned = scans.find((scan) => scan.root.id === root.id)
			if (scanned && !scanned.stale) {
				return [scanned]
			}
			if (torrentChanged || !linksValid) {
				const cached = storedRoot(root)
				return cached.snapshot ? [cached] : []
			}
			return []
		})
	}

	function unscannedRoots(scans: RootScan[]) {
		return scans.length > 0 ? config.roots.filter((root) => !scans.some((entry) => entry.root === root && !entry.stale)) : undefined
	}

	function cachedMappedPath(root: LibraryRoot, path: string, mappedFiles: ReadonlyMap<string, MappedPathObservation>) {
		if (filesystem.roots.some(({ id, stale }) => id === root.id && stale)) {
			return undefined
		}
		// A scoped scan can match a hardlink against the saved inventory of the other root.
		const stored = findIndexedFile(root.id, relative(root.localPath, path).split(sep).join('/'))
		return stored?.identity && !stored.stale ? stored : mappedFiles.get(path)
	}

	function reconcile(
		scans: RootScan[],
		inventory: TorrentInventory | null,
		scan: ScanRun,
		mappedFiles: Map<string, MappedPathObservation>,
		unscanned?: readonly LibraryRoot[]
	) {
		const snapshots = scans.flatMap(({ root, snapshot, retainedFiles }) =>
			snapshot
				? [
						{
							root,
							snapshot: { ...snapshot, files: [...snapshot.files, ...retainedFiles] },
							stale: false,
						},
					]
				: []
		)
		scan.progress.phase = 'matching'
		scan.progress.torrentFilesTotal = inventory?.members.length ?? 0
		logScan(scan, `Checking associations against ${scan.progress.torrentFilesTotal} torrent files`)
		return reconcileFiles(
			snapshots,
			config.mappings,
			inventory ?? NO_TORRENTS,
			() => {
				scan.progress.torrentFilesChecked += 1
			},
			async (root, path) => {
				if (!unscanned) {
					return mappedFiles.get(path)
				}
				const cachedRoot = unscanned.find(({ localPath }) => pathsOverlap(localPath, path))
				if (cachedRoot) {
					return cachedMappedPath(cachedRoot, path, mappedFiles)
				}
				const observed = await inspectMappedPath(root, path)
				if (observed?.identity) {
					mappedFiles.set(path, observed)
				} else {
					mappedFiles.delete(path)
				}
				return observed
			}
		)
	}

	async function runScan(scan: ScanRun, kind: RefreshKind) {
		const startedAt = performance.now()
		const previousAdds = new Set(addedSinceTorrentRefresh)
		const requestedRoots = config.roots.filter(({ id }) => includesSource(kind, id))
		const torrentsRequested = includesSource(kind, 'torrents')
		const inventoryRequest = torrentsRequested ? readInventory(scan) : undefined
		const scanned = await Promise.all(requestedRoots.map((root) => scanLibraryRoot(root, scan)))
		if (torrentsRequested) {
			scan.progress.phase = 'reading-torrents'
		}
		const received = await inventoryRequest
		const nextTorrents = torrentsRequested ? updatedTorrents(torrents, received) : torrents
		const roots = refreshRoots(scanned, nextTorrents.inventory !== torrents.inventory)
		const mappedFiles = new Map(filesystem.mappedFiles)
		const files = await reconcile(roots, nextTorrents.inventory, scan, mappedFiles, unscannedRoots(scanned))
		const nextFilesystem = scanned.length > 0 ? filesystemSnapshot(scanned, mappedFiles) : filesystem
		scan.progress.phase = 'saving'
		logScan(scan, 'Saving the inventory snapshot')
		await publish(roots, files, scan, nextFilesystem, nextTorrents, received?.complete ? previousAdds : new Set())
		updateCatalog(kind === 'combined')
		const counts = { linked: 0, unassociated: 0, unknown: 0 }
		for (const file of files) {
			counts[file.association] += 1
		}
		logScan(
			scan,
			`Refresh finished in ${Math.round(performance.now() - startedAt)} ms. ${counts.linked} linked, ${counts.unassociated} unassociated, ${counts.unknown} unknown`
		)
	}

	async function runTitleRefresh(root: LibraryRoot, previous: StoredRoot, folders: string[]): Promise<ShowFilesystemRefreshResult> {
		const scan = newScan('discovering')
		logScan(scan, `Refreshing ${folders.map((folder) => `/${root.id}/${folder}`).join(', ')}`)
		const snapshot = await scanLibrarySubfolders(root, folders, previous.identity, () => {
			scan.progress.filesFound += 1
		}).catch((error: Error) => {
			logScan(scan, `Could not refresh title folders (${error.message})`, 'warn')
			throw new MediaCatalogError(409, 'Could not verify the title folders. The cached inventory is still available.')
		})
		const unreadable = snapshot.unreadablePaths ?? []
		if (unreadable.length > 0) {
			logScan(scan, `Could not read ${unreadable.length} title paths. Keeping the cached inventory.`, 'warn')
			throw new MediaCatalogError(409, 'Some title paths could not be read. The cached inventory is still available.')
		}

		const contains = (path: string) => folders.some((folder) => path === folder || path.startsWith(`${folder}/`))
		const mappedFiles = new Map(
			filesystem.mappedFiles.filter(([path]) => !contains(relative(root.localPath, path).split(sep).join('/')))
		)
		const refreshed = { root, snapshot, retainedFiles: [], lastScanAt: previous.last_scan_at, stale: false, error: null }
		const inventory = torrents.inventory
		const files = await reconcile([refreshed], inventory, scan, mappedFiles)
		const cached = new Map(
			linksValid ? folders.flatMap((folder) => folderRows(root.id, folder).map((file) => [file.path, file] as const)) : []
		)
		const byPath = new Map(files.map((file) => [`${file.root}/${file.path}`, file]))
		const rows = [...rootRows(refreshed, byPath, inventory?.complete === true, cached)]
		const nextFilesystem = {
			...filesystem,
			roots: filesystem.roots.map((entry) =>
				entry.id === root.id ? { ...entry, unreadablePaths: entry.unreadablePaths?.filter((path) => !contains(path)) } : entry
			),
			mappedFiles: [...mappedFiles],
		}
		database.exec('BEGIN IMMEDIATE')
		try {
			replaceIndexedFolders(database, root.id, previous.generation, folders, rows)
			store.writeFilesystem(filesystemConfiguration, nextFilesystem)
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
		filesystem = nextFilesystem
		updateCatalog()
		logScan(scan, `Refreshed title folders. Found ${snapshot.files.length} files`)
		return { folders, lastRefreshedAt: new Date().toISOString() }
	}

	function reportFailure(scan: ScanRun, kind: RefreshKind, error: Error) {
		logScan(scan, `Refresh failed (${error.message})`, 'error')
		try {
			if (kind !== 'torrents') {
				const failure = 'Could not save the filesystem refresh.'
				filesystem = {
					...filesystem,
					roots: filesystem.roots.map((root) => (includesSource(kind, root.id) ? { ...root, error: failure } : root)),
					error: failure,
				}
				store.writeFilesystem(filesystemConfiguration, filesystem)
			}
			if (includesSource(kind, 'torrents')) {
				torrents = { ...torrents, error: 'Could not save the torrent refresh.' }
				store.writeTorrents(torrentConfiguration, torrents)
			}
		} catch {
			logScan(scan, 'Could not save the refresh error', 'warn')
		}
	}

	function queueSources(kind: RefreshKind, trigger: RefreshTrigger) {
		for (const source of INVENTORY_SOURCES) {
			if (includesSource(kind, source) && !sourceRunning(source)) {
				queued.set(source, trigger)
			}
		}
	}

	let closing = false
	function inventoryBusy() {
		return Boolean(activeKind || activeFolderDeletion || activeTitleRefresh || showRelocation.busy())
	}

	function resumeQueuedScan() {
		const next = queued.entries().next().value
		if (next) {
			const [source, trigger] = next
			queued.delete(source)
			startScan(source, trigger)
		}
	}

	function newScan(phase: LibraryScanProgress['phase']): ScanRun {
		return {
			number: ++scanNumber,
			progress: { phase, filesFound: 0, torrentFilesChecked: 0, torrentFilesTotal: 0 },
		}
	}

	function titleRefreshFolders(detail: MediaTitleDetail) {
		const { title } = detail
		const observed = title.observedFolders ?? []
		const fallback = title.folder || title.preferredFolder
		const known =
			title.kind === 'show' ? [...observed, title.folder, title.preferredFolder] : observed.length > 0 ? observed : [fallback]
		const indexed = [...new Set(known.filter((path): path is string => Boolean(path) && isLibraryFolderPath(path)))].sort()
		return title.kind === 'movie' ? dedicatedFolders(detail, indexed) : indexed
	}

	function refreshTitleFiles(key: string) {
		if (closing || inventoryBusy()) {
			throw new MediaCatalogError(409, 'Wait for the current inventory operation to finish before refreshing this title.')
		}
		const detail = catalog.detail(key)
		const { title } = detail
		const rootId = MEDIA_ROOTS[title.kind]
		const root = config.roots.find(({ id }) => id === rootId)
		const previous = rootSelect.get(rootId) as StoredRoot | undefined
		const folders = titleRefreshFolders(detail)
		if (!(root && previous && folders.length > 0)) {
			const message =
				title.kind === 'movie'
					? 'This movie has no dedicated indexed folder to refresh.'
					: 'This TV show has no indexed folder to refresh.'
			throw new MediaCatalogError(409, message)
		}
		activeTitleRefresh = runTitleRefresh(root, previous, folders).finally(() => {
			activeTitleRefresh = undefined
			resumeQueuedScan()
		})
		return activeTitleRefresh
	}

	async function finishRelocation(key: string, moved: number) {
		if (closing) {
			return
		}
		if (moved === 0) {
			resumeQueuedScan()
			return
		}
		// Reconcile the changed directories first, then refresh qBittorrent's path evidence.
		try {
			await refreshTitleFiles(key)
		} catch (error) {
			process.stderr.write(`[library] Could not refresh relocated title folders: ${(error as Error).message}\n`)
		}
		startScan('torrents', 'manual')
	}

	function startScan(kind: RefreshKind, trigger: RefreshTrigger) {
		if (closing) {
			return
		}
		if (inventoryBusy()) {
			queueSources(kind, trigger)
			return
		}
		const scan = newScan(kind === 'torrents' ? 'reading-torrents' : 'discovering')
		activeKind = kind
		status.progress = scan.progress
		logScan(scan, `Refresh started (${trigger}, ${kind})`)
		const progressLogger = setInterval(() => logProgress(scan), LOG_INTERVAL_MS).unref()
		activeScan = runScan(scan, kind)
			.catch((error: Error) => reportFailure(scan, kind, error))
			.finally(() => {
				clearInterval(progressLogger)
				status.progress = null
				activeKind = undefined
				activeScan = undefined
				resumeQueuedScan()
			})
	}

	function filePage(rows: InventoryFileRow[], total: number, associationsValid: boolean) {
		const staleRoots = new Set(filesystem.roots.filter(({ stale }) => stale).map(({ id }) => id))
		const roots = rootIdentities()
		const files = rows.map((row) =>
			attachMediaInfo(cachedFile(row, staleRoots.has(row.root), associationsValid), mediaInfoIdentity(row, roots))
		)
		return { files, total }
	}

	async function sendPatternInventory(response: ServerResponse, q: string, read: (signal: AbortSignal) => Promise<unknown>) {
		const { error } = compileSearch(q)
		if (error) {
			return sendJson(response, 400, { error })
		}
		if (activeFileSearches >= MAX_FILE_SEARCHES) {
			return sendJson(response, 429, { error: 'File searches are busy. Try again.' })
		}
		const disconnected = new AbortController()
		const onClose = () => disconnected.abort()
		const deadline = AbortSignal.timeout(FILE_SEARCH_TIMEOUT_MS)
		const signal = AbortSignal.any([disconnected.signal, deadline])
		response.once('close', onClose)
		activeFileSearches += 1
		try {
			const body = await read(signal)
			if (!disconnected.signal.aborted) {
				sendJson(response, 200, body)
			}
		} catch {
			if (disconnected.signal.aborted) {
				return
			}
			return deadline.aborted
				? sendJson(response, 422, { error: 'This regular expression took too long to evaluate.' })
				: sendJson(response, 500, { error: 'Could not search the library files.' })
		} finally {
			response.off('close', onClose)
			activeFileSearches -= 1
		}
	}

	function sendInventoryFiles(params: URLSearchParams, response: ServerResponse) {
		const query = readFileQuery(params)
		const sort = query && FILE_ORDERS.get(query.order)
		const textSearch = query && fileStatements.get(query.order)
		if (!(query && sort && textSearch)) {
			return sendJson(response, 400, { error: 'Invalid inventory filter or page' })
		}
		if (query.pattern) {
			const associationsValid = linksValid
			return sendPatternInventory(response, query.q, async (signal) => {
				const { rows, total } = await searchInventoryPattern(config.database, { ...query, sort }, associationsValid, signal)
				return filePage(rows, total, associationsValid)
			})
		}
		const { q, limit, offset } = query
		const args = [...inventoryFilterArgs(query, linksValid), q, Number(linksValid), q] as const
		const { total } = countFiles.get(...args) as { total: number }
		const rows = textSearch.all(...args, limit, offset) as unknown as InventoryFileRow[]
		return sendJson(response, 200, filePage(rows, total, linksValid))
	}

	function sendInventoryFolders(params: URLSearchParams, response: ServerResponse) {
		const query = readFolderQuery(params)
		if (!query) {
			return sendJson(response, 400, { error: 'Invalid folder filter or page.' })
		}
		const staleRoots = new Set(filesystem.roots.filter(({ stale }) => stale).map(({ id }) => id))
		const associationsValid = linksValid
		if (query.pattern) {
			return sendPatternInventory(response, query.q, async (signal) =>
				folderSearch.read(query, associationsValid, staleRoots, signal)
			)
		}
		return sendJson(response, 200, folderSearch.read(query, associationsValid, staleRoots))
	}

	function sendInventoryFolderChildren(params: URLSearchParams, response: ServerResponse) {
		try {
			const { root, path } = readFolderRef({ root: params.get('root'), path: params.get('path') })
			const offset = Number(params.get('offset') ?? '0')
			const limit = Number(params.get('limit') ?? '50')
			if (!(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200)) {
				throw new MediaCatalogError(400, 'Invalid folder file page.')
			}
			const staleRoots = new Set(filesystem.roots.filter(({ stale }) => stale).map(({ id }) => id))
			const { entries, total } = folderChildren.read(root, path, offset, limit, linksValid, staleRoots)
			const roots = rootIdentities()
			return sendJson(response, 200, {
				total,
				entries: entries.map((entry) =>
					entry.kind === 'file'
						? {
								kind: 'file',
								file: attachMediaInfo(
									cachedFile(entry.file, staleRoots.has(root), linksValid),
									mediaInfoIdentity(entry.file, roots)
								),
							}
						: entry
				),
			})
		} catch (error) {
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			return sendJson(response, 500, { error: 'Could not load the folder files.' })
		}
	}

	function confirmFolderDeletion(id: string) {
		return runInventoryDeletion(() => folderDeletion.confirm(id))
	}

	function runInventoryDeletion<Result extends LibraryFolderDeleteResult | LibraryShowDeleteResult>(operation: () => Promise<Result>) {
		if (closing || inventoryBusy()) {
			throw new MediaCatalogError(409, 'Wait for the current inventory operation to finish before deleting files.')
		}
		const deletion = operation().finally(() => {
			activeFolderDeletion = undefined
			resumeQueuedScan()
		})
		activeFolderDeletion = deletion
		return deletion
	}

	async function sendFolderAction(request: IncomingMessage, response: ServerResponse, pathname: string) {
		try {
			const body = await readJsonBody(request)
			if (pathname === '/folders/delete-preview') {
				return sendJson(response, 200, await folderDeletion.preview(readFolderRef(body)))
			}
			if (!(body && typeof body === 'object' && 'id' in body && typeof body.id === 'string')) {
				throw new MediaCatalogError(400, 'Confirm a folder deletion preview.')
			}
			return sendJson(response, 200, await confirmFolderDeletion(body.id))
		} catch (error) {
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			process.stderr.write('[library] Could not complete the folder deletion request.\n')
			return sendJson(response, 500, { error: 'Could not complete the folder deletion request.' })
		}
	}

	async function sendMediaInfo(request: IncomingMessage, response: ServerResponse) {
		try {
			return sendJson(response, 200, await mediaInfo.probe(await readJsonBody(request), mediaInfoRefresh))
		} catch (error) {
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			process.stderr.write('[library] Could not complete the MediaInfo request.\n')
			return sendJson(response, 500, { error: 'Could not complete the MediaInfo request.' })
		}
	}

	async function sendMediaPlot(request: IncomingMessage, response: ServerResponse) {
		const disconnected = new AbortController()
		const onClose = () => disconnected.abort()
		response.once('close', onClose)
		try {
			const plot = await mediaPlot(await readJsonBody(request), disconnected.signal)
			if (!disconnected.signal.aborted) {
				sendJson(response, 200, plot)
			}
		} catch (error) {
			if (disconnected.signal.aborted) {
				return
			}
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			return sendJson(response, 500, { error: 'Could not generate the HDR plot.' })
		} finally {
			response.off('close', onClose)
		}
	}

	function mediaInfoShowFiles({ showKey, season, episodeId }: MediaInfoShowScope) {
		const { title, files, episodes } = catalog.detail(showKey)
		if (title.kind !== 'show') {
			throw new MediaCatalogError(404, 'Could not find this TV show.')
		}
		const selectedEpisodes = episodes.filter(
			(episode) => (season === undefined || episode.season === season) && (episodeId === undefined || episode.id === episodeId)
		)
		const narrowerScope = season !== undefined || episodeId !== undefined
		if (narrowerScope && selectedEpisodes.length === 0) {
			throw new MediaCatalogError(404, 'Could not find this season or episode.')
		}
		const selected = narrowerScope ? selectedEpisodes.flatMap((episode) => episode.files) : files
		return [...new Set(selected.map(({ path }) => path))].flatMap((path) => {
			const file = currentMediaInfoFile('tvshows', path)
			return file && file.size > 0 && MEDIAINFO_VIDEO_SUFFIX.test(path) ? [file] : []
		})
	}

	async function sendMediaInfoRefresh(request: IncomingMessage, response: ServerResponse) {
		try {
			const scope = readMediaInfoRefreshScope(await readJsonBody(request, { allowEmpty: true }))
			if (scope && typeof scope === 'object') {
				mediaInfoRefresh.start('tvshows', { scope, files: mediaInfoShowFiles(scope) })
			} else {
				mediaInfoRefresh.start(scope)
			}
			return sendJson(response, 202, currentStatus())
		} catch (error) {
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			return sendJson(response, 500, { error: 'Could not start the MediaInfo refresh.' })
		}
	}

	function dedicatedFolders({ title, files }: MediaTitleDetail, folders: string[]) {
		const paths = new Set(files.map(({ path }) => path))
		return folders.filter((path) =>
			folderRows(MEDIA_ROOTS[title.kind], path).every((file) => !isMediaVideo(file.path) || paths.has(file.path))
		)
	}

	function titleDeletionFiles(detail: MediaTitleDetail) {
		const { title, files } = detail
		const rootId = MEDIA_ROOTS[title.kind]
		const folders = dedicatedFolders(
			detail,
			(title.observedFolders ?? []).filter((path) => path && isLibraryFolderPath(path))
		)
		const refs: LibraryFolderRef[] = folders.map((path) => ({ root: rootId, path }))
		for (const { root, path } of files) {
			if (root === rootId && !folders.some((folder) => libraryFolderContainsFile(folder, path))) {
				refs.push({ root, path, kind: 'file' })
			}
		}
		if (refs.length === 0) {
			throw new MediaCatalogError(409, 'This title has no indexed files or folders to delete.')
		}
		return refs
	}

	function titleDeletionScope(key: string) {
		const detail = catalog.detail(key)
		return {
			key: detail.title.key,
			fileRefs: () => titleDeletionFiles(detail),
			torrentHashes: () => catalog.deletionTorrentHashes(detail),
		}
	}

	async function sendTitleDeletion(request: IncomingMessage, response: ServerResponse, key: string, action: string) {
		try {
			if (action === 'delete-preview') {
				const options = readTitleDeletionOptions(await readJsonBody(request, { allowEmpty: true }))
				const scope = titleDeletionScope(key)
				return sendJson(response, 200, await titleDeletion.preview(scope, options))
			}
			const body = await readJsonBody(request)
			if (!(body && typeof body === 'object' && 'id' in body && typeof body.id === 'string')) {
				throw new MediaCatalogError(400, 'Confirm a title deletion preview.')
			}
			const id = body.id
			const { title } = catalog.detail(key)
			const result = await runInventoryDeletion(() => {
				const scope = titleDeletionScope(key)
				return catalog.removeTitleWithFiles(scope.key, () => titleDeletion.confirm(scope, id))
			})
			if (result.deleted) {
				onTitleDeleted(title)
			}
			return sendJson(response, 200, result)
		} catch (error) {
			if (error instanceof MediaCatalogError) {
				return sendJson(response, error.status, { error: error.message })
			}
			process.stderr.write('[library] Could not complete the title deletion request.\n')
			return sendJson(response, 500, { error: 'Could not complete the title deletion request.' })
		}
	}

	async function sendMedia(request: IncomingMessage, response: ServerResponse, url: URL) {
		const deleteRoute = request.method === 'POST' && TITLE_FILES_DELETE.exec(url.pathname)
		if (deleteRoute) {
			return sendTitleDeletion(request, response, deleteRoute[1], deleteRoute[2])
		}
		const titleRefresh = request.method === 'POST' && TITLE_FILES_REFRESH.exec(url.pathname)
		if (titleRefresh) {
			try {
				return sendJson(response, 200, await refreshTitleFiles(titleRefresh[1]))
			} catch (error) {
				if (error instanceof MediaCatalogError) {
					return sendJson(response, error.status, { error: error.message })
				}
				process.stderr.write('[library] Could not publish the title filesystem refresh.\n')
				return sendJson(response, 500, { error: 'Could not save this title’s filesystem refresh.' })
			}
		}
		const result = await (acquisition.matches(url.pathname)
			? acquisition.respond(request, url)
			: mediaResponse(catalog, request, url, { showRelocation, onTitleDeleted, titleMediaInfo }))
		sendJson(response, result.status, result.body)
	}

	return {
		unassociatedTotals,
		start() {
			acquisition.start()
			for (const source of INVENTORY_SOURCES) {
				const interval = config.intervals[source]
				if (interval > 0) {
					timers.push(setInterval(() => startScan(source, 'scheduled'), interval).unref())
				}
			}
			for (const provider of METADATA_PROVIDERS) {
				const interval = config.metadataIntervals[provider] ?? config.intervals.torrents
				if (providers[provider] && interval > 0) {
					timers.push(setInterval(() => catalog.refreshScheduled(provider), interval).unref())
				}
			}
		},
		async close() {
			closing = true
			for (const timer of timers) {
				clearInterval(timer)
			}
			await showRelocation.close()
			await Promise.allSettled([activeScan, activeFolderDeletion, activeTitleRefresh])
			await acquisition.close()
			await mediaInfoRefresh.close()
			await catalog.close()
			trackerSearch.closeMediaMatches()
			database.close()
		},
		handle(request: IncomingMessage, response: ServerResponse) {
			const url = new URL(request.url || '/', 'http://localhost')
			if (url.pathname.startsWith('/media/')) {
				return sendMedia(request, response, url)
			}
			switch (`${request.method} ${url.pathname}`) {
				case 'POST /mediainfo':
					return sendMediaInfo(request, response)
				case 'POST /mediainfo/plot':
					return sendMediaPlot(request, response)
				case 'GET /mediainfo/refresh':
					return sendJson(response, 200, mediaInfoRefresh.status())
				case 'POST /refresh/mediainfo':
					return sendMediaInfoRefresh(request, response)
				case 'POST /folders/delete-preview':
				case 'POST /folders/delete':
					return sendFolderAction(request, response, url.pathname)
				case 'GET /folders':
					return sendInventoryFolders(url.searchParams, response)
				case 'GET /folders/children':
					return sendInventoryFolderChildren(url.searchParams, response)
				case 'GET /status':
					return sendJson(response, 200, currentStatus())
				case 'GET /storage/preview':
					return storagePreview().then((preview) => sendJson(response, 200, preview))
				case 'POST /scans': {
					startScan('combined', 'manual')
					return sendJson(response, 202, currentStatus())
				}
				case 'POST /refresh/metadata':
				case 'POST /refresh/metadata/tmdb':
				case 'POST /refresh/metadata/tvdb': {
					const provider = posix.basename(url.pathname)
					catalog.refresh(true, provider === 'tmdb' || provider === 'tvdb' ? provider : undefined)
					return sendJson(response, 202, currentStatus())
				}
				case 'POST /refresh/filesystem': {
					startScan('filesystem', 'manual')
					return sendJson(response, 202, currentStatus())
				}
				case 'POST /refresh/filesystem/movies': {
					startScan('movies', 'manual')
					return sendJson(response, 202, currentStatus())
				}
				case 'POST /refresh/filesystem/tvshows': {
					startScan('tvshows', 'manual')
					return sendJson(response, 202, currentStatus())
				}
				case 'POST /refresh/torrents': {
					startScan('torrents', 'manual')
					return sendJson(response, 202, currentStatus())
				}
				case 'GET /files':
					return sendInventoryFiles(url.searchParams, response)
				default:
					return sendJson(response, 404, { error: 'Unknown library endpoint' })
			}
		},
	}
}
