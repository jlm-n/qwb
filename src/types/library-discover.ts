export type DiscoverFeed = 'trending' | 'streaming' | 'on-tv' | 'rent'
export type DiscoverKind = 'movie' | 'show'
export type DiscoverPeriod = 'day' | 'week'

export interface DiscoverQuery {
	feed: DiscoverFeed
	kind: DiscoverKind
	period: DiscoverPeriod
	page: number
	region?: string | null
}

export interface DiscoverRegion {
	code: string
	name: string
}

export interface DiscoverRegionsResponse {
	defaultRegion: string
	regions: DiscoverRegion[]
}

export interface DiscoverItem {
	id: number
	kind: DiscoverKind
	title: string
	year: number | null
	posterUrl: string | null
	tmdbUrl: string
}

export interface DiscoverMembership {
	libraryKey: string | null
	watchlisted: boolean
}

export interface DiscoverCatalogItem extends DiscoverItem {
	membership: DiscoverMembership | null
}

export interface DiscoverResponse extends DiscoverQuery {
	status: 'ready' | 'unconfigured'
	region: string | null
	totalPages: number
	watchlistAvailable: boolean
	items: DiscoverCatalogItem[]
}
