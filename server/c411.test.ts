import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CrossSeedSource, TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import { createTrackerSearch } from './tracker-search.ts'

// Route Node's promise timer through the clock controlled by Vitest.
vi.mock('node:timers/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:timers/promises')>()),
	setTimeout: (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
}))

const token = 'c411-api-key-fixture'
const hash = 'a'.repeat(40)
const movie = { kind: 'movie', title: 'The Match', year: 2020, tmdbId: 3, folder: '/movies' } satisfies TrackerSearchTarget
const episode = {
	kind: 'episode',
	title: 'The Show',
	year: null,
	tvdbId: 12,
	season: 0,
	episode: 3,
	folder: '/tvshows/The Show',
} satisfies TrackerSearchTarget
const season = { kind: 'season', title: episode.title, year: null, tvdbId: episode.tvdbId, season: 2 } satisfies TrackerSearchTarget

function adapter(extraEnv: NodeJS.ProcessEnv = {}) {
	return createTrackerSearch({ QWB_C411_TOKEN: token, ...extraEnv })
}

function item({
	id = 42,
	name = 'The.Match.2020.1080p-GROUP',
	details = `https://c411.org/torrents/${id}?apikey=${token}#private`,
	download = `https://c411.org/api?t=get&amp;id=${id}&amp;apikey=fixture-download-key`,
	size = '<size>131072</size>',
	tmdbId = '3',
	imdbId = '',
	category = '2000',
	infoHash = hash,
}: {
	id?: number
	name?: string
	details?: string
	download?: string
	size?: string
	tmdbId?: string
	imdbId?: string
	category?: string
	infoHash?: string
} = {}) {
	return `<item>
		<title>${name}</title>
		<link>${details}</link>
		${size}
		<enclosure url="${download}" length="131076" type="application/x-bittorrent"/>
		<torznab:attr name="category" value="${category}"/>
		<torznab:attr name="tmdbid" value="${tmdbId}"/>
		<torznab:attr name="imdbid" value="${imdbId}"/>
		<torznab:attr name="infohash" value="${infoHash}"/>
		<torznab:attr name="seeders" value="10"/>
		<torznab:attr name="grabs" value="20"/>
	</item>`
}

function feed(items: string[], pagination = '') {
	return new Response(
		`<?xml version="1.0"?>
		<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
			<channel>${pagination}${items.join('')}</channel>
		</rss>`,
		{
			headers: { 'Content-Type': 'application/xml' },
		}
	)
}

function mockFetch() {
	const fetch = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>()
	vi.stubGlobal('fetch', fetch)
	return fetch
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	vi.useRealTimers()
})

