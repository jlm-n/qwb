import type { DatabaseSync } from 'node:sqlite'
import type { LibraryRefreshStatus, LibraryStatus } from '../src/types/library-inventory.ts'
import type { MappedPathObservation } from './library-files.ts'
import type { TorrentInventory } from './qbittorrent-inventory.ts'

export const FILESYSTEM_MAX_AGE = 60 * 60 * 1000
export const TORRENTS_MAX_AGE = 15 * 60 * 1000

interface SnapshotState {
	lastRefreshedAt: string | null
	error: string | null
}

export interface FilesystemSnapshot extends SnapshotState {
	roots: LibraryStatus['roots']
	mappedFiles: [string, MappedPathObservation][]
}

export interface TorrentSnapshot extends SnapshotState {
	inventory: TorrentInventory | null
}

export function refreshStatus(snapshot: SnapshotState, running: boolean, maximumAge: number): LibraryRefreshStatus {
	const { lastRefreshedAt, error } = snapshot
	return {
		running,
		lastRefreshedAt,
		stale: !lastRefreshedAt || Boolean(error) || Date.now() - Date.parse(lastRefreshedAt) >= maximumAge,
		error,
	}
}

export function createInventoryRefreshStore(database: DatabaseSync) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS library_inventory_refresh (
			source TEXT PRIMARY KEY,
			configuration TEXT NOT NULL,
			state TEXT NOT NULL
		)
	`)
	const select = database.prepare('SELECT configuration, state FROM library_inventory_refresh WHERE source = ?')
	const upsert = database.prepare(`
		INSERT INTO library_inventory_refresh (source, configuration, state) VALUES (?, ?, ?)
		ON CONFLICT(source) DO UPDATE SET configuration=excluded.configuration, state=excluded.state
	`)

	function read<T>(source: string, configuration: string) {
		const entry = select.get(source)
		return entry?.configuration === configuration ? (JSON.parse(String(entry.state)) as T) : undefined
	}

	return {
		readFilesystem: (configuration: string) => read<FilesystemSnapshot>('filesystem', configuration),
		readTorrents: (configuration: string) => read<TorrentSnapshot>('torrents', configuration),
		readPendingMembers: (configuration: string) => read<TorrentInventory['members']>('pending-torrents', configuration) ?? [],
		validLinks(configuration: string, torrentConfiguration: string) {
			const entry = select.get('links')
			if (entry) {
				return entry.configuration === configuration
			}
			const pending = select.get('pending-torrents')
			return !pending || pending.configuration === torrentConfiguration
		},
		writeFilesystem: (configuration: string, state: FilesystemSnapshot) =>
			upsert.run('filesystem', configuration, JSON.stringify(state)),
		writeTorrents: (configuration: string, state: TorrentSnapshot) => upsert.run('torrents', configuration, JSON.stringify(state)),
		writeLinks: (configuration: string) => upsert.run('links', configuration, '{}'),
		writePendingMembers: (configuration: string, members: TorrentInventory['members']) =>
			upsert.run('pending-torrents', configuration, JSON.stringify(members)),
	}
}
