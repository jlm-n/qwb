import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CrossSeedSource, TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import { createTrackerSearch } from './tracker-search.ts'

const credentials = { username: 'animez-user-fixture', password: 'animez-password-fixture', pid: '9'.repeat(32) }
const token = 'animez-bearer-fixture'
const hash = 'a'.repeat(40)
const movie = { kind: 'movie', title: 'Fixture Movie', year: 2020, tmdbId: 3, folder: '/movies' } satisfies TrackerSearchTarget
const episode = {
	kind: 'episode',
	title: 'Fixture Show',
	year: null,
	tvdbId: 12,
	season: 2,
	episode: 3,
	folder: '/tvshows/Fixture Show',
} satisfies TrackerSearchTarget
const api = 'https://animez.to/api/v1/jackett'

function adapter(extraEnv: NodeJS.ProcessEnv = {}) {
	return createTrackerSearch({
		QWB_ANIMEZ_USERNAME: credentials.username,
		QWB_ANIMEZ_PASSWORD: credentials.password,
		QWB_ANIMEZ_PID: credentials.pid,
		...extraEnv,
	})
}

function row(overrides: Record<string, unknown> = {}) {
	return {
		id: 42,
		file_name: 'Fixture.Movie.2020.1080p-GROUP',
		file_size: 131072,
		seed: 10,
		completed: 20,
		info_hash: hash,
		type: 'anime',
		format: 'MOVIE',
		...overrides,
	}
}

function page(data: ReturnType<typeof row>[], current_page = 1, last_page = current_page) {
	return Response.json({ current_page, last_page, data, next_page_url: 'https://outside.example/untrusted-next-page' })
}

function login(bearer = token) {
	return Response.json({ token: bearer, expiry: 86400 })
}

function mockFetch() {
	const fetch = vi.fn<(url: URL | string, init?: RequestInit) => Promise<Response>>()
	vi.stubGlobal('fetch', fetch)
	return fetch
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	vi.useRealTimers()
})

