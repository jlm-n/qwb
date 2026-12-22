import { SaxesParser, type SaxesTagNS } from 'saxes'

export const C411_PAGE_SIZE = 100
export const C411_REQUEST_DELAY_MS = 4_100

const searchModes = { movie: 'movie', tv: 'tvsearch' }
const categories = { movie: '2000,2010,2030,2050,2060,2070,2080,2090', tv: '5000,5060,5070,5080' }
const digits = /^\d+$/

export type C411SearchParams = { name?: string; tmdbId?: number; imdbId?: string; kind?: 'movie' | 'tv'; season?: number; episode?: number }

export function c411SearchUrl(base: URL, apiKey: string, params: C411SearchParams, offset: number): URL {
	const { name, tmdbId, imdbId, kind, season, episode } = params
	const url = new URL('api/torznab', base)
	const query = url.searchParams
	query.set('apikey', apiKey)
	query.set('t', kind ? searchModes[kind] : 'search')
	query.set('limit', String(C411_PAGE_SIZE))
	if (name) {
		query.set('q', name)
	}
	if (kind) {
		query.set('cat', categories[kind])
	}
	if (tmdbId !== undefined) {
		query.set('tmdbid', String(tmdbId))
	}
	if (imdbId) {
		query.set('imdbid', imdbId)
	}
	// For a season pack, C411 accepts a season marker in q. It uses season with ep for episodes.
	if (episode !== undefined) {
		query.set('ep', String(episode))
		if (season !== undefined) {
			query.set('season', String(season))
		}
	}
	if (offset > 0) {
		query.set('offset', String(offset))
	}
	return url
}

export interface C411Item {
	title: string
	detailsUrl: string
	downloadUrl: string
	size?: string
	seeders?: string
	completed?: string
	infoHash?: string
	tmdbId?: string
	imdbId?: string
	category?: string
}

type C411Feed = { items: C411Item[]; total?: number; offset?: number }
type TextField = 'title' | 'detailsUrl' | 'size'
type AttrField = 'seeders' | 'completed' | 'infoHash' | 'tmdbId' | 'imdbId' | 'category' | 'size'

const textFields = new Map<string, TextField>([
	['title', 'title'],
	['link', 'detailsUrl'],
	['size', 'size'],
])
const attrFields = new Map<string, AttrField>([
	['seeders', 'seeders'],
	['grabs', 'completed'],
	['infohash', 'infoHash'],
	['tmdbid', 'tmdbId'],
	['imdbid', 'imdbId'],
	['category', 'category'],
	['size', 'size'],
])

function safeInteger(value = ''): number | undefined {
	const numeric = Number(value)
	return digits.test(value) && Number.isSafeInteger(numeric) ? numeric : undefined
}

function invalidFeed(): never {
	throw new Error('C411 returned an invalid Torznab result list.')
}

function itemAttribute(tag: SaxesTagNS, item: C411Item) {
	if (tag.local === 'enclosure') {
		item.downloadUrl = tag.attributes.url?.value.trim() ?? ''
		item.size ??= tag.attributes.length?.value.trim()
	}
	if (tag.local === 'attr') {
		const field = attrFields.get(tag.attributes.name?.value)
		if (field) {
			item[field] ??= tag.attributes.value?.value.trim()
		}
	}
}

export function parseC411Feed(xml: string): C411Feed {
	const result: C411Feed = { items: [] }
	const parser = new SaxesParser({ xmlns: true })
	let depth = 0
	let inChannel = false
	let hasChannel = false
	let item: C411Item | undefined
	let field: TextField | undefined
	let value = ''

	function openChannelChild(tag: SaxesTagNS) {
		if (tag.local === 'error') {
			invalidFeed()
		}
		if (tag.local === 'item') {
			item = { title: '', detailsUrl: '', downloadUrl: '' }
		}
		if (tag.local === 'response') {
			result.total = safeInteger(tag.attributes.total?.value)
			result.offset = safeInteger(tag.attributes.offset?.value)
		}
	}

	parser.on('doctype', invalidFeed)
	parser.on('error', invalidFeed)
	parser.on('opentag', (tag) => {
		depth++
		if (depth === 1 && tag.local !== 'rss') {
			invalidFeed()
		}
		if (depth === 2) {
			if (tag.local === 'error') {
				invalidFeed()
			}
			inChannel = tag.local === 'channel'
			hasChannel ||= inChannel
		} else if (depth === 3 && inChannel) {
			openChannelChild(tag)
		} else if (depth === 4 && item) {
			field = textFields.get(tag.local)
			itemAttribute(tag, item)
		}
	})
	function capture(text: string) {
		if (field) {
			value += text
		}
	}
	parser.on('text', capture)
	parser.on('cdata', capture)
	parser.on('closetag', () => {
		if (depth === 4 && item && field) {
			item[field] = value.trim() || item[field] || ''
			field = undefined
			value = ''
		} else if (depth === 3 && item) {
			result.items.push(item)
			item = undefined
		}
		depth--
	})
	parser.write(xml).close()
	if (!hasChannel) {
		invalidFeed()
	}
	return result
}
