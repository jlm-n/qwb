import type { DatabaseSync } from 'node:sqlite'

import type { MovieWatchlistResponse, WatchlistMovie } from '../src/types/library-acquisition.ts'
import { MediaCatalogError, type MetadataRefreshResult, type createMediaCatalog } from './media-catalog.ts'
import { type MediaProvider, MediaProviderError, type MovieRelease } from './media-providers.ts'

const NOT_FOUND_RETRY_DELAY = 6 * 60 * 60 * 1000
const RETRY_DELAY = 5 * 60 * 1000

interface WatchlistRow {
	release: string
	addedAt: string
	refreshedAt: number
}

export function createMovieWatchlist(
	database: DatabaseSync,
	tmdb: MediaProvider | undefined,
	catalog: ReturnType<typeof createMediaCatalog>
) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS movie_watchlist (
			tmdb_id INTEGER PRIMARY KEY,
			release TEXT NOT NULL,
			added_at TEXT NOT NULL,
			refreshed_at INTEGER NOT NULL
		)
	`)
	const readRow = database.prepare(
		'SELECT release, added_at AS addedAt, refreshed_at AS refreshedAt FROM movie_watchlist WHERE tmdb_id = ?'
	)
	const readAll = database.prepare(
		'SELECT release, added_at AS addedAt, refreshed_at AS refreshedAt FROM movie_watchlist ORDER BY added_at DESC, tmdb_id'
	)
	const save = database.prepare(`
		INSERT INTO movie_watchlist (tmdb_id, release, added_at, refreshed_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(tmdb_id) DO UPDATE SET release=excluded.release, refreshed_at=excluded.refreshed_at
	`)
	const refreshRow = database.prepare('UPDATE movie_watchlist SET release = ?, refreshed_at = ? WHERE tmdb_id = ? AND refreshed_at = ?')
	const remove = database.prepare('DELETE FROM movie_watchlist WHERE tmdb_id = ?')
	let refresh: Promise<MetadataRefreshResult> | undefined
	let retryAfter = 0
	let closing = false

	function storedRows() {
		return readAll.all() as unknown as WatchlistRow[]
	}

	function updateCatalogMovies() {
		catalog.setWatchlistMovies(storedRows().map(({ release }) => (JSON.parse(release) as MovieRelease).metadata))
	}

	updateCatalogMovies()

	function requiredProvider() {
		if (!tmdb) {
			throw new MediaCatalogError(503, 'Configure TMDB to search for and watch movies.')
		}
		return tmdb
	}

	function get(id: number) {
		const row = readRow.get(id) as WatchlistRow | undefined
		return row && (JSON.parse(row.release) as MovieRelease)
	}

	function movie(row: WatchlistRow): WatchlistMovie {
		const release = JSON.parse(row.release) as MovieRelease
		return { ...release, addedAt: row.addedAt, ...catalog.movieStatus(release.metadata) }
	}

	function recordRefreshFailure(result: MetadataRefreshResult, error: unknown) {
		const failure = error instanceof MediaProviderError ? error : undefined
		const status = failure?.status
		result.error ??= status ? `TMDB watchlist returned HTTP ${status}.` : 'TMDB watchlist metadata is temporarily unavailable.'
		const notFound = status === 404
		const delay = notFound ? NOT_FOUND_RETRY_DELAY : Math.max(RETRY_DELAY, failure?.retryAfterMs ?? 0)
		retryAfter = Math.max(retryAfter, Date.now() + delay)
		return !notFound
	}

	async function refreshRows(
		loadRelease: NonNullable<MediaProvider['movieRelease']>,
		due: WatchlistRow[]
	): Promise<MetadataRefreshResult> {
		const result: MetadataRefreshResult = { checked: false }
		for (const row of due) {
			if (closing) {
				break
			}
			const { metadata } = JSON.parse(row.release) as MovieRelease
			result.checked = true
			try {
				const next = await loadRelease(metadata.id)
				refreshRow.run(JSON.stringify(next), Date.now(), metadata.id, row.refreshedAt)
			} catch (error) {
				if (recordRefreshFailure(result, error)) {
					break
				}
			}
		}
		return result
	}

	async function refreshReleases(force: boolean, maximumAge: number | null): Promise<MetadataRefreshResult> {
		if (refresh) {
			return refresh
		}
		if (!tmdb?.movieRelease || closing || (!force && Date.now() < retryAfter)) {
			return { checked: false }
		}
		const due = storedRows().filter(({ refreshedAt }) => force || maximumAge === null || Date.now() - refreshedAt >= maximumAge)
		if (due.length === 0) {
			return { checked: force }
		}
		retryAfter = 0
		refresh = refreshRows(tmdb.movieRelease, due).finally(() => {
			updateCatalogMovies()
			refresh = undefined
		})
		return refresh
	}
	catalog.setMovieReleaseRefresh(refreshReleases)

	return {
		get,
		list(trackers: string[]): MovieWatchlistResponse {
			return { movies: storedRows().map(movie), tmdb: Boolean(tmdb), trackers }
		},
		async search(query: string) {
			const provider = requiredProvider()
			try {
				return { candidates: (await provider.search(query)).slice(0, 20) }
			} catch {
				throw new MediaCatalogError(502, 'TMDB movie search is temporarily unavailable.')
			}
		},
		async add(id: number) {
			const provider = requiredProvider()
			let release: MovieRelease
			try {
				release = provider.movieRelease
					? await provider.movieRelease(id)
					: { metadata: await provider.title(id), releaseDate: null }
			} catch (error) {
				if (error instanceof MediaProviderError && error.status === 404) {
					throw new MediaCatalogError(404, 'TMDB could not find this movie.')
				}
				throw new MediaCatalogError(502, 'Could not load this movie from TMDB.')
			}
			save.run(id, JSON.stringify(release), new Date().toISOString(), Date.now())
			updateCatalogMovies()
			return { movie: movie(readRow.get(id) as unknown as WatchlistRow) }
		},
		remove(id: number) {
			const removed = Number(remove.run(id).changes) > 0
			if (removed) {
				updateCatalogMovies()
			}
			return { removed }
		},
		async close() {
			closing = true
			await refresh
		},
	}
}
