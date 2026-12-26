// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiscoverQuery } from '../src/types/library-discover.ts'
import { createMediaProviders } from './media-providers.ts'

const movie = { id: 21, title: 'The Arrival', original_title: 'L’Arrivée', release_date: '2021-12-03', poster_path: '/arrival.jpg' }
const tvdbArtwork = 'https://artworks.thetvdb.com/banners/v4/series/67/posters'
const searchResult = {
	tvdb_id: '67',
	id: 'series-67',
	name: 'Test Show',
	year: '2016',
	slug: 'test-show',
	aliases: ['Another Name'],
	image_url: `${tvdbArtwork}/show.jpg`,
	thumbnail: `${tvdbArtwork}/show_t.jpg`,
}

function episode(id: number, seasonNumber: number, number: number, aired: string | null) {
	return { id, seasonNumber, number, name: `Episode ${number}`, aired }
}

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe('TMDB discovery feeds', () => {
	it.each([
		{ feed: 'trending', kind: 'movie', period: 'day', path: '/3/trending/movie/day', country: null, monetization: null },
		{ feed: 'trending', kind: 'show', period: 'week', path: '/3/trending/tv/week', country: null, monetization: null },
		{ feed: 'streaming', kind: 'movie', period: 'day', path: '/3/discover/movie', country: 'FR', monetization: 'flatrate' },
		{ feed: 'streaming', kind: 'show', period: 'week', path: '/3/discover/tv', country: 'FR', monetization: 'flatrate' },
		{ feed: 'on-tv', kind: 'show', period: 'day', path: '/3/tv/on_the_air', country: null, monetization: null },
		{ feed: 'rent', kind: 'movie', period: 'week', path: '/3/discover/movie', country: 'FR', monetization: 'rent' },
	] as const)('uses the official $path feed for $kind', async ({ feed, kind, period, path, country, monetization }) => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			expect(url.origin).toBe('https://api.themoviedb.org')
			expect(url.pathname).toBe(path)
			expect(url.searchParams.get('page')).toBe('2')
			expect(url.searchParams.get('watch_region')).toBe(country)
			expect(url.searchParams.get('with_watch_monetization_types')).toBe(monetization)
			expect(url.searchParams.get('sort_by')).toBe(country ? 'popularity.desc' : null)
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tmdb-token')
			return Response.json({ page: 2, total_pages: 8, results: [] })
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token', QWB_TMDB_RELEASE_REGION: 'fr' })
		const region = country === null ? 'CA' : undefined
		await expect(tmdb?.discover?.({ feed, kind, period, page: 2, region })).resolves.toEqual({
			page: 2,
			totalPages: 8,
			region: country,
			items: [],
		})
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('uses the requested country for regional feeds and rejects malformed countries', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			expect(url.searchParams.get('watch_region')).toBe('CA')
			return Response.json({ page: 1, total_pages: 0, results: [] })
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token', QWB_TMDB_RELEASE_REGION: 'FR' })
		const query: DiscoverQuery = { feed: 'streaming', kind: 'movie', period: 'day', page: 1, region: ' ca ' }

		await expect(tmdb?.discover?.(query)).resolves.toMatchObject({ region: 'CA' })
		await expect(tmdb?.discover?.({ ...query, feed: 'rent' })).resolves.toMatchObject({ region: 'CA' })
		await expect(tmdb?.discover?.({ ...query, region: 'Canada' })).rejects.toThrow('Invalid TMDB watch region')
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('gets a normalized and deduplicated list of available TMDB watch regions', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			expect(url.href).toBe('https://api.themoviedb.org/3/watch/providers/regions')
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tmdb-token')
			return Response.json({
				results: [
					{ iso_3166_1: 'US', english_name: 'United States of America', native_name: 'United States' },
					{ iso_3166_1: ' ca ', english_name: 'Canada' },
					{ iso_3166_1: 'CA', english_name: 'Duplicate' },
					null,
					{ iso_3166_1: 'DE', english_name: '', native_name: 'Deutschland' },
					{ iso_3166_1: 'FR' },
					{ iso_3166_1: 'INVALID', english_name: 'Invalid country' },
				],
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })
		const regions = [
			{ code: 'CA', name: 'Canada' },
			{ code: 'DE', name: 'Deutschland' },
			{ code: 'US', name: 'United States of America' },
		]

		await expect(Promise.all([tmdb?.watchRegions?.(), tmdb?.watchRegions?.()])).resolves.toEqual([regions, regions])
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('preserves TMDB ordering, normalizes show metadata and skips malformed or adult items', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			expect(url.searchParams.get('watch_region')).toBe('US')
			return Response.json({
				page: 1,
				total_pages: 800,
				results: [
					{ id: 25, name: 'Épisode en cours', poster_path: '/series.webp', first_air_date: '2024-02-29' },
					{ id: 0, name: 'Invalid ID' },
					{ id: 38, name: 'Invalid adult title', adult: true },
					null,
					{
						id: 7,
						original_name: 'Older Series',
						poster_path: 'https://outside.example/poster.jpg',
						first_air_date: '2025-02-29',
					},
				],
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })
		await expect(tmdb?.discover?.({ feed: 'streaming', kind: 'show', period: 'day', page: 1 })).resolves.toEqual({
			page: 1,
			totalPages: 500,
			region: 'US',
			items: [
				{
					id: 25,
					kind: 'show',
					title: 'Épisode en cours',
					posterUrl: 'https://image.tmdb.org/t/p/w154/series.webp',
					year: 2024,
					tmdbUrl: 'https://www.themoviedb.org/tv/25',
				},
				{
					id: 7,
					kind: 'show',
					title: 'Older Series',
					posterUrl: null,
					year: null,
					tmdbUrl: 'https://www.themoviedb.org/tv/7',
				},
			],
		})
	})

	it('normalizes movie listings and checks TMDB returned the requested page', async () => {
		const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ page: 1, total_pages: 2, results: [movie] })))
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })
		const query: DiscoverQuery = { feed: 'trending', kind: 'movie', period: 'week', page: 1 }
		await expect(tmdb?.discover?.(query)).resolves.toEqual({
			page: 1,
			totalPages: 2,
			region: null,
			items: [
				{
					id: 21,
					kind: 'movie',
					title: 'The Arrival',
					year: 2021,
					posterUrl: 'https://image.tmdb.org/t/p/w154/arrival.jpg',
					tmdbUrl: 'https://www.themoviedb.org/movie/21',
				},
			],
		})
		await expect(tmdb?.discover?.({ ...query, page: 2 })).rejects.toThrow('TMDB returned an invalid discovery page')
	})
})

