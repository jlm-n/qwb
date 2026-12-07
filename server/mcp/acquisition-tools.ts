import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { CrossSeedSourcesResponse, MovieWatchlistResponse, TorrentAddJobsResponse } from '../../src/types/library-acquisition.ts'
import type { QwbClient } from './client.ts'
import { registerQwbTool } from './tool.ts'

const opaqueId = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/)
const mediaKey = z.string().regex(/^[A-Za-z0-9_-]{1,2048}$/)
const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const root = z.enum(['movies', 'tvshows'])
const path = z.string().max(4096)
const target = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('movie'),
		tmdbId: positiveId.describe('TMDB ID of a matched library movie or a watchlist movie.'),
		movieKey: mediaKey.optional().describe('Matched library title key. Provide it to use the movie’s library destination.'),
	}),
	z.object({
		kind: z.literal('show'),
		showKey: mediaKey.describe('Matched TV show key from the library catalog. Searches for complete series packs.'),
	}),
	z.object({
		kind: z.literal('episode'),
		showKey: mediaKey.describe('Matched TV show key from the library catalog.'),
		episodeId: positiveId.describe('Episode ID from the show detail or calendar.'),
	}),
	z.object({
		kind: z.literal('season'),
		showKey: mediaKey.describe('Matched TV show key from the library catalog.'),
		season: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).describe('Season number. Use zero for specials.'),
	}),
	z.object({
		kind: z.literal('file'),
		root,
		path: path.min(1).describe('Cached inventory file path relative to the selected root.'),
	}),
	z.object({
		kind: z.literal('folder'),
		root,
		path: path.describe('Cached inventory folder path relative to the selected root. Use an empty string for that root.'),
	}),
	z.object({
		kind: z.literal('cross-seed'),
		hash: z
			.string()
			.regex(/^(?:[\da-f]{40}|[\da-f]{64})$/i)
			.describe('A completed torrent hash from the cross-seed source list.'),
	}),
])

const selection = z.discriminatedUnion('kind', [
	z
		.object({
			kind: z.literal('release'),
			resultId: opaqueId.describe('Tracker search result ID for a stopped addition.'),
		})
		.strict(),
	z
		.object({
			kind: z.literal('preview'),
			previewId: opaqueId.describe('Destination preview ID after reviewing its paths and warnings.'),
		})
		.strict(),
])

const externalRead = { readOnlyHint: true, openWorldHint: true }
const localRead = { readOnlyHint: true, openWorldHint: false }
const addTorrent = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
const pagination = {
	offset: z
		.number()
		.int()
		.nonnegative()
		.max(Number.MAX_SAFE_INTEGER - 200)
		.default(0)
		.describe('Offset from nextOffset or zero for the first page.'),
	limit: z.number().int().min(1).max(200).default(50).describe('Maximum number of entries to return.'),
}

function listPage<T>(items: T[], offset: number, limit: number) {
	const end = offset + limit
	return { items: items.slice(offset, end), total: items.length, offset, limit, nextOffset: end < items.length ? end : null }
}

