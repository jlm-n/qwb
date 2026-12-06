// @vitest-environment node

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQwbClient } from './client.ts'
import { registerTorrentTools } from './torrent-tools.ts'

const hash = 'a'.repeat(40)
const tracker = 'https://fixture-user:fixture-password@example.org/fixture-path/announce?passkey=fixture-passkey'
const TRACKER_PRIVATE_DATA = /fixture-user|fixture-password|fixture-path|fixture-passkey|announce\?/

function torrent(index: number, overrides: Record<string, unknown> = {}) {
	return {
		hash: index.toString(16).padStart(40, '0'),
		name: `Fixture ${index}`,
		tracker,
		magnet_uri: `magnet:?tr=${encodeURIComponent(tracker)}`,
		comment: 'fixture-passkey',
		state: 'stalledUP',
		progress: 1,
		total_size: 100,
		category: 'Movies',
		tags: 'test, queued',
		upspeed: 10,
		...overrides,
	}
}

describe('MCP qBittorrent tools', () => {
	const fetch = vi.fn<typeof globalThis.fetch>()
	let server: McpServer
	let client: Client

	function callTool(name: string, args: Record<string, unknown>) {
		return client.callTool({ name, arguments: args })
	}

	beforeEach(async () => {
		fetch.mockReset()
		server = new McpServer({ name: 'qwb-test', version: '1.0.0' })
		registerTorrentTools(server, createQwbClient({ baseUrl: 'http://localhost:5173', fetch }))
		client = new Client({ name: 'qwb-test-client', version: '1.0.0' })
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
		await server.connect(serverTransport)
		await client.connect(clientTransport)
	})

	afterEach(async () => {
		await client.close()
		await server.close()
	})

	it('reads multiple upstream pages before applying filters, sorting, and output pagination', async () => {
		const first = Array.from({ length: 500 }, (_, index) => torrent(index, { name: `Fixture ${index}`, total_size: index }))
		fetch.mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json([torrent(500, { total_size: 500 })]))
		const result = await callTool('qwb_list_torrents', {
			search: 'FIXTURE',
			tracker: 'example.org',
			tag: 'queued',
			category: 'Movies',
			complete: true,
			sort: 'totalSizeBytes',
			direction: 'desc',
			offset: 1,
			limit: 2,
		})
		expect(result.structuredContent).toMatchObject({
			total: 501,
			offset: 1,
			nextOffset: 3,
			items: [
				{ name: 'Fixture 499', totalSizeBytes: 499, tracker: 'example.org' },
				{ name: 'Fixture 498', totalSizeBytes: 498, tracker: 'example.org' },
			],
		})
		expect(JSON.stringify(result)).not.toContain('fixture-passkey')
		expect(fetch.mock.calls.map(([url, options]) => [String(url), options?.method])).toEqual([
			['http://localhost:5173/api/v2/torrents/info?limit=500&offset=0&sort=hash', 'GET'],
			['http://localhost:5173/api/v2/torrents/info?limit=500&offset=500&sort=hash', 'GET'],
		])
	})

	it('keeps global aggregate counts independent of overlapping group totals', async () => {
		fetch.mockResolvedValueOnce(Response.json([torrent(1), torrent(2, { tags: 'test', state: 'missingFiles', progress: 0.7 })]))
		const result = await callTool('qwb_summarize_torrents', { groupBy: 'tag' })
		expect(result.structuredContent).toMatchObject({
			totals: { torrents: 2, complete: 1, errors: 1, transferring: 2, totalSizeBytes: 200, uploadSpeedBytesPerSecond: 20 },
			totalGroups: 2,
			groups: [
				{ value: 'test', torrents: 2 },
				{ value: 'queued', torrents: 1 },
			],
		})
	})

	it('shows tracker hostnames and status without tracker URLs or raw status messages', async () => {
		fetch.mockResolvedValueOnce(
			Response.json([
				{ url: tracker, status: 4, tier: 0, msg: 'Rejected passkey: fixture-passkey', num_peers: -1 },
				{ url: '** [DHT] **', status: 0, tier: -1 },
			])
		)
		const result = await callTool('qwb_list_torrent_trackers', { hash })
		expect(result.structuredContent).toMatchObject({
			items: [
				{ hostname: 'example.org', status: 'not_working', tier: 0, peers: null },
				{ hostname: null, discoveryProtocol: 'DHT', status: 'disabled', tier: null },
			],
		})
		expect(JSON.stringify(result)).not.toMatch(TRACKER_PRIVATE_DATA)
	})

	it('uses exact hash filters for details and filters downloadable files by progress', async () => {
		fetch
			.mockResolvedValueOnce(Response.json([torrent(1, { hash, save_path: '/movies' })]))
			.mockResolvedValueOnce(Response.json({ up_speed_avg: 25, comment: 'fixture-passkey' }))
			.mockResolvedValueOnce(
				Response.json([
					{ index: 0, name: 'Show.mkv', progress: 0.5, priority: 1, size: 900 },
					{ index: 1, name: 'Extra.mkv', progress: 0, priority: 0, size: 1000 },
					{ index: 2, name: 'Show.srt', progress: 1, priority: 1, size: 50 },
				])
			)
		const details = await callTool('qwb_get_torrent', { hash: hash.toUpperCase() })
		expect(details.structuredContent).toMatchObject({ hash, savePath: '/movies', averageUploadSpeedBytesPerSecond: 25 })
		expect(JSON.stringify(details)).not.toContain('fixture-passkey')
		const files = await callTool('qwb_list_torrent_files', { hash, unfinishedOnly: true, wantedOnly: true, limit: 1 })
		expect(files.structuredContent).toMatchObject({ total: 1, items: [{ path: 'Show.mkv', index: 0, sizeBytes: 900 }] })
		expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
			`http://localhost:5173/api/v2/torrents/info?hashes=${hash}`,
			`http://localhost:5173/api/v2/torrents/properties?hash=${hash}`,
			`http://localhost:5173/api/v2/torrents/files?hash=${hash}`,
		])
	})

	it('rejects all-torrent selectors and removes only explicit entries while keeping files', async () => {
		const bad = await callTool('qwb_control_torrents', { hashes: ['all'], action: 'stop' })
		expect(bad.isError).toBe(true)
		expect(fetch).not.toHaveBeenCalled()
		fetch.mockResolvedValue(new Response(null, { status: 200 }))
		await expect(
			callTool('qwb_update_torrent_tags', { hashes: [hash], action: 'add', tags: ['needs-review'] })
		).resolves.not.toHaveProperty('isError', true)
		await expect(callTool('qwb_remove_torrents', { hashes: [hash.toUpperCase(), hash] })).resolves.toHaveProperty('structuredContent', {
			accepted: true,
			hashes: [hash],
			deleteFiles: false,
		})
		expect(fetch.mock.calls.map(([url, options]) => [String(url), options?.method, String(options?.body)])).toEqual([
			['http://localhost:5173/api/v2/torrents/addTags', 'POST', `tags=needs-review&hashes=${hash}`],
			['http://localhost:5173/api/v2/torrents/delete', 'POST', `deleteFiles=false&hashes=${hash}`],
		])
		expect((await client.listTools()).tools.find(({ name }) => name === 'qwb_remove_torrents')?.annotations?.destructiveHint).toBe(true)
	})
})
