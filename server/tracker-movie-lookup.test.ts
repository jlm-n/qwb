import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTrackerSearch } from './tracker-search.ts'

vi.mock('node:timers/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:timers/promises')>()),
	setTimeout: (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
}))

const hash = 'a'.repeat(40)
const source = { hash, name: 'The.Match.2020.1080p-GROUP', tracker: 'announce.Aither.cc.' }
const manifestSource = { ...source, size: 12_345_678, fileCount: 2 }
const releasePayload = { name: 'The Match (2020) 1080p-GROUP', size: '12345678', num_file: '2' }
const monsterSource = {
	...source,
	name: 'Monster.2023.DUAL.1080p.Blu-ray.Remux.AVC.DTS-HD.MA.5.1-CiNEPHiLES.mkv',
	tracker: 'announce.blutopia.cc',
	size: 40_053_022_966,
	fileCount: 1,
}
const monsterResult = {
	name: '[Monster AKA Kaibutsu 2023 1080p BluRay REMUX AVC Dual-Audio DTS-HD MA 5.1 - CiNEPHiLES]',
	size: '40053022966',
	num_file: 1,
	tmdb_id: 1_050_035,
}
const apiKey = 'tracker-key-fixture'
const rssSecret = 'tracker-rss-token-fixture'
const signedDownload = `https://external.example/download/${rssSecret}`

function unit3d(attributes: Record<string, unknown> = {}) {
	return { attributes: { category: 'Movies', tmdb_id: 45, ...attributes } }
}

function page(rows: ReturnType<typeof unit3d>[], next?: string) {
	return Response.json({ data: rows, links: { next } })
}

function adapter() {
	return createTrackerSearch({ QWB_AITHER_TOKEN: apiKey, QWB_BLUTOPIA_TOKEN: 'other-tracker-key-fixture' })
}

function logStreams() {
	return [
		vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
		vi.spyOn(process.stderr, 'write').mockImplementation(() => true),
	]
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	vi.useRealTimers()
})