describe('AnimeZ indexer', () => {
	it('authenticates, searches for anime movies, and uses trusted URLs for pagination and download', async () => {
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page(
					[
						row({ url: 'https://outside.example/details', download: 'https://outside.example/torrent' }),
						row({
							id: 41,
							file_name: 'Other Movie (2020) [1080p]',
							description: 'Includes a comparison with Fixture Movie',
							info_hash: 'c'.repeat(40),
						}),
						row({
							id: 45,
							file_name: 'Fixture Movie (1998) [1080p]',
							anime: { title: 'Fixture Movie' },
							info_hash: 'f'.repeat(40),
						}),
					],
					1,
					2
				)
			)
			.mockResolvedValueOnce(
				page(
					[
						row({
							id: 43,
							info_hash: 'b'.repeat(40),
							file_name: '',
							release_title: 'Fixture alternate',
							anime: { title: 'Fixture Movie', title_romaji: 'Fixture alternate' },
						}),
						row({
							id: 44,
							info_hash: 'd'.repeat(40),
							file_name: 'Fixture Movie: The Return (2020) [1080p]',
							anime: { title: 'Fixture Movie: The Return' },
						}),
					],
					2
				)
			)
			.mockResolvedValueOnce(new Response('d4:infodee', { headers: { 'Content-Type': 'application/x-bittorrent' } }))
		const service = adapter()
		expect(service.trackers).toEqual(['AnimeZ'])
		const result = await service.search(movie)
		const [auth, authRequest] = fetch.mock.calls[0]
		expect(String(auth)).toBe(`${api}/auth`)
		expect(authRequest?.method).toBe('POST')
		expect(JSON.parse(String(authRequest?.body))).toEqual(credentials)
		const [searchUrl, searchRequest] = fetch.mock.calls[1]
		const query = new URL(String(searchUrl)).searchParams
		expect(query.get('q')).toContain('fixture movie')
		expect(query.get('type')).toBe('anime')
		expect(query.getAll('format[]')).toEqual(['MOVIE'])
		expect(query.has('tmdbid')).toBe(false)
		expect(new Headers(searchRequest?.headers).get('Authorization')).toBe(`Bearer ${token}`)
		expect(result.errors).toEqual([])
		expect(result.releases).toMatchObject([
			{
				tracker: 'AnimeZ',
				name: 'Fixture.Movie.2020.1080p-GROUP',
				size: 131072,
				seeders: 10,
				completed: 20,
				detailsUrl: 'https://animez.to/torrents/42',
				downloadUrl: `${api}/download/42`,
				infoHash: hash,
			},
		])
		expect(result.pages.map(({ tracker }) => tracker)).toEqual(['AnimeZ'])
		const next = await result.pages[0].next()
		expect(next.releases).toMatchObject([{ tracker: 'AnimeZ', name: 'Fixture alternate' }])
		expect(next.next).toBeUndefined()
		const nextUrl = new URL(String(fetch.mock.calls[2][0]))
		expect(nextUrl.origin + nextUrl.pathname).toBe(`${api}/torrents`)
		expect(nextUrl.searchParams.get('page')).toBe('2')
		expect(new Headers(fetch.mock.calls[2][1]?.headers).get('Authorization')).toBe(`Bearer ${token}`)
		expect(new TextDecoder().decode(await service.download(result.releases[0]))).toBe('d4:infodee')
		const [downloadUrl, downloadRequest] = fetch.mock.calls[3]
		expect(String(downloadUrl)).toBe(`${api}/download/42`)
		expect(downloadRequest?.redirect).toBe('manual')
		expect(new Headers(downloadRequest?.headers).get('Authorization')).toBe(`Bearer ${token}`)
		expect(fetch).toHaveBeenCalledTimes(4)
	})

	it('uses explicit season and episode coordinates to narrow title searches', async () => {
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture.Show.S02E03.1080p', format: 'TV' }),
					row({ id: 43, file_name: 'Fixture.Show.S02E04.1080p', format: 'TV', info_hash: 'b'.repeat(40) }),
					row({ id: 44, file_name: 'Fixture.Show.S01E03.1080p', format: 'TV', info_hash: 'c'.repeat(40) }),
					row({
						id: 45,
						file_name: 'Fixture Show - 33-53',
						format: 'TV',
						episode_start: 33,
						episode_end: 53,
						collection_type: 'batch',
						info_hash: 'd'.repeat(40),
					}),
					row({
						id: 46,
						file_name: 'Fixture Show Season 2',
						release_title: 'Fixture Show S02E04',
						format: 'TV',
						info_hash: 'e'.repeat(40),
					}),
					row({
						id: 47,
						file_name: 'Fixture Show - 51-60',
						format: 'TV',
						episode_start: 51,
						episode_end: 60,
						info_hash: 'f'.repeat(40),
					}),
					row({
						id: 48,
						file_name: 'Other Show S02E03',
						format: 'TV',
						anime: { title: 'Other Show' },
						description: 'More for fans of Fixture Show',
						info_hash: '1'.repeat(40),
					}),
					row({
						id: 49,
						file_name: 'Fixture Show: The Next Generation S02E03',
						format: 'TV',
						anime: { title: 'Fixture Show: The Next Generation' },
						info_hash: '2'.repeat(40),
					}),
				])
			)
		const result = await adapter().search({ ...episode, absoluteEpisodes: [35] })
		const query = new URL(String(fetch.mock.calls[1][0])).searchParams
		expect(query.get('q')).toContain('fixture show')
		expect(query.getAll('format[]')).toContain('TV')
		expect(query.has('tvdbid')).toBe(false)
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual(['Fixture Show - 33-53', 'Fixture.Show.S02E03.1080p'])
	})

	it('matches localized titles and common anime filenames using the library aliases', async () => {
		mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({
						file_name: 'Original label S01E03',
						anime: { title: 'Different display title', title_romaji: 'Atelier Lointáin' },
						format: 'TV',
					}),
					row({
						id: 43,
						file_name: '[Group] Atelier Lointain - 03 (1080p) [ABCD1234]',
						format: 'TV',
						info_hash: 'b'.repeat(40),
					}),
					row({
						id: 44,
						file_name: '[Group] Atelier Lointain: The Sequel - 03 (1080p)',
						format: 'TV',
						info_hash: 'c'.repeat(40),
					}),
					row({
						id: 45,
						file_name: 'Atelier Lointain E03',
						format: 'TV',
						info_hash: 'd'.repeat(40),
					}),
				])
			)
		const result = await adapter().search({ ...episode, title: 'The Distant Studio', aliases: ['Atelier Lointain'], season: 1 })
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual([
			'[Group] Atelier Lointain - 03 (1080p) [ABCD1234]',
			'Atelier Lointain E03',
			'Original label S01E03',
		])
	})

	it('uses complete season labels or full absolute episode coverage for series packs', async () => {
		const results = [
			row({ file_name: 'Fixture Show S01-S02', format: 'TV' }),
			row({ id: 43, file_name: 'Fixture Show - 01-24', format: 'TV', episode_start: 1, episode_end: 24, info_hash: 'b'.repeat(40) }),
			row({ id: 44, file_name: 'Fixture Show - 13-24', format: 'TV', episode_start: 13, episode_end: 24, info_hash: 'c'.repeat(40) }),
			row({ id: 45, file_name: 'Fixture Show S02 Complete', format: 'TV', collection_type: 'complete', info_hash: 'd'.repeat(40) }),
			row({ id: 46, file_name: 'Fixture Show S01E01', format: 'TV', info_hash: 'e'.repeat(40) }),
			row({ id: 47, file_name: 'Fixture Show Next Series Complete', format: 'TV', info_hash: 'f'.repeat(40) }),
		]
		const fetch = mockFetch().mockResolvedValueOnce(login()).mockResolvedValueOnce(page(results))
		const found = await adapter().search({
			kind: 'show',
			title: episode.title,
			year: null,
			tvdbId: 12,
			seasons: [1, 2],
			absoluteEpisodes: Array.from({ length: 24 }, (_, index) => index + 1),
		})
		expect(found.errors).toEqual([])
		expect(found.releases.map(({ name }) => name)).toEqual(['Fixture Show - 01-24', 'Fixture Show S01-S02'])
		expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get('q')).toContain('fixture show')
	})

	it('requires the edited query terms to appear in the release details', async () => {
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture Show S02E03 1080p-GROUP', format: 'TV' }),
					row({
						id: 43,
						file_name: 'Fixture Show S02E03 720p-GROUP',
						description: 'This edition was sourced from 1080p',
						format: 'TV',
						info_hash: 'b'.repeat(40),
					}),
					row({
						id: 44,
						file_name: 'Other Show S02E03 1080p-GROUP',
						description: 'More from the creators of Fixture Show',
						format: 'TV',
						info_hash: 'c'.repeat(40),
					}),
				])
			)
		const result = await adapter().search(episode, '1080p GROUP')
		expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get('q')).toContain('1080p group')
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual(['Fixture Show S02E03 1080p-GROUP'])
	})

	it('matches first-season batch ranges without explicit season and episode tags', async () => {
		mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture Show - 02-04', format: 'TV', episode_start: 2, episode_end: 4, collection_type: 'batch' }),
					row({
						id: 43,
						file_name: 'Fixture Show - 05-09',
						format: 'TV',
						episode_start: 5,
						episode_end: 9,
						info_hash: 'b'.repeat(40),
					}),
				])
			)
		const result = await adapter().search({ ...episode, season: 1 })
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual(['Fixture Show - 02-04'])
	})

	it('requires later-season releases to identify the episode when there is no absolute numbering match', async () => {
		mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture Show S02E03', format: 'TV' }),
					row({
						id: 43,
						file_name: 'Fixture Show - 03 (1080p)',
						format: 'TV',
						episode_start: 3,
						episode_end: 3,
						info_hash: 'b'.repeat(40),
					}),
				])
			)
		const result = await adapter().search(episode)
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual(['Fixture Show S02E03'])
	})

	it('matches season packs by both title and season', async () => {
		mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture Show S02 1080p', format: 'TV', collection_type: 'batch' }),
					row({
						id: 43,
						file_name: 'Fixture Show S03 1080p',
						format: 'TV',
						info_hash: 'b'.repeat(40),
					}),
					row({
						id: 44,
						file_name: 'Different Show S02 1080p',
						description: 'Includes references to Fixture Show',
						format: 'TV',
						info_hash: 'c'.repeat(40),
					}),
				])
			)
		const result = await adapter().search({ kind: 'season', title: episode.title, tvdbId: episode.tvdbId, year: null, season: 2 })
		expect(result.errors).toEqual([])
		expect(result.releases.map(({ name }) => name)).toEqual(['Fixture Show S02 1080p'])
	})

	it('refreshes an expired bearer token once and retries the original search', async () => {
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(new Response('Unauthenticated', { status: 401 }))
			.mockResolvedValueOnce(login('new-animez-bearer-fixture'))
			.mockResolvedValueOnce(page([row()]))
		const result = await adapter().search(movie)
		expect(result.errors).toEqual([])
		expect(result.releases).toHaveLength(1)
		expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
			'/api/v1/jackett/auth',
			'/api/v1/jackett/torrents',
			'/api/v1/jackett/auth',
			'/api/v1/jackett/torrents',
		])
		expect(new Headers(fetch.mock.calls[1][1]?.headers).get('Authorization')).toBe(`Bearer ${token}`)
		expect(new Headers(fetch.mock.calls[3][1]?.headers).get('Authorization')).toBe('Bearer new-animez-bearer-fixture')
	})

	it('backs off after HTTP 429 and reuses the bearer token when retrying', async () => {
		vi.useFakeTimers()
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(new Response('Too Many Attempts', { status: 429, headers: { 'Retry-After': '20' } }))
			.mockResolvedValueOnce(page([row()]))
		const service = adapter()
		expect((await service.search(movie)).errors).toMatchObject([{ tracker: 'AnimeZ', message: expect.stringContaining('20 seconds') }])
		await vi.advanceTimersByTimeAsync(5000)
		expect((await service.search(movie)).errors).toMatchObject([{ tracker: 'AnimeZ', message: expect.stringContaining('15 seconds') }])
		expect(fetch).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(15000)
		expect((await service.search(movie)).releases).toMatchObject([{ tracker: 'AnimeZ' }])
		expect(fetch).toHaveBeenCalledTimes(3)
		expect(new Headers(fetch.mock.calls[2][1]?.headers).get('Authorization')).toBe(`Bearer ${token}`)
	})

	it('skips cross-seed searches for existing AnimeZ copies and filters known hashes', async () => {
		const fetch = mockFetch()
			.mockResolvedValueOnce(login())
			.mockResolvedValueOnce(
				page([
					row({ file_name: 'Fixture.Show.S02E03.1080p', format: 'TV' }),
					row({ id: 43, file_name: 'Fixture.Show.S02E03.1080p', format: 'TV', info_hash: 'b'.repeat(40) }),
					row({
						id: 44,
						file_name: 'Other.Show.S02E03.1080p',
						description: 'A recommendation for fans of Fixture Show',
						format: 'TV',
						info_hash: 'c'.repeat(40),
					}),
				])
			)
		const service = adapter()
		const source: CrossSeedSource = { hash, name: 'Fixture.Show.S02E03.1080p', size: 131070, trackerHosts: [] }
		for (const host of ['announce.animez.to', 'tracker.animetorrents.me', 'animetorrents.com']) {
			expect(service.canCrossSeedTo('AnimeZ', [host])).toBe(false)
		}
		const skipped = await service.searchCrossSeed({ ...source, trackerHosts: ['announce.animez.to'] })
		expect(skipped.releases).toEqual([])
		expect(fetch).not.toHaveBeenCalled()
		const found = await service.searchCrossSeed(source)
		expect(found.releases).toMatchObject([{ tracker: 'AnimeZ', infoHash: 'b'.repeat(40), sizeDifference: 2 }])
	})

	it('reports authentication failures without including credentials in errors or logs', async () => {
		const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
		const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
		mockFetch().mockResolvedValueOnce(Response.json({ message: credentials.password }, { status: 401 }))
		const found = await adapter().search(movie)
		expect(found.releases).toEqual([])
		expect(found.errors).toMatchObject([{ tracker: 'AnimeZ', message: expect.any(String) }])
		const logs = [JSON.stringify(found.errors), ...stdout.mock.calls.flat(), ...stderr.mock.calls.flat()].join('')
		for (const value of Object.values(credentials)) {
			expect(logs).not.toContain(value)
		}
	})
})
