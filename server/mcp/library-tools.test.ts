import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryFile } from '../../src/types/library-inventory.ts'
import type { MediaEpisode, MediaTitle } from '../../src/types/library-media.ts'
import type { QwbClient } from './client.ts'
import { registerLibraryTools } from './library-tools.ts'

const title: MediaTitle = {
	key: 'tvdb_7',
	kind: 'show',
	title: 'Harbor Lights',
	year: 2025,
	folder: 'Harbor Lights',
	matchStatus: 'matched',
	metadata: { id: 7, title: 'Harbor Lights', year: 2025, slug: null, aliases: ['Lighthouse'] },
	localStatus: 'present',
	torrentStatus: 'complete',
	fileCount: 1,
	missingEpisodeCount: 1,
}
const file: LibraryFile = {
	root: 'tvshows',
	path: 'Harbor Lights/Harbor.Lights.S01E01.mkv',
	size: 4096,
	modifiedAt: '2025-01-01T00:00:00Z',
	association: 'unassociated',
	stale: false,
	torrents: [],
}
const missing: MediaEpisode = {
	id: 7,
	season: 1,
	number: 2,
	title: 'The Return',
	airDate: '2025-01-04',
	localStatus: 'absent',
	torrentStatus: 'none',
	files: [],
	torrents: [],
}

