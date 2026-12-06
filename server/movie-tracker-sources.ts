import type { LibraryFile, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import { type MediaGroup, type MediaTorrentFile, isMediaVideo } from './media-matching.ts'
import { torrentTrackerHostname } from './qbittorrent-inventory.ts'

export interface MovieTrackerSource {
	hash: string
	name: string
	tracker: string
	size?: number
	fileCount?: number
}

interface MovieOwner {
	key: string
	covered: Map<number, string | null>
}

interface MovieManifest {
	source?: MovieTrackerSource | null
	sizes: Map<number, number | null>
}

const INCOMPLETE_FILE = /\.!qb$/i
const TRACKER_HOST_AFFIX = /^www\.|\.$/g

function normalizedTracker(tracker: string | undefined) {
	if (tracker) {
		const hostname = torrentTrackerHostname(tracker.includes('://') ? tracker : `https://${tracker}`)
		return hostname?.toLowerCase().replace(TRACKER_HOST_AFFIX, '')
	}
}

function wantedAndComplete({ progress, priority }: LibraryTorrentLink) {
	return progress === 1 && priority > 0
}

function currentLinkedVideo(file: LibraryFile) {
	return file.association === 'linked' && !file.stale && !file.incompleteEvidence && file.size > 0 && !INCOMPLETE_FILE.test(file.path)
}

function recordOwner(owners: Map<string, MovieOwner | null>, key: string | null, link: LibraryTorrentLink, complete: boolean) {
	if (link.evidence !== 'path' && link.evidence !== 'hardlink') {
		return
	}
	const hash = link.hash.toLowerCase()
	const owner = owners.get(hash)
	if (owner === null || key === null || (owner && owner.key !== key)) {
		// Retained and incomplete observations still demonstrate shared ownership.
		owners.set(hash, null)
		return
	}
	const movie = owner ?? { key, covered: new Map<number, string | null>() }
	owners.set(hash, movie)
	const tracker = complete && wantedAndComplete(link) ? normalizedTracker(link.tracker) : undefined
	if (tracker) {
		const previous = movie.covered.get(link.index)
		movie.covered.set(link.index, previous === undefined || previous === tracker ? tracker : null)
	}
}

function indexOwners(groups: Iterable<MediaGroup>) {
	const owners = new Map<string, MovieOwner | null>()
	for (const { key, kind, files } of groups) {
		for (const file of files) {
			if (!isMediaVideo(file.path)) {
				continue
			}
			const complete = currentLinkedVideo(file)
			const movieKey = kind === 'movie' && file.root === 'movies' ? key : null
			for (const link of file.torrents) {
				recordOwner(owners, movieKey, link, complete)
			}
		}
	}
	return owners
}

function coveredSource({ root, torrent }: MediaTorrentFile, owner: MovieOwner, hash: string): MovieTrackerSource | undefined {
	const tracker = normalizedTracker(torrent.tracker)
	if (root !== 'tvshows' && wantedAndComplete(torrent) && tracker && torrent.name && owner.covered.get(torrent.index) === tracker) {
		return { hash, name: torrent.name, tracker }
	}
}

function recordSize(sizes: Map<number, number | null>, { size, torrent: { index } }: MediaTorrentFile) {
	const previous = sizes.get(index)
	const consistent = previous === undefined || previous === size
	sizes.set(index, consistent && size !== undefined && Number.isSafeInteger(size) && size >= 0 ? size : null)
}

function torrentSize(sizes: Map<number, number | null>) {
	let total = 0
	for (const size of sizes.values()) {
		if (size === null) {
			return
		}
		total += size
	}
	return Number.isSafeInteger(total) && total > 0 ? total : undefined
}

function verifiedSource(member: MediaTorrentFile, owner: MovieOwner, hash: string, previous: MovieTrackerSource | undefined) {
	const source = coveredSource(member, owner, hash)
	// Each non-extra video member needs complete evidence in this movie, including members outside the roots.
	if (!source || (previous && (previous.tracker !== source.tracker || previous.name !== source.name))) {
		return null
	}
	return source
}

function verifySources(owners: Map<string, MovieOwner | null>, members: readonly MediaTorrentFile[]) {
	const manifests = new Map<string, MovieManifest>()
	for (const member of members) {
		const { path, torrent } = member
		const hash = torrent.hash.toLowerCase()
		const owner = owners.get(hash)
		if (!owner) {
			continue
		}
		const manifest: MovieManifest = manifests.get(hash) ?? { sizes: new Map() }
		if (manifest.source === null) {
			continue
		}
		recordSize(manifest.sizes, member)
		if (isMediaVideo(path)) {
			manifest.source = verifiedSource(member, owner, hash, manifest.source)
		}
		manifests.set(hash, manifest)
	}
	return manifests
}

export function indexMovieTrackerSources(
	groups: Iterable<MediaGroup>,
	members: readonly MediaTorrentFile[]
): Map<string, MovieTrackerSource[]> {
	const owners = indexOwners(groups)
	const sources = new Map<string, MovieTrackerSource[]>()
	for (const [hash, { source, sizes }] of verifySources(owners, members)) {
		const owner = owners.get(hash)
		if (owner && source) {
			const size = torrentSize(sizes)
			const result = { ...source, fileCount: sizes.size, ...(size === undefined ? {} : { size }) }
			const movie = sources.get(owner.key)
			if (movie) {
				movie.push(result)
			} else {
				sources.set(owner.key, [result])
			}
		}
	}
	return sources
}
