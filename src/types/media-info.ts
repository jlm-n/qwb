import type { LibraryFolderRef } from './library-folder-actions.ts'
import type { LibraryRootId } from './library-inventory.ts'

export type MediaHdrPlotTarget = { kind: 'file'; root: LibraryRootId; path: string } | { kind: 'torrent'; hash: string; index: number }
export type MediaInfoTarget = MediaHdrPlotTarget | { kind: 'youtube'; sourceId: number; path: string }

export interface MediaInfoResult {
	name: string
	text: string
	saved?: true
}

export type MediaInfoShowScope = { showKey: string; season?: number; episodeId?: number }
export type MediaInfoFilesScope = { targets: LibraryFolderRef[] }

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
	scope?: MediaInfoShowScope
	processed: number
	total: number
	failed: number
	skipped: number
	startedAt: string | null
	lastRefreshedAt: string | null
	error: string | null
}
