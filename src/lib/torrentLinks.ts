export function torrentDetailsPath(hash: string, search?: string) {
	const params = new URLSearchParams(search)
	params.set('torrent', hash)
	return `/?${params}`
}
