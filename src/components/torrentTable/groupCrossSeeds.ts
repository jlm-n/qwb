import { groupCrossSeedReleases } from '@/lib/crossSeedGroups'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'

export interface TorrentTableGroup {
	key: string
	torrents: QBittorrentTorrent[]
}

function releaseIdentity(torrent: QBittorrentTorrent) {
	if (torrent.progress === 1 && torrent.name.trim()) {
		const size = torrent.total_size ?? torrent.size
		return { name: torrent.name, size: Number.isSafeInteger(size) && size >= 0 ? size : null }
	}
}

export function groupCrossSeeds(sortedTorrents: QBittorrentTorrent[]): TorrentTableGroup[] {
	return groupCrossSeedReleases(sortedTorrents, releaseIdentity).map(({ key, items }) => ({ key: key ?? items[0].hash, torrents: items }))
}
