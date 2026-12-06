const api = 'https://animez.to/api/v1/jackett/'
const requestTimeout = 12_000
const minute = 60_000
const tokenLifetimeSeconds = 86_400
const maxJsonBytes = 4 * 1024 * 1024
const unsignedInteger = /^\d+$/
const bearerToken = /^[!-~]{1,4096}$/
const searchFormats = { movie: ['MOVIE'], tv: ['TV', 'TV_SHORT', 'SPECIAL', 'OVA', 'ONA'] }

export interface AnimeZCredentials {
	username: string
	password: string
	pid: string
}

export interface AnimeZItem {
	id: number
	name: string
	releaseTitle?: string
	animeTitles: string[]
	size: number | null
	seeders: number | null
	completed: number | null
	infoHash?: string
	format?: string
	episodeStart?: number
	episodeEnd?: number
	collectionType?: string
}

type AnimeZErrorReason = 'rate-limit' | 'http-error' | 'authentication' | 'invalid-results' | 'timeout' | 'unreachable'

export class AnimeZApiError extends Error {
	readonly reason: AnimeZErrorReason
	readonly status?: number

	constructor(reason: AnimeZErrorReason, message: string, status?: number) {
		super(message)
		this.reason = reason
		this.status = status
	}
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' ? value.trim() || undefined : undefined
}

function integer(value: unknown): number | undefined {
	const numeric = typeof value === 'string' && unsignedInteger.test(value) ? Number(value) : value
	return typeof numeric === 'number' && Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined
}

function release(value: unknown, movie: boolean): AnimeZItem | undefined {
	const item = record(value)
	const id = integer(item?.id)
	const releaseTitle = text(item?.release_title)
	const name = text(item?.file_name) ?? releaseTitle
	const format = text(item?.format)?.toUpperCase()
	if (!(id && name) || text(item?.type)?.toLowerCase() === 'manga' || (movie && format && format !== 'MOVIE')) {
		return
	}
	const anime = record(item?.anime)
	return {
		id,
		name,
		releaseTitle,
		animeTitles: [text(anime?.title), text(anime?.title_romaji)].filter((title) => title !== undefined),
		size: integer(item?.file_size) ?? null,
		seeders: integer(item?.seed) ?? null,
		completed: integer(item?.completed) ?? null,
		infoHash: text(item?.info_hash),
		format,
		episodeStart: integer(item?.episode_start),
		episodeEnd: integer(item?.episode_end),
		collectionType: text(item?.collection_type)?.toLowerCase(),
	}
}

function rateLimitError(seconds: number) {
	return new AnimeZApiError('rate-limit', `AnimeZ API rate limit reached. Try again in ${seconds} seconds.`, 429)
}

function createRequestLimit(maximum: number) {
	const requests: number[] = []
	let retryAt = 0

	return {
		reserve() {
			const now = Date.now()
			while (requests.length > 0 && requests[0] <= now - minute) {
				requests.shift()
			}
			const next = Math.max(retryAt, requests.length >= maximum ? requests[0] + minute : 0)
			if (next > now) {
				throw rateLimitError(Math.ceil((next - now) / 1000))
			}
			requests.push(now)
		},
		defer(header: string | null) {
			const now = Date.now()
			const seconds = integer(header)
			const date = header ? Date.parse(header) : Number.NaN
			const until = seconds !== undefined ? now + seconds * 1000 : date
			retryAt = Math.max(retryAt, Number.isFinite(until) ? until : now + minute)
			return Math.max(1, Math.ceil((retryAt - now) / 1000))
		},
	}
}

async function discard(response: Response) {
	await response.body?.cancel().catch(() => undefined)
}

function networkError(signal: AbortSignal) {
	return signal.aborted
		? new AnimeZApiError('timeout', 'The AnimeZ request timed out.')
		: new AnimeZApiError('unreachable', 'AnimeZ could not be reached.')
}

async function request(url: URL, options: RequestInit, signal: AbortSignal, limit: ReturnType<typeof createRequestLimit>) {
	if (signal.aborted) {
		throw networkError(signal)
	}
	limit.reserve()
	let response: Response
	try {
		response = await fetch(url, { ...options, signal, redirect: 'manual' })
	} catch {
		throw networkError(signal)
	}
	if (response.status === 429) {
		const seconds = limit.defer(response.headers.get('Retry-After'))
		await discard(response)
		throw rateLimitError(seconds)
	}
	return response
}

