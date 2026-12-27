export function torrentDetailsPath(hash: string, search?: string) {
	const params = new URLSearchParams(search)
	params.set('torrent', hash)
	if (search !== undefined) {
		params.set('torrentView', 'details')
	}
	return `/?${params}`
}

export function clearTorrentDetailsParams(params: URLSearchParams) {
	params.delete('torrent')
	params.delete('torrentView')
}
