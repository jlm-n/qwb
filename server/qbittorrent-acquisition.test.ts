// @vitest-environment node

import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import type { LibraryRoot } from './library-files.ts'
import {
	QbittorrentAcquisitionError,
	createQbittorrentAcquisition,
	libraryTorrentFolder,
	planTorrentDestination,
	safeMediaFolderName,
	verifyTorrentDestination,
} from './qbittorrent-acquisition.ts'

const hash = 'a'.repeat(40)
const series: Extract<TrackerSearchTarget, { kind: 'episode' }> = {
	kind: 'episode',
	title: 'Example Show',
	year: 2020,
	folder: 'Example Show',
	season: 2,
	episode: 3,
}
const movie: TrackerSearchTarget = { kind: 'movie', title: 'The: Example/Film', year: 2025, folder: '' }
const manifest = (...files: string[]) => ({ hash, files })

let tmp: string
let movies: LibraryRoot
let shows: LibraryRoot

beforeEach(async () => {
	tmp = await mkdtemp(join(tmpdir(), 'qwb-acquisition-'))
	movies = { id: 'movies', localPath: join(tmp, 'films'), torrentPath: '/movies/', marker: '.mounted' }
	shows = { id: 'tvshows', localPath: join(tmp, 'television'), torrentPath: '/library/tvshows' }
	await mkdir(movies.localPath)
	await mkdir(shows.localPath)
	await writeFile(join(movies.localPath, '.mounted'), '')
})

afterEach(async () => {
	vi.unstubAllGlobals()
	await rm(tmp, { recursive: true, force: true })
})