async function requireSuccess(response: Response, authentication = false) {
	if (response.ok) {
		return response
	}
	await discard(response)
	if (authentication && [401, 403, 422].includes(response.status)) {
		throw new AnimeZApiError('authentication', 'AnimeZ rejected authentication. Check the username, password and PID.', response.status)
	}
	throw new AnimeZApiError('http-error', `AnimeZ returned HTTP ${response.status}.`, response.status)
}

async function json(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
	const reader = response.body?.getReader()
	const decoder = new TextDecoder()
	let bytes = 0
	let result = ''
	try {
		while (reader) {
			const { value, done } = await reader.read()
			if (done) {
				break
			}
			bytes += value.byteLength
			if (bytes > maxJsonBytes) {
				await reader.cancel()
				break
			}
			result += decoder.decode(value, { stream: true })
		}
		const parsed = bytes <= maxJsonBytes && record(JSON.parse(result + decoder.decode()))
		if (parsed) {
			return parsed
		}
	} catch {
		if (signal.aborted) {
			throw networkError(signal)
		}
	} finally {
		reader?.releaseLock()
	}
	throw new AnimeZApiError('invalid-results', 'AnimeZ returned an invalid response.')
}

export function createAnimeZClient(credentials: AnimeZCredentials) {
	const limits = {
		auth: createRequestLimit(3),
		search: createRequestLimit(10),
		download: createRequestLimit(10),
	}
	type AuthToken = { value: string; expiresAt: number }
	let token: AuthToken | undefined
	let pendingAuth: Promise<AuthToken> | undefined

	async function login(): Promise<AuthToken> {
		const signal = AbortSignal.timeout(requestTimeout)
		const response = await request(
			new URL('auth', api),
			{
				method: 'POST',
				headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
				body: JSON.stringify({ username: credentials.username, password: credentials.password, pid: credentials.pid }),
			},
			signal,
			limits.auth
		)
		const data = await json(await requireSuccess(response, true), signal)
		const value = text(data.token)
		const expiresIn = Math.min(integer(data.expiry) ?? tokenLifetimeSeconds, tokenLifetimeSeconds)
		if (!(value && bearerToken.test(value)) || expiresIn === 0) {
			throw new AnimeZApiError('invalid-results', 'AnimeZ returned an invalid authentication token.')
		}
		token = { value, expiresAt: Date.now() + expiresIn * 1000 }
		return token
	}

	function authToken(): Promise<AuthToken> {
		if (token && token.expiresAt > Date.now()) {
			return Promise.resolve(token)
		}
		pendingAuth ??= login().finally(() => {
			pendingAuth = undefined
		})
		return pendingAuth
	}

	async function authorized(url: URL, endpoint: 'search' | 'download', signal: AbortSignal) {
		if (signal.aborted) {
			throw networkError(signal)
		}
		const accept = endpoint === 'download' ? 'application/x-bittorrent, application/json' : 'application/json'
		function send(value: string) {
			return request(url, { headers: { Accept: accept, Authorization: `Bearer ${value}` } }, signal, limits[endpoint])
		}
		const previous = await authToken()
		const first = await send(previous.value)
		if (first.status !== 401) {
			return requireSuccess(first)
		}
		await discard(first)
		if (signal.aborted) {
			throw networkError(signal)
		}
		if (token === previous) {
			token = undefined
		}
		const refreshed = await authToken()
		return requireSuccess(await send(refreshed.value))
	}

	return {
		async search(name: string, page: number, kind?: keyof typeof searchFormats): Promise<{ items: AnimeZItem[]; nextPage?: number }> {
			const url = new URL('torrents', api)
			url.search = new URLSearchParams({
				q: name,
				type: 'anime',
				limit: '50',
				page: String(page),
				sort: 'completed',
				order: 'desc',
			}).toString()
			for (const format of kind ? searchFormats[kind] : []) {
				url.searchParams.append('format[]', format)
			}
			const signal = AbortSignal.timeout(requestTimeout)
			const data = await json(await authorized(url, 'search', signal), signal)
			if (!Array.isArray(data.data)) {
				throw new AnimeZApiError('invalid-results', 'AnimeZ returned an invalid result list.')
			}
			const current = integer(data.current_page)
			const last = integer(data.last_page)
			return {
				items: data.data.map((item) => release(item, kind === 'movie')).filter((item) => item !== undefined),
				nextPage: current === page && last && current < last && data.data.length > 0 ? page + 1 : undefined,
			}
		},
		download(id: number, signal: AbortSignal): Promise<Response> {
			if (!integer(id)) {
				return Promise.reject(new AnimeZApiError('invalid-results', 'AnimeZ returned an invalid torrent ID.'))
			}
			return authorized(new URL(`download/${id}`, api), 'download', signal)
		},
	}
}
