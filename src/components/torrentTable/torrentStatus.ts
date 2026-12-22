import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'

export type TorrentStatusCounts = { all: number; active: number } & Partial<Record<QBittorrentTorrentState, number>>

export const ACTIVE_TORRENT_STATES: ReadonlySet<QBittorrentTorrentState> = new Set([
	'downloading',
	'forcedDL',
	'forcedUP',
	'metaDL',
	'uploading',
	'allocating',
	'checkingDL',
	'checkingUP',
	'checkingResumeData',
	'moving',
])
