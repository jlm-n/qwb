import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { describe, expect, it } from 'vitest'
import { groupCrossSeeds } from './groupCrossSeeds.ts'
import { sortAndFilterTorrents } from './sortAndFilterTorrents.ts'

function torrent(hash: string, name: string, added: number, size: number, progress = 1): QBittorrentTorrent {
	return { hash, name, normalized_name: name.toLowerCase(), added_on: added, total_size: size, progress } as QBittorrentTorrent
}

describe('cross-seed groups in the torrent table', () => {
	it('keeps individual hashes and separates incomplete torrents, different sizes, and different names', () => {
		const first = torrent('first', 'Same.Release', 4, 100)
		const copy = torrent('copy', 'Same.Release', 3, 100)
		const differentSize = torrent('size', 'Same.Release', 2, 200)
		const incomplete = torrent('incomplete', 'Same.Release', 1, 100, 0.75)
		const differentCase = torrent('case', 'same.release', 0, 100)
		const groups = groupCrossSeeds([first, differentSize, copy, incomplete, differentCase])

		expect(groups.map(({ torrents }) => torrents.map(({ hash }) => hash))).toEqual([
			['first', 'copy'],
			['size'],
			['incomplete'],
			['case'],
		])
	})

	it('paginates complete groups after filtering and retains the current sort order', () => {
		const first = torrent('first', 'Selected.Release', 4, 100)
		const secondGroup = torrent('other', 'Selected.Other', 3, 50)
		const excluded = torrent('excluded', 'Ignore.Release', 2, 100)
		const copy = torrent('copy', 'Selected.Release', 1, 100)
		const filter = (page: number, groupCopies: boolean) =>
			sortAndFilterTorrents(
				[first, secondGroup, excluded, copy],
				'Selected',
				'all',
				'all',
				'all',
				'all',
				{ column: 'added_on', direction: 'descending' },
				1,
				page,
				'all',
				groupCopies
			)

		expect(filter(1, true)).toMatchObject({ pagedTorrents: [first, copy], pagesCount: 2, totalTorrentsCount: 3 })
		expect(filter(2, true)).toMatchObject({ pagedTorrents: [secondGroup], pagesCount: 2 })
		expect(filter(1, false)).toMatchObject({ pagedTorrents: [first], pagesCount: 3 })
	})
})
