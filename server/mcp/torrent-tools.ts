import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { QBittorrentTorrentData } from '../../src/types/QBittorrentTorrent.ts'
import type { QBittorrentTorrentFile } from '../../src/types/QBittorrentTorrentFile.ts'
import type { QBittorrentTorrentProperties } from '../../src/types/QBittorrentTorrentProperties.ts'
import type { QBittorrentTorrentTrackers } from '../../src/types/QBittorrentTorrentTrackers.ts'
import { torrentTrackerHostname } from '../qbittorrent-inventory.ts'
import type { QwbClient } from './client.ts'
import { registerQwbTool } from './tool.ts'

type TorrentRow = QBittorrentTorrentData & { hash: string }
type TorrentFile = Omit<QBittorrentTorrentFile, 'priority'> & { priority: number }
type ListedTorrent = ReturnType<typeof torrentRow>

const HASH_PATTERN = /^(?:[\da-f]{40}|[\da-f]{64})$/i
const CONTROL_CHARACTERS = /\p{Cc}/u
const QBT_BATCH_SIZE = 500
const QBT_INFINITE_ETA = 8_640_000
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const trackerStatus = ['disabled', 'not_contacted', 'working', 'updating', 'not_working']
const discoveryProtocols = new Map([
	['** [DHT] **', 'DHT'],
	['** [PeX] **', 'PeX'],
	['** [LSD] **', 'LSD'],
])
const readOnly = { readOnlyHint: true, openWorldHint: false }
const editLabels = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const hash = z.string().regex(HASH_PATTERN, 'Provide a 40- or 64-character hexadecimal torrent hash.').toLowerCase()
const hashes = z.array(hash).min(1).max(100)
const search = z.string().trim().min(1).max(400).optional()
const paging = {
	limit: z.number().int().min(1).max(200).default(50),
	offset: z.number().int().nonnegative().default(0),
}
const direction = z.enum(['asc', 'desc']).default('asc')
const torrentFilters = {
	search: search.describe('Case-insensitive substring in the torrent name or hash.'),
	state: z.string().min(1).max(64).optional().describe('Exact qBittorrent state such as downloading, stalledUP, or stoppedUP.'),
	category: z.string().max(512).optional().describe('Exact category. An empty string selects uncategorized torrents.'),
	tag: z.string().max(200).optional().describe('Exact tag. An empty string selects torrents without tags.'),
	tracker: z.string().trim().min(1).max(253).optional().describe('Exact primary tracker hostname.'),
	complete: z.boolean().optional(),
}
const filterSchema = z.object(torrentFilters)

function finiteCount(value: number | undefined) {
	return value !== undefined && Number.isFinite(value) && value >= 0 ? value : null
}

function unixDate(value: number | undefined) {
	if (value !== undefined && value > 0) {
		const date = new Date(value * 1000)
		return Number.isNaN(date.getTime()) ? null : date.toISOString()
	}
	return null
}

function torrentRow(torrent: TorrentRow) {
	return {
		hash: torrent.hash,
		name: torrent.name,
		state: torrent.state,
		category: torrent.category ?? '',
		tags: [
			...new Set(
				(torrent.tags ?? '')
					.split(',')
					.map((tag) => tag.trim())
					.filter(Boolean)
			),
		],
		tracker: torrentTrackerHostname(torrent.tracker) ?? null,
		progress: torrent.progress,
		selectedSizeBytes: finiteCount(torrent.size),
		totalSizeBytes: finiteCount(torrent.total_size),
		remainingBytes: finiteCount(torrent.amount_left),
		downloadedBytes: finiteCount(torrent.downloaded),
		uploadedBytes: finiteCount(torrent.uploaded),
		downloadSpeedBytesPerSecond: finiteCount(torrent.dlspeed),
		uploadSpeedBytesPerSecond: finiteCount(torrent.upspeed),
		connectedSeeds: finiteCount(torrent.num_seeds),
		connectedLeechers: finiteCount(torrent.num_leechs),
		ratio: finiteCount(torrent.ratio),
		etaSeconds: torrent.eta < QBT_INFINITE_ETA ? finiteCount(torrent.eta) : null,
		addedAt: unixDate(torrent.added_on),
		completedAt: unixDate(torrent.completion_on),
		lastActivityAt: unixDate(torrent.last_activity),
	}
}

