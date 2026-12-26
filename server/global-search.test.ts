// @vitest-environment node

import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { QBittorrentMaindata } from '../src/types/QBittorrentMaindata.ts'
import type { LibraryFile } from '../src/types/library-inventory.ts'
import type { MediaCandidate, ProviderEpisode } from '../src/types/library-media.ts'
import { createGlobalSearch, searchEntry } from './global-search.ts'
import { createMediaCatalog } from './media-catalog.ts'
import { createMovieWatchlist } from './movie-watchlist.ts'

const show: MediaCandidate = { id: 67, title: 'Harbor Lights', year: 2025, slug: null, aliases: ['Feux du port'] }
const episode: ProviderEpisode = { id: 102, season: 2, number: 3, title: 'The Crossing', airDate: '2026-12-05' }
const special: ProviderEpisode = { id: 99, season: 0, number: 1, title: 'Behind the Scenes', airDate: null }
const hash = 'a'.repeat(40)

function file(root: LibraryFile['root'], path: string): LibraryFile {
	return { root, path, size: 77, modifiedAt: '2026-12-03', stale: false, association: 'unassociated', torrents: [] }
}

it('searches stored catalog titles, wishlist shows and episodes with their exact route identifiers', async () => {
	const tvdb = {
		search: vi.fn().mockResolvedValue([show]),
		title: vi.fn().mockResolvedValue(show),
		episodes: vi.fn().mockResolvedValue([episode, special]),
	}
	const database = new DatabaseSync(':memory:')
	const catalog = createMediaCatalog(database, { tmdb: undefined, tvdb })
	try {
		catalog.update({
			files: [file('movies', 'Café Lights (2024)/Release.mkv'), file('tvshows', 'City Gardens (2024)/City.Gardens.S01E01.mkv')],
			torrentFiles: [],
			readyRoots: new Set(['movies', 'tvshows']),
			torrentHealthy: true,
			refreshMetadata: false,
		})
		await catalog.addShow(show.id)
		vi.clearAllMocks()
		const search = createGlobalSearch({
			library: catalog.searchEntries,
			torrents: async () => ({ rid: 1, torrents: { [hash]: { name: 'Harbor_Lights_S02E03_1080p', state: 'uploading', size: 100 } } }),
		})
		const signal = new AbortController().signal
		const { groups, unavailable } = await search('lights', signal)
		expect(unavailable).toEqual([])
		expect(groups.map(({ kind }) => kind)).toEqual(['movie', 'show', 'episode', 'torrent'])
		expect(groups[0].results).toEqual([expect.objectContaining({ title: 'Café Lights', year: 2024 })])
		expect(groups[1].results).toEqual([expect.objectContaining({ key: 'tvdb_67', title: 'Harbor Lights' })])
		expect(groups[3].results).toEqual([expect.objectContaining({ hash, state: 'uploading' })])
		expect((await search('Feux du port 2x03', signal)).groups).toEqual([
			{ kind: 'episode', total: 1, results: [expect.objectContaining({ showKey: 'tvdb_67', episodeId: 102 })] },
		])
		expect((await search('S02E03', signal)).groups.map(({ kind }) => kind)).toEqual(['episode', 'torrent'])
		expect((await search('cafe 2024', signal)).groups.map(({ kind }) => kind)).toEqual(['movie'])
		expect((await search('behind the scenes', signal)).groups[0].results[0]).toMatchObject({ episodeId: 99, season: 0 })
		const unmatched = catalog.titles('show').titles.find(({ title }) => title === 'City Gardens')
		expect((await search('city gardens', signal)).groups[0].results[0]).toMatchObject({ key: unmatched?.key })
		catalog.removeTitle('tvdb_67')
		expect((await search('S02E03', signal)).groups.map(({ kind }) => kind)).toEqual(['torrent'])
		expect(tvdb.search).not.toHaveBeenCalled()
		expect(tvdb.title).not.toHaveBeenCalled()
		expect(tvdb.episodes).not.toHaveBeenCalled()
	} finally {
		await catalog.close()
		database.close()
	}
})

it('caps suggestions, ranks a matching name first and returns results with the library disabled', async () => {
	const matching = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`hash-${index}`, { name: `Nightfall Release ${index}` }]))
	const torrents: QBittorrentMaindata['torrents'] = { ...matching, [hash]: { name: 'Nightfall' } }
	const search = createGlobalSearch({ torrents: async () => ({ rid: 1, torrents }) })
	const result = await search('nightfall', new AbortController().signal)
	const [group] = result.groups
	expect(result.unavailable).toEqual(['library'])
	expect(group).toMatchObject({ kind: 'torrent', total: 11 })
	expect(group.results).toHaveLength(5)
	expect(group.results[0]).toMatchObject({ hash, title: 'Nightfall' })
})

it('requires repeated words to occur in an individual title or alias', async () => {
	const movies = [
		searchEntry({ kind: 'movie', key: 'sing-sing', title: 'Sing Sing', year: 2023, posterUrl: null }, ['2023']),
		searchEntry({ kind: 'movie', key: 'missing', title: 'Missing', year: 2023, posterUrl: null }, ['Missing', '2023']),
		searchEntry({ kind: 'movie', key: 'sing', title: 'Sing', year: 2023, posterUrl: null }, ['Sing', '2023']),
	]
	const search = createGlobalSearch({ library: async () => movies, torrents: async () => ({ rid: 1 }) })
	const signal = new AbortController().signal
	const { groups } = await search('Sing Sing 2023', signal)
	expect(groups[0]).toMatchObject({ kind: 'movie', total: 1, results: [{ key: 'sing-sing' }] })
	expect((await search('sing 2023', signal)).groups[0].total).toBe(3)
})

