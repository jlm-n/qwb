import { describe, expect, it } from 'vitest'
import { compileSearch, normalizeTorrentSearchPrefill, parseSearchPattern } from './search.ts'

describe('torrent search prefill', () => {
	it.each([
		['Fixture.Feature(2027).2160p-HOME.mkv', 'Fixture Feature 2027'],
		['Fixture.Show.2024.S02E03.2160p.WEB-DL.DV.HEVC-RELEASE', 'Fixture Show 2024 S02E03'],
		['The Show [2024] S02.E03 [WEB-DL] [AV01] - GROUP.torrent', 'The Show 2024 S02 E03'],
		['Movie (2024 UHD Blu-ray DTS-HD - GROUP)', 'Movie 2024'],
		['A.Proper.Man.2024.1080p-GRP', 'A Proper Man 2024'],
		['Proper.2024.1080p-GRP', 'Proper 2024'],
		['The.HDR.Story.2024.1080p-GRP', 'The HDR Story 2024'],
		['Movie.2024.DVP8-GRP', 'Movie 2024'],
		['Movie.2024.MULTi.Director’s.Cut.UHD.BluRay-GRP', 'Movie 2024'],
		['The.Show.S02E03.FRENCH.WEBRip-GRP', 'The Show S02E03'],
		['The.Show.S02E03.French.Connection.1080p-GRP', 'The Show S02E03 French Connection'],
		['Movie.2024-TEAM', 'Movie 2024'],
		['Movie (2024 - TEAM)', 'Movie 2024'],
		['Show.S01E02-TEAM', 'Show S01E02'],
		['Show.S01E02-E05-TEAM', 'Show S01E02 E05'],
		['Show.S01E02-E05', 'Show S01E02 E05'],
		['Spider-Man', 'Spider Man'],
		['Spider-Man (2002)', 'Spider Man 2002'],
		['X-Men.The.Last.Stand', 'X Men The Last Stand'],
		['/[Fixture]--Incomplete. (release)', '/[Fixture] Incomplete release'],
		['x'.repeat(301), 'x'.repeat(301)],
	])('retains the searchable identity in %s', (name, expected) => {
		expect(normalizeTorrentSearchPrefill(name)).toBe(expected)
	})
})

describe('slash search', () => {
	it('keeps plain text literal and uses the caller’s normalization', () => {
		expect(compileSearch('A+B').matches('a+b')).toBe(true)
		expect(compileSearch('A+B').matches('aab')).toBe(false)
		expect(compileSearch('A.B', (text) => text.toLowerCase().replace(/\./g, ' ')).matches('a b')).toBe(true)
	})

	it('supports an unclosed case-insensitive pattern and optional flags', () => {
		expect(compileSearch('/^The (Wire|Crown)$').matches('the wire')).toBe(true)
		expect(compileSearch('/^The (Wire|Crown)$').matches('Watch The Wire')).toBe(false)
		expect(compileSearch('/^the wire$/g').matches('The Wire')).toBe(false)
		expect(compileSearch('/^the wire$/i').matches('The Wire')).toBe(true)
		const { matches } = compileSearch('/wire/g')
		expect(['wire', 'wire', 'wire'].filter(matches)).toHaveLength(3)
	})

	it('keeps path separators, escaped slashes, and whitespace in patterns', () => {
		expect(parseSearchPattern('/tvshows/Harbor')).toEqual({ source: 'tvshows/Harbor', flags: 'i' })
		expect(compileSearch('/S01\\/E02').matches('Show/S01/E02')).toBe(true)
		expect(compileSearch('/Wire $').matches('Wire ')).toBe(true)
	})

	it('reports invalid regex and keeps filtering safe while typing', () => {
		const invalid = compileSearch('/[')
		expect(invalid.error).toBe('Enter a valid regular expression.')
		expect(invalid.matches('[')).toBe(false)
	})
})