describe('MCP library tools', () => {
	const library = vi.fn<(path: string, options?: unknown) => Promise<unknown>>()
	let server: McpServer
	let client: Client

	beforeEach(async () => {
		library.mockReset().mockResolvedValue({ ok: true })
		server = new McpServer({ name: 'qwb-library-test', version: '1.0.0' })
		registerLibraryTools(server, { library } as unknown as QwbClient)
		client = new Client({ name: 'qwb-test-client', version: '1.0.0' })
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
		await server.connect(serverTransport)
		await client.connect(clientTransport)
	})

	afterEach(async () => {
		await client.close()
		await server.close()
	})

	it('forwards inventory filters and supplies the next page without refreshing the library', async () => {
		library.mockResolvedValueOnce({ files: [file], total: 3 })
		const result = await client.callTool({
			name: 'qwb_list_library_files',
			arguments: { root: 'tvshows', q: '/S01E01/i', association: 'unassociated', limit: 1, offset: 1 },
		})

		expect(result.structuredContent).toEqual({ files: [file], total: 3, limit: 1, offset: 1, nextOffset: 2 })
		expect(library).toHaveBeenCalledExactlyOnceWith('/files', {
			query: { root: 'tvshows', q: '/S01E01/i', association: 'unassociated', limit: 1, offset: 1, sort: 'path', direction: 'asc' },
		})
	})

	it.each([
		['movies', '/refresh/filesystem/movies'],
		['tvshows', '/refresh/filesystem/tvshows'],
		['filesystem', '/refresh/filesystem'],
		['tvdb', '/refresh/metadata/tvdb'],
		['tmdb', '/refresh/metadata/tmdb'],
	])('routes a %s refresh to its endpoint', async (source, path) => {
		const result = await client.callTool({ name: 'qwb_refresh_library', arguments: { source } })
		expect(result.structuredContent).toEqual({ ok: true })
		expect(library).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST' })
	})

	it('routes TVDB language reads and writes to the selected show', async () => {
		const settings = { language: null, languages: [{ id: 'fra', name: 'French' }] }
		library.mockResolvedValueOnce(settings).mockResolvedValueOnce({ language: 'fra' })
		const read = await client.callTool({ name: 'qwb_get_tvdb_languages', arguments: { key: title.key } })
		const saved = await client.callTool({ name: 'qwb_set_tvdb_language', arguments: { key: title.key, language: 'fra' } })
		expect(read.structuredContent).toEqual(settings)
		expect(saved.structuredContent).toEqual({ language: 'fra' })
		expect(library.mock.calls).toEqual([
			['/media/titles/tvdb_7/tvdb-language'],
			['/media/titles/tvdb_7/tvdb-language', { method: 'PUT', body: { language: 'fra' } }],
		])
	})

	it('scopes a metadata refresh to Specials and rejects a season on a filesystem refresh', async () => {
		const invalid = await client.callTool({
			name: 'qwb_refresh_media_title',
			arguments: { key: title.key, source: 'filesystem', season: 0 },
		})
		expect(invalid.isError).toBe(true)
		expect(library).not.toHaveBeenCalled()
		library.mockResolvedValueOnce({ title, files: [], episodes: [] })
		const refresh = await client.callTool({
			name: 'qwb_refresh_media_title',
			arguments: { key: title.key, source: 'metadata', season: 0 },
		})
		expect(refresh.structuredContent).toMatchObject({ title })
		expect(library).toHaveBeenCalledExactlyOnceWith('/media/titles/tvdb_7/refresh-metadata', { method: 'POST', query: { season: 0 } })
	})

	it('filters full movie and show lists before returning a bounded page', async () => {
		const review = {
			...title,
			key: 'review',
			kind: 'movie',
			title: 'Feature',
			matchStatus: 'needs-review',
			metadata: null,
			matchReview: { reason: 'missing-year' },
		}
		const other = { ...review, key: 'unmatched', matchStatus: 'unmatched' }
		const otherReview = { ...review, key: 'other-review', title: 'Different Title' }
		library.mockResolvedValueOnce({ titles: [other, otherReview, review] })
		const movies = await client.callTool({
			name: 'qwb_list_media_titles',
			arguments: { kind: 'movie', q: '/FEATURE$/i', matchStatus: 'needs-review', limit: 1 },
		})
		expect(movies.structuredContent).toMatchObject({ titles: [review], total: 1, nextOffset: null })

		library.mockResolvedValueOnce({ titles: [{ ...title, key: 'complete', missingEpisodeCount: 0 }, title] })
		const shows = await client.callTool({
			name: 'qwb_list_media_titles',
			arguments: { kind: 'show', q: 'LIGHTHOUSE', today: '2025-01-05', missingEpisodesOnly: true },
		})
		expect(shows.structuredContent).toMatchObject({ titles: [title], total: 1 })
		expect(library).toHaveBeenLastCalledWith('/media/titles', { query: { kind: 'show', today: '2025-01-05' } })
	})

	it('summarizes title files and excludes Specials, unaired episodes, and unknown files from Missing', async () => {
		const detail = {
			title,
			files: [file],
			episodes: [
				{ ...missing, id: 2, season: 0 },
				{ ...missing, id: 3, number: 1, localStatus: 'present', files: [file] },
				missing,
				{ ...missing, id: 4, number: 3, airDate: '2025-01-05' },
				{ ...missing, id: 5, number: 4, localStatus: 'unknown' },
			],
		}
		library.mockResolvedValue(detail)
		const summary = await client.callTool({ name: 'qwb_get_media_title', arguments: { key: title.key, today: '2025-01-05' } })
		expect(summary.structuredContent).toMatchObject({
			totalSizeBytes: file.size,
			files: [file],
			episodeCount: 5,
			seasons: [
				{ season: 1, missingEpisodeCount: 1 },
				{ season: 0, missingEpisodeCount: 0 },
			],
		})
		const episodes = await client.callTool({
			name: 'qwb_list_media_episodes',
			arguments: { key: title.key, missingOnly: true, today: '2025-01-05' },
		})
		expect(episodes.structuredContent).toMatchObject({ episodes: [{ id: missing.id, fileCount: 0, torrentCount: 0 }], total: 1 })
	})

	it('keeps deletion preview separate from the destructive confirmation', async () => {
		const tools = (await client.listTools()).tools
		expect(tools.find(({ name }) => name === 'qwb_preview_media_deletion')?.annotations?.readOnlyHint).toBe(true)
		expect(tools.find(({ name }) => name === 'qwb_confirm_media_deletion')?.annotations?.destructiveHint).toBe(true)
		const emptyPreview = await client.callTool({ name: 'qwb_preview_media_deletion', arguments: { key: title.key } })
		expect(emptyPreview).toHaveProperty('isError', true)
		expect(library).not.toHaveBeenCalled()
		const preview = { id: 'preview-id', files: [], folders: [], torrents: [{ hash: 'a'.repeat(40), name: 'Harbor Lights' }] }
		library.mockResolvedValueOnce(preview)
		const planned = await client.callTool({ name: 'qwb_preview_media_deletion', arguments: { key: title.key, removeTorrents: true } })
		expect(planned.structuredContent).toEqual(preview)
		await client.callTool({ name: 'qwb_confirm_media_deletion', arguments: { key: title.key, id: preview.id } })
		expect(library.mock.calls).toEqual([
			['/media/titles/tvdb_7/delete-preview', { method: 'POST', body: { deleteFiles: false, removeTorrents: true } }],
			['/media/titles/tvdb_7/delete-files', { method: 'POST', body: { id: preview.id } }],
		])
	})

	it('accepts relative folder or file selection and validates invalid deletion paths before calling QWB', async () => {
		const preview = (path: string, kind: 'folder' | 'file') =>
			client.callTool({ name: 'qwb_preview_library_deletion', arguments: { root: 'tvshows', path, kind } })
		expect(await preview('../outside', 'folder')).toHaveProperty('isError', true)
		expect(await preview('', 'file')).toHaveProperty('isError', true)
		expect(library).not.toHaveBeenCalled()

		await preview('Harbor Lights', 'folder')
		await preview(file.path, 'file')
		expect(library.mock.calls).toEqual([
			['/folders/delete-preview', { method: 'POST', body: { root: 'tvshows', path: 'Harbor Lights' } }],
			['/folders/delete-preview', { method: 'POST', body: { root: 'tvshows', path: file.path, kind: 'file' } }],
		])
	})
})
