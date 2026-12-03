import type { QBittorrentShareLimitAction, QBittorrentShareLimitsMode } from './qBittorrentShareLimits.ts'

export interface QBittorrentCategory {
	download_path?: string | false | null
	inactive_seeding_time_limit?: number
	name: string
	ratio_limit?: number
	savePath: string
	seeding_time_limit?: number
	share_limit_action?: QBittorrentShareLimitAction
	share_limits_mode?: QBittorrentShareLimitsMode
}