describe('C411 indexer', () => {
	it('sends an IMDb filter and TV coordinates only to trackers that support the entire override', async () => {
		const fetch = mockFetch().mockResolvedValueOnce(
			feed([
				item({ name: 'The Show S00E03', category: '5000', imdbId: '0123456' }),
				item({ id: 43, name: 'Another Show S00E03', category: '5000', imdbId: 'tt1234567', infoHash: 'b'.repeat(40) }),
			])
		)
		const service = adapter()
		const criteria = { imdbId: 'tt0123456', season: 0, episode: 3 }
		const found = await service.searchAdvanced('episode', criteria, undefined, 'The Show')
		expect(Object.fromEntries(fetch.mock.calls[0][0].searchParams)).toMatchObject({
			t: 'tvsearch',
			imdbid: 'tt0123456',
			season: '0',
			ep: '3',
		})
		expect(found.releases.map(({ name }) => name)).toEqual(['The Show S00E03'])

		const unsupported = await service.searchAdvanced('episode', { ...criteria, tvdbId: 12 }, 'The Show', 'The Show')
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(unsupported.releases).toEqual([])
		expect(unsupported.trackerCriteria).toEqual([{ tracker: 'C411', criteria: {}, unsupported: ['tvdbId'] }])
		expect(unsupported.errors).toEqual([{ tracker: 'C411', message: expect.stringContaining('TVDB ID') }])
	})

	it('searches by TMDB ID and maps Torznab RSS fields without putting credentials in details or logs', async () => {
		const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
		const fetch = mockFetch().mockResolvedValueOnce(
			feed([
				item({
					name: '<![CDATA[The Match]]> &amp; More',
					size: '',
					infoHash: hash.toUpperCase(),
					details: `https://c411.org/torrents/${hash}?apikey=${token}#private`,
				}),
				item({ id: 43, tmdbId: '4', infoHash: 'b'.repeat(40) }),
				item({ id: 44, category: '5000', infoHash: 'c'.repeat(40) }),
			])
		)
		const service = adapter()
		expect(service.trackers).toContain('C411')
		const found = await service.search(movie)
		const [url, init] = fetch.mock.calls[0]
		expect(url.origin + url.pathname).toBe('https://c411.org/api/torznab')
		expect(Object.fromEntries(url.searchParams)).toMatchObject({ apikey: token, t: 'movie', tmdbid: '3', limit: '100' })
		expect(new Headers(init.headers).has('Authorization')).toBe(false)
		expect(found.errors).toEqual([])
		expect(found.releases).toEqual([
			{
				tracker: 'C411',
				name: 'The Match & More',
				size: 131076,
				seeders: 10,
				completed: 20,
				detailsUrl: `https://c411.org/torrents/${hash}`,
				downloadUrl: 'https://c411.org/api?t=get&id=42&apikey=fixture-download-key',
				infoHash: hash,
			},
		])
		const logs = stdout.mock.calls.map(([message]) => String(message)).join('')
		expect(logs).toContain('tracker response')
		expect(logs).not.toContain(token)
		expect(logs).not.toContain('fixture-download-key')
	})

	it('searches TV episodes by series title and coordinates, including season zero', async () => {
		const fetch = mockFetch().mockResolvedValueOnce(
			feed([
				item({ name: 'The.Show.S00E03.1080p', category: '5000', tmdbId: '' }),
				item({ id: 43, name: 'The.Show.S01E03.1080p', category: '5000', tmdbId: '', infoHash: 'b'.repeat(40) }),
			])
		)
		const found = await adapter().search(episode)
		const params = fetch.mock.calls[0][0].searchParams
		expect(Object.fromEntries(params)).toMatchObject({ t: 'tvsearch', q: 'the show', season: '0', ep: '3' })
		expect(params.has('tvdbid')).toBe(false)
		expect(params.has('tmdbid')).toBe(false)
		expect(found.releases.map(({ name }) => name)).toEqual(['The.Show.S00E03.1080p'])
	})

	it('searches for season packs by title and season marker', async () => {
		const fetch = mockFetch().mockResolvedValueOnce(
			feed([
				item({ name: 'The.Show.S02.1080p', category: '5000', tmdbId: '' }),
				item({ id: 43, name: 'The.Show.S03.1080p', category: '5000', tmdbId: '', infoHash: 'b'.repeat(40) }),
			])
		)
		const found = await adapter().search(season)
		const params = fetch.mock.calls[0][0].searchParams
		expect(Object.fromEntries(params)).toMatchObject({ t: 'tvsearch', q: 'the show s02' })
		expect(params.has('season')).toBe(false)
		expect(params.has('ep')).toBe(false)
		expect(found.releases.map(({ name }) => name)).toEqual(['The.Show.S02.1080p'])
	})

	it('uses the Torznab offset for more inventory results and paces requests to C411', async () => {
		vi.useFakeTimers()
		const fetch = mockFetch()
			.mockResolvedValueOnce(
				feed(
					Array.from({ length: 100 }, (_, id) => item({ id, infoHash: '' })),
					'<torznab:response offset="0" total="101"/>'
				)
			)
			.mockResolvedValueOnce(feed([item({ id: 101 })], '<torznab:response offset="100" total="101"/>'))
		const found = await adapter().searchInventoryName('file', 'The.Match.2020.mkv')
		expect(Object.fromEntries(fetch.mock.calls[0][0].searchParams)).toMatchObject({ t: 'search', q: 'the match 2020' })
		expect(found.releases).toHaveLength(100)
		expect(found.pages.map(({ tracker }) => tracker)).toEqual(['C411'])
		const continuation = found.pages[0].next()
		await vi.advanceTimersByTimeAsync(4099)
		expect(fetch).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		const next = await continuation
		expect(fetch.mock.calls[1][0].searchParams.get('offset')).toBe('100')
		expect(next.releases).toHaveLength(1)
		expect(next.next).toBeUndefined()
	})

	it('blocks foreign downloads and redirects and requests the exact same-origin enclosure URL', async () => {
		vi.useFakeTimers()
		const fetch = mockFetch()
			.mockResolvedValueOnce(feed([item(), item({ id: 43, download: 'https://foreign.example/torrent', infoHash: 'b'.repeat(40) })]))
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://foreign.example/torrent' } }))
		const service = adapter()
		const found = await service.search(movie)
		expect(found.releases).toHaveLength(1)
		const rejection = expect(service.download(found.releases[0])).rejects.toThrow('redirected outside the configured tracker')
		await vi.advanceTimersByTimeAsync(4100)
		await rejection
		expect(fetch).toHaveBeenCalledTimes(2)
		const [url, init] = fetch.mock.calls[1]
		expect(url.href).toBe('https://c411.org/api?t=get&id=42&apikey=fixture-download-key')
		expect(new Headers(init.headers).has('Authorization')).toBe(false)
		expect(init.redirect).toBe('manual')
	})

	it('downloads the selected release as torrent bytes from C411', async () => {
		vi.useFakeTimers()
		const fetch = mockFetch()
			.mockResolvedValueOnce(feed([item({ details: 'https://c411.org/api/private-ticket' })]))
			.mockResolvedValueOnce(new Response('d4:infodee', { headers: { 'Content-Type': 'application/x-bittorrent' } }))
		const service = adapter()
		const found = await service.search(movie)
		expect(found.releases[0].detailsUrl).toBeNull()
		const download = service.download(found.releases[0])
		await vi.advanceTimersByTimeAsync(4100)
		expect(new TextDecoder().decode(await download)).toBe('d4:infodee')
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('reports a Torznab error response without echoing the API description', async () => {
		const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		mockFetch().mockResolvedValueOnce(new Response(`<error code="100" description="Invalid key: ${token}"/>`))
		const found = await adapter().search(movie)
		expect(found.releases).toEqual([])
		expect(found.errors).toEqual([{ tracker: 'C411', message: expect.stringContaining('invalid') }])
		expect(JSON.stringify(found.errors)).not.toContain(token)
		expect(stderr.mock.calls.map(([message]) => String(message)).join('')).not.toContain(token)
	})

	it('skips C411 for cross-seeds from its tracker hosts and excludes already known hashes', async () => {
		const fetch = mockFetch().mockResolvedValueOnce(feed([item(), item({ id: 43, infoHash: 'b'.repeat(40) })]))
		const service = adapter()
		const source: CrossSeedSource = { hash, name: 'The.Match.2020.1080p-GROUP', size: 131072, trackerHosts: [] }
		for (const host of ['announce.c411.org', 'announce.C411.tw.']) {
			expect(service.canCrossSeedTo('C411', [host])).toBe(false)
		}
		const skipped = await service.searchCrossSeed({ ...source, trackerHosts: ['announce.c411.org'] })
		expect(skipped.releases).toEqual([])
		expect(fetch).not.toHaveBeenCalled()
		const found = await service.searchCrossSeed(source, undefined, { kind: 'movie', tmdbId: 3 })
		expect(found.releases).toMatchObject([{ tracker: 'C411', infoHash: 'b'.repeat(40), sizeDifference: 0 }])
		expect(fetch.mock.calls[0][0].searchParams.get('tmdbid')).toBe('3')
	})

	it('applies Retry-After to C411 while searches still return other trackers’ results', async () => {
		vi.useFakeTimers()
		const fetch = mockFetch().mockImplementation((url) => {
			if (url.hostname === 'c411.org') {
				return Promise.resolve(new Response(token, { status: 429, headers: { 'Retry-After': '20' } }))
			}
			return Promise.resolve(
				Response.json({
					data: [{ id: 17, attributes: { name: 'The Match', tmdb_id: 3, size: 42, download_link: '/torrents/download/17' } }],
				})
			)
		})
		const service = adapter({ QWB_AITHER_TOKEN: 'aither-api-key-fixture' })
		const first = await service.search(movie)
		expect(first.releases).toMatchObject([{ tracker: 'Aither' }])
		expect(first.errors).toMatchObject([{ tracker: 'C411', message: expect.stringContaining('20 seconds') }])
		await vi.advanceTimersByTimeAsync(5000)
		const second = await service.search(movie)
		expect(second.releases).toMatchObject([{ tracker: 'Aither' }])
		expect(second.errors).toMatchObject([{ tracker: 'C411', message: expect.stringContaining('15 seconds') }])
		expect(fetch.mock.calls.filter(([url]) => url.hostname === 'c411.org')).toHaveLength(1)
	})
})

it('filters full series results by title, year and regular season coverage', async () => {
	const result = { category: '5000', tmdbId: '' }
	const fetch = mockFetch().mockResolvedValueOnce(
		feed([
			item({ ...result, name: 'The Show 2021 S01-S04' }),
			item({ ...result, id: 43, name: 'La.Série.Saisons.1.a.4.1080p', infoHash: 'b'.repeat(40) }),
			item({ ...result, id: 44, name: 'The Show 2021 S01-S03', infoHash: 'c'.repeat(40) }),
			item({ ...result, id: 45, name: 'The Show 2021 S01 Complete', infoHash: 'd'.repeat(40) }),
			item({ ...result, id: 46, name: 'The Show Remake Complete', infoHash: 'e'.repeat(40) }),
			item({ ...result, id: 47, name: 'The Show 2019 S01-S04', infoHash: 'f'.repeat(40) }),
			item({ ...result, id: 48, name: 'The Show 2021 Complete', category: '2000', infoHash: '1'.repeat(40) }),
		])
	)
	const found = await adapter().search({
		kind: 'show',
		title: 'The Show',
		aliases: ['La Série'],
		year: 2021,
		tvdbId: 12,
		seasons: [1, 2, 3, 4],
	})
	expect(found.errors).toEqual([])
	expect(found.releases.map(({ name }) => name).sort()).toEqual(['La.Série.Saisons.1.a.4.1080p', 'The Show 2021 S01-S04'])
	const params = fetch.mock.calls[0][0].searchParams
	expect(Object.fromEntries(params)).toMatchObject({ t: 'tvsearch', q: 'the show' })
	expect(params.has('season')).toBe(false)
	expect(params.has('ep')).toBe(false)
})
