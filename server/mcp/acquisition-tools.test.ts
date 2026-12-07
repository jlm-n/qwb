import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerAcquisitionTools } from './acquisition-tools.ts'
import type { QwbClient } from './client.ts'

const releaseId = 'c0fd8b37-65a9-4d03-95f5-539afc44b434'
const previewId = '882d25c9-b2cf-45c5-86aa-8d49497d342f'
const continuationId = '98f8b86b-8147-4e1f-b25c-4c73e6bdfc76'
const hash = 'a'.repeat(40)

describe('MCP acquisition tools', () => {
	const library = vi.fn<(path: string, options?: unknown) => Promise<unknown>>()
	let server: McpServer
	let client: Client

	beforeEach(async () => {
		library.mockReset().mockResolvedValue({ ok: true })
		server = new McpServer({ name: 'qwb-acquisition-test', version: '1.0.0' })
		registerAcquisitionTools(server, { library } as unknown as QwbClient)
		client = new Client({ name: 'qwb-test-client', version: '1.0.0' })
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
		await server.connect(serverTransport)
		await client.connect(clientTransport)
	})

	afterEach(async () => {
		await client.close()
		await server.close()
	})

	it('advertises typed tracker targets and forwards initial and continuation requests', async () => {
		const registered = (await client.listTools()).tools.find(({ name }) => name === 'qwb_search_trackers')
		expect(registered?.inputSchema.properties?.target).toMatchObject({ oneOf: expect.arrayContaining([expect.any(Object)]) })
		expect(registered?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true })

		const target = { kind: 'season', showKey: 'fixture-show', season: 0 }
		const args = { target, query: 'Episode bundle', trackers: ['Blutopia'] }
		await expect(client.callTool({ name: 'qwb_search_trackers', arguments: args })).resolves.not.toHaveProperty('isError', true)
		const showArgs = { target: { kind: 'show', showKey: 'fixture-show' } }
		await expect(client.callTool({ name: 'qwb_search_trackers', arguments: showArgs })).resolves.not.toHaveProperty('isError', true)
		await expect(client.callTool({ name: 'qwb_continue_tracker_search', arguments: { continuationId } })).resolves.not.toHaveProperty(
			'isError',
			true
		)

		expect(library.mock.calls).toEqual([
			['/media/tracker-search', { method: 'POST', body: args }],
			['/media/tracker-search', { method: 'POST', body: showArgs }],
			['/media/tracker-search', { method: 'POST', body: { continuationId } }],
		])
	})

	it('dispatches stopped adds and preview confirmations as distinct requests', async () => {
		const args = (selection: Record<string, unknown>) => ({ name: 'qwb_add_tracker_release', arguments: { selection } })
		const conflicting = await client.callTool(args({ kind: 'release', resultId: releaseId, previewId }))
		expect(conflicting).toHaveProperty('isError', true)
		expect(library).not.toHaveBeenCalled()

		await expect(client.callTool(args({ kind: 'release', resultId: releaseId }))).resolves.not.toHaveProperty('isError', true)
		await expect(client.callTool(args({ kind: 'preview', previewId }))).resolves.not.toHaveProperty('isError', true)
		expect(library.mock.calls).toEqual([
			['/media/adds', { method: 'POST', body: { resultId: releaseId } }],
			['/media/adds', { method: 'POST', body: { previewId } }],
		])
	})

	it('returns a bounded page of matching grouped cross-seed sources', async () => {
		const sources = ['Alpha', 'Beta', 'Other'].map((name, index) => ({
			name,
			hash: `${hash.slice(1)}${index}`,
			size: 1,
			trackerHosts: index < 2 ? ['announce.fixture.example'] : [],
		}))
		library.mockResolvedValueOnce({ sources, trackers: ['Fixture'] })

		const result = await client.callTool({
			name: 'qwb_list_cross_seed_sources',
			arguments: { query: 'FIXTURE.EXAMPLE', limit: 1 },
		})
		expect(result.structuredContent).toEqual({
			sources: [sources[0]],
			trackers: ['Fixture'],
			total: 2,
			offset: 0,
			limit: 1,
			nextOffset: 1,
		})
		expect(library).toHaveBeenCalledWith('/media/cross-seed-sources')
	})

	it('paginates add history after applying the requested state filter', async () => {
		const jobs = [
			{ id: 'one', state: 'needs-review' },
			{ id: 'two', state: 'pending' },
			{ id: 'three', state: 'needs-review' },
		]
		library.mockResolvedValueOnce({ jobs, refreshing: true }).mockResolvedValueOnce({ jobs, refreshing: true })

		const first = await client.callTool({ name: 'qwb_list_torrent_add_jobs', arguments: { state: 'needs-review', limit: 1 } })
		const second = await client.callTool({
			name: 'qwb_list_torrent_add_jobs',
			arguments: { state: 'needs-review', offset: 1, limit: 1 },
		})

		expect(first.structuredContent).toEqual({ jobs: [jobs[0]], refreshing: true, total: 2, offset: 0, limit: 1, nextOffset: 1 })
		expect(second.structuredContent).toEqual({ jobs: [jobs[2]], refreshing: true, total: 2, offset: 1, limit: 1, nextOffset: null })
		expect(library).toHaveBeenCalledWith('/media/add-jobs')
	})

	it('bounds the default watchlist page and retains provider metadata', async () => {
		const movies = Array.from({ length: 51 }, (_, index) => ({ metadata: { id: index + 1, title: `Movie ${index + 1}` } }))
		const trackers = ['Fixture']
		library.mockResolvedValueOnce({ movies, tmdb: true, trackers }).mockResolvedValueOnce({ movies, tmdb: true, trackers })

		const first = await client.callTool({ name: 'qwb_list_movie_watchlist', arguments: {} })
		const second = await client.callTool({ name: 'qwb_list_movie_watchlist', arguments: { offset: 50 } })
		const invalid = await client.callTool({ name: 'qwb_list_movie_watchlist', arguments: { limit: 201 } })

		expect(first.structuredContent).toEqual({
			movies: movies.slice(0, 50),
			tmdb: true,
			trackers,
			total: 51,
			offset: 0,
			limit: 50,
			nextOffset: 50,
		})
		expect(second.structuredContent).toEqual({
			movies: movies.slice(50),
			tmdb: true,
			trackers,
			total: 51,
			offset: 50,
			limit: 50,
			nextOffset: null,
		})
		expect(invalid).toHaveProperty('isError', true)
		expect(library.mock.calls).toEqual([['/media/watchlist'], ['/media/watchlist']])
	})
})
