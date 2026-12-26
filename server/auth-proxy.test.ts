// @vitest-environment node

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { type IncomingMessage, createServer, request } from 'node:http'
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

async function startProxy(hostname = 'localhost', useConfigFile = false, fixtureDiscover = false) {
	const scratch = await mkdtemp(join(tmpdir(), 'qwb-auth-proxy-'))
	const secret = 'QWB auth proxy fixture with a disposable secret'
	const preload = join(scratch, 'discover.mjs')
	if (fixtureDiscover) {
		await writeFile(
			preload,
			`const upstreamFetch = globalThis.fetch;
			let browseCalls = 0;
			const movie = { id: 77, title: 'Fixture Movie', release_date: '2025-01-01' };
			globalThis.fetch = (input, init) => {
				const url = new URL(input instanceof Request ? input.url : input);
				if (url.origin !== 'https://api.themoviedb.org') return upstreamFetch(input, init);
				if (url.pathname === '/3/movie/77') return Promise.resolve(Response.json(movie));
				if (url.pathname === '/3/trending/movie/week' && ++browseCalls === 1) {
					return Promise.resolve(Response.json({ page: 1, total_pages: 1, results: [movie] }));
				}
				if (url.pathname === '/3/watch/providers/regions') {
					return Promise.resolve(Response.json({ results: [
						{ iso_3166_1: 'US', english_name: 'United States' },
						{ iso_3166_1: 'FR', english_name: 'France' },
					] }));
				}
				if (url.pathname === '/3/discover/movie' && url.searchParams.get('with_watch_monetization_types') === 'flatrate') {
					const region = url.searchParams.get('watch_region');
					const title = 'Fixture Movie ' + region;
					return Promise.resolve(Response.json({ page: 1, total_pages: 1, results: [{ ...movie, title }] }));
				}
				return Promise.resolve(new Response(null, { status: 500 }));
			};`
		)
	}
	if (useConfigFile) {
		const configuration = [
			`BETTER_AUTH_SECRET=${secret}`,
			`QBITTORRENT_API_TOKEN=${qbtToken}`,
			'QWB_LIBRARY_ENABLED=1',
			'QWB_LIBRARY_SCAN_INTERVAL_SECONDS=0',
		].join('\n')
		await writeFile(join(scratch, 'qwb.conf'), configuration, { mode: 0o600 })
	}
	const requests: { authorization?: string; cookie?: string }[] = []
	const syncRequests: { rid: string | null; authorization?: string; cookie?: string }[] = []
	const upstream = createServer((request, response) => {
		const { authorization, cookie } = request.headers
		const url = new URL(request.url || '/', `http://${host}`)
		if (url.pathname === '/api/v2/sync/maindata') {
			const rid = url.searchParams.get('rid')
			syncRequests.push({ rid, authorization, cookie })
			response.writeHead(200, { 'Content-Type': 'application/json' })
			response.end(
				JSON.stringify(
					rid === '0'
						? {
								rid: 1,
								full_update: true,
								torrents: { fixture: { name: 'Example transfer', state: 'uploading' } },
								server_state: { dl_info_speed: 4000, up_info_speed: 1500 },
							}
						: { rid: Number(rid) + 1 }
				)
			)
			return
		}
		requests.push({ authorization, cookie })
		response.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'SID=fixture-qbittorrent-session' })
		response.end('[]')
	})
	const upstreamPort = await listen(upstream)
	const reservation = createServer()
	const port = await listen(reservation)
	await close(reservation)
	const origin = `http://${hostname}:${port}`
	const proxy = spawn(process.execPath, [...(fixtureDiscover ? ['--import', preload] : []), 'tools/dev-proxy.js', '--static'], {
		env: {
			...process.env,
			NODE_ENV: 'production',
			QWB_CONFIG_PATH: '',
			QWB_PORT: String(port),
			QWB_BIND_HOST: '',
			QWB_ORIGIN: origin,
			QWB_AUTH_DATABASE: join(scratch, 'auth.sqlite'),
			QWB_MONITORING_DATABASE: join(scratch, 'monitoring.sqlite'),
			QWB_MONITORING_MOUNTS: '[]',
			QWB_QBITTORRENT_POLL_INTERVAL_SECONDS: '1',
			QWB_QBITTORRENT_IDLE_POLL_INTERVAL_SECONDS: '60',
			QWB_QBITTORRENT_ACTIVE_WINDOW_SECONDS: '30',
			BETTER_AUTH_SECRET: useConfigFile ? undefined : secret,
			QWB_ADMIN_USERNAME: 'qwb-admin',
			QWB_ADMIN_PASSWORD: password,
			QWB_LIBRARY_ENABLED: useConfigFile ? undefined : '1',
			QWB_LIBRARY_DATABASE: join(scratch, 'inventory.sqlite'),
			QWB_LIBRARY_TVSHOWS_DIR: join(scratch, 'tvshows'),
			QWB_LIBRARY_MOVIES_DIR: join(scratch, 'movies'),
			QWB_LIBRARY_PATH_MAPPINGS: '[]',
			QWB_LIBRARY_SCAN_INTERVAL_SECONDS: useConfigFile ? undefined : '0',
			QWB_LIBRARY_MOVIES_SCAN_INTERVAL_SECONDS: '0',
			QWB_LIBRARY_TVSHOWS_SCAN_INTERVAL_SECONDS: '0',
			QBITTORRENT_INSTANCE_URL: `http://${host}:${upstreamPort}`,
			QBITTORRENT_API_TOKEN: useConfigFile ? undefined : qbtToken,
			QWB_MCP_HTTP_TOKEN: mcpToken,
			TMDB_ACCESS_TOKEN: fixtureDiscover ? 'tmdb-fixture-token' : '',
			QWB_TMDB_RELEASE_REGION: 'US',
			QWB_LIBRARY_TMDB_REFRESH_INTERVAL_SECONDS: '0',
			QWB_LIBRARY_TVDB_REFRESH_INTERVAL_SECONDS: '0',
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
	return {
		port,
		origin,
		requests,
		syncRequests,
		health() {
			return fetch(`http://${host}:${port}/healthz`).then(
				(response) => response.status,
				() => startupLog
			)
		},
		async close() {
			proxy.kill()
			await exited
			await close(upstream)
			await rm(scratch, { recursive: true, force: true })
		},
	}
}

test('requires a QWB session for browser APIs while HTTP and stdio MCP keep using a separate token', { timeout: 20_000 }, async () => {
	const proxy = await startProxy()
	const { port, origin, requests, syncRequests } = proxy
	const httpClient = new Client({ name: 'qwb-http-fixture', version: '1.0.0' })
	const stdioClient = new Client({ name: 'qwb-stdio-fixture', version: '1.0.0' })
	try {
		await expect.poll(proxy.health, { timeout: 7500 }).toBe(200)
		const torrentsUrl = `${origin}/api/v2/torrents/info`
		const libraryUrl = `${origin}/api/library/v1/status`
		const searchUrl = `${origin}/api/search/v1?${new URLSearchParams({ q: '/^Example transfer$/i' })}`
		const discoverUrl = `${origin}/api/discover/v1`
		const discoverWatchlist = `${discoverUrl}/watchlist/show/123`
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
		expect((await fetch(searchUrl, { headers: bearer })).status).toBe(401)
		expect((await fetch(discoverUrl)).status).toBe(401)
		expect((await fetch(`${discoverUrl}/regions`)).status).toBe(401)
		expect((await fetch(discoverWatchlist, { method: 'PUT' })).status).toBe(401)
		const monitoringUrl = `${origin}/api/monitoring/v1`
		expect((await fetch(monitoringUrl)).status).toBe(401)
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
		await expect.poll(() => syncRequests.length).toBe(1)
		expect((await fetch(monitoringUrl, { headers: { Cookie } })).status).toBe(200)
		const searched = await fetch(searchUrl, { headers: { Cookie } })
		expect(searched.status).toBe(200)
		expect(await searched.json()).toMatchObject({
			groups: [{ kind: 'torrent', total: 1, results: [{ hash: 'fixture', title: 'Example transfer' }] }],
			unavailable: [],
		})
		expect((await fetch(searchUrl, { headers: { Cookie, Origin: 'https://other.invalid' } })).status).toBe(403)
		const discover = await fetch(`${discoverUrl}?feed=on-tv`, { headers: { Cookie } })
		expect(discover.status).toBe(200)
		expect(discover.headers.get('cache-control')).toBe('no-store')
		expect(await discover.json()).toMatchObject({
			feed: 'on-tv',
			kind: 'show',
			page: 1,
			totalPages: 0,
			status: 'unconfigured',
			watchlistAvailable: false,
			items: [],
		})
		expect((await fetch(discoverWatchlist, { method: 'PUT', headers: { Cookie } })).status).toBe(503)
		expect((await fetch(discoverWatchlist, { method: 'PUT', headers: { Cookie, Origin: 'https://other.invalid' } })).status).toBe(403)
		expect((await fetch(`${discoverUrl}/watchlist/movie/1e3`, { method: 'PUT', headers: { Cookie } })).status).toBe(400)
		expect((await fetch(`${discoverUrl}?page=501`, { headers: { Cookie } })).status).toBe(400)
		expect((await fetch(`${discoverUrl}?period=month`, { headers: { Cookie } })).status).toBe(400)
		expect((await fetch(`${discoverUrl}?feed=streaming&region=Europe`, { headers: { Cookie } })).status).toBe(400)
		expect((await fetch(`${discoverUrl}?feed=streaming&region=FR&region=US`, { headers: { Cookie } })).status).toBe(400)
		expect(syncRequests).toHaveLength(1)
		const torrentResponse = await fetch(torrentsUrl, { headers: { Cookie } })
		expect(torrentResponse.status).toBe(200)
		expect(torrentResponse.headers.get('set-cookie')).toBeNull()
		await expect.poll(() => syncRequests.length, { timeout: 5000 }).toBeGreaterThan(1)
		expect(requests).toEqual([{ authorization: `Bearer ${qbtToken}`, cookie: undefined }])
		expect((await fetch(libraryUrl, { headers: { Cookie } })).status).toBe(200)
		const syncUrl = `${origin}/api/v2/sync/maindata`
		const fetchSync = async (rid: number) => {
			const response = await fetch(`${syncUrl}?rid=${rid}`, { headers: { Cookie } })
			expect(response.status).toBe(200)
			return response.json()
		}
		const initialSync = await fetchSync(0)
		expect(initialSync).toMatchObject({ full_update: true, torrents: { fixture: { state: 'uploading' } } })
		const cached = await Promise.all([fetchSync(initialSync.rid), fetchSync(initialSync.rid), fetchSync(0)])
		expect(cached[0]).not.toHaveProperty('full_update')
		expect(cached[0].rid).toBe(initialSync.rid)
		expect(cached[2]).toMatchObject({ full_update: true, torrents: { fixture: { name: 'Example transfer' } } })
		expect(syncRequests[0]).toEqual({ rid: '0', authorization: `Bearer ${qbtToken}`, cookie: undefined })
		expect(syncRequests.map(({ rid }) => rid)).toEqual(syncRequests.map((_, index) => String(index)))
		const monitoring = await fetch(`${monitoringUrl}?period=hour`, { headers: { Cookie } })
		expect(monitoring.status).toBe(200)
		expect(await monitoring.json()).toMatchObject({
			period: 'hour',
			connection: { connected: true },
			current: { totalTorrents: 1, errorTorrents: 0, states: { uploading: 1 } },
			buckets: expect.arrayContaining([
				expect.objectContaining({
					downloadSpeed: { minimum: 4000, average: 4000, maximum: 4000 },
					uploadSpeed: { minimum: 1500, average: 1500, maximum: 1500 },
				}),
			]),
			unassociated: null,
		})
		expect((await fetch(`${monitoringUrl}?period=year`, { headers: { Cookie } })).status).toBe(400)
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
		await proxy.close()
	}
})

test('a cached Discover page reads current watchlist membership after the card action', { timeout: 20_000 }, async () => {
	const proxy = await startProxy('localhost', false, true)
	try {
		await expect.poll(proxy.health, { timeout: 7500 }).toBe(200)
		const login = await fetch(`${proxy.origin}/api/auth/sign-in/username`, {
			method: 'POST',
			headers: { Origin: proxy.origin, 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'qwb-admin', password }),
		})
		expect(login.status).toBe(200)
		const Cookie = login.headers
			.getSetCookie()
			.map((value) => value.split(';', 1)[0])
			.join('; ')
		const headers = { Cookie }
		const discover = `${proxy.origin}/api/discover/v1`
		const readCard = async () => {
			const response = await fetch(discover, { headers })
			expect(response.status).toBe(200)
			const body = await response.json()
			expect(body.watchlistAvailable).toBe(true)
			return body.items[0].membership
		}
		expect(await readCard()).toEqual({ libraryKey: null, watchlisted: false })
		const add = await fetch(`${discover}/watchlist/movie/77`, { method: 'PUT', headers })
		expect(add.status).toBe(200)
		expect(await add.json()).toEqual({ membership: { libraryKey: null, watchlisted: true } })
		expect(await readCard()).toEqual({ libraryKey: null, watchlisted: true })
		const remove = await fetch(`${proxy.origin}/api/library/v1/media/watchlist/77`, { method: 'DELETE', headers })
		expect(remove.status).toBe(200)
		expect(await readCard()).toEqual({ libraryKey: null, watchlisted: false })
		const regions = await fetch(`${discover}/regions`, { headers })
		expect(regions.status).toBe(200)
		expect(await regions.json()).toMatchObject({
			defaultRegion: 'US',
			regions: [
				{ code: 'FR', name: 'France' },
				{ code: 'US', name: 'United States' },
			],
		})
		const usa = await fetch(`${discover}?feed=streaming`, { headers })
		const france = await fetch(`${discover}?feed=streaming&region=fr`, { headers })
		expect(usa.status).toBe(200)
		expect(france.status).toBe(200)
		expect(await usa.json()).toMatchObject({ region: 'US', items: [{ title: 'Fixture Movie US' }] })
		expect(await france.json()).toMatchObject({ region: 'FR', items: [{ title: 'Fixture Movie FR' }] })
	} finally {
		await proxy.close()
	}
})

test('signs the administrator in over HTTP and serves the Library enabled by qwb.conf', { timeout: 20_000 }, async () => {
	const proxy = await startProxy('qwb.lan.test', true)
	const { origin, port } = proxy
	const loginPath = '/api/auth/sign-in/username'
	const torrentsPath = '/api/v2/torrents/info'
	const credentials = JSON.stringify({ username: 'qwb-admin', password })

	async function send(path: string, headers: Record<string, string> = {}, body?: string) {
		// Send browser headers to loopback without DNS or a LAN listener.
		const outgoing = request(`http://${host}:${port}${path}`, {
			method: body ? 'POST' : 'GET',
			headers: { Host: new URL(origin).host, Origin: origin, ...headers },
		})
		const response = once(outgoing, 'response')
		outgoing.end(body)
		const [incoming]: IncomingMessage[] = await response
		const ended = once(incoming, 'end')
		incoming.resume()
		await ended
		return { status: incoming.statusCode, cookies: incoming.headers['set-cookie'] }
	}

	try {
		await expect.poll(proxy.health, { timeout: 7500 }).toBe(200)
		expect((await send(torrentsPath)).status).toBe(401)
		const login = await send(loginPath, { 'Content-Type': 'application/json' }, credentials)
		expect(login.status).toBe(200)
		const sessionCookie = login.cookies?.find((cookie) => cookie.startsWith('qwb.session_token='))
		const attributes = sessionCookie?.split(';').map((attribute) => attribute.trim().toLowerCase())
		expect(attributes).toEqual(expect.arrayContaining(['httponly', 'samesite=lax']))
		expect(attributes).not.toContain('secure')
		const Cookie = login.cookies?.map((cookie) => cookie.split(';', 1)[0]).join('; ') ?? ''
		expect((await send(torrentsPath, { Cookie })).status).toBe(200)
		expect((await send('/api/library/v1/status', { Cookie })).status).toBe(200)
		expect((await send('/api/library/v1/folders', { Cookie })).status).toBe(200)
		expect((await send('/api/library/v1/media/titles?kind=movie', { Cookie })).status).toBe(200)
		expect((await send('/api/library/v1/media/titles?kind=show', { Cookie })).status).toBe(200)
		expect((await send('/api/library/v1/storage/preview', { Cookie })).status).toBe(404)
		expect(proxy.requests).toEqual([{ authorization: `Bearer ${qbtToken}`, cookie: undefined }])
		expect((await send(torrentsPath, { Cookie, Origin: 'http://other.lan.test' })).status).toBe(403)
		expect((await send(torrentsPath, { Cookie, Host: `other.lan.test:${port}` })).status).toBe(403)
	} finally {
		await proxy.close()
	}
})
