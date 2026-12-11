import type { DatabaseSync } from 'node:sqlite'
import type { MediaKind, MediaTrackerLink } from '../src/types/library-media.ts'

const MATCH_TTL = 7 * 24 * 60 * 60 * 1000
const NO_MATCH_TTL = 60 * 60 * 1000

export interface Unit3dMediaTarget {
	kind: MediaKind
	id: number
	tmdbId?: number
}

export interface Unit3dMediaReference {
	tmdbId: number
	categoryId?: number
}

type TrackerSite = { name: string; base: URL }
type StoredMatch = { tmdb_id: number | null; category_id: number | null; checked_at: number }

function reference(match: StoredMatch | undefined): Unit3dMediaReference | undefined {
	if (match?.tmdb_id) {
		return { tmdbId: match.tmdb_id, categoryId: match.category_id ?? undefined }
	}
}

function mediaLink(site: TrackerSite, match: Unit3dMediaReference): MediaTrackerLink {
	const { categoryId, tmdbId } = match
	const url = categoryId ? new URL(`torrents/similar/${categoryId}.${tmdbId}`, site.base) : new URL('torrents', site.base)
	if (!categoryId) {
		url.searchParams.set('tmdbId', String(tmdbId))
	}
	return { tracker: site.name, url: url.href, ...match }
}

export function createUnit3dMediaMatches<Tracker extends TrackerSite>(
	database: DatabaseSync,
	sites: Tracker[],
	lookup: (tracker: Tracker, target: Unit3dMediaTarget) => Promise<Unit3dMediaReference | undefined>
) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS unit3d_media_matches (
			kind TEXT NOT NULL,
			provider_id INTEGER NOT NULL,
			tracker_base TEXT NOT NULL,
			tmdb_id INTEGER,
			category_id INTEGER,
			checked_at INTEGER NOT NULL,
			PRIMARY KEY (kind, provider_id, tracker_base)
		)
	`)
	const select = database.prepare(
		'SELECT tmdb_id, category_id, checked_at FROM unit3d_media_matches WHERE kind = ? AND provider_id = ? AND tracker_base = ?'
	)
	const save = database.prepare(`
		INSERT INTO unit3d_media_matches (kind, provider_id, tracker_base, tmdb_id, category_id, checked_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (kind, provider_id, tracker_base) DO UPDATE SET
			tmdb_id = excluded.tmdb_id, category_id = excluded.category_id, checked_at = excluded.checked_at
	`)
	const pending = new Map<string, Promise<Unit3dMediaReference | undefined>>()
	let closed = false

	function storedMatch(tracker: Tracker, target: Unit3dMediaTarget) {
		return closed ? undefined : (select.get(target.kind, target.id, tracker.base.href) as StoredMatch | undefined)
	}

	async function resolve(tracker: Tracker, target: Unit3dMediaTarget) {
		if (closed) {
			return
		}
		const { kind, id } = target
		const base = tracker.base.href
		const stored = storedMatch(tracker, target)
		if (stored && Date.now() - stored.checked_at < (stored.tmdb_id ? MATCH_TTL : NO_MATCH_TTL)) {
			return reference(stored)
		}
		const key = JSON.stringify([kind, id, base])
		let request = pending.get(key)
		if (!request) {
			request = lookup(tracker, target)
				.then((match) => {
					if (!closed) {
						save.run(kind, id, base, match?.tmdbId ?? null, match?.categoryId ?? null, Date.now())
					}
					return match
				})
				.catch(() => reference(stored))
				.finally(() => pending.delete(key))
			pending.set(key, request)
		}
		return request
	}

	return {
		resolve,
		cached(tracker: Tracker, target: Unit3dMediaTarget) {
			return reference(storedMatch(tracker, target))
		},
		async links(target: Unit3dMediaTarget) {
			const links = await Promise.all(
				sites.map(async (site) => {
					const match = await resolve(site, target)
					return match ? mediaLink(site, match) : undefined
				})
			)
			return links.filter((link): link is MediaTrackerLink => link !== undefined)
		},
		close() {
			closed = true
		},
	}
}