function matchesSearch(text: string, query: string | undefined) {
	return !query || text.normalize('NFC').toLowerCase().includes(query.normalize('NFC').toLowerCase())
}

function matchesFilters(torrent: ListedTorrent, { search, state, category, tag, tracker, complete }: z.output<typeof filterSchema>) {
	return (
		matchesSearch(`${torrent.name}\n${torrent.hash}`, search) &&
		(state === undefined || torrent.state === state) &&
		(category === undefined || torrent.category === category) &&
		(tag === undefined || (tag === '' ? torrent.tags.length === 0 : torrent.tags.includes(tag))) &&
		(tracker === undefined || torrent.tracker?.toLowerCase() === tracker.toLowerCase()) &&
		(complete === undefined || (torrent.progress === 1) === complete)
	)
}

async function filteredTorrents(client: QwbClient, filters: z.output<typeof filterSchema>) {
	const matched: ListedTorrent[] = []
	const seen = new Set<string>()
	for (let offset = 0; ; offset += QBT_BATCH_SIZE) {
		const page = await client.torrent<TorrentRow[]>('/torrents/info', {
			query: { limit: QBT_BATCH_SIZE, offset, sort: 'hash' },
		})
		if (!Array.isArray(page)) {
			throw new Error('qBittorrent returned an invalid torrent list.')
		}
		const before = seen.size
		for (const item of page) {
			if (seen.has(item.hash)) {
				continue
			}
			seen.add(item.hash)
			const torrent = torrentRow(item)
			if (matchesFilters(torrent, filters)) {
				matched.push(torrent)
			}
		}
		if (page.length !== QBT_BATCH_SIZE) {
			return matched
		}
		if (seen.size === before) {
			throw new Error('qBittorrent returned the same page twice while reading the torrent list.')
		}
	}
}

function compareValues(left: string | number | null, right: string | number | null, descending: boolean) {
	if (left === null || right === null) {
		return Number(left === null) - Number(right === null)
	}
	const order = typeof left === 'number' && typeof right === 'number' ? left - right : names.compare(String(left), String(right))
	return descending ? -order : order
}

function resultPage<T>(items: T[], offset: number, limit: number) {
	return {
		total: items.length,
		offset,
		limit,
		nextOffset: offset + limit < items.length ? offset + limit : null,
		items: items.slice(offset, offset + limit),
	}
}

function emptyTotals() {
	return {
		torrents: 0,
		complete: 0,
		transferring: 0,
		errors: 0,
		selectedSizeBytes: 0,
		totalSizeBytes: 0,
		remainingBytes: 0,
		downloadedBytes: 0,
		uploadedBytes: 0,
		downloadSpeedBytesPerSecond: 0,
		uploadSpeedBytesPerSecond: 0,
	}
}

function addTotals(totals: ReturnType<typeof emptyTotals>, torrent: ListedTorrent) {
	totals.torrents += 1
	totals.complete += Number(torrent.progress === 1)
	totals.transferring += Number((torrent.downloadSpeedBytesPerSecond ?? 0) > 0 || (torrent.uploadSpeedBytesPerSecond ?? 0) > 0)
	totals.errors += Number(torrent.state === 'error' || torrent.state === 'missingFiles')
	totals.selectedSizeBytes += torrent.selectedSizeBytes ?? 0
	totals.totalSizeBytes += torrent.totalSizeBytes ?? 0
	totals.remainingBytes += torrent.remainingBytes ?? 0
	totals.downloadedBytes += torrent.downloadedBytes ?? 0
	totals.uploadedBytes += torrent.uploadedBytes ?? 0
	totals.downloadSpeedBytesPerSecond += torrent.downloadSpeedBytesPerSecond ?? 0
	totals.uploadSpeedBytesPerSecond += torrent.uploadSpeedBytesPerSecond ?? 0
}

function summarize(torrents: ListedTorrent[], groupBy: 'state' | 'category' | 'tracker' | 'tag', maxGroups: number) {
	const totals = emptyTotals()
	const groups = new Map<string | null, ReturnType<typeof emptyTotals>>()
	for (const torrent of torrents) {
		addTotals(totals, torrent)
		const values = groupBy === 'tag' ? (torrent.tags.length > 0 ? torrent.tags : [null]) : [torrent[groupBy] || null]
		for (const value of values) {
			const group = groups.get(value) ?? emptyTotals()
			addTotals(group, torrent)
			groups.set(value, group)
		}
	}
	const sorted = [...groups.entries()].sort(([a, x], [b, y]) => y.torrents - x.torrents || compareValues(a, b, false))
	return {
		totals,
		groupBy,
		totalGroups: groups.size,
		groups: sorted.slice(0, maxGroups).map(([value, totals]) => ({ value, ...totals })),
	}
}