describe('tracker torrent destinations', () => {
	it('maps selected folders without requiring a local mount', () => {
		const unmounted = { ...shows, localPath: join(tmp, 'unmounted'), torrentPath: '/remote/tvshows/' }
		expect(libraryTorrentFolder(unmounted, '')).toBe('/remote/tvshows')
		expect(libraryTorrentFolder(unmounted, 'Fixture Show/Season 1')).toBe('/remote/tvshows/Fixture Show/Season 1')
		expect(() => libraryTorrentFolder(unmounted, '../other')).toThrow('unsafe path')
		expect(() => libraryTorrentFolder(unmounted, '/other')).toThrow('unsafe path')
		expect(() => libraryTorrentFolder(unmounted, 'Trailing space ')).toThrow('whitespace')
		expect(libraryTorrentFolder(unmounted, safeMediaFolderName('Fixture: Show/Extended'))).toBe('/remote/tvshows/Fixture Show Extended')
	})

	it('uses the flat file name when movie metainfo omits a name', async () => {
		const plan = await planTorrentDestination(movies, movie, manifest('Example.Film.2025.mkv'))

		expect(plan).toMatchObject({
			hash,
			savePath: '/movies/Example.Film.2025',
			contentLayout: 'Original',
			paths: ['/movies/Example.Film.2025/Example.Film.2025.mkv'],
			files: ['Example.Film.2025.mkv'],
		})
		expect(await readdir(movies.localPath)).toEqual(['.mounted'])
	})

	it('normalizes the movie’s metainfo name independently of its indexed folder and file name', async () => {
		const target = { ...movie, folder: 'French Films/Example Film' }
		const metadata = { ...manifest('Film.mkv'), name: 'The Film [2025] (2160p) - Group.mkv' }
		const plan = await planTorrentDestination(movies, target, metadata)

		expect(plan).toMatchObject({
			savePath: '/movies/The.Film.2025.2160p-Group',
			contentLayout: 'Original',
			paths: ['/movies/The.Film.2025.2160p-Group/Film.mkv'],
		})
	})

	it('preserves a movie release wrapper and subtitles under the movie root', async () => {
		const target = { ...movie, folder: 'French Films/Example Film' }
		const plan = await planTorrentDestination(movies, target, manifest('Release/Film.mkv', 'Release/Subs/Film.srt'))

		expect(plan).toMatchObject({
			savePath: '/movies',
			contentLayout: 'Original',
			paths: ['/movies/Release/Film.mkv', '/movies/Release/Subs/Film.srt'],
			files: ['Release/Film.mkv', 'Release/Subs/Film.srt'],
		})
	})

	it('puts flat episodes and stripped releases in the show base even when a season folder exists', async () => {
		await mkdir(join(shows.localPath, 'Example Show', 'Season 2'), { recursive: true })
		const plan = await planTorrentDestination(
			shows,
			series,
			manifest('Season.02/Example.Show.S02E02.mkv', 'Season.02/Example.Show.S02E03.mkv')
		)

		expect(plan).toMatchObject({
			savePath: '/library/tvshows/Example Show',
			contentLayout: 'NoSubfolder',
			paths: ['/library/tvshows/Example Show/Example.Show.S02E02.mkv', '/library/tvshows/Example Show/Example.Show.S02E03.mkv'],
			warnings: ['This release also downloads other episodes.'],
		})
	})

	it('preserves useful season directories in a multi-season pack without nesting a second season', async () => {
		const plan = await planTorrentDestination(
			shows,
			series,
			manifest('Show Pack/Season 1/01 - Pilot.mkv', 'Show Pack/Season 2/03 - Third.mkv', 'Show Pack/S02.nfo')
		)

		expect(plan).toMatchObject({
			savePath: '/library/tvshows/Example Show',
			contentLayout: 'NoSubfolder',
			files: ['Season 1/01 - Pilot.mkv', 'Season 2/03 - Third.mkv', 'S02.nfo'],
			warnings: ['This release also downloads other episodes.'],
		})
	})

	it('uses the show base for flat releases including specials', async () => {
		const plan = await planTorrentDestination(
			shows,
			{ ...series, seasonFolder: 'Example Show/Remastered/Season 2' },
			manifest('Example.Show.S02E03.mkv')
		)
		expect(plan.savePath).toBe('/library/tvshows/Example Show')

		const special = await planTorrentDestination(shows, { ...series, season: 0 }, manifest('Example.Show.S00E03.mkv'))
		expect(special.savePath).toBe('/library/tvshows/Example Show')
	})

	it.each([
		{ files: ['Example.Show.S02E13.mkv'], message: 'do not identify the selected episode' },
		{ files: ['Example.Show.S02E03.mkv', 'Generic.mkv'], message: 'could not be assigned to an episode' },
		{ files: ['Example.Show.S02E03.mkv', 'Example.Show.S01E02.mkv'], message: 'incorrect season folder' },
		{
			files: ['Show Pack/Season 1/Example.Show.S02E03.mkv', 'Show Pack/Season 2/Example.Show.S02E02.mkv'],
			message: 'incorrect season folder',
		},
	])('rejects a conflicting episode manifest: $message', async ({ files, message }) => {
		await expect(planTorrentDestination(shows, series, manifest(...files))).rejects.toThrow(message)
	})

	it('rejects internal season folders that conflict with an established layout', async () => {
		await mkdir(join(shows.localPath, 'Example Show', 'Season.02'), { recursive: true })
		await expect(planTorrentDestination(shows, series, manifest('Show Pack/Season 2/03 - Third.mkv'))).rejects.toThrow(
			'do not match the library layout'
		)
	})

	it.each([
		['../Film.mkv'],
		['Folder//Film.mkv'],
		['/Film.mkv'],
		['C:Film.mkv'],
		['Dir\\\\Film.mkv'],
		['Film.mkv', 'film.MKV'],
		['Film.mkv', 'Film.mkv/Other.txt'],
		['Film.mkv', 'Film.mkv.!qB'],
	])('rejects unsafe and overlapping paths (%j)', async (...files) => {
		await expect(planTorrentDestination(movies, movie, manifest(...files))).rejects.toThrow()
	})

	it('rechecks filesystem collisions and mount markers after preview', async () => {
		const target = { ...movie, folder: 'Movie' }
		const plan = await planTorrentDestination(movies, target, manifest('Film.mkv'))
		await mkdir(join(movies.localPath, 'Film'))
		await writeFile(join(movies.localPath, 'Film', 'Film.mkv.!qB'), '')
		await expect(verifyTorrentDestination(movies, plan)).rejects.toThrow('already exists')
		await rm(join(movies.localPath, '.mounted'))
		await expect(verifyTorrentDestination(movies, plan)).rejects.toThrow('marker is unavailable')
	})

	it('rejects a destination symlink and a replaced mount', async () => {
		const target = { ...movie, folder: 'Movie' }
		const plan = await planTorrentDestination(movies, target, manifest('Film.mkv'))
		await symlink(shows.localPath, join(movies.localPath, 'Film'))
		await expect(verifyTorrentDestination(movies, plan)).rejects.toThrow('symbolic link')
		await rename(movies.localPath, join(tmp, 'originalMount'))
		await mkdir(movies.localPath)
		await writeFile(join(movies.localPath, '.mounted'), '')
		await expect(verifyTorrentDestination(movies, plan)).rejects.toThrow('root or save path changed')
	})
})

