import { once } from 'node:events'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { compileSearch } from '../src/lib/search.ts'
import type {
	LibraryAssociation,
	LibraryFolder,
	LibraryFolderPage,
	LibraryRootId,
	LibraryTorrentLink,
} from '../src/types/library-inventory.ts'
import { topLibraryFolder } from './library-folder-path.ts'
import { ACTIVE_LIBRARY_FILES, registerInventoryFunctions } from './library-snapshot.ts'

interface InventoryFilters {
	association: string
	root: string
	type: string
}

interface PatternQuery extends InventoryFilters {
	q: string
	sort: string
	offset: number
	limit: number
}

export interface InventoryFileRow {
	root: LibraryRootId
	path: string
	size: number
	modifiedAt: string
	identity: string
	association: LibraryAssociation
	torrents: string
	stale: number
	incomplete: number
}

interface PatternResult {
	rows: InventoryFileRow[]
	total: number
}

interface FolderRow extends Omit<LibraryFolder, 'counts' | 'stale'> {
	linked: number
	unassociated: number
	unknown: number
	stale: number
	total: number
}

const FILE_SORTS = {
	path: ['path COLLATE NOCASE'],
	size: ['size'],
	modified: ['modifiedAt'],
	association: ['association', "CASE WHEN association = 'linked' THEN json_array_length(torrents) ELSE 0 END"],
} as const
function makeOrders(sorts: Record<string, readonly string[]>) {
	return new Map<string, string>(
		Object.entries(sorts).flatMap(([sort, columns]) =>
			(['asc', 'desc'] as const).map((direction) => {
				const orderedColumns = columns.map((column) => `${column} ${direction}`).join(', ')
				return [`${sort}:${direction}`, `${orderedColumns}, root, path`] as const
			})
		)
	)
}

export const FILE_ORDERS = makeOrders(FILE_SORTS)
const FOLDER_ORDERS = makeOrders({ ...FILE_SORTS, association: ['association', 'linked'] })

const VISIBLE_FILES = `
	WITH inventory AS (
		SELECT root, path, size, modified_at AS modifiedAt, identity, torrents, stale, incomplete, type, search_text,
			CASE WHEN ? THEN association ELSE 'unknown' END AS association
		FROM (${ACTIVE_LIBRARY_FILES})
	)
	SELECT root, path, size, modifiedAt, identity, association, torrents, stale, incomplete
	FROM inventory WHERE (? = 'all' OR association = ?) AND (? = 'all' OR root = ?) AND (? = 'all' OR type = ?)
`
export const TEXT_SEARCH_FILES = `
	${VISIBLE_FILES}
	AND (? = '' OR instr(CASE WHEN ? THEN search_text ELSE qwb_search_text(root, path, '[]') END, ?) > 0)
`
const PATTERN_SEARCH_FILES = `
	${VISIBLE_FILES}
	AND qwb_regex_match(root, path, CASE WHEN ? THEN torrents ELSE '[]' END)
`

const GROUPED_FOLDER_FIELDS = `root, folder AS path, sum(size) AS size, max(modifiedAt) AS modifiedAt, count(*) AS fileCount,
	sum(state = 'linked') AS linked, sum(state = 'unassociated') AS unassociated,
	sum(state = 'unknown') AS unknown, max(stale) AS stale`
const FOLDER_ASSOCIATION = `CASE
	WHEN linked = fileCount THEN 'linked'
	WHEN unassociated = fileCount THEN 'unassociated'
	WHEN unknown = fileCount THEN 'unknown'
	ELSE 'mixed'
END`

function folderSearchSql(match: string) {
	return `
		WITH members AS (
			SELECT root, qwb_top_library_folder(path) AS folder, size, modified_at AS modifiedAt, stale,
				CASE WHEN ? THEN association ELSE 'unknown' END AS state,
				(? = 'all' OR type = ?) AND (${match}) AS matches
			FROM (${ACTIVE_LIBRARY_FILES})
			WHERE (? = 'all' OR root = ?)
		), grouped AS (
			SELECT ${GROUPED_FOLDER_FIELDS}
			FROM members GROUP BY root, folder
			HAVING max(matches) > 0
		), folders AS (
			SELECT *, ${FOLDER_ASSOCIATION} AS association FROM grouped
		)
		SELECT * FROM folders WHERE (? = 'all' OR association = ?)
	`
}

