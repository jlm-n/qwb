import { timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync } from 'node:fs'
import { type IncomingMessage, type Server, request } from 'node:http'
import { dirname, isAbsolute } from 'node:path'
import { Readable } from 'node:stream'

const workerHeader = 'x-qwb-worker-token'
const workerOrigin = 'http://qwb-worker'
const tokenFormat = /^[a-f0-9]{64}$/

function workerResponse(incoming: IncomingMessage) {
	const status = incoming.statusCode ?? 502
	const headers = new Headers()
	for (const [name, values] of Object.entries(incoming.headersDistinct)) {
		for (const value of values ?? []) {
			headers.append(name, value)
		}
	}
	if (status === 204 || status === 205 || status === 304) {
		incoming.resume()
		return new Response(null, { status, headers })
	}
	return new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers })
}

export function createGoWorker(environment: NodeJS.ProcessEnv) {
	const socket = environment.QWB_GO_WORKER_SOCKET ?? ''
	const token = environment.QWB_GO_WORKER_TOKEN ?? ''
	if (!(isAbsolute(socket) && tokenFormat.test(token))) {
		throw new Error('Go worker requires a private socket path and launch token.')
	}
	const directory = lstatSync(dirname(socket))
	if (!directory.isDirectory() || (directory.mode & 0o077) !== 0 || directory.uid !== process.getuid?.()) {
		throw new Error('Go worker socket directory must be private and owned by the worker user.')
	}
	const expected = Buffer.from(token)

	function authorize(request: IncomingMessage) {
		const supplied = request.headersDistinct[workerHeader]
		delete request.headers[workerHeader]
		if (supplied?.length !== 1) {
			return false
		}
		const candidate = Buffer.from(supplied[0])
		return candidate.length === expected.length && timingSafeEqual(candidate, expected)
	}

	function listen(server: Server) {
		return new Promise<Server>((resolve, reject) => {
			server.once('error', reject)
			server.listen(socket, () => {
				server.off('error', reject)
				try {
					chmodSync(socket, 0o600)
					resolve(server)
				} catch (error) {
					server.close()
					reject(error)
				}
			})
		})
	}

	const fetchLocal: typeof fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input)
		if (url.origin !== workerOrigin) {
			throw new Error('Go worker MCP requests must stay on the worker socket.')
		}
		const headers = new Headers(init?.headers)
		headers.set(workerHeader, token)
		const body = init?.body
		if (body instanceof URLSearchParams) {
			headers.set('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8')
		} else if (body != null && typeof body !== 'string') {
			throw new Error('Unsupported Go worker request body.')
		}

		return new Promise<Response>((resolve, reject) => {
			const outgoing = request(
				{
					socketPath: socket,
					path: url.pathname + url.search,
					method: init?.method,
					headers: Object.fromEntries(headers),
					signal: init?.signal ?? undefined,
				},
				(incoming) => resolve(workerResponse(incoming))
			)
			outgoing.once('error', reject)
			outgoing.end(body?.toString())
		})
	}

	return { authorize, listen, baseUrl: workerOrigin, fetch: fetchLocal }
}
