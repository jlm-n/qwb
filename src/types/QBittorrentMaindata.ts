import type { QBittorrentCategory } from './QBittorrentCategory.ts'
import type { QBittorrentServerState } from './QBittorrentServerState.ts'
import type { QBittorrentTorrentData } from './QBittorrentTorrent.ts'

export interface QBittorrentMaindata {
	categories?: Record<string, Partial<QBittorrentCategory>> // Full entries or changed fields, keyed by category name
	categories_removed?: string[] // List of categories removed since last request
	full_update?: boolean // Whether the response contains all the data or partial data
	rid: number // Response ID
	server_state?: QBittorrentServerState // Global transfer info
	tags?: string[] // List of tags added since last request
	tags_removed?: string[] // List of tags removed since last request
	torrents?: Record<string, Partial<QBittorrentTorrentData>> // Full entries or changed fields, keyed by torrent hash
	torrents_removed?: string[] // List of hashes of torrents removed since last request
	trackers?: Record<string, string[]>
	trackers_removed?: string[]
}
