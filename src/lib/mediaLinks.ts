export function episodeDetailsPath(showKey: string, episodeId: number) {
	const search = new URLSearchParams({ episode: String(episodeId) })
	return `/library/tv/${encodeURIComponent(showKey)}?${search}`
}

export function episodeOverviewPath(showKey: string, episodeId: number) {
	return `/library/tv/${encodeURIComponent(showKey)}/episodes/${episodeId}`
}
