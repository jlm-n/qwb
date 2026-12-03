import type { QBittorrentTorrentData } from '@/types/QBittorrentTorrent'

export type TrackerAlertFilter = 'all' | 'any' | 'error' | 'warning'

export type TrackerAlertCounts = Record<Exclude<TrackerAlertFilter, 'all'>, number>

export function hasTrackerError(torrent: Pick<QBittorrentTorrentData, 'has_tracker_error' | 'has_other_announce_error'>): boolean {
	return Boolean(torrent.has_tracker_error || torrent.has_other_announce_error)
}
