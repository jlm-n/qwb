import type { DatabaseSync } from 'node:sqlite'
import type { ShowWatchlistResponse, WatchlistShow } from '../src/types/library-acquisition.ts'
import type { MediaTitleDetail } from '../src/types/library-media.ts'
import { MediaCatalogError, type createMediaCatalog } from './media-catalog.ts'
import { mediaIdentityKey } from './media-identities.ts'

interface WatchedRow {
	tvdbId: number
	addedAt: string
}

export function createShowWatchlist(database: DatabaseSync, catalog: ReturnType<typeof createMediaCatalog>) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS show_watchlist (
			tvdb_id INTEGER PRIMARY KEY,
			added_at TEXT NOT NULL
		)
	`)
	const listRows = database.prepare('SELECT tvdb_id AS tvdbId, added_at AS addedAt FROM show_watchlist ORDER BY added_at DESC, tvdb_id')
	const readRow = database.prepare('SELECT tvdb_id AS tvdbId, added_at AS addedAt FROM show_watchlist WHERE tvdb_id = ?')
	const insert = database.prepare('INSERT INTO show_watchlist (tvdb_id, added_at) VALUES (?, ?) ON CONFLICT(tvdb_id) DO NOTHING')
	const erase = database.prepare('DELETE FROM show_watchlist WHERE tvdb_id = ?')
	const additions = new Map<number, Promise<{ show: WatchlistShow }>>()
	let closing = false

	function watchlistShow(detail: MediaTitleDetail, row: WatchedRow, today: string): WatchlistShow {
		const title = catalog.titleSummary(detail, today)
		if (title.kind !== 'show' || !title.metadata || title.metadata.id !== row.tvdbId) {
			throw new MediaCatalogError(404, 'This TVDB show is no longer in the library.')
		}
		let nextEpisode: WatchlistShow['nextEpisode']
		for (const { id, season, number, title: episodeTitle, airDate } of detail.episodes) {
			if (season < 1 || airDate === null || airDate < today) {
				continue
			}
			if (!nextEpisode || airDate < nextEpisode.airDate) {
				nextEpisode = { id, season, number, title: episodeTitle, airDate }
			}
		}
		return { ...title, kind: 'show', metadata: title.metadata, addedAt: row.addedAt, nextEpisode }
	}

	async function addShow(id: number) {
		await catalog.addShow(id)
		const detail = catalog.detail(mediaIdentityKey('show', id))
		const addedAt = new Date().toISOString()
		insert.run(id, addedAt)
		return { show: watchlistShow(detail, readRow.get(id) as unknown as WatchedRow, addedAt.slice(0, 10)) }
	}

	function forget(id: number) {
		return Number(erase.run(id).changes) > 0
	}

	return {
		has(id: number) {
			return Boolean(readRow.get(id))
		},
		ids() {
			return new Set((listRows.all() as unknown as WatchedRow[]).map(({ tvdbId }) => tvdbId))
		},
		list(trackers: string[], today: string | null): ShowWatchlistResponse {
			const shows: WatchlistShow[] = []
			const day = today ?? new Date().toISOString().slice(0, 10)
			for (const row of listRows.all() as unknown as WatchedRow[]) {
				try {
					shows.push(watchlistShow(catalog.detail(mediaIdentityKey('show', row.tvdbId)), row, day))
				} catch (error) {
					if (!(error instanceof MediaCatalogError && error.status === 404)) {
						throw error
					}
				}
			}
			return { shows, tvdb: catalog.state().providers.tvdb, trackers }
		},
		add(id: number) {
			const pending = additions.get(id)
			if (pending) {
				return pending
			}
			if (closing) {
				throw new MediaCatalogError(503, 'The library server is shutting down.')
			}
			const operation = addShow(id).finally(() => additions.delete(id))
			additions.set(id, operation)
			return operation
		},
		async remove(id: number) {
			await additions.get(id)?.catch(() => undefined)
			return { removed: forget(id) }
		},
		forget,
		async close() {
			closing = true
			await Promise.allSettled(additions.values())
		},
	}
}
