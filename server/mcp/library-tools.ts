import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { libraryRefreshPath } from '../../src/lib/libraryRefresh.ts'
import { compileSearchPattern } from '../../src/lib/search.ts'
import type { LibraryFilePage, LibraryFolderChildrenPage, LibraryFolderPage } from '../../src/types/library-inventory.ts'
import type {
	MediaCalendarResponse,
	MediaEpisode,
	MediaTitle,
	MediaTitleDetail,
	MediaTitlesResponse,
} from '../../src/types/library-media.ts'
import { isLibraryFolderPath } from '../library-folder-path.ts'
import type { QwbClient } from './client.ts'
import { registerQwbTool } from './tool.ts'

const root = z.enum(['movies', 'tvshows'])
const path = z.string().refine(isLibraryFolderPath, 'Use a path relative to the library root, or an empty string for the root itself.')
const key = z
	.string()
	.regex(/^[A-Za-z0-9_-]+$/)
	.describe('QWB media title key from qwb_list_media_titles.')
const providerId = z.number().int().positive()
const previewId = z.string().trim().min(1).max(128).describe('ID from the corresponding deletion preview.')
const textQuery = z.string().trim().min(1).max(200)
const localStatus = z.enum(['present', 'partial', 'absent', 'unknown'])
const torrentStatus = z.enum(['complete', 'downloading', 'queued', 'skipped', 'none', 'unknown'])
const today = z.iso.date().optional().describe('Day used to count aired episodes. Defaults to the current UTC day.')
const paging = {
	offset: z
		.number()
		.int()
		.nonnegative()
		.max(Number.MAX_SAFE_INTEGER - 200)
		.default(0),
	limit: z.number().int().min(1).max(200).default(50),
}
const direction = z.enum(['asc', 'desc']).default('asc')
const fileFilters = {
	...paging,
	root: root.optional(),
	type: z.enum(['video', 'subtitle', 'other']).optional(),
	q: textQuery.optional().describe('Search paths and torrent names. Start with / for a regular expression.'),
	sort: z.enum(['path', 'size', 'modified', 'association']).default('path'),
	direction,
}
const episodeFilters = {
	localStatus: localStatus.optional(),
	torrentStatus: torrentStatus.optional(),
	includeEvidence: z.boolean().default(false).describe('Include file paths and torrent links with each episode.'),
}
const titleSort = z.enum([
	'title',
	'year',
	'fileCount',
	'episodeCount',
	'missingEpisodeCount',
	'matchStatus',
	'localStatus',
	'torrentStatus',
])

const readOnly = { readOnlyHint: true, openWorldHint: false }
const providerRead = { readOnlyHint: true, openWorldHint: true }
const update = { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
const remove = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

interface PageRequest {
	offset: number
	limit: number
}

function pageInfo(total: number, { offset, limit }: PageRequest) {
	const next = offset + limit
	return { total, offset, limit, nextOffset: next < total ? next : null }
}

function pageRows<Row>(rows: Row[], { offset, limit }: PageRequest) {
	return rows.slice(offset, offset + limit)
}

function titlePath(titleKey: string) {
	return `/media/titles/${titleKey}`
}

function titleSearch(query: string | undefined) {
	const pattern = query ? compileSearchPattern(query) : undefined
	if (pattern?.error) {
		throw new Error(pattern.error)
	}
	const needle = query?.normalize('NFC').toLowerCase()
	return (title: MediaTitle) => {
		if (!needle) {
			return true
		}
		const fields = [
			title.title,
			title.folder,
			String(title.year ?? ''),
			...(title.observedFolders ?? []),
			...(title.metadata?.aliases ?? []),
		]
		return fields.some(pattern?.matches ?? ((field) => field.normalize('NFC').toLowerCase().includes(needle)))
	}
}

function compareTitles(a: MediaTitle, b: MediaTitle, sort: z.output<typeof titleSort>, direction: 'asc' | 'desc') {
	const first = a[sort]
	const second = b[sort]
	if (first == null || second == null) {
		return Number(first == null) - Number(second == null) || a.title.localeCompare(b.title)
	}
	const order = typeof first === 'number' && typeof second === 'number' ? first - second : String(first).localeCompare(String(second))
	return order * (direction === 'asc' ? 1 : -1) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key)
}

function isMissingEpisode(episode: MediaEpisode, day: string) {
	return episode.season >= 1 && episode.airDate !== null && episode.airDate < day && episode.localStatus === 'absent'
}

function compareSeasons(a: { season: number }, b: { season: number }) {
	return Number(a.season === 0) - Number(b.season === 0) || a.season - b.season
}