describe('qBittorrent acquisition adapter', () => {
	const target = new URL('http://127.0.0.1:8080/client/')
	const bytes = new Uint8Array([0x64, 0x65])

	it('uses the pinned metadata, stopped-add, lookup and start API contracts', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json([{ hash, info: { name: 'Episode release', files: [{ path: 'Release/Example.S02E03.mkv', length: 10 }] } }])
			)
			.mockResolvedValueOnce(Response.json({ success_count: 1, added_torrent_ids: [hash] }))
			.mockResolvedValueOnce(
				Response.json([
					{
						hash,
						save_path: '/library/tvshows/Example Show/',
						download_path: '',
						auto_tmm: false,
						state: 'stoppedDL',
						files: [{ name: 'Example.S02E03.mkv' }],
					},
				])
			)
			.mockResolvedValueOnce(new Response(null))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		const metadata = await client.parse(bytes)
		expect(metadata.name).toBe('Episode release')
		const plan = await planTorrentDestination(shows, series, metadata)
		await client.addStopped(bytes, plan)
		expect(await client.find(hash)).toMatchObject({
			hash,
			savePath: plan.savePath,
			downloadPath: '',
			autoTmm: false,
			state: 'stoppedDL',
			files: plan.files,
		})
		await client.start(hash)

		const [[parseUrl, parse], [addUrl, add], [infoUrl], [startUrl, start]] = request.mock.calls
		expect(parseUrl.href).toBe('http://127.0.0.1:8080/client/api/v2/torrents/parseMetadata')
		expect(parse).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer test-token' }, redirect: 'error' })
		expect(parse.body.get('torrents').size).toBe(bytes.length)
		expect(addUrl.pathname).toBe('/client/api/v2/torrents/add')
		expect(Object.fromEntries(add.body)).toMatchObject({
			savepath: '/library/tvshows/Example Show',
			stopped: 'true',
			skip_checking: 'false',
			autoTMM: 'false',
			useDownloadPath: 'false',
			contentLayout: 'NoSubfolder',
		})
		expect(infoUrl.search).toBe(`?hashes=${hash}&includeFiles=true`)
		expect(startUrl.pathname).toBe('/client/api/v2/torrents/start')
		expect(start.body.get('hashes')).toBe(hash)
	})

	it('reads client directories and adds the original torrent stopped without overriding their settings', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ save_path: '/downloads/', temp_path_enabled: true, temp_path: '/incomplete///' }))
			.mockResolvedValueOnce(Response.json({ success_count: 1, added_torrent_ids: [hash] }))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		expect(await client.defaultDirectories()).toEqual({ savePath: '/downloads', downloadPath: '/incomplete' })
		await client.addStopped(bytes, { hash, contentLayout: 'Original' })

		const [[preferencesUrl, preferences], [addUrl, add]] = request.mock.calls
		expect(preferencesUrl.pathname).toBe('/client/api/v2/app/preferences')
		expect(preferences.method).toBe('GET')
		expect(addUrl.pathname).toBe('/client/api/v2/torrents/add')
		expect(Object.fromEntries(add.body)).toEqual({
			torrents: expect.any(Blob),
			stopped: 'true',
			skip_checking: 'false',
			contentLayout: 'Original',
		})
		expect(new Uint8Array(await add.body.get('torrents').arrayBuffer())).toEqual(bytes)
	})

	it('sets the mapped save location for exactly the requested torrent', async () => {
		const request = vi.fn().mockResolvedValueOnce(new Response(''))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')
		const savePath = libraryTorrentFolder(shows, 'Fixture Show/Season 1')

		await client.setLocation(hash.toUpperCase(), savePath)

		const [[moveUrl, move]] = request.mock.calls
		expect(moveUrl.pathname).toBe('/client/api/v2/torrents/setLocation')
		expect(move).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer test-token' }, redirect: 'error' })
		expect(Object.fromEntries(move.body)).toEqual({ hashes: hash, location: savePath })
	})

	it('rejects a location change without a valid torrent ID and absolute location', async () => {
		const request = vi.fn()
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')
		await expect(client.setLocation('all', '/movies')).rejects.toThrow('torrent ID is invalid')
		await expect(client.setLocation(hash, 'movies')).rejects.toThrow('save path is invalid')
		await expect(client.setLocation(hash, '/movies/../elsewhere')).rejects.toThrow('unsafe path')
		expect(request).not.toHaveBeenCalled()
	})

	it('reviews only the selected torrents and removes their entries without deleting data', async () => {
		const secondHash = 'b'.repeat(64)
		const request = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json([{ hash, name: 'Fixture Season', tracker: 'https://aither.cc/private/announce?passkey=fixture' }])
			)
			.mockResolvedValueOnce(new Response(null))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		expect(await client.listTorrentEntries([hash.toUpperCase(), secondHash, hash])).toEqual([
			{ hash, name: 'Fixture Season', tracker: 'aither.cc' },
		])
		await client.removeTorrents([hash.toUpperCase(), secondHash, hash])

		const [[infoUrl, info], [deleteUrl, deletion]] = request.mock.calls
		expect(infoUrl.pathname).toBe('/client/api/v2/torrents/info')
		expect(infoUrl.searchParams.get('hashes')).toBe(`${hash}|${secondHash}`)
		expect(info).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer test-token' }, redirect: 'error' })
		expect(deleteUrl.pathname).toBe('/client/api/v2/torrents/delete')
		expect(deletion).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer test-token' }, redirect: 'error' })
		expect(Object.fromEntries(deletion.body)).toEqual({ hashes: `${hash}|${secondHash}`, deleteFiles: 'false' })
	})

	it('validates every torrent ID before requesting or removing entries', async () => {
		const request = vi.fn()
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		await expect(client.listTorrentEntries([])).resolves.toEqual([])
		await client.removeTorrents([])
		await expect(client.listTorrentEntries([hash, 'all'])).rejects.toThrow('torrent ID is invalid')
		await expect(client.removeTorrents([hash, `${hash}|all`])).rejects.toThrow('torrent ID is invalid')
		expect(request).not.toHaveBeenCalled()
	})

	it('rejects malformed or unexpected torrent lookup entries', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(Response.json([{ hash: 'b'.repeat(40), name: 'Unrelated' }]))
			.mockResolvedValueOnce(
				Response.json([
					{ hash, name: 'Fixture' },
					{ hash, name: 'Duplicate' },
				])
			)
			.mockResolvedValueOnce(Response.json([{ hash, name: '' }]))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		for (let attempt = 0; attempt < 3; attempt++) {
			await expect(client.listTorrentEntries([hash])).rejects.toThrow('valid entries for the requested torrents')
		}
	})

	it('ignores a saved temporary folder when it is disabled', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValueOnce(Response.json({ save_path: '/downloads', temp_path_enabled: false, temp_path: 'unused' }))
		)
		await expect(createQbittorrentAcquisition(target, 'test-token').defaultDirectories()).resolves.toEqual({ savePath: '/downloads' })
	})

	it.each([
		{ save_path: 'downloads' },
		{ save_path: '/downloads/../elsewhere' },
		{ save_path: '/downloads', temp_path_enabled: true, temp_path: 'incomplete' },
	])('rejects invalid client download directories (%j)', async (preferences) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(preferences)))
		await expect(createQbittorrentAcquisition(target, 'test-token').defaultDirectories()).rejects.toBeInstanceOf(
			QbittorrentAcquisitionError
		)
	})

	it('returns qBittorrent member sizes and inline progress for a stopped cross-seed recheck', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(Response.json([{ hash, info: { files: [{ path: 'Movie.mkv', length: 10 }] } }]))
			.mockResolvedValueOnce(Response.json({ incomplete_files_ext: true, preallocate_all: false, merge_trackers: true }))
			.mockResolvedValueOnce(new Response(null))
			.mockResolvedValueOnce(
				Response.json([
					{
						hash,
						save_path: '/movies/Film/',
						content_path: '/movies/Film/Movie.mkv',
						root_path: '',
						download_path: '',
						auto_tmm: false,
						state: 'stoppedUP',
						amount_left: 0,
						completed: 10,
						total_size: 10,
						progress: 1,
						files: [{ name: 'Movie.mkv', size: 10, progress: 1, priority: 1 }],
					},
				])
			)
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		expect(await client.parse(bytes)).toEqual({ hash, files: ['Movie.mkv'], members: [{ path: 'Movie.mkv', size: 10 }] })
		await client.checkCrossSeedPreferences()
		await client.recheck(hash)
		expect(await client.find(hash)).toMatchObject({
			savePath: '/movies/Film',
			contentPath: '/movies/Film/Movie.mkv',
			rootPath: '',
			amountLeft: 0,
			completedBytes: 10,
			totalSize: 10,
			progress: 1,
			state: 'stoppedUP',
			atomicMembers: true,
			members: [{ path: 'Movie.mkv', size: 10, progress: 1, priority: 1 }],
		})
		const [, [preferencesUrl, preferences], [recheckUrl, recheck]] = request.mock.calls
		expect(preferencesUrl.pathname).toBe('/client/api/v2/app/preferences')
		expect(preferences.method).toBe('GET')
		expect(recheckUrl.pathname).toBe('/client/api/v2/torrents/recheck')
		expect(recheck.method).toBe('POST')
		expect(recheck.body.get('hashes')).toBe(hash)
	})

	it('marks the fallback file endpoint as a separate observation', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(Response.json([{ hash, save_path: '/movies', has_metadata: true }]))
			.mockResolvedValueOnce(Response.json([{ name: 'Movie.mkv', size: 10, progress: 1, priority: 1 }]))
		vi.stubGlobal('fetch', request)
		const result = await createQbittorrentAcquisition(target, 'test-token').find(hash)

		expect(result).toMatchObject({
			atomicMembers: false,
			files: ['Movie.mkv'],
			members: [{ path: 'Movie.mkv', size: 10, progress: 1, priority: 1 }],
		})
		expect(request.mock.calls[1][0].pathname).toBe('/client/api/v2/torrents/files')
	})

	it.each([
		{ preferences: { preallocate_all: true }, message: 'preallocation' },
		{
			preferences: { use_unwanted_folder: true, excluded_file_names_enabled: true },
			message: 'unwanted folder',
		},
	])('blocks cross-seeding when the $message setting can modify shared files', async ({ preferences, message }) => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValueOnce(Response.json({ incomplete_files_ext: true, preallocate_all: false, ...preferences }))
		)
		await expect(createQbittorrentAcquisition(target, 'test-token').checkCrossSeedPreferences()).rejects.toThrow(message)
	})

	it('reports a known HTTP conflict separately from an unverified add response', async () => {
		const plan = await planTorrentDestination(movies, movie, manifest('Film.mkv'))
		const request = vi
			.fn()
			.mockResolvedValueOnce(new Response('Sensitive upstream response', { status: 409 }))
			.mockResolvedValueOnce(Response.json({ success_count: 1, added_torrent_ids: ['b'.repeat(40)] }))
		vi.stubGlobal('fetch', request)
		const client = createQbittorrentAcquisition(target, 'test-token')

		await expect(client.addStopped(bytes, plan)).rejects.toMatchObject({ status: 409, message: 'qBittorrent rejected add (HTTP 409).' })
		await expect(client.addStopped(bytes, plan)).rejects.toThrow('did not confirm')
	})
})