function torrentDetails(torrent: TorrentRow, properties: QBittorrentTorrentProperties) {
	return {
		...torrentRow(torrent),
		contentPath: torrent.content_path,
		savePath: torrent.save_path,
		downloadPath: torrent.download_path,
		private: torrent.private,
		automaticManagement: torrent.auto_tmm,
		hasMetadata: torrent.has_metadata,
		forceStart: torrent.force_start,
		createdAt: unixDate(properties.creation_date),
		seedingSeconds: finiteCount(properties.seeding_time),
		activeSeconds: finiteCount(properties.time_elapsed),
		averageDownloadSpeedBytesPerSecond: finiteCount(properties.dl_speed_avg),
		averageUploadSpeedBytesPerSecond: finiteCount(properties.up_speed_avg),
		downloadLimitBytesPerSecond: finiteCount(properties.dl_limit),
		uploadLimitBytesPerSecond: finiteCount(properties.up_limit),
		connections: finiteCount(properties.nb_connections),
		swarmPeers: finiteCount(properties.peers_total),
		swarmSeeds: finiteCount(properties.seeds_total),
		piecesAvailable: finiteCount(properties.pieces_have),
		piecesTotal: finiteCount(properties.pieces_num),
		wastedBytes: finiteCount(properties.total_wasted),
	}
}

function fileRow(file: TorrentFile) {
	return {
		index: file.index,
		path: file.name,
		sizeBytes: finiteCount(file.size),
		progress: file.progress,
		priority: Number(file.priority),
		available: finiteCount(file.availability),
	}
}

function trackerRow(tracker: QBittorrentTorrentTrackers[number]) {
	return {
		hostname: torrentTrackerHostname(tracker.url) ?? null,
		discoveryProtocol: discoveryProtocols.get(tracker.url) ?? null,
		status: trackerStatus[tracker.status] ?? 'unknown',
		tier: finiteCount(tracker.tier),
		peers: finiteCount(tracker.num_peers),
		seeds: finiteCount(tracker.num_seeds),
		leechers: finiteCount(tracker.num_leeches),
		completedDownloads: finiteCount(tracker.num_downloaded),
	}
}

async function selectTorrentAction(client: QwbClient, action: string, hashes: string[], form: Record<string, string | boolean> = {}) {
	const selected = [...new Set(hashes)]
	await client.torrent(`/torrents/${action}`, { method: 'POST', form: { ...form, hashes: selected.join('|') } })
	return { accepted: true, hashes: selected }
}