function seasonSummaries(episodes: MediaEpisode[], day: string) {
	const seasons = new Map<number, { season: number; episodeCount: number; episodesOnDisk: number; missingEpisodeCount: number }>()
	for (const episode of episodes) {
		let season = seasons.get(episode.season)
		if (!season) {
			season = { season: episode.season, episodeCount: 0, episodesOnDisk: 0, missingEpisodeCount: 0 }
			seasons.set(episode.season, season)
		}
		season.episodeCount++
		season.episodesOnDisk += Number(episode.localStatus === 'present')
		season.missingEpisodeCount += Number(isMissingEpisode(episode, day))
	}
	return [...seasons.values()].sort(compareSeasons)
}

function episodeRow<Episode extends MediaEpisode>(episode: Episode, includeEvidence: boolean) {
	const { files, torrents, ...summary } = episode
	return {
		...summary,
		fileCount: files.length,
		torrentCount: new Set(torrents.map(({ hash }) => hash.toLowerCase())).size,
		...(includeEvidence ? { files, torrents } : {}),
	}
}

const currentDay = () => new Date().toISOString().slice(0, 10)

async function updatedTitle(request: Promise<MediaTitleDetail>) {
	const { title, episodes } = await request
	return { title, episodeCount: episodes.length }
}

export function registerLibraryTools(server: McpServer, client: QwbClient) {
	registerQwbTool(
		server,
		'qwb_library_status',
		'Read QWB library scan progress, refresh timestamps and staleness, inventory health, and configured providers.',
		z.object({}),
		() => client.library('/status'),
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_library_files',
		'List indexed movie or TV files with size, path, torrent links, and association status. Filter for unassociated files to find items with no linked torrent.',
		z.object({ ...fileFilters, association: z.enum(['linked', 'unassociated', 'unknown']).optional() }),
		async (query) => {
			const { files, total } = await client.library<LibraryFilePage>('/files', { query })
			return { files, ...pageInfo(total, query) }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_library_folders',
		'List top-level library groups with file counts, combined size, and linked, unassociated, unknown, or mixed torrent association.',
		z.object({ ...fileFilters, association: z.enum(['linked', 'unassociated', 'unknown', 'mixed']).optional() }),
		async (query) => {
			const { folders, total } = await client.library<LibraryFolderPage>('/folders', { query })
			return { folders, ...pageInfo(total, query) }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_library_folder_children',
		'List direct files and folders inside one indexed library directory. Pass an empty path for the root and repeat with a child folder path to descend.',
		z.object({ root, path, ...paging }),
		async (query) => {
			const { entries, total } = await client.library<LibraryFolderChildrenPage>('/folders/children', { query })
			return { entries, ...pageInfo(total, query) }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_media_titles',
		'List movies or TV shows with match state, review reason, file counts, local and torrent status, and missing TV episode counts. Filter by those states and search titles, aliases, folders, or years.',
		z.object({
			kind: z.enum(['movie', 'show']),
			q: textQuery.optional().describe('Case-insensitive text, or a regular expression starting with /.'),
			matchStatus: z.enum(['matched', 'unmatched', 'needs-review']).optional(),
			localStatus: localStatus.optional(),
			torrentStatus: torrentStatus.optional(),
			missingEpisodesOnly: z
				.boolean()
				.optional()
				.describe('Only TV shows with at least one missing regular episode that aired before today.'),
			today,
			sort: titleSort.default('title'),
			direction,
			...paging,
		}),
		async (input) => {
			const { kind, q, matchStatus, missingEpisodesOnly, today, sort, direction } = input
			const matchesSearch = titleSearch(q)
			const { titles, ...state } = await client.library<MediaTitlesResponse>('/media/titles', { query: { kind, today } })
			const filtered = titles.filter(
				(title) =>
					(!matchStatus || title.matchStatus === matchStatus) &&
					(!input.localStatus || title.localStatus === input.localStatus) &&
					(!input.torrentStatus || title.torrentStatus === input.torrentStatus) &&
					(!missingEpisodesOnly || (title.missingEpisodeCount ?? 0) > 0) &&
					matchesSearch(title)
			)
			filtered.sort((a, b) => compareTitles(a, b, sort, direction))
			return { ...state, titles: pageRows(filtered, input), ...pageInfo(filtered.length, input) }
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_get_media_title',
		'Read a movie or show by QWB key, including metadata, observed folders, total indexed size in bytes, local files with torrent links, and per-season episode counts. Use qwb_list_media_episodes for individual episodes.',
		z.object({ key, today, ...paging }),
		async (input) => {
			const { title, files, episodes, providers } = await client.library<MediaTitleDetail>(titlePath(input.key))
			return {
				title,
				providers,
				totalSizeBytes: files.reduce((total, file) => total + file.size, 0),
				episodeCount: episodes.length,
				seasons: seasonSummaries(episodes, input.today ?? currentDay()),
				files: pageRows(files, input),
				...pageInfo(files.length, input),
			}
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_list_media_episodes',
		'List a TV show’s episodes in season and episode order, with Specials last. Filter by season or missing episodes, and optionally include local file paths and linked torrents.',
		z.object({
			key,
			season: z.number().int().nonnegative().optional().describe('Use 0 for Specials.'),
			missingOnly: z.boolean().optional().describe('Require an absent local file and an air date before today in season 1 or later.'),
			today,
			...episodeFilters,
			...paging,
		}),
		async (input) => {
			const { title, episodes } = await client.library<MediaTitleDetail>(titlePath(input.key))
			if (title.kind !== 'show') {
				throw new Error('Choose a TV show key to list episodes.')
			}
			const day = input.today ?? currentDay()
			const filtered = episodes.filter(
				(episode) =>
					(input.season === undefined || episode.season === input.season) &&
					(!input.missingOnly || isMissingEpisode(episode, day)) &&
					(!input.localStatus || episode.localStatus === input.localStatus) &&
					(!input.torrentStatus || episode.torrentStatus === input.torrentStatus)
			)
			filtered.sort((a, b) => compareSeasons(a, b) || a.number - b.number)
			return {
				title,
				episodes: pageRows(filtered, input).map((episode) => episodeRow(episode, input.includeEvidence)),
				...pageInfo(filtered.length, input),
			}
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_get_show_header',
		'Get a TV show’s TVDB poster, start and end years, and series status by QWB key.',
		z.object({ key }),
		({ key }) => client.library(`${titlePath(key)}/show-header`),
		providerRead
	)
	registerQwbTool(
		server,
		'qwb_library_calendar',
		'List dated past or upcoming TV episodes, excluding Specials. Date bounds are inclusive. Filter by show key, local file state, or torrent state.',
		z.object({
			from: z.iso.date().optional(),
			to: z.iso.date().optional(),
			showKey: key.optional(),
			direction,
			...episodeFilters,
			...paging,
		}),
		async (input) => {
			const { episodes, ...state } = await client.library<MediaCalendarResponse>('/media/calendar', {
				query: { from: input.from, to: input.to },
			})
			const filtered = episodes.filter(
				(episode) =>
					(!input.showKey || episode.showKey === input.showKey) &&
					(!input.localStatus || episode.localStatus === input.localStatus) &&
					(!input.torrentStatus || episode.torrentStatus === input.torrentStatus)
			)
			filtered.sort(
				(a, b) =>
					(a.airDate ?? '').localeCompare(b.airDate ?? '') * (input.direction === 'asc' ? 1 : -1) ||
					a.showTitle.localeCompare(b.showTitle) ||
					a.season - b.season ||
					a.number - b.number
			)
			return {
				...state,
				episodes: pageRows(filtered, input).map((episode) => episodeRow(episode, input.includeEvidence)),
				...pageInfo(filtered.length, input),
			}
		},
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_get_media_match_candidates',
		'Get TMDB movie or TVDB show metadata candidates for an indexed title. Omit q for suggested matches or supply a different title to search.',
		z.object({ key, q: textQuery.optional() }),
		({ key, q }) => client.library(`${titlePath(key)}/matches`, { query: { q } }),
		providerRead
	)
	registerQwbTool(
		server,
		'qwb_match_media_title',
		'Confirm or change an indexed title’s metadata match by TMDB movie or TVDB show ID.',
		z.object({ key, id: providerId }),
		({ key, id }) => updatedTitle(client.library(`${titlePath(key)}/match`, { method: 'PUT', body: { id } })),
		update
	)
	registerQwbTool(
		server,
		'qwb_match_movie_from_trackers',
		'Look up TMDB IDs from an unmatched movie’s eligible linked torrents. Save an agreed ID, or record candidate IDs for review if linked trackers disagree.',
		z.object({ key }),
		({ key }) => client.library(`${titlePath(key)}/match-from-trackers`, { method: 'POST' }),
		update
	)
	registerQwbTool(
		server,
		'qwb_search_tvdb_shows',
		'Search TVDB for a show to add to the library.',
		z.object({ q: textQuery }),
		(query) => client.library('/media/shows/search', { query }),
		providerRead
	)
	registerQwbTool(
		server,
		'qwb_add_tv_show',
		'Add a show by TVDB ID, even when it has no local files. Get the ID with qwb_search_tvdb_shows.',
		z.object({ id: providerId }),
		(body) => updatedTitle(client.library('/media/shows', { method: 'POST', body })),
		update
	)
	registerQwbTool(
		server,
		'qwb_set_media_preferred_folder',
		'Set a matched title’s preferred download folder to one of its observed folders. Pass null to clear the preference.',
		z.object({ key, folder: path.nullable() }),
		({ key, folder }) => updatedTitle(client.library(`${titlePath(key)}/preferred-folder`, { method: 'PUT', body: { folder } })),
		{ ...update, openWorldHint: false, idempotentHint: true }
	)
	registerQwbTool(
		server,
		'qwb_get_tvdb_languages',
		'List supported TVDB languages and the language selected for a matched TV show.',
		z.object({ key }),
		({ key }) => client.library(`${titlePath(key)}/tvdb-language`),
		providerRead
	)
	registerQwbTool(
		server,
		'qwb_set_tvdb_language',
		'Set the language for future metadata refreshes of one TV show. Use an ID from qwb_get_tvdb_languages or null for the original language.',
		z.object({ key, language: z.string().trim().min(1).max(32).nullable() }),
		({ key, language }) => client.library(`${titlePath(key)}/tvdb-language`, { method: 'PUT', body: { language } }),
		{ ...update, idempotentHint: true }
	)
	registerQwbTool(
		server,
		'qwb_refresh_library',
		'Start a library refresh. Use movies or tvshows to scan one folder, filesystem to scan both folders, torrents for qBittorrent state, tvdb for TV show metadata, tmdb for movies and the watchlist, or metadata for both providers. Use qwb_library_status to check progress.',
		z.object({ source: z.enum(['movies', 'tvshows', 'filesystem', 'torrents', 'tvdb', 'tmdb', 'metadata']) }),
		({ source }) => client.library(`/${libraryRefreshPath(source)}`, { method: 'POST' }),
		update
	)
	registerQwbTool(
		server,
		'qwb_refresh_media_title',
		'Refresh one title’s observed folders or matched provider metadata. For TV metadata, optionally pass a season number (zero for Specials).',
		z
			.object({ key, source: z.enum(['filesystem', 'metadata']), season: z.number().int().nonnegative().optional() })
			.refine(({ season, source }) => season === undefined || source === 'metadata', 'Use season with a metadata refresh.'),
		({ key, source, season }) => {
			const path = `${titlePath(key)}/refresh-${source}`
			return source === 'metadata'
				? updatedTitle(client.library(path, { method: 'POST', query: { season } }))
				: client.library(path, { method: 'POST' })
		},
		update
	)
	registerQwbTool(
		server,
		'qwb_preview_library_deletion',
		'Preview deletion of an indexed file or folder. Returns the files affected and the ID needed by qwb_confirm_library_deletion.',
		z
			.object({ root, path, kind: z.enum(['file', 'folder']) })
			.refine(({ kind, path }) => kind !== 'file' || path !== '', 'Choose a file path.'),
		({ root, path, kind }) =>
			client.library('/folders/delete-preview', { method: 'POST', body: kind === 'file' ? { root, path, kind } : { root, path } }),
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_confirm_library_deletion',
		'Permanently delete the indexed file or folder files identified by a deletion preview. Review the preview before confirming.',
		z.object({ id: previewId }),
		(body) => client.library('/folders/delete', { method: 'POST', body }),
		remove
	)
	registerQwbTool(
		server,
		'qwb_preview_media_deletion',
		'Preview removing a library title along with its local files and folders, its linked qBittorrent torrents, or both. Returns the affected items and a confirmation ID.',
		z
			.object({ key, deleteFiles: z.boolean().default(false), removeTorrents: z.boolean().default(false) })
			.refine(
				({ deleteFiles, removeTorrents }) => deleteFiles || removeTorrents,
				'Choose to delete local files or remove linked torrents.'
			),
		({ key, deleteFiles, removeTorrents }) =>
			client.library(`${titlePath(key)}/delete-preview`, { method: 'POST', body: { deleteFiles, removeTorrents } }),
		readOnly
	)
	registerQwbTool(
		server,
		'qwb_confirm_media_deletion',
		'Remove the title and apply the previously previewed deletion of files or removal of linked torrents. Review the preview before confirming.',
		z.object({ key, id: previewId }),
		({ key, id }) => client.library(`${titlePath(key)}/delete-files`, { method: 'POST', body: { id } }),
		remove
	)
	registerQwbTool(
		server,
		'qwb_remove_media_title',
		'Remove a movie or TV show from the library catalog while keeping its local files and qBittorrent torrents.',
		z.object({ key }),
		({ key }) => client.library(titlePath(key), { method: 'DELETE' }),
		remove
	)
}
