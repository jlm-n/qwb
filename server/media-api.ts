import type { IncomingMessage } from 'node:http'
import { MediaCatalogError, type createMediaCatalog } from './media-catalog.ts'

const TITLE_ROUTE =
	/^\/media\/titles\/([A-Za-z0-9_-]+)(?:\/(matches|match|match-from-trackers|preferred-folder|show-header|refresh-metadata))?$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_REQUEST_BODY = 4096
const MAX_SHOW_QUERY = 200

function readDay(value: string | null): string | null {
	if (value === null) {
		return null
	}
	const date = new Date(`${value}T00:00:00Z`)
	if (!ISO_DAY.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
		throw new MediaCatalogError(400, 'Enter a valid calendar date in YYYY-MM-DD format.')
	}
	return value
}

export async function readJsonBody(request: IncomingMessage, { allowEmpty = false } = {}): Promise<unknown> {
	const chunks: Buffer[] = []
	let size = 0
	for await (const chunk of request) {
		const bytes = Buffer.from(chunk)
		size += bytes.length
		if (size > MAX_REQUEST_BODY) {
			throw new MediaCatalogError(413, 'The request is too large.')
		}
		chunks.push(bytes)
	}
	if (allowEmpty && size === 0) {
		return undefined
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8'))
	} catch {
		throw new MediaCatalogError(400, 'Send a valid JSON request.')
	}
}

async function readMatchId(request: IncomingMessage): Promise<number> {
	const body = await readJsonBody(request)
	if (
		typeof body !== 'object' ||
		body === null ||
		!('id' in body) ||
		typeof body.id !== 'number' ||
		!Number.isSafeInteger(body.id) ||
		body.id < 1
	) {
		throw new MediaCatalogError(400, 'Select a valid provider title.')
	}
	return body.id
}

type MediaCatalog = ReturnType<typeof createMediaCatalog>

async function titleResponse(catalog: MediaCatalog, request: IncomingMessage, url: URL, [, key, action]: RegExpExecArray) {
	switch (`${request.method} ${action ?? 'title'}`) {
		case 'GET title':
			return catalog.detail(key)
		case 'GET show-header':
			return catalog.showHeader(key)
		case 'POST refresh-metadata':
			return catalog.refreshTitleMetadata(key)
		case 'DELETE title':
			return catalog.removeTitle(key)
		case 'GET matches':
			return catalog.candidates(key, url.searchParams.get('q')?.trim())
		case 'PUT match':
			return catalog.match(key, await readMatchId(request))
		case 'POST match-from-trackers':
			return catalog.matchMovieFromTrackers(key)
		case 'PUT preferred-folder': {
			const body = await readJsonBody(request)
			if (!body || typeof body !== 'object' || !('folder' in body) || (body.folder !== null && typeof body.folder !== 'string')) {
				throw new MediaCatalogError(400, 'Choose an observed folder or reset the preference.')
			}
			return catalog.setPreferredFolder(key, body.folder)
		}
		default:
			throw new MediaCatalogError(405, 'Method not allowed for this media endpoint.')
	}
}

function readTitles(catalog: MediaCatalog, query: URLSearchParams) {
	const kind = query.get('kind')
	if (kind !== 'movie' && kind !== 'show') {
		throw new MediaCatalogError(400, 'Select movies or TV shows.')
	}
	const today = kind === 'show' ? readDay(query.get('today')) : null
	return catalog.titles(kind, today ?? undefined)
}

async function readMediaResponse(catalog: MediaCatalog, request: IncomingMessage, url: URL) {
	switch (`${request.method} ${url.pathname}`) {
		case 'GET /media/tvdb/languages':
			return { status: 200, body: await catalog.tvdbLanguages() }
		case 'PUT /media/tvdb/language': {
			const body = await readJsonBody(request)
			if (
				!body ||
				typeof body !== 'object' ||
				!('language' in body) ||
				(body.language !== null && typeof body.language !== 'string')
			) {
				throw new MediaCatalogError(400, 'Choose a language supported by TVDB or use the default.')
			}
			return { status: 200, body: await catalog.setTvdbLanguage(body.language) }
		}
		case 'GET /media/shows/search': {
			const query = url.searchParams.get('q')?.trim()
			if (!query || query.length > MAX_SHOW_QUERY) {
				throw new MediaCatalogError(400, `Enter a TV show title of up to ${MAX_SHOW_QUERY} characters.`)
			}
			return { status: 200, body: await catalog.searchShows(query) }
		}
		case 'POST /media/shows':
			return { status: 200, body: await catalog.addShow(await readMatchId(request)) }
		case 'GET /media/titles':
			return { status: 200, body: readTitles(catalog, url.searchParams) }
		case 'GET /media/calendar': {
			const from = readDay(url.searchParams.get('from'))
			const to = readDay(url.searchParams.get('to'))
			if (from && to && from > to) {
				throw new MediaCatalogError(400, 'The start date must be on or before the end date.')
			}
			return { status: 200, body: catalog.calendar(from, to) }
		}
		case 'POST /media/refresh': {
			catalog.refresh(true)
			return { status: 202, body: catalog.state() }
		}
		default: {
			const title = TITLE_ROUTE.exec(url.pathname)
			if (title) {
				return { status: 200, body: await titleResponse(catalog, request, url, title) }
			}
			throw new MediaCatalogError(404, 'Unknown media endpoint.')
		}
	}
}

export async function mediaResponse(catalog: MediaCatalog, request: IncomingMessage, url: URL) {
	try {
		return await readMediaResponse(catalog, request, url)
	} catch (error) {
		if (error instanceof MediaCatalogError) {
			return { status: error.status, body: { error: error.message } }
		}
		process.stderr.write(`[library metadata] Unexpected request error: ${(error as Error).message}\n`)
		return { status: 500, body: { error: 'Could not load the media library.' } }
	}
}
