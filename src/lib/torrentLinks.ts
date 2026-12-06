export function torrentDetailsPath(hash: string) {
	return `/?${new URLSearchParams({ torrent: hash })}`
}
