import type { LibraryFile, LibraryTorrentLink } from './library-inventory.ts'

export type MediaKind = 'movie' | 'show'
export type MediaLocalStatus = 'present' | 'partial' | 'absent' | 'unknown'
export type MediaTorrentStatus = 'complete' | 'downloading' | 'queued' | 'skipped' | 'none' | 'unknown'

export interface MediaCandidate {
	id: number
	title: string
	year: number | null
	slug: string | null
	aliases: string[]
	posterUrl?: string | null
	showStatus?: TvShowHeader['status']
	tmdbId?: number
	imdbId?: string
}

export interface MediaTrackerLink {
	tracker: string
	url: string
	tmdbId: number
	categoryId?: number
}

export interface MediaMatchReview {
	reason:
		| 'missing-year'
		| 'multiple-same-year'
		| 'no-same-year'
		| 'no-candidates'
		| 'title-conflict'
		| 'language-conflict'
		| 'tracker-id-conflict'
	sameYearCount?: number
}

export interface MediaTitle {
	key: string
	kind: MediaKind
	title: string
	year: number | null
	folder: string
	observedFolders?: string[]
	preferredFolder?: string | null
	matchStatus: 'matched' | 'unmatched' | 'needs-review'
	matchReview?: MediaMatchReview
	metadata: MediaCandidate | null
	trackerLinks?: MediaTrackerLink[]
	localStatus: MediaLocalStatus
	localEvidenceStale?: boolean
	torrentStatus: MediaTorrentStatus
	torrentEvidenceStale?: boolean
	fileCount: number
	totalFileSize?: number
	episodeCount?: number
	missingEpisodeCount?: number
	showStatus?: TvShowHeader['status']
	showStatusStale?: boolean
	nextAirDate?: string | null
}

export interface ProviderEpisode {
	id: number
	season: number
	number: number
	absoluteNumber?: number
	title: string
	aliases?: string[]
	airDate: string | null
}

export interface MediaEpisode extends ProviderEpisode {
	localStatus: MediaLocalStatus
	localEvidenceStale?: boolean
	torrentStatus: MediaTorrentStatus
	torrentEvidenceStale?: boolean
	files: LibraryFile[]
	torrents: LibraryTorrentLink[]
}

export interface MediaTitleDetail {
	title: MediaTitle
	files: LibraryFile[]
	episodes: MediaEpisode[]
	providers?: MediaCatalogState['providers']
}

export interface TvdbLanguageSettings {
	language: string | null
	languages: { id: string; name: string }[]
}

export interface TvdbLanguageChangeResult {
	language: string | null
	refreshed?: boolean
	refreshError?: string
}

export interface TvShowHeader {
	posterUrl: string | null
	startYear: number | null
	endYear: number | null
	status: 'continuing' | 'ended' | 'upcoming' | 'unknown'
}

export interface ShowFilesystemRefreshResult {
	folders: string[]
	lastRefreshedAt: string
}

export interface ShowRelocationPreviewItem {
	hash: string
	name: string
	currentPath: string | null
	newPath: string | null
	state: 'move' | 'skip' | 'blocked'
	reason?: string
}

export interface ShowRelocationPreview {
	token: string
	torrents: ShowRelocationPreviewItem[]
}

export interface ShowRelocationProgress {
	id: string
	state: 'running' | 'complete'
	total: number
	completed: number
	moved: number
	skipped: number
	failed: { name: string; message: string }[]
	current?: string
}

export interface MediaCalendarEpisode extends MediaEpisode {
	showKey: string
	showTitle: string
	showPosterUrl?: string | null
}

export interface MediaCatalogState {
	refreshing: boolean
	providers: { tmdb: boolean; tvdb: boolean }
	errors?: { tmdb?: string; tvdb?: string }
}

export interface MediaTitlesResponse extends MediaCatalogState {
	titles: MediaTitle[]
}

export interface MediaCalendarResponse extends MediaCatalogState {
	episodes: MediaCalendarEpisode[]
}
