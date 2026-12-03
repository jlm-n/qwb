import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'
import { QBITTORRENT_STATE_TO_ICON } from './torrentStateIcons.tsx'

export function QBittorrentStateIcon({
	state,
}: {
	state: QBittorrentTorrentState
}) {
	return QBITTORRENT_STATE_TO_ICON[state]
}
