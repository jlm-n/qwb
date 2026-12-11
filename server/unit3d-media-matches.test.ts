// @vitest-environment node

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Unit3dMediaTarget, createUnit3dMediaMatches } from './unit3d-media-matches.ts'

const first = { name: 'First', base: new URL('https://first.example/') }
const second = { name: 'Second', base: new URL('https://second.example/private/') }
const legacy = { name: 'Legacy', base: new URL('https://legacy.example/') }
const target = { kind: 'show', id: 259063, tmdbId: 40008 } satisfies Unit3dMediaTarget

describe('UNIT3D media associations', () => {
	let scratch: string
	let filename: string
	let database: DatabaseSync

	beforeEach(() => {
		scratch = mkdtempSync(join(tmpdir(), 'qwb-unit3d-matches-'))
		filename = join(scratch, 'inventory.sqlite')
		database = new DatabaseSync(filename)
	})

	afterEach(() => {
		database.close()
		rmSync(scratch, { recursive: true, force: true })
		vi.restoreAllMocks()
	})

	it('uses each tracker’s category in its link and shares concurrent lookups', async () => {
		const categoryIds = new Map([
			[first.name, 2],
			[second.name, 8],
		])
		const lookup = vi.fn((site: typeof first) => Promise.resolve({ tmdbId: target.tmdbId, categoryId: categoryIds.get(site.name) }))
		const matches = createUnit3dMediaMatches(database, [first, second, legacy], lookup)
		const [links, firstReference] = await Promise.all([matches.links(target), matches.resolve(first, target)])

		expect(firstReference).toEqual({ tmdbId: 40008, categoryId: 2 })
		expect(links).toEqual([
			{ tracker: 'First', tmdbId: 40008, categoryId: 2, url: 'https://first.example/torrents/similar/2.40008' },
			{ tracker: 'Second', tmdbId: 40008, categoryId: 8, url: 'https://second.example/private/torrents/similar/8.40008' },
			{ tracker: 'Legacy', tmdbId: 40008, url: 'https://legacy.example/torrents?tmdbId=40008' },
		])
		expect(lookup.mock.calls.map(([site]) => site.name)).toEqual(['First', 'Second', 'Legacy'])
	})

	it('keeps saved associations across restarts and uses them if the tracker lookup fails', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(0)
		const stored = { tmdbId: 40008, categoryId: 2 }
		const initial = createUnit3dMediaMatches(database, [first], async () => stored)
		await expect(initial.resolve(first, target)).resolves.toEqual(stored)
		initial.close()
		database.close()
		database = new DatabaseSync(filename)

		const lookup = vi.fn().mockRejectedValueOnce(new Error('Tracker returned HTTP 503.'))
		const reopened = createUnit3dMediaMatches(database, [first], lookup)
		await expect(reopened.resolve(first, target)).resolves.toEqual(stored)
		expect(lookup).not.toHaveBeenCalled()

		now.mockReturnValue(8 * 24 * 60 * 60 * 1000)
		await expect(reopened.resolve(first, target)).resolves.toEqual(stored)
		expect(lookup).toHaveBeenCalledOnce()

		lookup.mockResolvedValueOnce({ ...stored, categoryId: 9 })
		await expect(reopened.links(target)).resolves.toEqual([
			{ tracker: 'First', tmdbId: 40008, categoryId: 9, url: 'https://first.example/torrents/similar/9.40008' },
		])
	})
})
