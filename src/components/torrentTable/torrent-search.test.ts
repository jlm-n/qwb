import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { describe, expect, it } from 'vitest'
import { normalizeForSearch } from './normalizeTorrentName.ts'
import { sortAndFilterTorrents } from './sortAndFilterTorrents.ts'

function torrent(name: string, hash: string): QBittorrentTorrent {
	return { hash, name, normalized_name: normalizeForSearch(name) } as QBittorrentTorrent
}

describe('torrent search', () => {
	const pilot = torrent('Harbor.Lights.S01E01', '101fd17')
	const finale = torrent('Harbor.Lights.S01E09', '202ab19')
	const other = torrent('Other.Release.S01E02', '303af11')

	function search(query: string) {
		return sortAndFilterTorrents(
			[pilot, finale, other],
			query,
			'all',
			'all',
			'all',
			'all',
			{ column: 'name', direction: 'ascending' },
			10,
			1
		).pagedTorrents
	}

	it('matches regex against the original torrent name or hash', () => {
		expect(search('/^harbor[.]lights[.]S01E0[1-2]$')).toEqual([pilot])
		expect(search('/^202[A-F]+[0-9]+$/i')).toEqual([finale])
	})

	it('keeps normalized multi-term search and exact hash matching for plain text', () => {
		expect(search('harbor lights')).toEqual([pilot, finale])
		expect(search('101FD17')).toEqual([pilot])
		expect(search('101FD')).toEqual([])
	})
})
