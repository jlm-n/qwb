import type { LibraryRootId } from './library-inventory.ts'

export type MediaInfoTarget = { kind: 'file'; root: LibraryRootId; path: string } | { kind: 'torrent'; hash: string; index: number }

export interface MediaInfoResult {
	name: string
	text: string
}

export type MediaHdrPlotFormat = 'dv' | 'hdr10plus'

export interface MediaHdrPlotResult {
	name: string
	format: MediaHdrPlotFormat
	png: string
}

export interface MediaInfoTags {
	videoCodecs: string[]
	hdr: string[]
	audio: string[]
	subtitles: string[]
}

export interface MediaInfoRefreshStatus {
	running: boolean
	root: LibraryRootId | null
	processed: number
	total: number
	failed: number
	skipped: number
	startedAt: string | null
	lastRefreshedAt: string | null
	error: string | null
}
