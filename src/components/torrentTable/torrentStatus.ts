import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'

export type TorrentStatusCounts = { all: number; active: number } & Partial<Record<QBittorrentTorrentState, number>>

const torrentStatusLabels: Record<QBittorrentTorrentState, string> = {
	allocating: 'Allocating',
	checkingDL: 'Checking',
	checkingResumeData: 'Checking resume data',
	checkingUP: 'Checking',
	downloading: 'Downloading',
	error: 'Error',
	forcedDL: 'Forced download',
	forcedUP: 'Forced seeding',
	metaDL: 'Downloading metadata',
	missingFiles: 'Missing files',
	moving: 'Moving',
	pausedDL: 'Paused',
	pausedUP: 'Paused',
	queuedDL: 'Queued',
	queuedUP: 'Queued',
	stalledDL: 'Stalled download',
	stalledUP: 'Stalled seeding',
	stoppedDL: 'Stopped',
	stoppedUP: 'Stopped',
	unknown: 'Unknown',
	uploading: 'Seeding',
}

export function torrentStatusLabel(state: QBittorrentTorrentState) {
	return torrentStatusLabels[state] ?? torrentStatusLabels.unknown
}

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
