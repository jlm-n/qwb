import type { DatabaseSync } from 'node:sqlite'
import type { TvShowHeader } from '../src/types/library-media.ts'
import { MediaProviderError } from './media-providers.ts'

const HEADER_TTL_MS = 6 * 60 * 60 * 1000
const RETRY_DELAY_MS = 5 * 60 * 1000
const EMPTY_HEADER: TvShowHeader = { posterUrl: null, startYear: null, endYear: null, status: 'unknown' }

type FetchHeader = (id: number) => Promise<TvShowHeader>
type CachedHeader = Omit<TvShowHeader, 'posterUrl'> & { posterUrl?: string | null }

interface HeaderRequest {
	cache: boolean
	result: Promise<TvShowHeader>
}

export function createTvShowHeaders(database: DatabaseSync, fetchHeader?: FetchHeader) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS media_tv_show_headers (
			tvdb_id INTEGER PRIMARY KEY,
			header_json TEXT NOT NULL,
			checked_at INTEGER NOT NULL
		);
	`)
	const select = database.prepare('SELECT header_json, checked_at FROM media_tv_show_headers WHERE tvdb_id = ?')
	const selectStatuses = database.prepare(`
		SELECT tvdb_id, json_extract(header_json, '$.status') AS status, checked_at
		FROM media_tv_show_headers
		WHERE json_extract(header_json, '$.status') IN ('continuing', 'ended', 'upcoming')
	`)
	const upsert = database.prepare(`
		INSERT INTO media_tv_show_headers (tvdb_id, header_json, checked_at) VALUES (?, ?, ?)
		ON CONFLICT(tvdb_id) DO UPDATE SET header_json = excluded.header_json, checked_at = excluded.checked_at
	`)
	const active = new Map<number, HeaderRequest>()
	const retryAfter = new Map<number, number>()
	let closed = false

	function save(id: number, header: TvShowHeader) {
		upsert.run(id, JSON.stringify(header), Date.now())
		retryAfter.delete(id)
	}

	function load(id: number, provider: FetchHeader, cache: boolean) {
		const request: HeaderRequest = {
			cache,
			result: Promise.resolve()
				.then(() => provider(id))
				.then((header) => {
					if (request.cache) {
						save(id, header)
					}
					return header
				})
				.catch((error: unknown) => {
					const delay = error instanceof MediaProviderError ? (error.retryAfterMs ?? 0) : 0
					retryAfter.set(id, Date.now() + Math.max(delay, RETRY_DELAY_MS))
					const reason = error instanceof MediaProviderError ? `HTTP ${error.status}` : 'lookup failed'
					process.stderr.write(`[library metadata] TVDB show ${id} header ${reason}.\n`)
					throw error
				})
				.finally(() => active.delete(id)),
		}
		active.set(id, request)
		return request
	}

	function readThrough(id: number, freshUntil: number) {
		const request = active.get(id)
		if (request) {
			return request
		}
		if (fetchHeader && Date.now() >= Math.max(freshUntil, retryAfter.get(id) ?? 0)) {
			return load(id, fetchHeader, true)
		}
	}

	async function get(id: number, fallbackYear: number | null, { cachedOnly = false } = {}): Promise<TvShowHeader> {
		if (closed) {
			return { ...EMPTY_HEADER, startYear: fallbackYear }
		}
		const row = select.get(id)
		const cached = row ? (JSON.parse(String(row.header_json)) as CachedHeader) : undefined
		// Banner-only cache rows still provide series dates during a TVDB outage.
		const freshUntil = cached?.posterUrl === undefined ? 0 : Number(row?.checked_at) + HEADER_TTL_MS
		const request = cachedOnly ? undefined : readThrough(id, freshUntil)
		const received = await request?.result.catch(() => undefined)
		const header = (request?.cache ? received : undefined) ?? cached ?? EMPTY_HEADER
		return {
			posterUrl: header.posterUrl ?? null,
			startYear: header.startYear ?? fallbackYear,
			endYear: header.endYear,
			status: header.status,
		}
	}

	function reload(id: number) {
		if (fetchHeader) {
			const request = active.get(id) ?? load(id, fetchHeader, false)
			// The catalog publishes the shared response with the title and episodes.
			request.cache = false
			return request.result
		}
	}

	function cachedStatuses() {
		return new Map(
			selectStatuses
				.all()
				.map(({ tvdb_id, status, checked_at }) => [
					Number(tvdb_id),
					{ status: status as TvShowHeader['status'], checkedAt: Number(checked_at) },
				])
		)
	}

	async function close() {
		closed = true
		await Promise.allSettled([...active.values()].map(({ result }) => result))
	}

	return { get, reload, save, cachedStatuses, close }
}
