import { describe, expect, it } from 'vitest'
import { compileSearch, parseSearchPattern } from './search.ts'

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