const TEXT_SEARCH_FOLDERS = folderSearchSql(
	"(? = '' OR instr(CASE WHEN ? THEN search_text ELSE qwb_search_text(root, path, '[]') END, ?) > 0)"
)
const PATTERN_SEARCH_FOLDERS = folderSearchSql("qwb_regex_match(root, path, CASE WHEN ? THEN torrents ELSE '[]' END)")

export function readFolderQuery(params: URLSearchParams) {
	const association = params.get('association') ?? 'all'
	const root = params.get('root') ?? 'all'
	const type = params.get('type') ?? 'all'
	const q = params.get('q') ?? ''
	const pattern = q.startsWith('/')
	const search = pattern ? q : q.trim().normalize('NFC').toLowerCase()
	const order = `${params.get('sort') ?? 'path'}:${params.get('direction') ?? 'asc'}`
	const offset = Number(params.get('offset') ?? '0')
	const requestedLimit = params.get('limit') ?? '50'
	const allRows = requestedLimit === 'all'
	// SQLite treats a negative LIMIT as unlimited. The public input uses the exact "all" option.
	const limit = allRows ? -1 : Number(requestedLimit)
	const validFilters =
		['all', 'linked', 'unknown', 'unassociated', 'mixed'].includes(association) &&
		['all', 'movies', 'tvshows'].includes(root) &&
		['all', 'video', 'subtitle', 'other'].includes(type) &&
		search.length <= 200 &&
		FOLDER_ORDERS.has(order)
	const validPage = allRows
		? offset === 0
		: Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200
	if (validFilters && validPage) {
		return { association, root, type, q: search, pattern, order, offset, limit }
	}
}

type FolderQuery = NonNullable<ReturnType<typeof readFolderQuery>>

export function inventoryFilterArgs({ association, root, type }: InventoryFilters, linksValid: boolean) {
	return [Number(linksValid), association, association, root, root, type, type] as const
}

function registerFolderFunction(database: DatabaseSync) {
	database.function('qwb_top_library_folder', { deterministic: true }, (path) => topLibraryFolder(String(path)))
}

function testFolder(matches: (text: string) => boolean, root: string, path: string) {
	const folder = topLibraryFolder(path)
	return matches(folder || root) || matches(folder ? `/${root}/${folder}` : `/${root}`)
}

function testFile(matches: (text: string) => boolean, root: string, path: string, encodedTorrents: string) {
	if (matches(`/${root}/${path}`) || matches(path.slice(path.lastIndexOf('/') + 1))) {
		return true
	}
	const torrents = JSON.parse(encodedTorrents) as LibraryTorrentLink[]
	return torrents.some(({ hash, name }) => matches(hash) || matches(name))
}

function registerSearchPattern(database: DatabaseSync, q: string, groupByFolder = false) {
	const { matches } = compileSearch(q)
	database.function('qwb_regex_match', { deterministic: true }, (root, path, torrents) => {
		return Number(
			(groupByFolder && testFolder(matches, String(root), String(path))) ||
				testFile(matches, String(root), String(path), String(torrents))
		)
	})
}

function readPatternFiles(databasePath: string, query: PatternQuery, linksValid: boolean): PatternResult {
	const database = new DatabaseSync(databasePath, { readOnly: true })
	try {
		registerInventoryFunctions(database)
		registerSearchPattern(database, query.q)
		const args = [...inventoryFilterArgs(query, linksValid), Number(linksValid)] as const
		// Hold one inventory snapshot for the count and page while a refresh may publish a new generation.
		database.exec('BEGIN')
		const { total } = database.prepare(`SELECT count(*) AS total FROM (${PATTERN_SEARCH_FILES})`).get(...args) as { total: number }
		const rows = database
			.prepare(`${PATTERN_SEARCH_FILES} ORDER BY ${query.sort} LIMIT ? OFFSET ?`)
			.all(...args, query.limit, query.offset) as unknown as InventoryFileRow[]
		database.exec('COMMIT')
		return { rows, total }
	} finally {
		database.close()
	}
}

