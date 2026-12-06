import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { QwbClient } from './client.ts'
import { createQwbMcpServer } from './server.ts'

const bearer = /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i
const maxRequestBodySize = 1024 * 1024

interface HttpOptions {
	client: QwbClient
	token: string
	allowedOrigins: Iterable<string>
}

function tokenDigest(token: string) {
	return createHash('sha256').update(token).digest()
}

function sendError(response: ServerResponse, status: number, message: string, code = -32000) {
	response.writeHead(status, { 'Content-Type': 'application/json' })
	response.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }))
}

async function serveMcpRequest(client: QwbClient, request: IncomingMessage, response: ServerResponse) {
	const server = createQwbMcpServer(client)
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize })
	let onClose: (() => void) | undefined
	try {
		await server.connect(transport)
		if (response.destroyed) {
			return
		}
		const disconnected = new Promise<void>((resolve) => {
			onClose = resolve
			response.once('close', resolve)
		})
		// A disconnected client can leave the SDK waiting for a JSON response.
		await Promise.race([transport.handleRequest(request, response), disconnected])
	} catch {
		if (response.destroyed || response.writableEnded) {
			return
		}
		if (response.headersSent) {
			response.destroy()
		} else {
			sendError(response, 500, 'The QWB MCP request failed.', -32603)
		}
	} finally {
		if (onClose) {
			response.off('close', onClose)
		}
		await server.close()
	}
}

export function createQwbMcpHttpHandler({ client, token, allowedOrigins }: HttpOptions) {
	if (bearer.exec(`Bearer ${token}`)?.[1] !== token) {
		throw new Error('QWB MCP HTTP requires a valid bearer token.')
	}
	const expected = tokenDigest(token)
	const origins = new Set(allowedOrigins)

	return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		response.setHeader('Cache-Control', 'no-store')
		const { origin, authorization } = request.headersDistinct
		if (origin && (origin.length !== 1 || !origins.has(origin[0]))) {
			sendError(response, 403, 'Origin is not allowed.')
			return
		}
		const supplied = authorization?.length === 1 ? bearer.exec(authorization[0])?.[1] : undefined
		if (!(supplied && timingSafeEqual(expected, tokenDigest(supplied)))) {
			response.setHeader('WWW-Authenticate', 'Bearer realm="qwb-mcp"')
			sendError(response, 401, 'A valid bearer token is required.')
			return
		}
		if (request.method !== 'POST') {
			response.setHeader('Allow', 'POST')
			sendError(response, 405, 'Method not allowed.')
			return
		}

		await serveMcpRequest(client, request, response)
	}
}
