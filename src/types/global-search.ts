import type { QBittorrentTorrentState } from './QBittorrentTorrentState.ts'

export interface GlobalSearchTitle {
	kind: 'movie' | 'show'
	key: string
	title: string
	year: number | null
	posterUrl: string | null
}

export interface GlobalSearchWatchlistMovie {
	kind: 'movie'
	watchlistId: number
	title: string
	year: number | null
	posterUrl: string | null
}

export interface GlobalSearchEpisode {
	kind: 'episode'
	showKey: string
	showTitle: string
	episodeId: number
	title: string
	season: number
	number: number
	airDate: string | null
	posterUrl: string | null
}

export interface GlobalSearchTorrent {
	kind: 'torrent'
	hash: string
	title: string
	state: QBittorrentTorrentState | null
	size: number | null
}

export type GlobalSearchResult = GlobalSearchTitle | GlobalSearchWatchlistMovie | GlobalSearchEpisode | GlobalSearchTorrent
export type GlobalSearchKind = GlobalSearchResult['kind']

export interface GlobalSearchGroup {
	kind: GlobalSearchKind
	total: number
	results: GlobalSearchResult[]
}

export interface GlobalSearchResponse {
	groups: GlobalSearchGroup[]
	unavailable: ('library' | 'torrents')[]
}
