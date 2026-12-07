// @vitest-environment node

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { expect, test } from 'vitest'

const host = '127.0.0.1'
const password = 'QWB fixture bootstrap password'
const mcpToken = 'qwb-fixture-mcp-token'
const qbtToken = 'qwb-fixture-qbt-token'

async function listen(server: ReturnType<typeof createServer>) {
	const listening = once(server, 'listening')
	server.listen(0, host)
	await listening
	const address = server.address()
	if (!address || typeof address === 'string') {
		throw new Error('The fixture did not bind to a loopback port.')
	}
	return address.port
}

async function close(server: ReturnType<typeof createServer>) {
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()))
		server.closeAllConnections()
	})
}

test('requires a QWB session for browser APIs while HTTP and stdio MCP keep using a separate token', { timeout: 20_000 }, async () => {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-auth-proxy-'))
	const requests: { authorization?: string; cookie?: string }[] = []
	const upstream = createServer((request, response) => {
		const { authorization, cookie } = request.headers
		requests.push({ authorization, cookie })
		response.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'SID=fixture-qbittorrent-session' })
		response.end('[]')
	})
	const upstreamPort = await listen(upstream)
	const reservation = createServer()
	const port = await listen(reservation)
	await close(reservation)
	const origin = `http://localhost:${port}`
	const proxy = spawn(process.execPath, ['tools/dev-proxy.js', '--static'], {
		env: {
			...process.env,
			QWB_PORT: String(port),
			QWB_BIND_HOST: '',
			QWB_ORIGIN: origin,
			QWB_AUTH_DATABASE: join(scratch, 'auth.sqlite'),
			BETTER_AUTH_SECRET: 'QWB auth proxy fixture with a disposable secret',
			QWB_ADMIN_USERNAME: 'qwb-admin',
			QWB_ADMIN_PASSWORD: password,
			QWB_LIBRARY_ENABLED: '1',
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tvshows'),
			QWB_LIBRARY_MOVIES_DIR: join(scratch, 'movies'),
			QWB_LIBRARY_PATH_MAPPINGS: '[]',
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: '0',
			QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS: '0',
			QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS: '0',
			QBITTORRENT_INSTANCE_URL: `http://${host}:${upstreamPort}`,
			QBITTORRENT_API_TOKEN: qbtToken,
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
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	const exited = once(proxy, 'exit')
	let startupLog = ''
	proxy.stderr.on('data', (data) => {
		startupLog += data
	})
	proxy.stdout.resume()
	const httpClient = new Client({ name: 'qwb-http-fixture', version: '1.0.0' })
	const stdioClient = new Client({ name: 'qwb-stdio-fixture', version: '1.0.0' })
	try {
		await expect
			.poll(
				() =>
					fetch(`${origin}/healthz`).then(
						(response) => response.status,
						() => startupLog
					),
				{ timeout: 7500 }
			)
			.toBe(200)
		const torrentsUrl = `${origin}/api/v2/torrents/info`
		const libraryUrl = `${origin}/api/library/v1/status`
		const mcpUrl = new URL('/mcp', origin)
		const bearer = { Authorization: `Bearer ${mcpToken}` }
		const aliasOrigin = `http://${host}:${port}`
		const aliasPage = await fetch(`${aliasOrigin}/?view=local`, { redirect: 'manual' })
		expect(aliasPage.status).toBe(307)
		expect(aliasPage.headers.get('location')).toBe(`${origin}/?view=local`)
		const aliasSession = await fetch(`${aliasOrigin}/api/auth/get-session`)
		expect(aliasSession.status).toBe(403)
		expect(await aliasSession.json()).toMatchObject({ code: 'WRONG_ORIGIN' })
		const session = await fetch(`${origin}/api/auth/get-session`)
		expect(session.status).toBe(200)
		expect(await session.json()).toBeNull()
		expect((await fetch(torrentsUrl)).status).toBe(401)
		expect((await fetch(libraryUrl, { headers: bearer })).status).toBe(401)
		expect((await fetch(`${origin}/api/v2/auth/login`, { method: 'POST' })).status).toBe(404)
		expect(requests).toEqual([])

		const login = await fetch(`${origin}/api/auth/sign-in/username`, {
			method: 'POST',
			headers: { Origin: origin, 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'qwb-admin', password }),
		})
		expect(login.status).toBe(200)
		const Cookie = login.headers
			.getSetCookie()
			.map((value) => value.split(';', 1)[0])
			.join('; ')
		expect(Cookie).toBeTruthy()
		const torrentResponse = await fetch(torrentsUrl, { headers: { Cookie } })
		expect(torrentResponse.status).toBe(200)
		expect(torrentResponse.headers.get('set-cookie')).toBeNull()
		expect(requests).toEqual([{ authorization: `Bearer ${qbtToken}`, cookie: undefined }])
		expect((await fetch(libraryUrl, { headers: { Cookie } })).status).toBe(200)
		expect((await fetch(torrentsUrl, { headers: { Cookie, Origin: 'https://other.invalid' } })).status).toBe(403)
		expect((await fetch(mcpUrl, { headers: { Cookie } })).status).toBe(401)

		await httpClient.connect(new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: bearer } }))
		const httpRead = await httpClient.callTool({ name: 'qwb_library_status', arguments: {} })
		expect(httpRead.structuredContent).toMatchObject({ scanning: false })
		await stdioClient.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: ['server/mcp/index.ts'],
				env: { QWB_MCP_URL: origin, QWB_MCP_BEARER_TOKEN: mcpToken },
			})
		)
		const stdioRead = await stdioClient.callTool({ name: 'qwb_library_status', arguments: {} })
		expect(stdioRead.structuredContent).toEqual(httpRead.structuredContent)
	} finally {
		await Promise.allSettled([httpClient.close(), stdioClient.close()])
		proxy.kill()
		await exited
		await close(upstream)
		await rm(scratch, { recursive: true, force: true })
	}
})