it('indexes saved watchlist movies and prefers the title details route for linked movies', async () => {
	const local = { id: 21, title: 'Nightfall', year: 2024, slug: null, aliases: [] }
	const upcoming = { id: 99, title: 'Nightfall Returns', year: 2027, slug: null, aliases: ['Nightfall II'] }
	const tmdb = { search: vi.fn(), title: vi.fn().mockImplementation((id) => Promise.resolve(id === local.id ? local : upcoming)) }
	const database = new DatabaseSync(':memory:')
	const catalog = createMediaCatalog(database, { tmdb, tvdb: undefined })
	try {
		catalog.update({
			files: [file('movies', 'Nightfall (2024)/Nightfall.2024.1080p.mkv')],
			torrentFiles: [],
			readyRoots: new Set(['movies']),
			torrentHealthy: true,
			refreshMetadata: false,
		})
		await catalog.match(catalog.titles('movie').titles[0].key, local.id)
		const writeWatchlist = createMovieWatchlist(database, tmdb, catalog)
		await writeWatchlist.add(local.id)
		await writeWatchlist.add(upcoming.id)
		await writeWatchlist.close()
		const readWatchlist = createMovieWatchlist(database, undefined, catalog)
		const search = createGlobalSearch({
			library: catalog.searchEntries,
			torrents: async () => Promise.reject(new Error('qBittorrent unavailable')),
		})
		const signal = new AbortController().signal
		vi.clearAllMocks()
		const { groups, unavailable } = await search('nightfall', signal)
		expect(unavailable).toEqual(['torrents'])
		expect(groups[0]).toMatchObject({ kind: 'movie', total: 2 })
		expect(groups[0].results).toEqual([
			expect.objectContaining({ key: 'tmdb_21', title: 'Nightfall' }),
			expect.objectContaining({ watchlistId: 99, title: 'Nightfall Returns' }),
		])
		expect((await search('nightfall ii', signal)).groups[0].results[0]).toMatchObject({ watchlistId: 99 })
		readWatchlist.remove(upcoming.id)
		expect((await search('nightfall ii', signal)).groups).toEqual([])
		expect(tmdb.title).not.toHaveBeenCalled()
		expect(tmdb.search).not.toHaveBeenCalled()
		await readWatchlist.close()
	} finally {
		await catalog.close()
		database.close()
	}
})

it('searches renamed torrents from the next live snapshot', async () => {
	let torrents: QBittorrentMaindata['torrents'] = { [hash]: { name: 'Evening', state: 'downloading' } }
	const search = createGlobalSearch({ torrents: async () => ({ rid: 1, torrents }) })
	const signal = new AbortController().signal
	expect((await search('Evening', signal)).groups[0].results[0]).toMatchObject({ hash, state: 'downloading' })
	torrents = { [hash]: { name: 'Morning', state: 'uploading' } }
	expect((await search('Evening', signal)).groups).toEqual([])
	expect((await search('Morning', signal)).groups[0].results[0]).toMatchObject({ hash, state: 'uploading' })
	torrents = {}
	expect((await search('Morning', signal)).groups).toEqual([])
})

it('matches episode terms exactly, including individual episodes in a compound release', async () => {
	const library = [10, 11, 12, 13, 14, 15, 1].map((number) =>
		searchEntry(
			{
				kind: 'episode',
				showKey: 'tvdb_67',
				showTitle: 'Harbor Lights',
				episodeId: number,
				title: number === 1 ? 'The Beginning' : `Other Episode ${number}`,
				season: 1,
				number,
				airDate: null,
				posterUrl: null,
			},
			[`Harbor Lights S01E${String(number).padStart(2, '0')}`]
		)
	)
	const torrents = { compound: { name: 'Harbor.Lights.S01E01E02.1080p' }, other: { name: 'Harbor.Lights.S01E10.1080p' } }
	const search = createGlobalSearch({ library: async () => library, torrents: async () => ({ rid: 1, torrents }) })
	const signal = new AbortController().signal
	const { groups } = await search('bor S01E01', signal)
	expect(groups).toEqual([
		{ kind: 'episode', total: 1, results: [expect.objectContaining({ episodeId: 1 })] },
		{ kind: 'torrent', total: 1, results: [expect.objectContaining({ hash: 'compound' })] },
	])
	expect((await search('Harbor 1x02', signal)).groups).toEqual([
		{ kind: 'torrent', total: 1, results: [expect.objectContaining({ hash: 'compound' })] },
	])
})

it('supports explicit regular expressions in a worker and rejects invalid syntax', async () => {
	const search = createGlobalSearch({ torrents: async () => ({ rid: 1, torrents: { [hash]: { name: 'Harbor.Lights.S02E03' } } }) })
	const signal = new AbortController().signal
	expect((await search('/^Harbor\\.Lights\\.S02E0[23]$/i', signal)).groups[0].results[0]).toMatchObject({ hash })
	await expect(search('/[', signal)).rejects.toMatchObject({ status: 400 })
})

it('keeps literal search responsive while an expensive pattern runs', async () => {
	const torrents = async () => ({ rid: 1, torrents: { [hash]: { name: `${'a'.repeat(100)}!` } } })
	const search = createGlobalSearch({ torrents })
	const signal = new AbortController().signal
	const pattern = expect(search('/^(a+)+$/', signal)).rejects.toMatchObject({ status: 422 })
	await expect(search('aaa', signal)).resolves.toMatchObject({ groups: [{ kind: 'torrent', total: 1 }] })
	await pattern
})
