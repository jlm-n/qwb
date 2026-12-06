// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCrossSeedSources } from './cross-seed-sources.ts'

const endpoint = new URL('http://127.0.0.1:8080/client/')
const first = 'a'.repeat(40)
const second = 'b'.repeat(40)
const third = 'c'.repeat(40)
const fourth = 'd'.repeat(40)

function row(hash: string, totalSize?: number, name = 'Exact Release Name') {
	return { hash, name, total_size: totalSize, progress: 1, trackers: [] }
}

afterEach(() => vi.unstubAllGlobals())

describe('cross-seed sources', () => {
	it('combines exact names without merging conflicting sizes or case variants', async () => {
		const rows = [
			{ ...row(second, 12), trackers: [{ url: 'https://announce.b.example/private/announce' }] },
			{ ...row(first, 12), trackers: [{ url: 'https://announce.a.example./key/announce' }, { url: '** [DHT] **' }] },
			{ ...row(third, 13), trackers: [{ url: 'https://announce.c.example/private/announce' }] },
			row(fourth, 12, 'exact release name'),
		]
		const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json(rows)))
		vi.stubGlobal('fetch', request)
		const sources = createCrossSeedSources(endpoint, 'fixture-api-key')

		expect(await sources.list()).toEqual([
			{
				hash: first,
				relatedHashes: [second],
				name: 'Exact Release Name',
				size: 12,
				trackerHosts: ['announce.a.example', 'announce.b.example'],
				copies: [
					{ hash: first, trackerHosts: ['announce.a.example'] },
					{ hash: second, trackerHosts: ['announce.b.example'] },
				],
			},
			{ hash: third, name: 'Exact Release Name', size: 13, trackerHosts: ['announce.c.example'] },
			{ hash: fourth, name: 'exact release name', size: 12, trackerHosts: [] },
		])
		expect(await sources.get(second.toUpperCase())).toEqual({
			hash: second,
			relatedHashes: [first],
			name: 'Exact Release Name',
			size: 12,
			trackerHosts: ['announce.a.example', 'announce.b.example'],
			copies: [
				{ hash: first, trackerHosts: ['announce.a.example'] },
				{ hash: second, trackerHosts: ['announce.b.example'] },
			],
		})
		expect(request.mock.calls.map(([url]) => url.href)).toEqual([
			'http://127.0.0.1:8080/client/api/v2/torrents/info?filter=completed&includeTrackers=true',
			'http://127.0.0.1:8080/client/api/v2/torrents/info?filter=completed&includeTrackers=true',
		])
	})

	it('groups unknown sizes only when they cannot bridge contradictory known sizes', async () => {
		const rows = [row(first), row(second, 12)]
		const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json(rows)))
		vi.stubGlobal('fetch', request)
		const sources = createCrossSeedSources(endpoint, 'fixture-api-key')

		expect(await sources.list()).toMatchObject([{ hash: first, relatedHashes: [second], size: 12 }])
		rows.push(row(third, 13))
		const refreshed = createCrossSeedSources(endpoint, 'fixture-api-key')
		expect(await refreshed.list()).toMatchObject([
			{ hash: first, size: null },
			{ hash: second, size: 12 },
			{ hash: third, size: 13 },
		])
	})

	it('falls back to reading trackers only for missing members of the selected group', async () => {
		const request = vi.fn((url: URL) => {
			if (url.pathname.endsWith('/info')) {
				return Promise.resolve(
					Response.json([
						row(first, 12),
						{ ...row(second, 12), trackers: undefined, tracker: 'https://current.example/private/announce' },
						{ ...row(third, 13), trackers: undefined },
					])
				)
			}
			expect(url.searchParams.get('hash')).toBe(second)
			return Promise.resolve(Response.json([{ url: 'https://alternate.example/private/announce' }]))
		})
		vi.stubGlobal('fetch', request)
		const sources = createCrossSeedSources(endpoint, 'fixture-api-key')

		expect(await sources.get(first)).toMatchObject({
			hash: first,
			relatedHashes: [second],
			trackerHosts: ['alternate.example', 'current.example'],
		})
		expect(request).toHaveBeenCalledTimes(2)
	})

	it('fails closed for a selected group with an unavailable tracker list', async () => {
		const request = vi.fn((url: URL) =>
			Promise.resolve(
				url.pathname.endsWith('/info')
					? Response.json([row(first, 12), { ...row(second, 12), trackers: undefined }])
					: new Response(null, { status: 404 })
			)
		)
		vi.stubGlobal('fetch', request)
		const sources = createCrossSeedSources(endpoint, 'fixture-api-key')

		await expect(sources.get(first)).rejects.toMatchObject({ status: 502 })
		expect(await sources.list()).toMatchObject([{ hash: first, relatedHashes: [second] }])
	})

	it('coalesces listing requests and resolves an explicitly selected source from fresh data', async () => {
		const rows = [row(first, 12)]
		const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json(rows)))
		vi.stubGlobal('fetch', request)
		const sources = createCrossSeedSources(endpoint, 'fixture-api-key')
		await Promise.all([sources.list(), sources.list()])
		await sources.list()
		expect(request).toHaveBeenCalledTimes(1)
		rows.splice(0, 1, row(second, 12))
		await expect(sources.get(first)).rejects.toMatchObject({ status: 404 })
		const [selected, repeated] = await Promise.all([sources.get(second), sources.get(second)])
		expect(selected).toBe(repeated)
		expect(request).toHaveBeenCalledTimes(3)
	})
})
