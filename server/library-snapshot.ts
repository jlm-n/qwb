import { randomUUID } from 'node:crypto'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { type MessagePort, Worker, parentPort, workerData } from 'node:worker_threads'
import type { LibraryFile, LibraryFileType, LibraryRootId, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { ObservedFile } from './library-files.ts'

const BATCH_SIZE = 256
const ABANDONED_STAGE_AGE_MS = 60 * 60 * 1000
const INCOMPLETE_SUFFIX = /\.!qb$/i
const VIDEO_FILE = /\.(?:mkv|mp4|m4v|avi|mov|wmv|webm|mpg|mpeg|ts|m2ts|mts|vob|ogm|flv|iso)$/i
const SUBTITLE_FILE = /\.(?:srt|vtt|ass|ssa|sub|idx|sup|smi|ttml)$/i

interface StageRow extends ObservedFile {
	root: LibraryRootId
	association: LibraryFile['association']
	torrents: LibraryTorrentLink[]
	stale: boolean
	incompleteEvidence?: boolean
}

type StageCommand = { type: 'prune' } | { type: 'files'; rows: StageRow[] }
interface StageResult {
	error?: string
}

const INSERT_INVENTORY_FILE = `
	INSERT INTO inventory_files (root, generation, path, size, modified_at, identity, association, torrents, stale, incomplete, type, search_text)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

export function libraryFileType(path: string): LibraryFileType {
	const name = path.replace(INCOMPLETE_SUFFIX, '')
	if (VIDEO_FILE.test(name)) {
		return 'video'
	}
	return SUBTITLE_FILE.test(name) ? 'subtitle' : 'other'
}

export function fileSearchText(root: string, path: string, torrents: LibraryTorrentLink[]): string {
	return [`/${root}/${path}`, ...torrents.flatMap(({ hash, name }) => [hash, name])].join('\n').normalize('NFC').toLowerCase()
}

export function createSnapshotSchema(database: DatabaseSync) {
	const columns = database.prepare('PRAGMA table_info(roots)').all()
	if (!columns.some(({ name }) => name === 'generation')) {
		database.exec('ALTER TABLE roots ADD COLUMN generation TEXT')
	}
	database.exec(`
		CREATE TABLE IF NOT EXISTS inventory_generations (
			id TEXT PRIMARY KEY,
			started_at INTEGER NOT NULL,
			published INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE IF NOT EXISTS inventory_files (
			root TEXT NOT NULL,
			generation TEXT NOT NULL,
			path TEXT NOT NULL,
			size INTEGER NOT NULL,
			modified_at TEXT NOT NULL,
			identity TEXT NOT NULL,
			association TEXT NOT NULL,
			torrents TEXT NOT NULL,
			stale INTEGER NOT NULL,
			incomplete INTEGER NOT NULL,
			type TEXT NOT NULL,
			search_text TEXT NOT NULL,
			PRIMARY KEY (root, generation, path)
		);
		CREATE INDEX IF NOT EXISTS inventory_files_by_type ON inventory_files(root, generation, type, path);
	`)
	registerInventoryFunctions(database)
}

export function registerInventoryFunctions(database: DatabaseSync) {
	database.function('qwb_file_type', { deterministic: true }, (path) => libraryFileType(String(path)))
	database.function('qwb_search_text', { deterministic: true }, (root, path, torrents) => {
		return fileSearchText(String(root), String(path), JSON.parse(String(torrents)) as LibraryTorrentLink[])
	})
}

export const ACTIVE_LIBRARY_FILES = `
	SELECT f.root, f.path, f.size, f.modified_at, f.identity, f.association, f.torrents, f.stale, f.incomplete,
		f.type, f.search_text
	FROM roots r JOIN inventory_files f ON f.root=r.id AND f.generation=r.generation
	UNION ALL
	SELECT f.root, f.path, f.size, f.modified_at, f.identity, f.association, f.torrents, f.stale, 0,
		qwb_file_type(f.path), qwb_search_text(f.root, f.path, f.torrents)
	FROM roots r JOIN files f ON f.root=r.id WHERE r.generation IS NULL
`

function pruneBatches(statement: StatementSync, ...params: (number | string)[]) {
	let deleted = statement.run(...params, BATCH_SIZE).changes
	while (deleted > 0) {
		deleted = statement.run(...params, BATCH_SIZE).changes
	}
}

function insertInventoryFile(insert: StatementSync, generation: string, row: StageRow) {
	const { root, path, size, modifiedAt, identity, association, torrents, stale, incompleteEvidence } = row
	insert.run(
		root,
		generation,
		path,
		size,
		modifiedAt,
		identity,
		association,
		JSON.stringify(torrents),
		Number(stale),
		Number(incompleteEvidence === true),
		libraryFileType(path),
		fileSearchText(root, path, torrents)
	)
}

// The caller publishes this replacement and its refresh state in the same transaction.
export function replaceIndexedFolders(
	database: DatabaseSync,
	root: LibraryRootId,
	generation: string | null,
	folders: readonly string[],
	rows: readonly StageRow[]
) {
	if (generation === null) {
		const remove = database.prepare('DELETE FROM files WHERE root = ? AND path >= ? AND path < ?')
		const insert = database.prepare(`
			INSERT INTO files (root, path, size, modified_at, identity, association, torrents, stale) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`)
		for (const folder of folders) {
			remove.run(root, `${folder}/`, `${folder}0`)
		}
		for (const { path, size, modifiedAt, identity, association, torrents, stale } of rows) {
			insert.run(root, path, size, modifiedAt, identity, association, JSON.stringify(torrents), Number(stale))
		}
		return
	}
	const remove = database.prepare('DELETE FROM inventory_files WHERE root = ? AND generation = ? AND path >= ? AND path < ?')
	const insert = database.prepare(INSERT_INVENTORY_FILE)
	for (const folder of folders) {
		remove.run(root, generation, `${folder}/`, `${folder}0`)
	}
	for (const row of rows) {
		insertInventoryFile(insert, generation, row)
	}
}

function writeBatch(database: DatabaseSync, insert: StatementSync, generation: string, rows: StageRow[]) {
	database.exec('BEGIN IMMEDIATE')
	try {
		for (const row of rows) {
			insertInventoryFile(insert, generation, row)
		}
		database.exec('COMMIT')
	} catch (error) {
		database.exec('ROLLBACK')
		throw error
	}
}

function runWriter(port: MessagePort, settings: { databasePath: string; generation: string }) {
	const database = new DatabaseSync(settings.databasePath)
	database.exec('PRAGMA busy_timeout = 5000')
	database.prepare('INSERT INTO inventory_generations (id, started_at) VALUES (?, ?)').run(settings.generation, Date.now())
	const insert = database.prepare(INSERT_INVENTORY_FILE)
	const pruneInactive = database.prepare(`
		DELETE FROM inventory_files WHERE rowid IN (
			SELECT f.rowid FROM inventory_files f
			WHERE NOT EXISTS (SELECT 1 FROM roots r WHERE r.id=f.root AND r.generation=f.generation)
				AND EXISTS (
					SELECT 1 FROM inventory_generations g WHERE g.id=f.generation AND (g.published=1 OR g.started_at <= ?)
				)
			LIMIT ?
		)
	`)
	const pruneGenerations = database.prepare(`
		DELETE FROM inventory_generations AS g WHERE (published=1 OR started_at <= ?)
			AND NOT EXISTS (SELECT 1 FROM roots r WHERE r.generation=g.id)
			AND NOT EXISTS (SELECT 1 FROM inventory_files f WHERE f.generation=g.id)
	`)
	const pruneLegacy = database.prepare(`
		DELETE FROM files WHERE rowid IN (
			SELECT f.rowid FROM files f JOIN roots r ON r.id=f.root WHERE r.generation IS NOT NULL LIMIT ?
		)
	`)
	port.on('message', (command: StageCommand) => {
		try {
			if (command.type === 'prune') {
				// Each delete holds the writer lock for at most one batch.
				const expired = Date.now() - ABANDONED_STAGE_AGE_MS
				pruneBatches(pruneInactive, expired)
				pruneBatches(pruneLegacy)
				pruneGenerations.run(expired)
			} else {
				writeBatch(database, insert, settings.generation, command.rows)
			}
			port.postMessage({} satisfies StageResult)
		} catch (error) {
			port.postMessage({ error: error instanceof Error ? error.message : 'Inventory staging failed' } satisfies StageResult)
		}
	})
	port.on('close', () => database.close())
}

if (parentPort && workerData?.type === 'library-snapshot') {
	runWriter(parentPort, workerData)
}

export async function stageLibrarySnapshot(
	databasePath: string,
	rows: Iterable<StageRow>,
	onSaved: (count: number) => void
): Promise<string> {
	const generation = randomUUID()
	const worker = new Worker(new URL(import.meta.url), { workerData: { type: 'library-snapshot', databasePath, generation } })
	let failure: Error | undefined
	let pending: { resolve: () => void; reject: (error: Error) => void } | undefined
	const fail = (error: Error) => {
		failure ??= error
		pending?.reject(error)
		pending = undefined
	}
	worker.on('error', fail)
	worker.on('exit', (code) => fail(new Error(`The inventory writer exited (${code})`)))
	worker.on('message', ({ error }: StageResult) => {
		if (error) {
			fail(new Error(error))
		} else {
			pending?.resolve()
			pending = undefined
		}
	})
	const send = (command: StageCommand) =>
		new Promise<void>((resolve, reject) => {
			if (failure) {
				reject(failure)
				return
			}
			pending = { resolve, reject }
			worker.postMessage(command)
		})
	try {
		await send({ type: 'prune' })
		let batch: StageRow[] = []
		for (const row of rows) {
			batch.push(row)
			if (batch.length === BATCH_SIZE) {
				await send({ type: 'files', rows: batch })
				onSaved(batch.length)
				batch = []
			}
		}
		if (batch.length > 0) {
			await send({ type: 'files', rows: batch })
			onSaved(batch.length)
		}
		return generation
	} finally {
		await worker.terminate()
	}
}