describe('media providers', () => {
	it('shares the official TMDB external IDs request when resolving the same TV show', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			expect(url.href).toBe('https://api.themoviedb.org/3/tv/40008/external_ids')
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tmdb-token')
			return Response.json({ id: 40008, tvdb_id: 67 })
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })

		await expect(Promise.all([tmdb?.seriesTvdbId?.(40008), tmdb?.seriesTvdbId?.(40008)])).resolves.toEqual([67, 67])
		expect(fetch).toHaveBeenCalledTimes(1)
		await expect(tmdb?.seriesTvdbId?.(0)).rejects.toThrow('Invalid metadata provider ID')
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('omits missing TVDB IDs while rejecting invalid TMDB external ID replies and access errors', async () => {
		const fetch = vi.fn()
		fetch.mockResolvedValueOnce(Response.json({ id: 1, tvdb_id: null }))
		fetch.mockResolvedValueOnce(Response.json({ id: 2, tvdb_id: -1 }))
		fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
		fetch.mockResolvedValueOnce(Response.json({ id: 9, tvdb_id: 67 }))
		fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
		fetch.mockResolvedValueOnce(Response.json({ id: 5, tvdb_id: 67 }))
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })

		await expect(tmdb?.seriesTvdbId?.(1)).resolves.toBeUndefined()
		await expect(tmdb?.seriesTvdbId?.(2)).resolves.toBeUndefined()
		await expect(tmdb?.seriesTvdbId?.(3)).resolves.toBeUndefined()
		await expect(tmdb?.seriesTvdbId?.(4)).rejects.toThrow('TMDB returned invalid TV external IDs')
		await expect(tmdb?.seriesTvdbId?.(5)).rejects.toMatchObject({ status: 401 })
		await expect(tmdb?.seriesTvdbId?.(5)).resolves.toBe(67)
	})

	it('reuses TMDB’s TVDB ID cache until the distinct successful and missing TTLs expire', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(0)
		const fetch = vi.fn()
		fetch.mockResolvedValueOnce(Response.json({ id: 1, tvdb_id: 67 }))
		fetch.mockResolvedValueOnce(Response.json({ id: 2, tvdb_id: null }))
		fetch.mockResolvedValueOnce(Response.json({ id: 2, tvdb_id: 68 }))
		fetch.mockResolvedValueOnce(Response.json({ id: 1, tvdb_id: 69 }))
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })

		await expect(tmdb?.seriesTvdbId?.(1)).resolves.toBe(67)
		await expect(tmdb?.seriesTvdbId?.(2)).resolves.toBeUndefined()
		await expect(tmdb?.seriesTvdbId?.(2)).resolves.toBeUndefined()
		expect(fetch).toHaveBeenCalledTimes(2)

		now.mockReturnValue(10 * 60 * 1000)
		await expect(tmdb?.seriesTvdbId?.(1)).resolves.toBe(67)
		await expect(tmdb?.seriesTvdbId?.(2)).resolves.toBe(68)
		expect(fetch).toHaveBeenCalledTimes(3)

		now.mockReturnValue(24 * 60 * 60 * 1000)
		await expect(tmdb?.seriesTvdbId?.(1)).resolves.toBe(69)
		expect(fetch).toHaveBeenCalledTimes(4)
	})

	it('uses a server-side TMDB bearer token and includes the year with the search', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tmdb-token')
			if (url.pathname === '/3/movie/21') {
				return Response.json({ ...movie, imdb_id: 'TT0000456' })
			}
			expect(url.href).toBe('https://api.themoviedb.org/3/search/movie?query=The+Arrival&year=2021')
			return Response.json({ results: [movie] })
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb, tvdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })
		const candidate = {
			id: 21,
			title: 'The Arrival',
			year: 2021,
			slug: null,
			aliases: ['L’Arrivée'],
			posterUrl: 'https://image.tmdb.org/t/p/w154/arrival.jpg',
		}
		expect(tvdb).toBeUndefined()
		await expect(tmdb?.search('The Arrival', 2021)).resolves.toEqual([candidate])
		await expect(tmdb?.title(21)).resolves.toEqual({ ...candidate, imdbId: 'tt0000456' })
	})

	it('composes decomposed movie query accents for TMDB and keeps the original title alias', async () => {
		const originalTitle = 'Pourris gâtés'
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			expect(url.pathname).toBe('/3/search/movie')
			expect(url.searchParams.get('query')).toBe(originalTitle)
			expect(url.searchParams.get('year')).toBe('2021')
			return Response.json({
				results: [{ id: 671043, title: 'Spoiled Brats', original_title: originalTitle, release_date: '2021-09-15' }],
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })

		await expect(tmdb?.search(originalTitle.normalize('NFD'), 2021)).resolves.toEqual([
			{ id: 671043, title: 'Spoiled Brats', year: 2021, slug: null, aliases: [originalTitle], posterUrl: null },
		])
	})

	it('marks missing or non-CDN TMDB poster references as unavailable', async () => {
		const paths = [null, '//outside.example/poster.jpg', '/../poster.jpg', '/poster.jpg?api_key=fixture-key', '/poster.svg']
		const results = paths.map((poster_path, index) => ({ ...movie, id: index + 1, poster_path }))
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementation(() => Promise.resolve(Response.json({ results })))
		)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })

		expect((await tmdb?.search('The Arrival'))?.map(({ posterUrl }) => posterUrl)).toEqual(paths.map(() => null))
	})

	it('prefers the selected region’s digital release date and falls back to the primary date', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			expect(url.pathname).toBe('/3/movie/21')
			expect(url.searchParams.get('append_to_response')).toBe('release_dates')
			return Response.json({
				...movie,
				release_dates: {
					results: [
						{ iso_3166_1: 'US', release_dates: [{ type: 4, release_date: '2022-01-02T00:00:00.000Z' }] },
						{
							iso_3166_1: 'FR',
							release_dates: [
								{ type: 3, release_date: '2021-12-03T00:00:00.000Z' },
								{ type: 4, release_date: '2022-02-05T00:00:00.000Z' },
							],
						},
					],
				},
			})
		})
		vi.stubGlobal('fetch', fetch)
		const provider = (region: string) => createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token', QWB_TMDB_RELEASE_REGION: region }).tmdb
		await expect(provider('FR')?.movieRelease?.(21)).resolves.toMatchObject({
			releaseDate: '2022-02-05',
			releaseRegion: 'FR',
			releaseType: 'Digital',
		})
		await expect(provider('GB')?.movieRelease?.(21)).resolves.toMatchObject({ releaseDate: movie.release_date })
	})

	it('reuses TVDB login, renews an expired token, and reads all official episode pages', async () => {
		let logins = 0
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			expect(url.origin).toBe('https://api4.thetvdb.com')
			const headers = new Headers(init.headers)
			if (url.pathname === '/v4/login') {
				logins += 1
				expect(init.method).toBe('POST')
				expect(headers.get('Content-Type')).toBe('application/json')
				expect(init.body).toBe(JSON.stringify({ apikey: 'tvdb-key', pin: 'tvdb-pin' }))
				return Response.json({ data: { token: `tvdb-token-${logins}` } })
			}
			if (url.pathname === '/v4/search') {
				expect(url.searchParams.get('type')).toBe('series')
				expect(headers.get('Authorization')).toBe('Bearer tvdb-token-1')
				return Response.json({ data: [searchResult] })
			}
			if (url.pathname === '/v4/series/67') {
				return Response.json({
					data: { id: 67, name: 'Test Show', firstAired: '2016-01-02', slug: 'test-show', image: `${tvdbArtwork}/show.jpg` },
				})
			}
			expect(url.pathname).toBe('/v4/series/67/episodes/official')
			if (headers.get('Authorization') === 'Bearer tvdb-token-1') {
				return new Response(null, { status: 401 })
			}
			if (url.searchParams.get('page') === '0') {
				return Response.json({
					data: { episodes: [episode(1, 0, 1, null), episode(2, 1, 1, '2016-01-02')] },
					links: { total_items: 3, next: 'https://api4.thetvdb.com/v4/series/67/episodes/official?page=1' },
				})
			}
			expect(url.searchParams.get('page')).toBe('1')
			return Response.json({ data: { episodes: [episode(3, 1, 2, '2026-02-31')] }, links: { total_items: 3, next: null } })
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key', TVDB_PIN: 'tvdb-pin' })
		const candidate = {
			id: 67,
			title: 'Test Show',
			year: 2016,
			slug: 'test-show',
			aliases: ['Another Name'],
			posterUrl: `${tvdbArtwork}/show_t.jpg`,
		}
		await expect(tvdb?.search('Test Show')).resolves.toEqual([candidate])
		await expect(tvdb?.title(67)).resolves.toMatchObject({
			id: 67,
			title: 'Test Show',
			year: 2016,
			posterUrl: `${tvdbArtwork}/show.jpg`,
		})
		await expect(tvdb?.episodes?.(67)).resolves.toEqual([
			{ id: 1, season: 0, number: 1, title: 'Episode 1', airDate: null },
			{ id: 2, season: 1, number: 1, title: 'Episode 1', airDate: '2016-01-02' },
			{ id: 3, season: 1, number: 2, title: 'Episode 2', airDate: null },
		])
		expect(logins).toBe(2)
	})

	it('keeps unique TMDB and IMDb IDs from TVDB series search and detail records', async () => {
		const tmdb = { sourceName: 'TheMovieDB.com', id: '40008' }
		const imdb = { sourceName: 'IMDB', id: '2243973' }
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			switch (url.pathname) {
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-token' } })
				case '/v4/search':
					return Response.json({
						data: [
							{
								...searchResult,
								remote_ids: [tmdb, { ...tmdb, id: 40008 }, imdb],
								remoteIds: [{ ...imdb, id: 'tt2243973' }],
							},
							{
								...searchResult,
								tvdb_id: 68,
								remote_ids: [tmdb, imdb],
								remoteIds: [
									{ ...tmdb, id: '40009' },
									{ ...imdb, id: 'tt7654321' },
								],
							},
							{
								...searchResult,
								tvdb_id: 69,
								remote_ids: [
									{ ...tmdb, id: '0' },
									{ ...tmdb, id: '../40008' },
									{ ...imdb, id: '0' },
									{ ...imdb, id: 'tt2243973/' },
								],
							},
						],
					})
				case '/v4/series/67':
					return Response.json({
						data: { id: 67, name: 'Test Show', remoteIds: [tmdb, { sourceName: 'IMDb.com', id: 'tt2243973' }] },
					})
				default:
					throw new Error(`Unexpected TVDB path: ${url.pathname}`)
			}
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		expect((await tvdb?.search('Test Show'))?.map(({ tmdbId, imdbId }) => [tmdbId, imdbId])).toEqual([
			[40008, 'tt2243973'],
			[undefined, undefined],
			[undefined, undefined],
		])
		await expect(tvdb?.title(67)).resolves.toMatchObject({ id: 67, tmdbId: 40008, imdbId: 'tt2243973' })
	})

	it('shares the short TVDB extended lookup and validates the returned series ID', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			expect(url.searchParams.get('short')).toBe('true')
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tvdb-token')
			expect(['/v4/series/67/extended', '/v4/series/68/extended']).toContain(url.pathname)
			return Response.json({
				data: { id: 67, remoteIds: [{ sourceName: 'TheMovieDB.com', id: '40008' }] },
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		await expect(Promise.all([tvdb?.seriesTmdbId?.(67), tvdb?.seriesTmdbId?.(67)])).resolves.toEqual([40008, 40008])
		expect(fetch).toHaveBeenCalledTimes(2)
		await expect(tvdb?.seriesTmdbId?.(68)).rejects.toThrow('TVDB returned an invalid series record')
	})

	it('reads and caches the TVDB language choices using their normalized IDs', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(0)
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			expect(url.pathname).toBe('/v4/languages')
			return Response.json({
				data: [
					{ id: ' pt ', name: 'Portuguese' },
					{ id: 'FRA', name: 'French' },
					{ id: 'fra', name: 'Duplicate' },
					{ id: 'zhtw', nativeName: '繁體中文' },
					{ id: '../series', name: 'Invalid' },
				],
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		const entries = [
			{ id: 'fra', name: 'French' },
			{ id: 'pt', name: 'Portuguese' },
			{ id: 'zhtw', name: '繁體中文' },
		]
		await expect(Promise.all([tvdb?.languages?.(), tvdb?.languages?.()])).resolves.toEqual([entries, entries])
		await expect(tvdb?.languages?.()).resolves.toEqual(entries)
		expect(fetch).toHaveBeenCalledTimes(2)
		now.mockReturnValue(7 * 24 * 60 * 60 * 1000)
		await expect(tvdb?.languages?.()).resolves.toEqual(entries)
		expect(fetch).toHaveBeenCalledTimes(3)
	})

	it('localizes a TVDB series title while preserving its original alias and base metadata', async () => {
		const record = {
			id: 67,
			name: 'Test Show',
			aliases: [{ name: 'Alternate name' }],
			firstAired: '2016-01-02',
			slug: 'test-show',
			image: `${tvdbArtwork}/show.jpg`,
		}
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			switch (url.pathname) {
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-token' } })
				case '/v4/series/67':
					return Response.json({ data: record })
				case '/v4/series/67/translations/fra':
					return Response.json({ data: { language: 'fra', name: 'Série de test', aliases: ['Titre alternatif', record.name] } })
				case '/v4/series/67/translations/jpn':
					return new Response(null, { status: 404 })
				default:
					throw new Error(`Unexpected TVDB path: ${url.pathname}`)
			}
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		const original = {
			id: 67,
			title: record.name,
			aliases: ['Alternate name'],
			year: 2016,
			slug: record.slug,
			posterUrl: record.image,
		}
		await expect(tvdb?.title(67, ' FRA ')).resolves.toEqual({
			...original,
			title: 'Série de test',
			aliases: ['Alternate name', 'Test Show', 'Titre alternatif'],
		})
		await expect(tvdb?.title(67, 'jpn')).resolves.toEqual(original)
		fetch.mockClear()
		await expect(tvdb?.title(67, '..')).rejects.toThrow('Invalid TVDB language ID')
		await expect(tvdb?.episodes?.(67, 'fra?page=1')).rejects.toThrow('Invalid TVDB language ID')
		expect(fetch).not.toHaveBeenCalled()
	})

	it('merges localized episode pages into the complete official catalog by episode ID', async () => {
		const original = [
			{ ...episode(101, 0, 1, null), name: 'Special Episode' },
			{ ...episode(102, 1, 1, '2016-01-02'), name: 'The Departure' },
			{ ...episode(103, 1, 2, '2016-01-09'), name: 'The Return' },
		]
		const pages = new Map([
			[
				'/v4/series/67/episodes/official?page=0',
				{ data: { episodes: original.slice(0, 2) }, links: { total_items: 3, next: '?page=1' } },
			],
			['/v4/series/67/episodes/official?page=1', { data: { episodes: original.slice(2) }, links: { total_items: 3, next: null } }],
			[
				'/v4/series/67/episodes/official/fra?page=0',
				{
					data: { episodes: [{ id: 102, seasonNumber: 8, number: 9, aired: '2026-01-01', name: 'Le départ' }] },
					links: { total_items: 2, next: '?page=1' },
				},
			],
			[
				'/v4/series/67/episodes/official/fra?page=1',
				{ data: { series: { episodes: [{ id: 103, name: '  ' }] } }, links: { total_items: 2, next: null } },
			],
		])
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			const page = pages.get(`${url.pathname}${url.search}`)
			expect(page).toBeDefined()
			return Response.json(page)
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		const [translated, base] = await Promise.all([tvdb?.episodes?.(67, 'fra'), tvdb?.episodes?.(67)])
		expect(base).toEqual([
			{ id: 101, season: 0, number: 1, title: 'Special Episode', airDate: null },
			{ id: 102, season: 1, number: 1, title: 'The Departure', airDate: '2016-01-02' },
			{ id: 103, season: 1, number: 2, title: 'The Return', airDate: '2016-01-09' },
		])
		expect(translated).toEqual([base?.[0], { ...base?.[1], title: 'Le départ', aliases: ['The Departure'] }, base?.[2]])
		expect(fetch).toHaveBeenCalledTimes(5)
	})

	it('uses the series original language, reusing native names and preferring original translations over marked fallback text', async () => {
		const payloads = new Map<string, unknown>([
			['/v4/login', { data: { token: 'tvdb-token' } }],
			['/v4/series/67', { data: { id: 67, name: 'お話', originalLanguage: 'jpn' } }],
			['/v4/series/68', { data: { id: 68, name: 'Another story', language: 'eng', originalLanguage: 'jpn' } }],
			['/v4/series/68/translations/jpn', { data: { name: '別のお話', language: 'jpn' } }],
			[
				'/v4/series/67/episodes/official',
				{
					data: {
						series: { originalLanguage: 'jpn' },
						episodes: [{ ...episode(101, 1, 1, null), name: '第一話' }],
					},
				},
			],
			[
				'/v4/series/68/episodes/official',
				{
					data: {
						series: { originalLanguage: 'jpn' },
						episodes: [{ ...episode(102, 1, 1, null), name: 'First episode', language: 'eng' }],
					},
				},
			],
			['/v4/series/68/episodes/official/jpn', { data: { episodes: [{ id: 102, name: '第一話' }] } }],
		])
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			const payload = payloads.get(url.pathname)
			expect(payload).toBeDefined()
			return Response.json(payload)
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.title(67)).resolves.toMatchObject({ title: 'お話' })
		await expect(tvdb?.episodes?.(67)).resolves.toEqual([{ id: 101, season: 1, number: 1, airDate: null, title: '第一話' }])
		expect(fetch).toHaveBeenCalledTimes(3)
		await expect(tvdb?.title(68)).resolves.toMatchObject({ title: '別のお話', aliases: ['Another story'] })
		await expect(tvdb?.episodes?.(68)).resolves.toEqual([
			{ id: 102, season: 1, number: 1, airDate: null, title: '第一話', aliases: ['First episode'] },
		])
	})

	it('uses the season filter for every official page and accepts season zero', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			expect(url.pathname).toBe('/v4/series/67/episodes/official')
			expect(url.searchParams.get('season')).toBe('0')
			const first = url.searchParams.get('page') === '0'
			return Response.json({
				data: { series: { originalLanguage: 'eng' }, episodes: [first ? episode(101, 0, 1, null) : episode(102, 0, 2, null)] },
				links: { total_items: 2, next: first ? '?page=1' : null },
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.episodes?.(67, undefined, 0)).resolves.toMatchObject([
			{ id: 101, season: 0, number: 1 },
			{ id: 102, season: 0, number: 2 },
		])
		expect(fetch).toHaveBeenCalledTimes(3)
	})

	it('translates only episodes in the scoped season and falls back when a translation is missing', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			switch (url.pathname) {
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-token' } })
				case '/v4/series/67/episodes/official': {
					expect(url.searchParams.get('season')).toBe('2')
					return Response.json({
						data: {
							series: { originalLanguage: 'eng' },
							episodes: [
								{ ...episode(101, 2, 1, '2016-01-02'), name: 'Departure' },
								{ ...episode(102, 2, 2, null), name: 'Return' },
							],
						},
					})
				}
				case '/v4/episodes/101/translations/fra':
					return Response.json({ data: { name: 'Le départ' } })
				case '/v4/episodes/102/translations/fra':
					return new Response(null, { status: 404 })
				default:
					throw new Error(`Unexpected TVDB path: ${url.pathname}`)
			}
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.episodes?.(67, 'fra', 2)).resolves.toEqual([
			{ id: 101, season: 2, number: 1, airDate: '2016-01-02', title: 'Le départ', aliases: ['Departure'] },
			{ id: 102, season: 2, number: 2, airDate: null, title: 'Return' },
		])
		expect(fetch).toHaveBeenCalledTimes(4)
	})

	it('rejects invalid seasons and scoped pages with wrong-season or incomplete results', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			return Response.json({ data: { episodes: [episode(101, 2, 1, null)] }, links: { total_items: 2, next: null } })
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.episodes?.(67, undefined, -1)).rejects.toThrow('Invalid TVDB season')
		expect(fetch).not.toHaveBeenCalled()
		await expect(tvdb?.episodes?.(67, undefined, 0)).rejects.toThrow('outside the requested season')
		await expect(tvdb?.episodes?.(67, undefined, 2)).rejects.toThrow('incomplete episode catalog')
	})

	it('uses official names when the localized episode catalog is missing but rejects failed or invalid pages', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			switch (url.pathname) {
				case '/v4/login':
					return Response.json({ data: { token: 'tvdb-token' } })
				case '/v4/series/67/episodes/official':
					return Response.json({ data: { episodes: [episode(1, 1, 1, null)] } })
				case '/v4/series/67/episodes/official/fra':
					return new Response(null, { status: 404 })
				case '/v4/series/67/episodes/official/jpn':
					return new Response(null, { status: 503 })
				case '/v4/series/67/episodes/official/ita':
					return Response.json({ data: { episodes: [{ id: 1, name: 'Episodio 1' }] }, links: { next: '?page=2' } })
				default:
					throw new Error(`Unexpected TVDB path: ${url.pathname}`)
			}
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.episodes?.(67, 'fra')).resolves.toEqual([{ id: 1, season: 1, number: 1, title: 'Episode 1', airDate: null }])
		await expect(tvdb?.episodes?.(67, 'jpn')).rejects.toMatchObject({ status: 503 })
		await expect(tvdb?.episodes?.(67, 'ita')).rejects.toThrow('invalid episode pagination')
	})

	it('uses safe TVDB fallback images and ignores external or credential-bearing URLs', async () => {
		const images = [
			'/banners/posters/67.jpg',
			'http://artworks.thetvdb.com/banners/posters/67.jpg',
			'https://artworks.thetvdb.com.example/banners/posters/67.jpg',
			'https://user:secret@artworks.thetvdb.com/banners/posters/67.jpg',
			`${tvdbArtwork}/show.jpg?api_key=fixture-key`,
		]
		vi.stubGlobal(
			'fetch',
			vi.fn((url: URL) =>
				Promise.resolve(
					url.pathname === '/v4/login'
						? Response.json({ data: { token: 'tvdb-token' } })
						: Response.json({
								data: images.map((image_url, index) => ({
									...searchResult,
									tvdb_id: index + 1,
									image_url,
									thumbnail: 'https://outside.example/poster.jpg',
								})),
							})
				)
			)
		)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		expect((await tvdb?.search('Test Show'))?.map(({ posterUrl }) => posterUrl)).toEqual([
			'https://artworks.thetvdb.com/banners/posters/67.jpg',
			null,
			null,
			null,
			null,
		])
	})

	it('shares the TVDB base record between concurrent title and header requests', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			expect(url.href).toBe('https://api4.thetvdb.com/v4/series/67')
			expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tvdb-token')
			return Response.json({
				data: {
					id: 67,
					name: 'Test Show',
					image: '/banners/v4/series/67/posters/show.jpg',
					firstAired: '2016-01-02',
					lastAired: '2019-10-24',
					status: { name: 'Ended' },
				},
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		const [candidate, header] = await Promise.all([tvdb?.title(67), tvdb?.showHeader?.(67)])
		expect(candidate).toMatchObject({ title: 'Test Show', year: 2016, posterUrl: `${tvdbArtwork}/show.jpg`, showStatus: 'ended' })
		expect(header).toEqual({
			startYear: 2016,
			endYear: 2019,
			status: 'ended',
			posterUrl: `${tvdbArtwork}/show.jpg`,
		})
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it.each([
		['Continuing', 'continuing'],
		['Upcoming', 'upcoming'],
		['Unknown status name', 'unknown'],
	])('retains the TVDB title status %s without another API request', async (name, showStatus) => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			expect(url.pathname).toBe('/v4/series/67')
			return Response.json({ data: { id: 67, name: 'Test Show', status: { name } } })
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		await expect(tvdb?.title(67)).resolves.toMatchObject({ showStatus })
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('leaves the end year open for a continuing show and ignores an unsafe poster URL', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn((url: URL) =>
				Promise.resolve(
					url.pathname === '/v4/login'
						? Response.json({ data: { token: 'tvdb-token' } })
						: Response.json({
								data: {
									id: 67,
									year: '2016',
									firstAired: '2017-02-31',
									lastAired: '2026-10-24',
									status: { name: 'Continuing' },
									image: `${tvdbArtwork}/show.jpg?key=fixture`,
								},
							})
				)
			)
		)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })

		await expect(tvdb?.showHeader?.(67)).resolves.toEqual({
			startYear: 2016,
			endYear: null,
			status: 'continuing',
			posterUrl: null,
		})
		await expect(tvdb?.showHeader?.(68)).rejects.toThrow('invalid series record')
	})

	it('rejects an incomplete TVDB episode catalog and omits the PIN when unused', async () => {
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response>().mockImplementation((url, init) => {
			if (url.pathname === '/v4/login') {
				expect(init.body).toBe(JSON.stringify({ apikey: 'tvdb-key' }))
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			return Response.json({ data: { episodes: [episode(1, 1, 1, '2016-01-02')] }, links: { next: null, total_items: 2 } })
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		await expect(tvdb?.episodes?.(67)).rejects.toThrow('incomplete episode catalog')
	})

	it('blocks further provider requests after HTTP 429 within the Retry-After window', async () => {
		const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
		vi.stubGlobal('fetch', fetch)
		const { tmdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token' })
		await expect(tmdb?.search('The Arrival')).rejects.toMatchObject({ status: 429, retryAfterMs: 60_000 })
		await expect(tmdb?.title(21)).rejects.toMatchObject({ status: 429 })
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('shares simultaneous provider searches and allows a new lookup after they finish', async () => {
		const fetch = vi.fn<(url: URL) => Response>().mockImplementation((url) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			return url.pathname.startsWith('/v4/') ? Response.json({ data: [searchResult] }) : Response.json({ results: [movie] })
		})
		vi.stubGlobal('fetch', fetch)
		const { tmdb, tvdb } = createMediaProviders({ TMDB_ACCESS_TOKEN: 'tmdb-token', TVDB_API_KEY: 'tvdb-key' })

		await Promise.all([
			tmdb?.search('The Arrival'),
			tmdb?.search('The Arrival', undefined),
			tvdb?.search('Test Show'),
			tvdb?.search('Test Show'),
		])
		expect(fetch).toHaveBeenCalledTimes(3)

		await tmdb?.search('The Arrival')
		await tvdb?.search('Test Show')
		expect(fetch).toHaveBeenCalledTimes(5)
	})

	it('applies one TVDB deadline across every page of the episode lookup', async () => {
		const deadline = new AbortController()
		const timeout = AbortSignal.timeout.bind(AbortSignal)
		vi.spyOn(AbortSignal, 'timeout').mockImplementation((duration) => (duration === 30_000 ? deadline.signal : timeout(duration)))
		const fetch = vi.fn<(url: URL, init: RequestInit) => Response | Promise<Response>>().mockImplementation((url, init) => {
			if (url.pathname === '/v4/login') {
				return Response.json({ data: { token: 'tvdb-token' } })
			}
			if (url.searchParams.get('page') === '0') {
				return Response.json({
					data: { episodes: [episode(1, 1, 1, null)] },
					links: { next: '?page=1' },
				})
			}
			expect(url.searchParams.get('page')).toBe('1')
			return new Promise((_, reject) => {
				const signal = init.signal
				signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
			})
		})
		vi.stubGlobal('fetch', fetch)
		const { tvdb } = createMediaProviders({ TVDB_API_KEY: 'tvdb-key' })
		const pending = expect(tvdb?.episodes?.(67)).rejects.toMatchObject({ name: 'TimeoutError' })
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
		deadline.abort(new DOMException('The operation timed out', 'TimeoutError'))
		await pending
	})
})
