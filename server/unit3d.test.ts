import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CrossSeedSource, TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import { createTrackerSearch } from './tracker-search.ts'

const config = {
	name: 'Fixture',
	url: 'https://tracker.example/private/',
	token: 'fixture-api-token',
}
const second = { name: 'Other', url: 'https://other.example', token: 'fixture-other-token' }
const movie = { kind: 'movie', title: 'The.Match', year: 2020, tmdbId: 3, folder: '/movies' } satisfies TrackerSearchTarget
const episode = {
	kind: 'episode',
	title: 'The Show (US)',
	year: null,
	tvdbId: 12,
	season: 2,
	episode: 3,
	folder: '/tvshows/The Show',
} satisfies TrackerSearchTarget
const season = { kind: 'season', title: episode.title, year: null, tvdbId: episode.tvdbId, season: 2 } satisfies TrackerSearchTarget
const downloadUrl = 'https://tracker.example/private/torrents/download/42.fixture-rss-token'
const hash = 'a'.repeat(40)
const searchLogId = /\[search [\da-f-]{36}\]/

function adapter(...configs: (typeof config)[]) {
	return createTrackerSearch({ QWB_UNIT3D_TRACKERS: JSON.stringify(configs.length > 0 ? configs : [config]) })
}

function row(attributes: Record<string, unknown> = {}) {
	return {
		id: 42,
		attributes: {
			name: 'The.Match.2020.1080p',
			size: '131072',
			seeders: '10',
			times_completed: 20,
			download_link: downloadUrl,
			details_link: 'https://tracker.example/private/torrents/42?key=fixture-rss-token#private',
			magnet_link: `magnet:?xt=urn:btih:${hash}&tr=fixture-tracker-token`,
			...attributes,
		},
	}
}

function result(...rows: ReturnType<typeof row>[]) {
	return Response.json({ data: rows })
}