export function registerAcquisitionTools(server: McpServer, client: QwbClient) {
	registerQwbTool(
		server,
		'qwb_search_trackers',
		'Search configured trackers for a library movie, complete TV series, episode, season, file or folder, or search for a cross-seed of a completed torrent. Returns release IDs and optional per-tracker continuation IDs. Cross-seed search excludes trackers already associated with the completed release.',
		z.object({
			target,
			query: z
				.string()
				.trim()
				.min(1)
				.max(200)
				.optional()
				.describe('Optional release title or search terms. QWB derives a query from the target when omitted.'),
			trackers: z
				.array(z.string().trim().min(1))
				.min(1)
				.optional()
				.describe('Configured tracker names to search. Omit to use all eligible trackers.'),
		}),
		async (body) => client.library('/media/tracker-search', { method: 'POST', body }),
		externalRead
	)
	registerQwbTool(
		server,
		'qwb_continue_tracker_search',
		'Fetch the next page from a tracker using one ID from the previous search’s more array. A completed page provides new release IDs and may provide another continuation.',
		z.object({ continuationId: opaqueId.describe('Continuation ID from the corresponding tracker in a previous search response.') }),
		async (body) => client.library('/media/tracker-search', { method: 'POST', body }),
		externalRead
	)
	registerQwbTool(
		server,
		'qwb_list_cross_seed_sources',
		'List completed qBittorrent releases eligible for cross-seed discovery, grouped with their known tracker hosts and copies. Use a source hash in tracker search.',
		z.object({
			query: z
				.string()
				.trim()
				.min(1)
				.max(200)
				.optional()
				.describe('Filter by part of the release name, source hash, or tracker hostname.'),
			...pagination,
		}),
		async ({ query, offset, limit }) => {
			const { sources, trackers } = await client.library<CrossSeedSourcesResponse>('/media/cross-seed-sources')
			const search = query?.toLowerCase()
			const matches = search
				? sources.filter(({ name, hash, relatedHashes, trackerHosts }) =>
						[name, hash, ...(relatedHashes ?? []), ...trackerHosts].some((value) => value.toLowerCase().includes(search))
					)
				: sources
			const { items, ...page } = listPage(matches, offset, limit)
			return { sources: items, trackers, ...page }
		},
		localRead
	)
	registerQwbTool(
		server,
		'qwb_preview_torrent_add',
		'Inspect the save path, file paths, and safety warnings for an episode or cross-seed release before confirming the addition. Cross-seeds require this preview so QWB can verify the existing source files.',
		z.object({ resultId: opaqueId.describe('Release ID from tracker search.') }),
		async (body) => client.library('/media/add-previews', { method: 'POST', body }),
		externalRead
	)
	registerQwbTool(
		server,
		'qwb_add_tracker_release',
		'Send a selected tracker release to qBittorrent. Select release to add it stopped using QWB’s target-specific destination. Select preview to confirm a reviewed plan. Cross-seeds require preview confirmation and a successful file recheck before QWB can start them. Returns status and an add job ID when applicable.',
		z.object({ selection }),
		async ({ selection }) =>
			client.library('/media/adds', {
				method: 'POST',
				body: selection.kind === 'preview' ? { previewId: selection.previewId } : { resultId: selection.resultId },
			}),
		addTorrent
	)
	registerQwbTool(
		server,
		'qwb_list_torrent_add_jobs',
		'List a page of add history for media downloads, cross-seeds, and manual uploads, newest first. Includes current states and available actions. Use nextOffset to continue.',
		z.object({
			...pagination,
			state: z
				.enum(['added', 'existing', 'pending', 'stopped', 'needs-review', 'failed', 'cancelled'])
				.optional()
				.describe('Filter by current job state.'),
		}),
		async ({ offset, limit, state }) => {
			const { jobs, refreshing } = await client.library<TorrentAddJobsResponse>('/media/add-jobs')
			const matches = state === undefined ? jobs : jobs.filter((job) => job.state === state)
			const { items, ...page } = listPage(matches, offset, limit)
			return { jobs: items, refreshing, ...page }
		},
		localRead
	)
	registerQwbTool(
		server,
		'qwb_get_torrent_add_job',
		'Read the saved state, destination and allowed actions for one torrent add job.',
		z.object({ jobId: opaqueId.describe('Add job ID from an addition response or add history.') }),
		async ({ jobId }) => client.library(`/media/add-jobs/${jobId}`),
		localRead
	)
	registerQwbTool(
		server,
		'qwb_act_on_torrent_add_job',
		'Run an action available for a torrent add job. Check reconciles the job with qBittorrent and may advance a pending add. Retry resumes verification for an eligible stopped torrent. Cancel ends the add confirmation and leaves the torrent and files in place.',
		z.object({
			jobId: opaqueId.describe('Add job ID from an addition response or add history.'),
			action: z.enum(['check', 'retry', 'cancel']).describe('One of the actions listed for the job’s current state.'),
		}),
		async ({ jobId, action }) => client.library(`/media/add-jobs/${jobId}/${action}`, { method: 'POST' }),
		{ readOnlyHint: false, destructiveHint: true, openWorldHint: true }
	)
	registerQwbTool(
		server,
		'qwb_list_movie_watchlist',
		'List a page of watched movies with release dates, library file and torrent status, and configured tracker names. Use nextOffset to continue.',
		z.object(pagination),
		async ({ offset, limit }) => {
			const { movies, tmdb, trackers } = await client.library<MovieWatchlistResponse>('/media/watchlist')
			const { items, ...page } = listPage(movies, offset, limit)
			return { movies: items, tmdb, trackers, ...page }
		},
		localRead
	)
	registerQwbTool(
		server,
		'qwb_search_watchlist_movies',
		'Find movies on TMDB by title to add to the movie watchlist. Returns candidate titles, years and TMDB IDs.',
		z.object({ query: z.string().trim().min(1).max(200).describe('Movie title to search on TMDB.') }),
		async ({ query }) => client.library('/media/watchlist/movies', { query: { q: query } }),
		externalRead
	)
	registerQwbTool(
		server,
		'qwb_add_watchlist_movie',
		'Add a movie to the watchlist by its TMDB ID and fetch its release information.',
		z.object({ tmdbId: positiveId.describe('Movie TMDB ID from the TMDB search or matched library catalog.') }),
		async ({ tmdbId }) => client.library(`/media/watchlist/${tmdbId}`, { method: 'PUT' }),
		{ readOnlyHint: false, destructiveHint: false, openWorldHint: true }
	)
	registerQwbTool(
		server,
		'qwb_remove_watchlist_movie',
		'Remove a movie from the watchlist by TMDB ID. Library files and torrents stay in place.',
		z.object({ tmdbId: positiveId.describe('TMDB ID of the watched movie to remove.') }),
		async ({ tmdbId }) => client.library(`/media/watchlist/${tmdbId}`, { method: 'DELETE' }),
		{ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
	)
}