describe('tracker movie metadata lookup', () => {
	it('uses only the linked tracker and verifies the exact hash without requiring a download URL', async () => {
		const streams = logStreams()
		const fetch = vi
			.fn<(url: URL, init: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(
				page([
					unit3d({ info_hash: 'b'.repeat(40), tmdb_id: 77 }),
					unit3d({ magnet_link: `magnet:?xt=urn:btih:${hash.toUpperCase()}&tr=${rssSecret}` }),
					unit3d({ info_hash: hash, download_link: signedDownload }),
				])
			)
		vi.stubGlobal('fetch', fetch)

		const service = adapter()
		const one = service.lookupMovieTmdbId(source)
		const duplicate = service.lookupMovieTmdbId({ ...source, hash: hash.toUpperCase() })
		expect(await Promise.all([one, duplicate])).toEqual([45, 45])
		expect(await service.lookupMovieTmdbId({ ...source, tracker: 'announce.aither.cc.external.example' })).toBeUndefined()
		expect(fetch).toHaveBeenCalledTimes(1)
		const [[url, options]] = fetch.mock.calls
		expect(url.origin + url.pathname).toBe('https://aither.cc/api/torrents/filter')
		expect(url.searchParams.get('name')).toBe('the match 2020 1080p group')
		expect(new Headers(options.headers).get('Authorization')).toBe(`Bearer ${apiKey}`)
		const output = streams.flatMap((stream) => stream.mock.calls.map(([line]) => String(line))).join('\n')
		expect(output).toContain('"outcome":"matched"')
		expect(output).not.toContain(rssSecret)
		expect(output).not.toContain(apiKey)
		expect(output).not.toContain(hash)
	})

	it.each([
		{ outcome: 'unverified', rows: [unit3d({ info_hash: 'b'.repeat(40) }), unit3d()] },
		{ outcome: 'no-id', rows: [unit3d({ info_hash: hash, tmdb_id: 0 })] },
		{ outcome: 'not-movie', rows: [unit3d({ info_hash: hash, category: 'TV Shows' })] },
		{ outcome: 'conflict', rows: [unit3d({ info_hash: hash }), unit3d({ info_hash: hash, tmdb_id: 46 })] },
		{ outcome: 'no-results', rows: [] },
	])('returns no ID when evidence is $outcome', async ({ outcome, rows }) => {
		const [stdout] = logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(rows)))

		expect(await adapter().lookupMovieTmdbId(source)).toBeUndefined()
		expect(stdout.mock.calls.map(([line]) => String(line)).join('')).toContain(`"outcome":"${outcome}"`)
	})

	it.each([releasePayload, { ...releasePayload, num_file: undefined }])(
		'uses a unique hashless UNIT3D release with the exact full name and byte size',
		async (attributes) => {
			const [stdout] = logStreams()
			const fetch = vi.fn().mockResolvedValueOnce(page([unit3d({ ...attributes, download_link: signedDownload })]))
			vi.stubGlobal('fetch', fetch)

			expect(await adapter().lookupMovieTmdbId({ ...manifestSource, name: `${manifestSource.name}.mkv` })).toBe(45)
			expect(fetch).toHaveBeenCalledTimes(1)
			expect(stdout.mock.calls.map(([line]) => String(line)).join('')).toContain('"outcome":"matched-release"')
		}
	)

	it('verifies a release with an explicit alias, reordered technical labels, and a bracketed name', async () => {
		const [stdout] = logStreams()
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockResolvedValueOnce(page([unit3d(monsterResult)]))
		vi.stubGlobal('fetch', fetch)

		expect(await adapter().lookupMovieTmdbId(monsterSource)).toBe(1_050_035)
		expect(fetch).toHaveBeenCalledTimes(1)
		const [[url]] = fetch.mock.calls
		expect(url.origin).toBe('https://blutopia.cc')
		expect(url.searchParams.get('name')).toBe('monster 2023 1080p cinephiles')
		expect(stdout.mock.calls.map(([line]) => String(line)).join('')).toContain('"outcome":"matched-release-variant"')
	})

	it.each([
		{ reason: 'release group differs', name: monsterResult.name.replace('CiNEPHiLES', 'OTHERGROUP') },
		{ reason: 'film title differs', name: monsterResult.name.replace('Monster AKA Kaibutsu', 'Other Monster') },
		{ reason: 'release year differs', name: monsterResult.name.replace('2023', '2022') },
		{ reason: 'resolution differs', name: monsterResult.name.replace('1080p', '2160p') },
		{ reason: 'resolution is ambiguous', name: monsterResult.name.replace('1080p', '1080p 2160p') },
	])('rejects a same-size reworded release when $reason', async ({ name }) => {
		logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([unit3d({ ...monsterResult, name })])))

		expect(await adapter().lookupMovieTmdbId(monsterSource)).toBeUndefined()
	})

	it('requires the tracker to report the matching file count for a reworded release', async () => {
		logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([unit3d({ ...monsterResult, num_file: undefined })])))

		expect(await adapter().lookupMovieTmdbId(monsterSource)).toBeUndefined()
	})

	it.each([
		{ reason: 'a distinct release', attributes: { ...monsterResult, name: monsterResult.name.replace('Dual-Audio', 'English') } },
		{ reason: 'a contradictory hash', attributes: { ...monsterResult, info_hash: 'b'.repeat(40) } },
	])('rejects variant evidence with $reason', async ({ attributes }) => {
		logStreams()
		const rows = [
			{ ...unit3d(monsterResult), id: 1 },
			{ ...unit3d(attributes), id: 2 },
		]
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(rows)))

		expect(await adapter().lookupMovieTmdbId(monsterSource)).toBeUndefined()
	})

	it.each([
		{ reason: 'release tags differ', attributes: { name: 'The Match 2020 1080p PROPER-GROUP' } },
		{ reason: 'byte size differs', attributes: { size: manifestSource.size + 1 } },
		{ reason: 'byte size is missing', attributes: { size: undefined } },
		{ reason: 'file count differs', attributes: { num_file: 1 } },
		{ reason: 'the category is TV', attributes: { category: 'TV Shows' } },
		{ reason: 'the category is unknown', attributes: { category: '' } },
		{ reason: 'the release reports a different hash', attributes: { info_hash: 'b'.repeat(40) } },
		{ reason: 'the release reports a malformed hash', attributes: { info_hash: 'invalid' } },
		{ reason: 'the release reports conflicting TMDB IDs', attributes: { tmdb_movie_id: 46 } },
	])('rejects a fallback when $reason', async ({ attributes }) => {
		logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([unit3d({ ...releasePayload, ...attributes })])))

		expect(await adapter().lookupMovieTmdbId(manifestSource)).toBeUndefined()
	})

	it('requires the trusted manifest byte size to verify a hashless release', async () => {
		logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([unit3d(releasePayload)])))

		expect(await adapter().lookupMovieTmdbId(source)).toBeUndefined()
	})

	it.each([
		{
			reason: 'distinct release IDs',
			rows: [
				{ ...unit3d(releasePayload), id: 1 },
				{ ...unit3d(releasePayload), id: 2 },
			],
		},
		{ reason: 'conflicting hashes', rows: [unit3d(releasePayload), unit3d({ ...releasePayload, info_hash: 'b'.repeat(40) })] },
		{
			reason: 'conflicting IDs on the same release',
			rows: [
				{ ...unit3d(releasePayload), id: 1 },
				{ ...unit3d({ ...releasePayload, tmdb_id: 46 }), id: 1 },
			],
		},
	])('returns no ID for otherwise matching rows with $reason', async ({ rows }) => {
		logStreams()
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(rows)))

		expect(await adapter().lookupMovieTmdbId(manifestSource)).toBeUndefined()
	})

	it('prefers an exact hash to a hashless release fingerprint', async () => {
		logStreams()
		const rows = [unit3d(releasePayload), unit3d({ info_hash: hash, name: 'Renamed Release', tmdb_id: 46 })]
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(rows)))

		expect(await adapter().lookupMovieTmdbId(manifestSource)).toBe(46)
	})

	it('requires the whole visible result set to verify a hashless release', async () => {
		logStreams()
		vi.useFakeTimers()
		const filter = 'https://aither.cc/api/torrents/filter'
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(page([unit3d(releasePayload)], `${filter}?page=2`))
			.mockResolvedValueOnce(page([unit3d()], `${filter}?page=3`))
		vi.stubGlobal('fetch', fetch)

		const result = adapter().lookupMovieTmdbId(manifestSource)
		await vi.advanceTimersByTimeAsync(2_100)
		await expect(result).resolves.toBeUndefined()
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('paces an optional second page and does not follow further pages', async () => {
		logStreams()
		vi.useFakeTimers()
		const filter = 'https://aither.cc/api/torrents/filter'
		const fetch = vi
			.fn<(url: URL) => Promise<Response>>()
			.mockResolvedValueOnce(page([unit3d()], `${filter}?page=2&api_token=${rssSecret}`))
			.mockResolvedValueOnce(page([unit3d({ info_hash: hash })], `${filter}?page=3`))
		vi.stubGlobal('fetch', fetch)

		const match = adapter().lookupMovieTmdbId(source)
		await vi.advanceTimersByTimeAsync(0)
		expect(fetch).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(2_099)
		expect(fetch).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		await expect(match).resolves.toBe(45)
		expect(fetch).toHaveBeenCalledTimes(2)
		expect(fetch.mock.calls[1][0].searchParams.get('page')).toBe('2')
		expect(fetch.mock.calls[1][0].searchParams.has('api_token')).toBe(false)
	})

	it('reports a provider failure without logging response data or tokens', async () => {
		const [, stderr] = logStreams()
		const fetch = vi.fn().mockResolvedValueOnce(new Response(rssSecret, { status: 429, headers: { 'Retry-After': '4' } }))
		vi.stubGlobal('fetch', fetch)

		await expect(adapter().lookupMovieTmdbId(source)).rejects.toMatchObject({ status: 429 })
		const output = stderr.mock.calls.map(([line]) => String(line)).join('')
		expect(output).toContain('"outcome":"provider-failure"')
		expect(output).toContain('"reason":"rate-limit"')
		expect(output).not.toContain(apiKey)
		expect(output).not.toContain(rssSecret)
	})

	it('validates hash and movie category from C411 Torznab data without an enclosure', async () => {
		logStreams()
		const xml = [
			'<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>',
			'<item><title>Fixture</title><torznab:attr name="category" value="2000"/>',
			'<torznab:attr name="tmdbid" value="67"/>',
			`<torznab:attr name="infohash" value="${hash.toUpperCase()}"/></item>`,
			'</channel></rss>',
		].join('')
		const fetch = vi.fn<(url: URL) => Promise<Response>>().mockResolvedValueOnce(new Response(xml))
		vi.stubGlobal('fetch', fetch)
		const service = createTrackerSearch({ QWB_AITHER_TOKEN: apiKey, QWB_C411_TOKEN: apiKey })

		expect(await service.lookupMovieTmdbId({ ...source, tracker: 'announce.c411.tw' })).toBe(67)
		expect(fetch).toHaveBeenCalledTimes(1)
		const [[url]] = fetch.mock.calls
		expect(url.origin + url.pathname).toBe('https://c411.org/api/torznab')
		expect(url.searchParams.get('t')).toBe('movie')
		expect(url.searchParams.get('q')).toBe('the match 2020 1080p group')
	})
})
