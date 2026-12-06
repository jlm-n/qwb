// @vitest-environment node

import { describe, expect, it } from 'vitest'
import type { LibraryFile, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { MediaGroup, MediaTorrentFile } from './media-matching.ts'
import { indexMovieTrackerSources } from './movie-tracker-sources.ts'

const feature = 'Example Film (2022)/Example.Film.2022.mkv'
const complete: LibraryTorrentLink = {
	hash: 'a'.repeat(40),
	name: 'Example.Film.2022',
	tracker: 'tracker.example.org',
	index: 0,
	progress: 1,
	priority: 1,
	evidence: 'path',
}

function file(overrides: Partial<LibraryFile> = {}): LibraryFile {
	return {
		root: 'movies',
		path: feature,
		size: 4096,
		modifiedAt: '2026-12-03T08:00:00Z',
		association: 'linked',
		stale: false,
		torrents: [complete],
		...overrides,
	}
}

function movie(files: LibraryFile[], key = 'movie'): MediaGroup {
	return { key, kind: 'movie', title: 'Example Film', year: 2022, folder: 'Example Film (2022)', files }
}

function member(overrides: Partial<MediaTorrentFile> = {}): MediaTorrentFile {
	return { root: 'movies', path: feature, torrent: complete, ...overrides }
}

describe('movie tracker source indexing', () => {
	it('accepts multiple verified feature files in one observation and deduplicates their torrent', () => {
		const secondPart = 'Example Film (2022)/Part.2.mkv'
		const secondLink: LibraryTorrentLink = {
			...complete,
			hash: complete.hash.toUpperCase(),
			tracker: 'WWW.Tracker.Example.org.',
			index: 1,
			evidence: 'hardlink',
		}
		const sources = indexMovieTrackerSources(
			[movie([file(), file({ path: secondPart, torrents: [secondLink] })])],
			[
				member({ size: 4000 }),
				member({ root: null, path: `/downloads/${secondPart}`, size: 3000, torrent: { ...complete, index: 1 } }),
				member({ path: 'Example Film (2022)/Extras/Trailer.mkv', size: 300, torrent: { ...complete, index: 2, priority: 0 } }),
				member({ path: 'Example Film (2022)/English.srt', size: 50, torrent: { ...complete, index: 3, priority: 0 } }),
				member({ size: 4000, torrent: { ...complete, hash: complete.hash.toUpperCase() } }),
			]
		)
		expect(sources.get('movie')).toEqual([
			{ hash: complete.hash, name: complete.name, tracker: complete.tracker, fileCount: 4, size: 7350 },
		])
	})

	it.each([undefined, -1, 0.5, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1])(
		'keeps the unique file count when a manifest size is missing, invalid, or makes the total overflow (%s)',
		(size) => {
			const sources = indexMovieTrackerSources(
				[movie([file()])],
				[member({ size: 4000 }), member({ path: 'English.srt', size, torrent: { ...complete, index: 1 } })]
			)
			expect(sources.get('movie')).toEqual([{ hash: complete.hash, name: complete.name, tracker: complete.tracker, fileCount: 2 }])
		}
	)

	it('omits the size when duplicate manifest indexes disagree or the total is zero', () => {
		const expected = [{ hash: complete.hash, name: complete.name, tracker: complete.tracker, fileCount: 1 }]
		const groups = [movie([file()])]
		expect(indexMovieTrackerSources(groups, [member({ size: 4000 }), member({ size: 2000 })]).get('movie')).toEqual(expected)
		expect(indexMovieTrackerSources(groups, [member({ size: 0 })]).get('movie')).toEqual(expected)
	})

	it.each([
		{ stale: true },
		{ incompleteEvidence: true },
		{ size: 0 },
		{ association: 'unknown' as const },
		{ path: `${feature}.!qB` },
		{ torrents: [{ ...complete, progress: 0.9 }] },
		{ torrents: [{ ...complete, priority: 0 }] },
		{ torrents: [{ ...complete, index: 1 }] },
		{ torrents: [{ ...complete, tracker: 'other.example.org' }] },
	])('requires a current complete linked local video with matching member evidence (%o)', (overrides) => {
		expect(indexMovieTrackerSources([movie([file(overrides)])], [member()]).size).toBe(0)
	})

	it.each([
		member({ path: 'Other Movie.mkv', torrent: { ...complete, index: 1 } }),
		member({ root: null, path: '/downloads/Other Movie.mkv', torrent: { ...complete, index: 1 } }),
		member({ root: 'tvshows', path: 'Series/Other Movie.mkv', torrent: { ...complete, index: 1 } }),
		member({ path: 'Other Movie.mkv', torrent: { ...complete, index: 1, priority: 0 } }),
		member({ path: 'Other Movie.mkv', torrent: { ...complete, index: 1, progress: 0.8 } }),
	])('requires coverage of every non-extra video member (%o)', (otherMember) => {
		expect(indexMovieTrackerSources([movie([file()])], [member(), otherMember]).size).toBe(0)
	})

	it.each([
		movie([file({ stale: true, association: 'unknown' })], 'retained-movie'),
		movie([file()], 'other-movie'),
		{ ...movie([file({ root: 'tvshows' })], 'show'), kind: 'show' as const },
	])('excludes a shared torrent even when another observation cannot supply evidence (%o)', (other) => {
		expect(indexMovieTrackerSources([movie([file()]), other], [member()]).size).toBe(0)
		expect(indexMovieTrackerSources([other, movie([file()])], [member()]).size).toBe(0)
	})
})
