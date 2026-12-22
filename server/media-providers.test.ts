// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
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

describe('media providers', () => {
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
		expect(candidate).toMatchObject({ title: 'Test Show', year: 2016, posterUrl: `${tvdbArtwork}/show.jpg` })
		expect(header).toEqual({
			startYear: 2016,
			endYear: 2019,
			status: 'ended',
			posterUrl: `${tvdbArtwork}/show.jpg`,
		})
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
