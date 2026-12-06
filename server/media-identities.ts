import type { DatabaseSync } from 'node:sqlite'
import type { TrackerMetadataMatch } from '../src/types/library-acquisition.ts'
import type { MediaCandidate, MediaKind, ProviderEpisode } from '../src/types/library-media.ts'
import type { MediaTorrentFile } from './media-matching.ts'

export interface MediaIdentity {
	metadata: MediaCandidate
	episodes: ProviderEpisode[]
	checkedAt: number
	tvdbLanguage?: string | null
}

export function mediaIdentityKey(kind: MediaKind, id: number) {
	return `${kind === 'movie' ? 'tmdb' : 'tvdb'}_${id}`
}

export function observedMediaKind(key: string): MediaKind | undefined {
	try {
		const [kind] = JSON.parse(Buffer.from(key, 'base64url').toString('utf8'))
		if (kind === 'movie' || kind === 'show') {
			return kind
		}
	} catch {
		// Rows from older or external clients may have an opaque key.
	}
}

export function createMediaIdentities(database: DatabaseSync) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS media_identities (
			identity_key TEXT PRIMARY KEY,
			identity_json TEXT NOT NULL,
			preferred_folder TEXT
		);
		CREATE TABLE IF NOT EXISTS media_torrent_matches (
			torrent_hash TEXT PRIMARY KEY,
			match_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS media_torrent_evidence (
			id INTEGER PRIMARY KEY CHECK(id = 1),
			members_json TEXT NOT NULL
		);
	`)
	const rows = database.prepare('SELECT identity_key, identity_json, preferred_folder FROM media_identities').all()
	const entries = new Map(rows.map((row) => [String(row.identity_key), JSON.parse(String(row.identity_json)) as MediaIdentity]))
	const preferences = new Map(rows.map((row) => [String(row.identity_key), row.preferred_folder as string | null]))
	const saveIdentity = database.prepare(`
		INSERT INTO media_identities (identity_key, identity_json) VALUES (?, ?)
		ON CONFLICT(identity_key) DO UPDATE SET identity_json = excluded.identity_json
	`)
	const saveFolder = database.prepare('UPDATE media_identities SET preferred_folder = ? WHERE identity_key = ?')
	const torrentRows = database.prepare('SELECT torrent_hash, match_json FROM media_torrent_matches').all()
	const torrentMatches = new Map(
		torrentRows.map((row) => [String(row.torrent_hash), JSON.parse(String(row.match_json)) as TrackerMetadataMatch])
	)
	const saveTorrentMatch = database.prepare(`
		INSERT INTO media_torrent_matches (torrent_hash, match_json) VALUES (?, ?)
		ON CONFLICT(torrent_hash) DO UPDATE SET match_json = excluded.match_json
	`)
	const evidence = database.prepare('SELECT members_json FROM media_torrent_evidence WHERE id = 1').get()
	const saveEvidence = database.prepare(`
		INSERT INTO media_torrent_evidence (id, members_json) VALUES (1, ?)
		ON CONFLICT(id) DO UPDATE SET members_json = excluded.members_json
	`)

	return {
		get: (key: string) => entries.get(key),
		preferredFolder: (key: string) => preferences.get(key) ?? null,
		save(key: string, identity: MediaIdentity) {
			saveIdentity.run(key, JSON.stringify(identity))
			entries.set(key, identity)
		},
		setPreferredFolder(key: string, folder: string | null) {
			saveFolder.run(folder, key)
			preferences.set(key, folder)
		},
		getTorrentMatch: (hash: string) => torrentMatches.get(hash.toLowerCase()),
		recordTorrentMatch(hash: string, match: TrackerMetadataMatch) {
			const key = hash.toLowerCase()
			saveTorrentMatch.run(key, JSON.stringify(match))
			torrentMatches.set(key, match)
		},
		evidence: (evidence ? JSON.parse(String(evidence.members_json)) : []) as MediaTorrentFile[],
		saveEvidence: (members: MediaTorrentFile[]) => saveEvidence.run(JSON.stringify(members)),
	}
}