function folderStatements(database: DatabaseSync, sql: string, order: string) {
	return {
		count: database.prepare(`SELECT count(*) AS total FROM (${sql})`),
		page: database.prepare(`SELECT *, count(*) OVER () AS total FROM (${sql}) ORDER BY ${order} LIMIT ? OFFSET ?`),
	}
}

function folderPage({ count, page }: { count: StatementSync; page: StatementSync }, query: FolderQuery, linksValid: boolean) {
	const { q, type, root, association, limit, offset } = query
	const matchArgs = query.pattern ? [Number(linksValid)] : [q, Number(linksValid), q]
	const args = [Number(linksValid), type, type, ...matchArgs, root, root, association, association] as const
	const rows = page.all(...args, limit, offset) as unknown as FolderRow[]
	const total = rows[0]?.total ?? (offset > 0 ? Number(count.get(...args)?.total ?? 0) : 0)
	return { rows, total }
}

function readPatternFolders(databasePath: string, query: FolderQuery, linksValid: boolean) {
	const database = new DatabaseSync(databasePath, { readOnly: true })
	try {
		registerInventoryFunctions(database)
		registerFolderFunction(database)
		registerSearchPattern(database, query.q, true)
		const statements = folderStatements(database, PATTERN_SEARCH_FOLDERS, FOLDER_ORDERS.get(query.order) ?? 'root, path')
		database.exec('BEGIN')
		const result = folderPage(statements, query, linksValid)
		database.exec('COMMIT')
		return result
	} finally {
		database.close()
	}
}

if (parentPort && workerData?.type === 'library-file-search') {
	parentPort.postMessage(readPatternFiles(workerData.databasePath, workerData.query, workerData.linksValid))
}

if (parentPort && workerData?.type === 'library-folder-search') {
	parentPort.postMessage(readPatternFolders(workerData.databasePath, workerData.query, workerData.linksValid))
}

async function searchInWorker<Result>(
	type: 'library-file-search' | 'library-folder-search',
	databasePath: string,
	query: PatternQuery | FolderQuery,
	linksValid: boolean,
	signal?: AbortSignal
) {
	signal?.throwIfAborted()
	const worker = new Worker(new URL(import.meta.url), { workerData: { type, databasePath, query, linksValid } })
	try {
		const [result] = await once(worker, 'message', { signal })
		return result as Result
	} finally {
		await worker.terminate()
	}
}

export function searchInventoryPattern(databasePath: string, query: PatternQuery, linksValid: boolean, signal: AbortSignal) {
	return searchInWorker<PatternResult>('library-file-search', databasePath, query, linksValid, signal)
}

function asFolder(row: FolderRow, staleRoots: ReadonlySet<LibraryRootId>): LibraryFolder {
	const { root, path, size, modifiedAt, fileCount, association, linked, unassociated, unknown, stale } = row
	return {
		root,
		path,
		size,
		modifiedAt,
		fileCount,
		association,
		counts: { linked, unassociated, unknown },
		stale: Boolean(stale) || staleRoots.has(root),
	}
}

function asFolders({ rows, total }: ReturnType<typeof folderPage>, staleRoots: ReadonlySet<LibraryRootId>): LibraryFolderPage {
	return { folders: rows.map((row) => asFolder(row, staleRoots)), total }
}

export function createInventoryFolderSearch(database: DatabaseSync, databasePath: string) {
	registerFolderFunction(database)
	const cache = new Map<string, ReturnType<typeof folderStatements>>()
	return {
		read(query: FolderQuery, linksValid: boolean, staleRoots: ReadonlySet<LibraryRootId>, signal?: AbortSignal) {
			if (query.pattern) {
				const result = searchInWorker<ReturnType<typeof folderPage>>(
					'library-folder-search',
					databasePath,
					query,
					linksValid,
					signal
				)
				return result.then((page) => asFolders(page, staleRoots))
			}
			let statements = cache.get(query.order)
			if (!statements) {
				statements = folderStatements(database, TEXT_SEARCH_FOLDERS, FOLDER_ORDERS.get(query.order) ?? 'root, path')
				cache.set(query.order, statements)
			}
			return asFolders(folderPage(statements, query, linksValid), staleRoots)
		},
	}
}

