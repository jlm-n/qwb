export type MonitoringPeriod = 'minute' | 'hour' | 'day'

export interface MonitoringConnection {
	connected: boolean
	lastSampleAt: number | null
	error: string | null
}

export interface MonitoringTorrentCounts {
	totalTorrents: number
	errorTorrents: number
	states: Record<string, number>
}

export interface MonitoringCurrent extends MonitoringTorrentCounts {
	downloadSpeed: number | null
	uploadSpeed: number | null
}

export interface MonitoringSpeedStats {
	minimum: number
	average: number
	maximum: number
}

export interface MonitoringBucket extends MonitoringTorrentCounts {
	start: number
	samples: number
	downloadBytes: number | null
	uploadBytes: number | null
	downloadSpeed: MonitoringSpeedStats | null
	uploadSpeed: MonitoringSpeedStats | null
	mounts?: MonitoringMount[]
}

export interface MonitoringMount {
	label: string
	path: string
	sampledAt: number | null
	totalBytes: number | null
	usedBytes: number | null
	availableBytes: number | null
}

export interface MonitoringUnassociated {
	bytes: number
	fileCount: number
	asOf: number | null
	stale: boolean
}

export interface MonitoringReport {
	period: MonitoringPeriod
	connection: MonitoringConnection
	current: MonitoringCurrent | null
	buckets: MonitoringBucket[]
	mounts: MonitoringMount[]
	unassociated: MonitoringUnassociated | null
}
