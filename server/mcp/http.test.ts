// @vitest-environment node

import { once } from 'node:events'
import { type Server, createServer } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QwbClient } from './client.ts'
import { createQwbMcpHttpHandler } from './http.ts'

const token = 'qwb-mcp-fixture-token-not-a-credential'
const allowedOrigin = 'https://trusted-client.example'
const authorization = `Bearer ${token}`
const accept = 'application/json, text/event-stream'
const bearerChallenge = /^Bearer\b/i
const status = { scanning: false, lastScanAt: null, roots: [], torrentInventory: 'unavailable' }
const statusRequest = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'qwb_library_status', arguments: {} } }

describe('QWB Streamable HTTP MCP', () => {
	const library = vi.fn(async () => status)
	const torrent = vi.fn(async () => [])
	let listener: Server
	let endpoint: URL

	beforeEach(async () => {
		library.mockClear()
		torrent.mockClear()
		const client = { library, torrent } as unknown as QwbClient
		listener = createServer(createQwbMcpHttpHandler({ client, token, allowedOrigins: [allowedOrigin] }))
		const listening = once(listener, 'listening')
		listener.listen(0, '127.0.0.1')
		await listening
		const address = listener.address()
		if (!address || typeof address === 'string') {
			throw new Error('The MCP fixture did not bind to a loopback port.')
		}
		endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`)
	})

	afterEach(async () => {
		if (listener?.listening) {
			await new Promise<void>((resolve, reject) => {
				listener.close((error) => (error ? reject(error) : resolve()))
				listener.closeAllConnections()
			})
		}
	})

	function post(body: string, headers: Record<string, string> = {}) {
		return fetch(endpoint, { method: 'POST', headers: { authorization, accept, 'content-type': 'application/json', ...headers }, body })
	}

	it('initializes through the official SDK, lists tools and reads status without allocating a session', async () => {
		const responses: { status: number; sessionId: string | null }[] = []
		const observeFetch: typeof fetch = async (input, init) => {
			const response = await fetch(input, init)
			responses.push({ status: response.status, sessionId: response.headers.get('mcp-session-id') })
			return response
		}
		const transport = new StreamableHTTPClientTransport(endpoint, {
			requestInit: { headers: { authorization, origin: allowedOrigin } },
			fetch: observeFetch,
		})
		const client = new Client({ name: 'qwb-http-test-client', version: '1.0.0' })
		try {
			await client.connect(transport)
			expect(client.getServerVersion()?.name).toBe('qwb')
			const { tools } = await client.listTools()
			expect(tools.map(({ name }) => name)).toContain('qwb_library_status')
			const result = await client.callTool({ name: 'qwb_library_status', arguments: {} })
			expect(result.structuredContent).toEqual(status)
			expect(transport.sessionId).toBeUndefined()
			expect(responses.map((response) => response.status)).toContain(202)
			expect(responses.every((response) => response.sessionId === null)).toBe(true)
			expect(library).toHaveBeenCalledExactlyOnceWith('/status')
			expect(torrent).not.toHaveBeenCalled()
		} finally {
			await client.close()
		}
	})

	it.each(['POST', 'GET', 'DELETE'])('requires the bearer token for %s', async (method) => {
		for (const credential of [undefined, 'Bearer incorrect-fixture-token']) {
			const headers = new Headers({ accept, 'content-type': 'application/json' })
			if (credential) {
				headers.set('authorization', credential)
			}
			const response = await fetch(endpoint, { method, headers, body: method === 'POST' ? '{broken' : undefined })
			expect(response.status).toBe(401)
			expect(response.headers.get('www-authenticate')).toMatch(bearerChallenge)
			expect(response.headers.get('mcp-session-id')).toBeNull()
			await response.body?.cancel()
		}
		expect(library).not.toHaveBeenCalled()
		expect(torrent).not.toHaveBeenCalled()
	})

	it.each(['GET', 'DELETE'])('rejects authenticated %s because the endpoint has no persistent stream or session', async (method) => {
		const response = await fetch(endpoint, { method, headers: { authorization, accept } })
		expect(response.status).toBe(405)
		expect(response.headers.get('allow')).toBe('POST')
		expect(response.headers.get('mcp-session-id')).toBeNull()
		await response.body?.cancel()
		expect(library).not.toHaveBeenCalled()
	})

	it('rejects a disallowed Origin before parsing or calling tools', async () => {
		const origin = { origin: 'https://untrusted-client.example' }
		for (const body of ['{broken', JSON.stringify(statusRequest)]) {
			const response = await post(body, origin)
			expect(response.status).toBe(403)
			expect(response.headers.get('mcp-session-id')).toBeNull()
			await response.body?.cancel()
		}
		expect(library).not.toHaveBeenCalled()
		expect(torrent).not.toHaveBeenCalled()
	})

	it('returns a bad request for malformed JSON without calling QWB', async () => {
		const response = await post('{broken')
		expect(response.status).toBe(400)
		expect(response.headers.get('mcp-session-id')).toBeNull()
		await response.body?.cancel()
		expect(library).not.toHaveBeenCalled()
	})

	it('rejects oversized JSON requests without calling QWB', async () => {
		const response = await post(JSON.stringify({ value: 'x'.repeat(1024 * 1024) }))
		expect(response.status).toBe(413)
		expect(response.headers.get('mcp-session-id')).toBeNull()
		await response.body?.cancel()
		expect(library).not.toHaveBeenCalled()
	})

	it('ignores a supplied session ID and can read tools without an earlier initialize request', async () => {
		const response = await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), { 'mcp-session-id': 'unrecognized' })
		expect(response.status).toBe(200)
		expect(response.headers.get('mcp-session-id')).toBeNull()
		expect(await response.text()).toContain('qwb_library_status')
		expect(library).not.toHaveBeenCalled()
	})
})