export function registerTorrentTools(server: McpServer, client: QwbClient) {
	registerQwbTool(
		server,
		'qwb_list_torrents',
		'List qBittorrent torrents with filters, sorting, and pagination. Tracker values are hostnames.',
		filterSchema.extend({
			...paging,
			sort: z
				.enum([
					'name',
					'state',
					'category',
					'tracker',
					'progress',
					'totalSizeBytes',
					'remainingBytes',
					'downloadSpeedBytesPerSecond',
					'uploadSpeedBytesPerSecond',
					'ratio',
					'addedAt',
				])
				.default('name'),
			direction,
		}),
		async ({ sort, direction, offset, limit, ...filters }) => {
			const torrents = await filteredTorrents(client, filters)
			return resultPage(
				torrents.sort((a, b) => compareValues(a[sort], b[sort], direction === 'desc') || a.hash.localeCompare(b.hash)),
				offset,
				limit
			)
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_summarize_torrents',
		'Summarize all matching qBittorrent torrents by state, category, tracker, or tag. Tag groups can overlap. Storage totals sum torrent sizes and can count cross-seeded data more than once.',
		filterSchema.extend({
			groupBy: z.enum(['state', 'category', 'tracker', 'tag']).default('state'),
			maxGroups: z.number().int().min(1).max(100).default(25),
		}),
		async ({ groupBy, maxGroups, ...filters }) => summarize(await filteredTorrents(client, filters), groupBy, maxGroups),
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_get_torrent',
		'Read detailed transfer, storage, and peer counts for a selected torrent hash.',
		z.object({ hash }),
		async ({ hash }) => {
			const torrents = await client.torrent<TorrentRow[]>('/torrents/info', { query: { hashes: hash } })
			const torrent = torrents.find((item) => item.hash.toLowerCase() === hash)
			if (!torrent) {
				throw new Error('The requested torrent was not found.')
			}
			const properties = await client.torrent<QBittorrentTorrentProperties>('/torrents/properties', { query: { hash } })
			return torrentDetails(torrent, properties)
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_torrent_files',
		'List torrent files by hash and inspect file sizes, priorities, and completion.',
		z.object({
			hash,
			...paging,
			search,
			wantedOnly: z.boolean().default(false),
			unfinishedOnly: z.boolean().default(false),
			sort: z.enum(['index', 'path', 'sizeBytes', 'progress', 'priority']).default('index'),
			direction,
		}),
		async ({ hash, search, wantedOnly, unfinishedOnly, sort, direction, offset, limit }) => {
			const files = await client.torrent<TorrentFile[]>('/torrents/files', { query: { hash } })
			const filtered = files
				.map(fileRow)
				.filter(
					(file) =>
						matchesSearch(file.path, search) && (!wantedOnly || file.priority > 0) && (!unfinishedOnly || file.progress < 1)
				)
			return {
				hash,
				...resultPage(
					filtered.sort((a, b) => compareValues(a[sort], b[sort], direction === 'desc') || a.index - b.index),
					offset,
					limit
				),
			}
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_torrent_trackers',
		'Read tracker hostnames, announce status, and swarm counts for a selected torrent hash.',
		z.object({ hash, ...paging }),
		async ({ hash, offset, limit }) => {
			const trackers = await client.torrent<QBittorrentTorrentTrackers>('/torrents/trackers', { query: { hash } })
			return { hash, ...resultPage(trackers.map(trackerRow), offset, limit) }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_get_torrent_labels',
		'List the existing qBittorrent categories and tags.',
		z.object({}),
		async () => {
			const [categories, tags] = await Promise.all([
				client.torrent<Record<string, { savePath: string }>>('/torrents/categories'),
				client.torrent<string[]>('/torrents/tags'),
			])
			return { categories: Object.entries(categories).map(([name, { savePath }]) => ({ name, savePath })), tags }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_control_torrents',
		'Start, stop, recheck, or reannounce torrents selected by explicit hashes.',
		z.object({ hashes, action: z.enum(['start', 'stop', 'recheck', 'reannounce']) }),
		async ({ action, hashes }) => ({ action, ...(await selectTorrentAction(client, action, hashes)) }),
		{ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
	)
	registerQwbTool(
		server,
		'qwb_set_torrent_category',
		'Assign an existing category to selected torrent hashes. Send an empty category to clear it. qBittorrent can move torrent content when automatic management is enabled.',
		z.object({
			hashes,
			category: z
				.string()
				.max(512)
				.refine((value) => !CONTROL_CHARACTERS.test(value)),
		}),
		async ({ hashes, category }) => ({ category, ...(await selectTorrentAction(client, 'setCategory', hashes, { category })) }),
		editLabels
	)
	registerQwbTool(
		server,
		'qwb_update_torrent_tags',
		'Add or remove specific tags on torrents selected by explicit hashes.',
		z.object({
			hashes,
			action: z.enum(['add', 'remove']),
			tags: z
				.array(
					z
						.string()
						.trim()
						.min(1)
						.max(200)
						.refine(
							(value) => !(value.includes(',') || CONTROL_CHARACTERS.test(value)),
							'Tags cannot contain commas or control characters.'
						)
				)
				.min(1)
				.max(100),
		}),
		async ({ hashes, action, tags }) => ({
			action,
			tags,
			...(await selectTorrentAction(client, action === 'add' ? 'addTags' : 'removeTags', hashes, { tags: tags.join(',') })),
		}),
		editLabels
	)
	registerQwbTool(
		server,
		'qwb_remove_torrents',
		'Remove torrent entries selected by explicit hashes from qBittorrent while keeping the downloaded files.',
		z.object({ hashes }),
		async ({ hashes }) => ({ ...(await selectTorrentAction(client, 'delete', hashes, { deleteFiles: false })), deleteFiles: false }),
		{ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
	)
}
