// @vitest-environment node

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { type IncomingHttpHeaders, type OutgoingHttpHeaders, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const workerToken = 'a'.repeat(64)
const mcpToken = 'mcp-fixture-token'
const upstreamToken = 'qbit-fixture-token'
const workerHeaders = { 'X-QWB-Worker-Token': workerToken }

function socketRequest(
	socketPath: string,
	path: string,
	headers: OutgoingHttpHeaders = {},
	body?: string
): Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const outgoing = request({ socketPath, path, headers, method: body === undefined ? 'GET' : 'POST' }, (incoming) => {
			incoming.setEncoding('utf8')
			let body = ''
			incoming.on('data', (chunk) => {
				body += chunk
			})
			incoming.once('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers, body }))
			incoming.once('error', reject)
		})
		outgoing.once('error', reject)
		outgoing.setTimeout(3000, () => outgoing.destroy(new Error('Worker fixture request timed out.')))
		outgoing.end(body)
	})
}

test('isolates the worker on an authenticated Unix socket and keeps MCP on its own token', { timeout: 15_000 }, async () => {
	const directory = await mkdtemp(join(tmpdir(), 'qwb-worker-'))
	const socket = join(directory, 'worker.sock')
	const configPath = join(directory, 'qwb.conf')
	const authPath = join(directory, 'auth.sqlite')
	const upstreamRequests: { authorization?: string; workerToken?: string; cookie?: string }[] = []
	const upstream = createServer((incoming, response) => {
		if (!incoming.url?.startsWith('/api/v2/sync/maindata')) {
			upstreamRequests.push({
				authorization: incoming.headers.authorization,
				workerToken: incoming.headersDistinct['x-qwb-worker-token']?.[0],
				cookie: incoming.headers.cookie,
			})
		}
		response.writeHead(200, {
			'Content-Type': 'application/json',
			'Set-Cookie': 'SID=fixture-qbittorrent-session',
		})
		response.end(JSON.stringify({ rid: 1, full_update: true, torrents: { fixture: { name: 'Example transfer' } } }))
	})
	let child: ReturnType<typeof spawn> | undefined
	let exited: Promise<unknown> | undefined
	try {
		const listening = once(upstream, 'listening')
		upstream.listen(0, '127.0.0.1')
		await listening
		const address = upstream.address()
		if (!address || typeof address === 'string') {
			throw new Error('Fake qBittorrent did not bind to a loopback port.')
		}
		await writeFile(configPath, '# Isolated worker fixture\n')
		child = spawn(process.execPath, ['tools/dev-proxy.js', '--go-worker'], {
			env: {
				...process.env,
				NODE_ENV: 'production',
				QWB_CONFIG_PATH: configPath,
				QWB_GO_WORKER_SOCKET: socket,
				QWB_GO_WORKER_TOKEN: workerToken,
				QWB_ORIGIN: 'http://localhost:15173',
				QWB_AUTH_DATABASE: authPath,
				BETTER_AUTH_SECRET: '',
				QWB_ADMIN_PASSWORD: '',
				QWB_LIBRARY_ENABLED: '1',
				QWB_LIBRARY_DATABASE: join(directory, 'inventory.sqlite'),
				QWB_LIBRARY_MOVIES_DIR: join(directory, 'movies'),
				QWB_LIBRARY_TVSHOWS_DIR: join(directory, 'tvshows'),
				QWB_LIBRARY_PATH_MAPPINGS: '[]',
				QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
				QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS: '0',
				QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS: '0',
				QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS: '0',
				QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS: '0',
				QWB_MONITORING_DATABASE: join(directory, 'monitoring.sqlite'),
				QWB_MONITORING_MOUNTS: '[]',
				QWB_QBITTORRENT_POLL_INTERVAL_SECONDS: '1',
				QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS: '60',
				QWB_QBITTORRENT_ACTIVE_WINDOW_SECONDS: '30',
				QBITTORRENT_INSTANCE_URL: `http://127.0.0.1:${address.port}`,
				QBITTORRENT_API_TOKEN: upstreamToken,
				QWB_MCP_HTTP_TOKEN: mcpToken,
				TMDB_ACCESS_TOKEN: '',
				TVDB_API_KEY: '',
				QWB_AITHER_TOKEN: '',
				QWB_BLUTOPIA_TOKEN: '',
				QWB_HAWK_UNO_TOKEN: '',
				QWB_C411_TOKEN: '',
				QWB_ANIMEZ_USERNAME: '',
				QWB_ANIMEZ_PASSWORD: '',
				QWB_ANIMEZ_PID: '',
				QWB_UNIT3D_TRACKERS: '[]',
			},
			stdio: ['ignore', 'ignore', 'pipe'],
		})
		exited = once(child, 'exit')
		let startupLog = ''
		child.stderr?.on('data', (chunk) => {
			startupLog += chunk
		})
		await expect
			.poll(
				() =>
					socketRequest(socket, '/healthz', workerHeaders).then(
						({ status }) => status,
						() => startupLog
					),
				{
					timeout: 5000,
				}
			)
			.toBe(200)
		expect((await stat(socket)).mode & 0o777).toBe(0o600)
		await expect(stat(authPath)).rejects.toMatchObject({ code: 'ENOENT' })
		for (const path of ['/healthz', '/api/library/v1/status', '/api/v2/torrents/info', '/mcp']) {
			expect((await socketRequest(socket, path)).status).toBe(401)
		}
		expect((await socketRequest(socket, '/healthz', { 'X-QWB-Worker-Token': [workerToken, workerToken] })).status).toBe(401)
		expect((await socketRequest(socket, '/api/auth/get-session', workerHeaders)).status).toBe(404)
		expect((await socketRequest(socket, '/', workerHeaders)).status).toBe(404)

		const library = await socketRequest(socket, '/api/library/v1/status', workerHeaders)
		expect(library.status).toBe(200)
		expect(JSON.parse(library.body)).toMatchObject({ scanning: false })
		const search = await socketRequest(socket, '/api/search/v1?q=Example', workerHeaders)
		expect(search.status).toBe(200)
		expect(search.body).toContain('Example transfer')
		expect((await socketRequest(socket, '/api/monitoring/v1', workerHeaders)).status).toBe(200)
		const torrent = await socketRequest(socket, '/api/v2/torrents/info', { ...workerHeaders, Cookie: 'qa=fixture' })
		expect(torrent.status).toBe(200)
		expect(torrent.headers['set-cookie']).toBeUndefined()
		expect(upstreamRequests).toEqual([{ authorization: `Bearer ${upstreamToken}`, workerToken: undefined, cookie: undefined }])

		const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'qwb_library_status' } })
		const mcpHeaders = { ...workerHeaders, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
		expect((await socketRequest(socket, '/mcp', mcpHeaders, body)).status).toBe(401)
		const mcp = await socketRequest(socket, '/mcp', { ...mcpHeaders, Authorization: `Bearer ${mcpToken}` }, body)
		expect(mcp.status).toBe(200)
		expect(JSON.parse(mcp.body)).toMatchObject({ result: { structuredContent: { scanning: false } } })
	} finally {
		child?.kill()
		await exited
		upstream.close()
		upstream.closeAllConnections()
		await rm(directory, { recursive: true, force: true })
	}
})
