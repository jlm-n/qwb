import type { QBittorrentTorrentState } from './QBittorrentTorrentState.ts'
import type { QBittorrentShareLimitAction, QBittorrentShareLimitsMode } from './qBittorrentShareLimits.ts'

export interface QBittorrentTorrentData {
	added_on: number
	amount_left: number
	auto_tmm: boolean
	availability: number
	category: string
	comment: string
	completed: number
	completion_on: number
	connections_count?: number
	connections_limit?: number
	content_path: string
	created_by?: string
	creation_date?: number
	dl_limit: number
	dlspeed: number
	download_path: string
	downloaded: number
	downloaded_session: number
	eta: number
	f_l_piece_prio: boolean
	force_start: boolean
	has_metadata: boolean
	has_other_announce_error?: boolean
	has_tracker_error?: boolean
	has_tracker_warning?: boolean
	inactive_seeding_time_limit: number
	infohash_v1: string
	infohash_v2: string
	last_activity: number
	magnet_uri: string
	max_inactive_seeding_time: number
	max_ratio: number
	max_seeding_time: number
	name: string
	num_complete: number
	num_incomplete: number
	num_leechs: number
	num_seeds: number
	piece_size?: number
	pieces_have?: number
	pieces_num?: number
	popularity: number
	priority: number
	private: boolean | null
	progress: number
	ratio: number
	ratio_limit: number
	reannounce: number
	root_path: string
	save_path: string
	seeding_time: number
	seeding_time_limit: number
	seen_complete: number
	seq_dl: boolean
	share_limit_action?: QBittorrentShareLimitAction
	share_limits_mode?: QBittorrentShareLimitsMode
	size: number
	state: QBittorrentTorrentState
	super_seeding: boolean
	tags: string
	time_active: number
	total_size: number
	total_wasted?: number
	tracker: string
	trackers_count: number
	up_limit: number
	uploaded: number
	uploaded_session: number
	upspeed: number
}

export interface QBittorrentTorrent extends QBittorrentTorrentData {
	hash: string
	normalized_name: string
	normalized_priority: number
	normalized_tags: string[]
}
