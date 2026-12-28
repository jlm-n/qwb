import type { LibraryRootId } from './library-inventory.ts'
import type { MediaCandidate, MediaLocalStatus, MediaTitle, MediaTorrentStatus, ProviderEpisode } from './library-media.ts'

export const TRACKER_QUERY_MAX_LENGTH = 200

export type TrackerTargetRef =
	| { kind: 'movie'; tmdbId: number; movieKey?: string }
	| { kind: 'show'; showKey: string }
	| { kind: 'episode'; showKey: string; episodeId: number }
	| { kind: 'season'; showKey: string; season: number }
	| { kind: 'torrent'; hash: string }
	| { kind: 'cross-seed'; hash: string }
	| { kind: 'folder'; root: LibraryRootId; path: string; normalizeLocation?: boolean }
	| { kind: 'file'; root: LibraryRootId; path: string; normalizeLocation?: boolean }

export type TrackerMetadataMatch =
	| { kind: 'movie'; tmdbId: number }
	| { kind: 'episode'; tvdbId: number; season?: number; episode?: number }

export type TrackerMediaTarget = (
	| { kind: 'movie'; title: string; year: number | null; tmdbId?: number; folder: string }
	| {
			kind: 'episode'
			title: string
			year: number | null
			tvdbId?: number
			season: number
			episode: number
			absoluteEpisodes?: number[]
			folder: string
			seasonFolder?: string
	  }
) & { aliases?: string[]; imdbId?: string; metadata?: TrackerMetadataMatch }

export type TrackerSearchTarget =
	| TrackerMediaTarget
	| {
			kind: 'show'
			title: string
			year: number | null
			aliases?: string[]
			imdbId?: string
			tvdbId: number
			seasons: number[]
			season?: never
			episode?: never
			absoluteEpisodes?: number[]
	  }
	| {
			kind: 'season'
			title: string
			year: number | null
			aliases?: string[]
			imdbId?: string
			tvdbId: number
			season: number
			episode?: never
			absoluteEpisodes?: number[]
	  }

export interface TrackerReleaseTracks {
	audioTrackCount?: number
	subtitleLanguages?: string[]
}

export interface TrackerReleaseMediaInfo extends TrackerReleaseTracks {
	available: boolean
}

export interface TrackerRelease extends TrackerReleaseTracks {
	id: string
	tracker: string
	name: string
	tmdbId?: number
	releaseType?: string
	resolution?: string
	mediaInfoAvailable?: boolean
	alreadyInQbittorrent?: boolean
	size: number | null
	sizeDifference?: number
	seeders: number | null
	completed: number | null
	detailsUrl: string | null
}

export interface TrackerSearchCriteria {
	mediaType?: 'movie' | 'tv'
	tmdbId?: number
	tvdbId?: number
	imdbId?: string
	season?: number
	episode?: number
}

export interface TrackerSearchCriteriaByTracker {
	tracker: string
	criteria: TrackerSearchCriteria
	unsupported?: (keyof TrackerSearchCriteria)[]
}

export interface TrackerSearchOptions {
	query: string
	trackers: string[]
	criteria: TrackerSearchCriteria
	trackerCriteria: TrackerSearchCriteriaByTracker[]
	sourceTorrent?: TrackerSearchSourceTorrent
}

export interface TrackerSearchSourceTorrent {
	name: string
	size: number | null
}

export interface TrackerSearchResponse {
	traceId?: string
	more?: { tracker: string; id: string }[]
	trackers?: string[]
	criteria?: TrackerSearchCriteria
	trackerCriteria?: TrackerSearchCriteriaByTracker[]
	sourceTorrent?: TrackerSearchSourceTorrent
	targetLabel: string
	releases: TrackerRelease[]
	errors: { tracker: string; message: string }[]
}

export interface TorrentAddPreview {
	id: string
	release: TrackerRelease
	savePath: string
	paths: string[]
	warnings: string[]
	existing: boolean
	confirmed?: boolean
}

export interface TorrentAddOutcome {
	id?: string
	status: TorrentAddJobState
	hash: string
	savePath: string
	message: string
}

export type TorrentAddJobState = 'added' | 'existing' | 'pending' | 'stopped' | 'needs-review' | 'failed' | 'cancelled'
export type TorrentAddJobAction = 'check' | 'retry' | 'cancel'

export interface TorrentAddJob {
	id: string
	name: string
	hash: string
	kind: 'media' | 'cross-seed' | 'manual'
	state: TorrentAddJobState
	savePath: string
	message: string
	createdAt: string | null
	updatedAt: string | null
	actions: TorrentAddJobAction[]
}

export interface TorrentAddJobsResponse {
	jobs: TorrentAddJob[]
	refreshing: boolean
}

export interface WatchlistMovie {
	metadata: MediaCandidate
	releaseDate: string | null
	releaseType?: string | null
	releaseRegion?: string | null
	addedAt: string
	localStatus: MediaLocalStatus
	localEvidenceStale?: boolean
	torrentStatus: MediaTorrentStatus
	torrentEvidenceStale?: boolean
	libraryTitleKey?: string
}

export interface MovieWatchlistResponse {
	movies: WatchlistMovie[]
	tmdb: boolean
	trackers: string[]
}

export interface WatchlistShow extends MediaTitle {
	kind: 'show'
	metadata: MediaCandidate
	addedAt: string
	nextEpisode?: Pick<ProviderEpisode, 'id' | 'season' | 'number' | 'title'> & { airDate: string }
}

export interface ShowWatchlistResponse {
	shows: WatchlistShow[]
	tvdb: boolean
	trackers: string[]
}

export interface CrossSeedSource {
	copies?: { hash: string; trackerHosts: string[] }[]
	hash: string
	relatedHashes?: string[]
	name: string
	size: number | null
	trackerHosts: string[]
}

export interface CrossSeedSourcesResponse {
	sources: CrossSeedSource[]
	trackers: string[]
}