function childrenSql(rootLevel: boolean) {
	const scope = rootLevel ? "instr(path, '/') = 0" : 'path >= @prefix AND path < @upper'
	return `
		WITH scoped AS (
			SELECT root, path, size, modified_at AS modifiedAt, identity, stale, torrents, incomplete,
				CASE WHEN @linksValid THEN association ELSE 'unknown' END AS state,
				instr(substr(path, length(@prefix) + 1), '/') AS nextSlash
			FROM (${ACTIVE_LIBRARY_FILES})
			WHERE root = @root AND ${scope}
		), members AS (
			SELECT *, CASE WHEN nextSlash > 0 THEN substr(path, 1, length(@prefix) + nextSlash - 1) END AS folder
			FROM scoped
		), grouped AS (
			SELECT ${GROUPED_FOLDER_FIELDS} FROM members WHERE folder IS NOT NULL GROUP BY root, folder
		)
		SELECT 'folder' AS kind, root, path, size, modifiedAt, NULL AS identity, stale, NULL AS torrents, 0 AS incomplete,
			${FOLDER_ASSOCIATION} AS association, fileCount, linked, unassociated, unknown
		FROM grouped
		UNION ALL
		SELECT 'file', root, path, size, modifiedAt, identity, stale, torrents, incomplete,
			state, NULL, NULL, NULL, NULL
		FROM members WHERE folder IS NULL
	`
}

type ChildRow = ({ kind: 'folder' } & FolderRow) | ({ kind: 'file'; total: number } & InventoryFileRow)
type ChildEntry = { kind: 'folder'; folder: LibraryFolder } | { kind: 'file'; file: InventoryFileRow }

function asChild(row: ChildRow, staleRoots: ReadonlySet<LibraryRootId>): ChildEntry {
	if (row.kind === 'folder') {
		return { kind: 'folder', folder: asFolder(row, staleRoots) }
	}
	const { root, path, size, modifiedAt, identity, stale, torrents, incomplete, association } = row
	return { kind: 'file', file: { root, path, size, modifiedAt, identity, stale, torrents, incomplete, association } }
}

function childrenStatements(database: DatabaseSync, rootLevel: boolean) {
	const sql = childrenSql(rootLevel)
	return {
		count: database.prepare(`SELECT count(*) AS total FROM (${sql})`),
		page: database.prepare(`
			SELECT *, count(*) OVER () AS total FROM (${sql})
			ORDER BY CASE kind WHEN 'folder' THEN 0 ELSE 1 END, path COLLATE NOCASE, path
			LIMIT @limit OFFSET @offset
		`),
	}
}

export function createInventoryFolderChildren(database: DatabaseSync) {
	const rootLevel = childrenStatements(database, true)
	const nested = childrenStatements(database, false)
	return {
		read(
			root: LibraryRootId,
			path: string,
			offset: number,
			limit: number,
			linksValid: boolean,
			staleRoots: ReadonlySet<LibraryRootId>
		) {
			// '/' and '0' are adjacent in SQLite's binary collation, so this bounds the exact subtree.
			const args: Record<string, string | number> = { root, prefix: path ? `${path}/` : '', linksValid: Number(linksValid) }
			if (path) {
				args.upper = `${path}0`
			}
			const { count, page } = path ? nested : rootLevel
			const rows = page.all({ ...args, limit, offset }) as unknown as ChildRow[]
			const total = rows[0]?.total ?? (offset > 0 ? Number(count.get(args)?.total ?? 0) : 0)
			return { entries: rows.map((row) => asChild(row, staleRoots)), total }
		},
	}
}
