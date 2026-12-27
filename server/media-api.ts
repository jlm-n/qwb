import type { IncomingMessage } from 'node:http'
import type { MediaTitle, MediaTitleDetail } from '../src/types/library-media.ts'
import { MediaCatalogError, type createMediaCatalog } from './media-catalog.ts'
import type { createShowRelocation } from './show-relocation.ts'

const TITLE_ROUTE =
	/^\/media\/titles\/([A-Za-z0-9_-]+)(?:\/(matches|match|auto-match|match-from-trackers|preferred-folder|preferred-folder-preview|show-header|tracker-links|refresh-metadata|tvdb-language))?$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const SEASON_NUMBER = /^(0|[1-9]\d*)$/
const RELOCATION_TOKEN = /^[a-f0-9]{64}$/
const MAX_REQUEST_BODY = 4096
const MAX_SHOW_QUERY = 200

export function readDay(value: string | null): string | null {
	if (value === null) {
		return null
	}
	const date = new Date(`${value}T00:00:00Z`)
	if (!ISO_DAY.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
		throw new MediaCatalogError(400, 'Enter a valid calendar date in YYYY-MM-DD format.')
	}
	return value
}

function readSeason(query: URLSearchParams) {
	const seasons = query.getAll('season')
	if (seasons.length === 0) {
		return
	}
	const season = Number(seasons[0])
	if (seasons.length !== 1 || !SEASON_NUMBER.test(seasons[0]) || !Number.isSafeInteger(season)) {
		throw new MediaCatalogError(400, 'Choose a valid season number. Use zero for Specials.')
	}
	return season
}

export async function readJsonBody(request: IncomingMessage, { allowEmpty = false, maxBytes = MAX_REQUEST_BODY } = {}): Promise<unknown> {
	const chunks: Buffer[] = []
	let size = 0
	for await (const chunk of request) {
		const bytes = Buffer.from(chunk)
		size += bytes.length
		if (size > maxBytes) {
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

async function readTvdbLanguageChange(request: IncomingMessage) {
	const body = await readJsonBody(request)
	if (!body || typeof body !== 'object' || !('language' in body) || (body.language !== null && typeof body.language !== 'string')) {
		throw new MediaCatalogError(400, 'Choose a language supported by TVDB or use the original language.')
	}
	const refresh = 'refresh' in body ? body.refresh : false
	if (typeof refresh !== 'boolean') {
		throw new MediaCatalogError(400, 'Choose whether to refresh the TV show metadata.')
	}
	return { language: body.language, refresh }
}

type MediaCatalog = ReturnType<typeof createMediaCatalog>

interface MediaTitleActions {
	showRelocation: ReturnType<typeof createShowRelocation>
	onTitleDeleted: (title: MediaTitle) => void
	titleMediaInfo: (detail: MediaTitleDetail) => MediaTitleDetail
}

async function savePreferredFolder(catalog: MediaCatalog, key: string, request: IncomingMessage, titleActions?: MediaTitleActions) {
	const body = await readJsonBody(request)
	if (!body || typeof body !== 'object' || !('folder' in body) || (body.folder !== null && typeof body.folder !== 'string')) {
		throw new MediaCatalogError(400, 'Choose a folder or reset the preference.')
	}
	const relocate = 'relocate' in body ? body.relocate : false
	if (typeof relocate !== 'boolean') {
		throw new MediaCatalogError(400, 'Choose whether to relocate linked torrents.')
	}
	const previewToken = 'previewToken' in body ? body.previewToken : undefined
	if (previewToken !== undefined && (typeof previewToken !== 'string' || !RELOCATION_TOKEN.test(previewToken) || !relocate)) {
		throw new MediaCatalogError(400, 'Use a valid preview token to relocate linked torrents.')
	}
	if (titleActions && catalog.detail(key).title.kind === 'show') {
		return titleActions.showRelocation.save(key, body.folder, relocate, previewToken)
	}
	if (relocate) {
		throw new MediaCatalogError(400, 'Torrent relocation is available for TV shows.')
	}
	return catalog.setPreferredFolder(key, body.folder)
}

async function previewPreferredFolder(catalog: MediaCatalog, key: string, request: IncomingMessage, titleActions?: MediaTitleActions) {
	if (!titleActions || catalog.detail(key).title.kind !== 'show') {
		throw new MediaCatalogError(400, 'Torrent relocation is available for TV shows.')
	}
	const body = await readJsonBody(request)
	if (!body || typeof body !== 'object' || !('folder' in body) || typeof body.folder !== 'string') {
		throw new MediaCatalogError(400, 'Choose an explicit save path to relocate linked torrents.')
	}
	return titleActions.showRelocation.preview(key, body.folder)
}

async function titleResponse(
	catalog: MediaCatalog,
	request: IncomingMessage,
	url: URL,
	[, key, action]: RegExpExecArray,
	titleActions?: MediaTitleActions
) {
	switch (`${request.method} ${action ?? 'title'}`) {
		case 'GET title': {
			const detail = catalog.detail(key)
			return titleActions?.titleMediaInfo(detail) ?? detail
		}
		case 'GET show-header':
			return catalog.showHeader(key)
		case 'GET tracker-links':
			return catalog.trackerLinks(key)
		case 'POST refresh-metadata':
			return catalog.refreshTitleMetadata(key, readSeason(url.searchParams))
		case 'GET tvdb-language':
			return catalog.tvdbLanguages(key)
		case 'PUT tvdb-language': {
			const { language, refresh } = await readTvdbLanguageChange(request)
			return catalog.setTvdbLanguage(key, language, refresh)
		}
		case 'DELETE title': {
			const { title } = catalog.detail(key)
			if (title.kind === 'show' && titleActions?.showRelocation.read(key).refreshing) {
				throw new MediaCatalogError(409, 'Wait for the current torrent relocation to finish.')
			}
			const result = catalog.removeTitle(key)
			titleActions?.onTitleDeleted(title)
			return result
		}
		case 'GET matches':
			return catalog.candidates(key, url.searchParams.get('q')?.trim())
		case 'PUT match':
			return catalog.match(key, await readMatchId(request))
		case 'POST auto-match':
			return { title: await catalog.autoMatchMovie(key) }
		case 'POST match-from-trackers':
			return catalog.matchMovieFromTrackers(key)
		case 'GET preferred-folder': {
			if (titleActions && catalog.detail(key).title.kind === 'show') {
				return titleActions.showRelocation.read(key)
			}
			throw new MediaCatalogError(405, 'Method not allowed for this media endpoint.')
		}
		case 'PUT preferred-folder':
			return savePreferredFolder(catalog, key, request, titleActions)
		case 'POST preferred-folder-preview':
			return previewPreferredFolder(catalog, key, request, titleActions)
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

async function readMediaResponse(catalog: MediaCatalog, request: IncomingMessage, url: URL, titleActions?: MediaTitleActions) {
	switch (`${request.method} ${url.pathname}`) {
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
				return { status: 200, body: await titleResponse(catalog, request, url, title, titleActions) }
			}
			throw new MediaCatalogError(404, 'Unknown media endpoint.')
		}
	}
}

export async function mediaResponse(catalog: MediaCatalog, request: IncomingMessage, url: URL, titleActions?: MediaTitleActions) {
	try {
		return await readMediaResponse(catalog, request, url, titleActions)
	} catch (error) {
		if (error instanceof MediaCatalogError) {
			return { status: error.status, body: { error: error.message } }
		}
		process.stderr.write(`[library metadata] Unexpected request error: ${(error as Error).message}\n`)
		return { status: 500, body: { error: 'Could not load the media library.' } }
	}
}