function logFields(lines: string[], event: string, tracker: string): Record<string, unknown> {
	const entry = lines.find((line) => line.includes(event) && line.includes(`"${tracker}"`))
	return entry ? JSON.parse(entry.slice(entry.indexOf('{'))) : {}
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

describe('UNIT3D search', () => {
	it('uses provider coordinates and downloads through the configured tracker prefix', async () => {
		const fetch = vi
			.fn<(url: URL, init: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(
				result(
					row({ tmdb_id: 3, category: 'Movie' }),
					row({ tmdb_id: 3, category: 'TV', info_hash: 'b'.repeat(40) }),
					row({ tmdb_id: null, info_hash: 'c'.repeat(40) })
				)
			)
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: '/private/payload/42' } }))
			.mockResolvedValueOnce(new Response('d4:infodee'))
		vi.stubGlobal('fetch', fetch)
		const service = adapter()
		const found = await service.search(movie)
		expect(found.errors).toEqual([])
		expect(found.releases).toEqual([
			{
				tracker: 'Fixture',
				name: 'The.Match.2020.1080p',
				size: 131072,
				seeders: 10,
				completed: 20,
				detailsUrl: 'https://tracker.example/private/torrents/42',
				downloadUrl,
				infoHash: hash,
			},
		])
		const [url, init] = fetch.mock.calls[0]
		expect(url.pathname).toBe('/private/api/torrents/filter')
		expect(Object.fromEntries(url.searchParams)).toEqual({
			tmdbId: '3',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
		expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture-api-token')

		expect(new TextDecoder().decode(await service.download(found.releases[0]))).toBe('d4:infodee')
		expect(fetch.mock.calls.slice(1).map(([url, init]) => [url.href, init.redirect])).toEqual([
			[downloadUrl, 'manual'],
			['https://tracker.example/private/payload/42', 'manual'],
		])
	})

	it('keeps the TVDB ID and uses the series title and episode when a tracker rejects coordinate filters', async () => {
		const unlinked = row({ name: 'The.Show.US.S02E03.1080p-Unlinked', tvdb_id: null, info_hash: 'd'.repeat(40) })
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation(({ searchParams }) => {
			if (!searchParams.has('tvdbId')) {
				return Promise.resolve(result(unlinked))
			}
			if (searchParams.has('episodeNumber')) {
				return Promise.resolve(new Response(null, { status: 422 }))
			}
			return Promise.resolve(
				result(
					row({ name: 'The.Show.US.S02E04.720p', times_completed: 300 }),
					row({ name: 'The.Show.US.S02E02-E04.1080p', times_completed: 100 }),
					row({ name: 'The_Show_US_2x03_2160p', times_completed: 50, seeders: 30, info_hash: 'b'.repeat(40) }),
					row({ name: 'The.Show.US.S02E03.720p', times_completed: 50, seeders: 40, info_hash: 'c'.repeat(40) })
				)
			)
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search(episode)
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name)).toEqual([
			'The.Show.US.S02E02-E04.1080p',
			'The.Show.US.S02E03.720p',
			'The_Show_US_2x03_2160p',
			unlinked.attributes.name,
		])
		const [[structured], [fallback]] = fetch.mock.calls.filter(([url]) => url.searchParams.has('tvdbId'))
		expect(Object.fromEntries(structured.searchParams)).toMatchObject({
			tvdbId: '12',
			seasonNumber: '2',
			episodeNumber: '3',
		})
		expect(Object.fromEntries(fallback.searchParams)).toEqual({
			tvdbId: '12',
			name: 'the show us s02e03',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
	})

	it('uses the TVDB season and accepts same-season packs and episodes when falling back by name', async () => {
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation(({ searchParams }) => {
			if (!searchParams.has('tvdbId')) {
				return Promise.resolve(result())
			}
			if (searchParams.has('seasonNumber')) {
				return Promise.resolve(new Response(null, { status: 422 }))
			}
			return Promise.resolve(
				result(
					row({ name: 'The.Show.US.S02.1080p', tvdb_id: 12 }),
					row({ name: 'The.Show.US.S02E03.720p', info_hash: 'b'.repeat(40) }),
					row({ name: 'The Show 2160p', season_number: 2, info_hash: 'c'.repeat(40) }),
					row({ name: 'The.Show.US.S02E03.2160p', season_number: 3, info_hash: 'd'.repeat(40) }),
					row({ name: 'The.Show.US.S02E03.2160p', tvdb_id: 42, info_hash: 'e'.repeat(40) }),
					row({ name: 'The.Show.US.S03.1080p', info_hash: 'f'.repeat(40) }),
					row({ name: 'The Show Collection', info_hash: '1'.repeat(40) })
				)
			)
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search(season)
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name).sort()).toEqual([
			'The Show 2160p',
			'The.Show.US.S02.1080p',
			'The.Show.US.S02E03.720p',
		])
		const [[structured], [fallback]] = fetch.mock.calls.filter(([url]) => url.searchParams.has('tvdbId'))
		expect(Object.fromEntries(structured.searchParams)).toEqual({
			tvdbId: '12',
			seasonNumber: '2',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
		expect(Object.fromEntries(fallback.searchParams)).toEqual({
			tvdbId: '12',
			name: 'the show us s02',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
	})

	it('requires title or file evidence for specials because unclassified releases report season zero', async () => {
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation(({ searchParams }) => {
			if (!searchParams.has('tvdbId')) {
				return Promise.resolve(result())
			}
			return Promise.resolve(
				result(
					row({ name: 'The.Show.US.S00.1080p', season_number: 0 }),
					row({ name: 'The Show Bonus', files: [{ name: 'Specials/01 Feature.mkv' }], info_hash: 'b'.repeat(40) }),
					row({ name: 'The Show Collection', season_number: 0, info_hash: 'c'.repeat(40) }),
					row({ name: 'The.Show.US.S02E03.720p', season_number: 0, info_hash: 'd'.repeat(40) })
				)
			)
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search({ ...season, season: 0 })
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name).sort()).toEqual(['The Show Bonus', 'The.Show.US.S00.1080p'])
		const providerRequests = fetch.mock.calls.filter(([url]) => url.searchParams.has('tvdbId'))
		expect(providerRequests).toHaveLength(1)
		const params = providerRequests[0][0].searchParams
		expect(params.get('seasonNumber')).toBe('0')
		expect(params.has('episodeNumber')).toBe(false)
	})

	it('rejects a conflicting movie ID without falling back to a title-only search', async () => {
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockResolvedValueOnce(result(row({ tmdb_id: 13 })))
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search(movie)
		expect(found).toMatchObject({ releases: [], errors: [], pages: [] })
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(fetch.mock.calls[0][0].searchParams.get('tmdbId')).toBe('3')
	})

	it('uses a normalized title and year for a movie without a match', async () => {
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockResolvedValueOnce(result(row()))
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search({ ...movie, tmdbId: undefined, title: 'The.Match [RARBG]-PROPER' })
		expect(found.releases).toHaveLength(1)
		expect(fetch.mock.calls[0][0].searchParams.get('name')).toBe('the match 2020')
		expect(fetch.mock.calls[0][0].searchParams.has('tmdbId')).toBe(false)
	})

	it.each([
		{
			kind: 'movie',
			target: movie,
			attributes: { tmdb_id: 3, name: 'The.Match.2020.1080p' },
			wrongId: { tmdb_id: 13 },
			ids: { tmdbId: '3' },
		},
		{
			kind: 'episode',
			target: episode,
			attributes: { tvdb_id: 12, name: 'The.Show.US.S02E03.1080p' },
			wrongId: { tvdb_id: 42 },
			ids: { tvdbId: '12', seasonNumber: '2', episodeNumber: '3' },
		},
	])('retains the $kind provider filters with an edited name query', async ({ target, attributes, wrongId, ids }) => {
		const providerKey = target.kind === 'movie' ? 'tmdbId' : 'tvdbId'
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation(({ searchParams }) => {
			if (!searchParams.has(providerKey)) {
				return Promise.resolve(result())
			}
			return Promise.resolve(
				result(row({ ...attributes, ...wrongId, name: `${attributes.name}-OTHER`, times_completed: 100 }), row(attributes))
			)
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search(target, 'Fixture.ReRip [Proper]')
		expect(found.releases.map(({ name }) => name)).toEqual([attributes.name])
		expect(found.errors).toEqual([])
		const providerRequests = fetch.mock.calls.filter(([url]) => url.searchParams.has(providerKey))
		expect(providerRequests).toHaveLength(1)
		expect(Object.fromEntries(providerRequests[0][0].searchParams)).toMatchObject({ name: 'fixture rerip', ...ids })
	})

	it('keeps an edited episode query and its TVDB ID when dropping unusable coordinates', async () => {
		const wrong = row({ name: 'The.Show.US.S02E04.720p', tvdb_id: 12 })
		const correct = row({ name: 'The.Show.US.S02E03.720p', tvdb_id: 12 })
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation(({ searchParams }) => {
			if (!searchParams.has('tvdbId')) {
				return Promise.resolve(result())
			}
			return Promise.resolve(searchParams.has('episodeNumber') ? result(wrong) : result(wrong, correct))
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().search(episode, 'The Show 720p')
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name)).toEqual([correct.attributes.name])
		const [[structured], [fallback]] = fetch.mock.calls.filter(([url]) => url.searchParams.has('tvdbId'))
		expect(Object.fromEntries(structured.searchParams)).toMatchObject({
			name: 'the show 720p',
			tvdbId: '12',
			seasonNumber: '2',
			episodeNumber: '3',
		})
		expect(Object.fromEntries(fallback.searchParams)).toEqual({
			name: 'the show 720p',
			tvdbId: '12',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
	})

	it('honors one tracker’s Retry-After and keeps results from the remaining trackers', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation((url) => {
			if (url.hostname === 'tracker.example') {
				return Promise.resolve(new Response('fixture-api-token', { status: 429, headers: { 'Retry-After': '8' } }))
			}
			return Promise.resolve(result(row({ download_link: 'https://other.example/torrents/download/42' })))
		})
		vi.stubGlobal('fetch', fetch)
		const service = adapter(config, second)
		const found = await service.search(movie)
		expect(found.errors).toEqual([{ tracker: 'Fixture', message: 'Tracker rate limit reached. Try again in 8 seconds.' }])
		expect(found.releases.map(({ tracker }) => tracker)).toEqual(['Other'])
		now.mockReturnValue(11_000)
		const crossSeed = await service.searchCrossSeed(
			{
				hash: 'b'.repeat(40),
				name: 'The.Match.2020.1080p-GROUP',
				size: 131072,
				trackerHosts: [],
			},
			'The Match',
			{ kind: 'movie', tmdbId: 3 }
		)
		expect(crossSeed.errors[0].message).toContain('7 seconds')
		expect(fetch.mock.calls.filter(([url]) => url.hostname === 'tracker.example')).toHaveLength(1)
		now.mockReturnValue(19_000)
		await service.search(movie)
		expect(fetch.mock.calls.filter(([url]) => url.hostname === 'tracker.example')).toHaveLength(2)
	})

	it('discards external or out-of-prefix downloads and blocks external redirects', async () => {
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockResolvedValueOnce(
				result(
					row({ download_link: 'https://other.example/torrents/download/1' }),
					row({ download_link: 'https://tracker.example/torrents/download/2' }),
					row({ download_link: 'https://user:password@tracker.example/private/torrents/download/3' }),
					row()
				)
			)
			.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://other.example/payload' } }))
		vi.stubGlobal('fetch', fetch)
		const service = adapter()
		const found = await service.search(movie)
		expect(found.releases).toHaveLength(1)
		await expect(service.download(found.releases[0])).rejects.toThrow('redirected outside the configured tracker')
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('rejects arbitrarily large torrent files', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValueOnce(result(row()))
				.mockResolvedValueOnce(new Response('d4:infodee', { headers: { 'Content-Length': '10485760' } }))
		)
		const service = adapter()
		const found = await service.search(movie)
		await expect(service.download(found.releases[0])).rejects.toThrow('exceeds the download size limit')
	})

	it('searches configured cross-seed trackers with release traits and skips existing tracker hosts', async () => {
		const source: CrossSeedSource = {
			hash,
			name: 'The.Match.2020.2160p.REMUX.DV.DOVI.HDR10+-GROUP.mkv',
			size: 131072,
			trackerHosts: ['announce.AITHER.cc.'],
		}
		const blutopiaUrl = 'https://blutopia.cc/torrents/download/42'
		const matched = { name: source.name, download_link: blutopiaUrl }
		const alternative = row({ ...matched, info_hash: 'b'.repeat(40) })
		const larger = row({ ...matched, info_hash: 'c'.repeat(40), size: 131080, times_completed: 100 })
		const unknown = row({ ...matched, info_hash: 'd'.repeat(40), size: null, times_completed: 200 })
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation((url) => {
			if (url.hostname === 'hawke.uno') {
				return Promise.resolve(new Response('fixture-hawke-token', { status: 401 }))
			}
			return Promise.resolve(result(row(matched), larger, unknown, alternative, alternative))
		})
		vi.stubGlobal('fetch', fetch)
		const service = createTrackerSearch({
			QWB_AITHER_TOKEN: 'fixture-aither-token',
			QWB_BLUTOPIA_TOKEN: 'fixture-blutopia-token',
			QWB_HAWK_UNO_TOKEN: 'fixture-hawke-token',
		})
		const found = await service.searchCrossSeed(source)
		expect(fetch.mock.calls.map(([url]) => url.hostname)).toEqual(['blutopia.cc', 'hawke.uno'])
		expect(fetch.mock.calls[0][0].searchParams.get('name')).toBe('the match 2020 2160p remux dv dovi hdr group')
		expect(found.releases.map(({ infoHash, tracker, sizeDifference }) => [infoHash, tracker, sizeDifference])).toEqual([
			['b'.repeat(40), 'Blutopia', 0],
			['c'.repeat(40), 'Blutopia', 8],
			['d'.repeat(40), 'Blutopia', undefined],
		])
		expect(found.errors).toEqual([{ tracker: 'Hawke Uno', message: 'Tracker returned HTTP 401.' }])
	})

	it('keeps the movie ID and checks release traits after a broader cross-seed name search', async () => {
		const source: CrossSeedSource = {
			hash,
			name: 'The.Match.2020.2160p.DV.HDR10.REMUX-GROUP',
			size: 131080,
			trackerHosts: [],
		}
		const compatible = row({ name: 'The Match (2020) REMUX HDR10+ DoVi 2160p-GROUP', info_hash: 'b'.repeat(40), tmdb_id: 3 })
		const different = row({ name: 'The.Match.2020.1080p-GROUP', info_hash: 'c'.repeat(40), tmdb_id: 3 })
		const wrongMovie = row({ ...compatible.attributes, info_hash: 'd'.repeat(40), tmdb_id: 13 })
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockResolvedValueOnce(result(different))
			.mockResolvedValueOnce(result(different, wrongMovie, compatible))
			.mockResolvedValueOnce(result(different))
		vi.stubGlobal('fetch', fetch)
		const service = adapter()
		const match = { kind: 'movie', tmdbId: 3 } as const
		const found = await service.searchCrossSeed(source, undefined, match)
		expect(found.releases.map(({ name, sizeDifference }) => [name, sizeDifference])).toEqual([[compatible.attributes.name, -8]])
		const edited = await service.searchCrossSeed(source, 'The Match 2020 1080p', match)
		expect(edited.releases.map(({ name }) => name)).toEqual([different.attributes.name])
		expect(fetch.mock.calls.map(([url]) => url.searchParams.get('name'))).toEqual([
			'the match 2020 2160p dv hdr remux group',
			'the match 2020 group',
			'the match 2020 1080p',
		])
		expect(fetch.mock.calls.map(([url]) => url.searchParams.get('tmdbId'))).toEqual(['3', '3', '3'])
	})

	it('excludes the source hash and sibling hashes from every cross-seed search attempt', async () => {
		const source: CrossSeedSource = {
			hash: hash.toUpperCase(),
			relatedHashes: ['B'.repeat(40), 'c'.repeat(40)],
			name: 'The.Match.2020.1080p-GROUP',
			size: 131072,
			trackerHosts: [],
		}
		const attributes = { name: source.name, tmdb_id: 3 }
		const sourceRow = row({ ...attributes, info_hash: hash })
		const hexSibling = row({ ...attributes, info_hash: 'b'.repeat(40) })
		const base32Sibling = row({
			...attributes,
			info_hash: 'not-an-info-hash',
			magnet_link: 'magnet:?xt=urn:btih:ZTGMZTGMZTGMZTGMZTGMZTGMZTGMZTGM',
		})
		const candidate = row({ ...attributes, info_hash: 'D'.repeat(40) })
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockResolvedValueOnce(result(sourceRow, hexSibling, base32Sibling))
			.mockResolvedValueOnce(result(sourceRow, hexSibling, base32Sibling, candidate))
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().searchCrossSeed(source, undefined, { kind: 'movie', tmdbId: 3 })
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ infoHash }) => infoHash)).toEqual(['d'.repeat(40)])
		expect(fetch.mock.calls.map(([url]) => [url.searchParams.get('name'), url.searchParams.get('tmdbId')])).toEqual([
			['the match 2020 1080p group', '3'],
			['the match 2020 group', '3'],
		])
	})

	it('drops unsupported cross-seed episode coordinates while preserving its TVDB ID and query', async () => {
		const source: CrossSeedSource = {
			hash,
			name: 'The.Show.US.S02E03.1080p-GROUP',
			size: 131072,
			trackerHosts: [],
		}
		const valid = row({ name: source.name, tvdb_id: 12, info_hash: 'b'.repeat(40) })
		const wrong = row({ name: 'The.Show.US.S02E04.1080p-GROUP', tvdb_id: 12, info_hash: 'c'.repeat(40) })
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockResolvedValueOnce(new Response(null, { status: 422 }))
			.mockResolvedValueOnce(result(wrong, valid))
		vi.stubGlobal('fetch', fetch)
		const found = await adapter().searchCrossSeed(source, 'The Show 1080p', { kind: 'episode', tvdbId: 12, season: 2, episode: 3 })
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name)).toEqual([source.name])
		const [[structured], [fallback]] = fetch.mock.calls
		expect(Object.fromEntries(structured.searchParams)).toMatchObject({
			name: 'the show 1080p',
			tvdbId: '12',
			seasonNumber: '2',
			episodeNumber: '3',
		})
		expect(Object.fromEntries(fallback.searchParams)).toEqual({
			name: 'the show 1080p',
			tvdbId: '12',
			perPage: '10',
			sortField: 'times_completed',
			sortDirection: 'desc',
		})
	})

	it('logs one search and each tracker request safely with a failure and result count', async () => {
		const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
		const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		const query = 'private-query-fixture'
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation((url) => {
			if (url.hostname === 'tracker.example') {
				return Promise.resolve(result(row({ tmdb_id: 3 })))
			}
			return Promise.resolve(new Response(`raw tracker failure ${second.token} ${downloadUrl}`, { status: 401 }))
		})
		vi.stubGlobal('fetch', fetch)
		const found = await adapter(config, second).search(movie, query)
		expect(found.releases).toHaveLength(1)
		expect(found.errors).toEqual([{ tracker: 'Other', message: 'Tracker returned HTTP 401.' }])

		const log = [...stdout.mock.calls, ...stderr.mock.calls].map(([message]) => String(message)).join('')
		expect(log).toContain('[library tracker search]')
		expect(log).toMatch(searchLogId)
		for (const event of ['search started', 'tracker request', 'tracker response', 'tracker failure', 'search finished']) {
			expect(log).toContain(event)
		}
		const lines = log.split('\n')
		const request = logFields(lines, 'tracker request', 'Fixture')
		expect(request).toMatchObject({ tracker: 'Fixture', mode: 'provider-id-and-name' })
		expect(Number(request.tmdbId)).toBe(3)
		expect(logFields(lines, 'tracker response', 'Fixture')).toMatchObject({ results: 1, durationMs: expect.any(Number) })
		expect(Number(logFields(lines, 'tracker failure', 'Other').status)).toBe(401)
		for (const secret of [
			config.token,
			second.token,
			downloadUrl,
			'fixture-rss-token',
			'raw tracker failure',
			query,
			'private query fixture',
		]) {
			expect(log).not.toContain(secret)
		}
	})
})

it('uses the TVDB ID without coordinates and excludes incomplete TV series packs', async () => {
	const matching = { tvdb_id: 12, category: 'TV' }
	const releases = [
		row({ ...matching, name: 'The.Show.US.S01-S04.1080p' }),
		row({ ...matching, name: 'The Show US: The Complete Series', info_hash: 'b'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.S01.Complete', season_number: 1, info_hash: 'c'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.S01-S03.1080p', info_hash: 'd'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.S04E01.1080p', info_hash: 'e'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.S01-S04.1080p', tvdb_id: 42, info_hash: 'f'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.Movie.Complete', category: 'Movie', info_hash: '1'.repeat(40) }),
		row({ ...matching, name: 'The.Show.US.S01-S04.E01', info_hash: '3'.repeat(40) }),
		row({ ...matching, name: 'The Show US S01 - 04', info_hash: '4'.repeat(40) }),
		row({ ...matching, name: 'The Show US Complete Season', season_number: 1, info_hash: '5'.repeat(40) }),
		row({
			...matching,
			name: 'The Show US Collection',
			files: [1, 2, 3, 4].map((season) => ({ name: `The.Show.S0${season}E01.mkv` })),
			info_hash: '2'.repeat(40),
		}),
	]
	const unlinked = row({ name: 'The Show US Complete Series 2160p', tvdb_id: null, category: 'TV', info_hash: '6'.repeat(40) })
	const fetch = vi
		.fn<(url: URL) => Promise<Response>>()
		.mockImplementation(({ searchParams }) => Promise.resolve(searchParams.has('tvdbId') ? result(...releases) : result(unlinked)))
	vi.stubGlobal('fetch', fetch)
	const found = await adapter().search({ kind: 'show', title: episode.title, tvdbId: 12, year: null, seasons: [1, 2, 3, 4] })
	expect(found.errors).toEqual([])
	expect(found.releases.map(({ name }) => name).sort()).toEqual([
		unlinked.attributes.name,
		'The Show US: The Complete Series',
		'The.Show.US.S01-S04.1080p',
	])
	const providerRequests = fetch.mock.calls.filter(([url]) => url.searchParams.has('tvdbId'))
	expect(providerRequests).toHaveLength(1)
	const query = providerRequests[0][0].searchParams
	expect(query.get('tvdbId')).toBe('12')
	expect(query.has('name')).toBe(false)
	expect(query.has('seasonNumber')).toBe(false)
	expect(query.has('episodeNumber')).toBe(false)
})

describe('UNIT3D season completeness', () => {
	it('includes unlinked releases, deduplicates results, and retains both tracker continuations', async () => {
		const target = { ...season, year: 2013 }
		const release = (key: string, name: string, tvdb_id: number | null) =>
			row({
				name,
				tvdb_id,
				category: 'TV',
				info_hash: key.repeat(40),
				download_link: `https://tracker.example/private/torrents/download/${key}`,
			})
		const linked = release('a', 'The Show US S02 1080p BluRay x264-Linked', 12)
		const unlinked = release('b', 'The Show US S02 Unrated Hybrid 1080p BluRay DD+ 5.1 x264-Chotab', null)
		const zeroId = release('c', 'The.Show.US.S02.1080p.WEB-DL-Zero', 0)
		const linkedNext = release('d', 'The Show US S02 720p BluRay x264-Linked', 12)
		const unlinkedNext = release('e', 'The Show US S02 720p WEB-DL-Unlinked', null)
		const nameResults = [
			linked,
			unlinked,
			zeroId,
			release('1', 'The Show US After Hours S02 1080p BluRay', null),
			release('2', 'The Show US 2012 S02 1080p BluRay', null),
			release('3', 'The Show US S03 1080p BluRay', 0),
			release('4', 'The Show US S02 1080p WEB-DL-Conflict', 42),
		]
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockImplementation((url) => {
			const byId = url.searchParams.has('tvdbId')
			if (url.searchParams.get('page') === '2') {
				return Promise.resolve(result(byId ? linkedNext : unlinkedNext))
			}
			const next = new URL(url)
			next.searchParams.set('page', '2')
			return Promise.resolve(Response.json({ data: byId ? [linked] : nameResults, links: { next: next.href } }))
		})
		vi.stubGlobal('fetch', fetch)

		const found = await adapter().search(target)
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name).sort()).toEqual(
			[linked, unlinked, zeroId].map(({ attributes }) => attributes.name).sort()
		)
		expect(found.pages.map(({ tracker }) => tracker)).toEqual([config.name])
		const firstQueries = fetch.mock.calls.map(([url]) => [
			url.searchParams.get('tvdbId'),
			url.searchParams.get('seasonNumber'),
			url.searchParams.get('name'),
		])
		expect(firstQueries).toHaveLength(2)
		expect(firstQueries).toEqual(
			expect.arrayContaining([
				['12', '2', null],
				[null, null, 'the show us s02'],
			])
		)

		const secondPage = await found.pages[0].next()
		const remaining = secondPage.next ? await secondPage.next() : undefined
		const laterReleases = [...secondPage.releases, ...(remaining?.releases ?? [])]
		expect(laterReleases.map(({ name }) => name).sort()).toEqual(
			[linkedNext, unlinkedNext].map(({ attributes }) => attributes.name).sort()
		)
		expect(remaining ? remaining.next : secondPage.next).toBeUndefined()
		expect(
			fetch.mock.calls
				.slice(2)
				.map(([url]) => [url.searchParams.get('tvdbId'), url.searchParams.get('name'), url.searchParams.get('page')])
		).toEqual(
			expect.arrayContaining([
				['12', null, '2'],
				[null, 'the show us s02', '2'],
			])
		)
	})

	it('keeps ID results and surfaces the tracker error if the supplemental name search fails', async () => {
		const linked = row({ name: 'The Show US S02 1080p BluRay x264-Linked', tvdb_id: 12, season_number: 2 })
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockImplementation((url) =>
				Promise.resolve(url.searchParams.has('tvdbId') ? result(linked) : new Response(null, { status: 503 }))
			)
		vi.stubGlobal('fetch', fetch)

		const found = await adapter().search(season)
		expect(found.releases.map(({ name }) => name)).toEqual([linked.attributes.name])
		expect(found.errors).toEqual([{ tracker: config.name, message: expect.stringContaining('HTTP 503') }])
	})
})
