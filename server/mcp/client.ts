type RequestValue = string | number | boolean | undefined
type RequestFields = Record<string, RequestValue>
const trailingSlashes = /\/+$/
const invalidPathCharacters = /[?#\\]/
const htmlPage = /^(?:<!doctype\s+html|<html\b)/i

interface RequestOptions {
	method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
	query?: RequestFields
}

interface LibraryOptions extends RequestOptions {
	body?: unknown
}

interface TorrentOptions extends RequestOptions {
	form?: RequestFields
}

interface ClientOptions {
	baseUrl: string
	bearerToken?: string
	fetch?: typeof fetch
	timeoutMs?: number
}

export interface QwbClient {
	library<T = unknown>(path: string, options?: LibraryOptions): Promise<T>
	torrent<T = unknown>(path: string, options?: TorrentOptions): Promise<T>
}

export function parseQwbBaseUrl(value: string) {
	const url = URL.parse(value)
	if (!(url && ['http:', 'https:'].includes(url.protocol)) || url.username || url.password || url.search || url.hash) {
		throw new Error('QWB_MCP_URL must be an HTTP(S) base URL without credentials, a query, or a fragment.')
	}
	url.pathname = `${url.pathname.replace(trailingSlashes, '')}/`
	return url
}

function fields(values?: RequestFields) {
	const params = new URLSearchParams()
	for (const [key, value] of Object.entries(values ?? {})) {
		if (value !== undefined) {
			params.set(key, String(value))
		}
	}
	return params
}

function requestUrl(api: URL, path: string, query?: RequestFields) {
	if (!path.startsWith('/') || path.startsWith('//') || invalidPathCharacters.test(path)) {
		throw new Error('Invalid QWB API path.')
	}
	const url = new URL(path.slice(1), api)
	if (url.origin !== api.origin || !url.pathname.startsWith(api.pathname)) {
		throw new Error('Invalid QWB API path.')
	}
	url.search = fields(query).toString()
	return url
}

function responseData(value: string, response: Response): unknown {
	if (!value) {
		return null
	}
	if (response.headers.get('content-type')?.includes('application/json')) {
		try {
			return JSON.parse(value)
		} catch {
			throw new Error('QWB returned invalid JSON.')
		}
	}
	return value
}

function responseError(status: number, data: unknown, library: boolean) {
	if (library && data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') {
		return new Error(`QWB library API returned HTTP ${status}. ${data.error}`)
	}
	if (library && status === 404) {
		return new Error('QWB library API returned HTTP 404. Verify the library is enabled and the requested item exists.')
	}
	return new Error(`${library ? 'QWB library' : 'qBittorrent'} API returned HTTP ${status}.`)
}

function requestInit({ method = 'GET', body, form }: LibraryOptions & TorrentOptions, bearerToken?: string): RequestInit {
	const headers = new Headers({ Accept: 'application/json, text/plain' })
	if (bearerToken) {
		headers.set('Authorization', `Bearer ${bearerToken}`)
	}
	if (form) {
		return { method, headers, body: fields(form) }
	}
	if (body !== undefined) {
		headers.set('Content-Type', 'application/json')
		return { method, headers, body: JSON.stringify(body) }
	}
	return { method, headers }
}

export function createQwbClient({ baseUrl, bearerToken, timeoutMs = 60_000, fetch: fetchRequest = fetch }: ClientOptions): QwbClient {
	const base = parseQwbBaseUrl(baseUrl)
	const libraryApi = new URL('api/library/v1/', base)
	const torrentApi = new URL('api/v2/', base)

	async function request<T>(api: URL, path: string, options: LibraryOptions & TorrentOptions = {}): Promise<T> {
		const url = requestUrl(api, path, options.query)
		const init = requestInit(options, bearerToken)
		const signal = AbortSignal.timeout(timeoutMs)
		let response: Response
		let payload: string
		try {
			response = await fetchRequest(url, { ...init, redirect: 'error', signal })
			payload = await response.text()
		} catch {
			throw new Error(
				signal.aborted ? 'The QWB API request timed out.' : 'Could not reach the QWB API. Check the configured URL and connection.'
			)
		}
		const data = responseData(payload, response)
		if (!response.ok) {
			throw responseError(response.status, data, api === libraryApi)
		}
		if (typeof data === 'string' && (api === libraryApi || htmlPage.test(data.trimStart()))) {
			throw new Error('QWB returned a web page or unexpected text. Check that QWB_MCP_URL points to the QWB proxy.')
		}
		return data as T
	}

	return {
		library: (path, options) => request(libraryApi, path, options),
		torrent: (path, options) => request(torrentApi, path, options),
	}
}
