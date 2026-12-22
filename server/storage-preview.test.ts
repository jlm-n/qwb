import { describe, expect, it } from 'vitest'
import type { LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { TorrentInventory } from './qbittorrent-inventory.ts'
import { type PreviewFile, type PreviewVolume, planStoragePreview } from './storage-preview.ts'

type Member = TorrentInventory['members'][number]
const date = '2026-01-01T10:00:00.000Z'
const volumes: PreviewVolume[] = [
	{ id: 'ssd', label: 'SSD', role: 'source', torrentPath: '/incoming', capacityId: 'cache', availableBytes: 500, reserveBytes: 0 },
	{ id: 'disk', label: 'Disk', role: 'target', torrentPath: '/archive', capacityId: 'disk', availableBytes: 250, reserveBytes: 50 },
]

function member(hash: string, path: string, size: number, fields: Partial<Member> = {}): Member {
	return { hash, name: hash, path, size, index: 0, progress: 1, priority: 1, ...fields }
}

function link(torrent: Member, evidence: LibraryTorrentLink['evidence'] = 'path'): LibraryTorrentLink {
	const { hash, name, index, progress, priority } = torrent
	return { hash, name, index, progress, priority, evidence }
}

function file(torrent: Member, fields: Partial<PreviewFile> = {}): PreviewFile {
	return {
		torrentPath: torrent.path,
		identity: '',
		size: torrent.size,
		stale: false,
		incomplete: false,
		torrents: [link(torrent)],
		...fields,
	}
}

function preview(members: Member[], overrides: Partial<Parameters<typeof planStoragePreview>[0]> = {}) {
	return planStoragePreview({
		volumes,
		inventory: { complete: true, members },
		torrentsAt: date,
		filesystemAt: date,
		torrentsStale: false,
		files: members.map((torrent) => file(torrent)),
		...overrides,
	})
}

describe('storage placement preview', () => {
	it('uses the deepest whole-segment source and counts only source members', () => {
		const pack = member('pack', '/incoming/pack/episode.mkv', 50)
		const subtitle = member('pack', '/incoming/pack/episode.srt', 10, { index: 1 })
		const elsewhere = member('pack', '/outside/readme.txt', 12, { index: 2 })
		const unrelated = member('unrelated', '/incoming-archive/episode.mkv', 30)
		const nested = { ...volumes[0], id: 'nested', torrentPath: '/incoming/pack' }
		const plan = preview([pack, subtitle, elsewhere, unrelated], { volumes: [...volumes, nested] })
		expect(plan.items).toMatchObject([
			{ id: 'pack', sourceId: 'nested', targetId: null, torrentCount: 1, bytes: 60, unknownBytes: 0, reasons: ['mixed-source'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 60, unknownBytes: 0 })
		expect(plan.volumes[0]).not.toHaveProperty('capacityId')
	})

	it('uses verified Unraid member locations without treating the whole share as cache', () => {
		const cached = member('cached', '/movies/Cached/movie.mkv', 60)
		const hddOnly = member('hdd', '/movies/Archived/movie.mkv', 90)
		const oldIngest = member('ingest', '/incoming/fixture.mkv', 25)
		const plan = preview([cached, hddOnly, oldIngest], {
			volumes: [...volumes, { ...volumes[0], id: 'unraid', torrentPath: null }],
			unraidLocations: new Map([[cached.path, { volumeId: 'unraid', verified: true }]]),
		})
		expect(plan.items).toMatchObject([
			{ id: 'cached', sourceId: 'unraid', targetId: 'disk', bytes: 60, unknownBytes: 0, reasons: [] },
			{ id: 'ingest', sourceId: 'ssd', targetId: 'disk', bytes: 25, unknownBytes: 0, reasons: [] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 85, blockedBytes: 0, unknownBytes: 0 })
	})

	it('reports ambiguous location as unknown even when saved file evidence is complete', () => {
		const duplicate = member('duplicate', '/movies/Duplicate/movie.mkv', 100)
		const plan = preview([duplicate], {
			volumes: [volumes[1], { ...volumes[0], id: 'unraid', torrentPath: null }],
			unraidLocations: new Map([[duplicate.path, { volumeId: 'unraid', verified: false }]]),
		})
		expect(plan.items).toMatchObject([
			{ id: 'duplicate', sourceId: 'unraid', targetId: null, bytes: 100, unknownBytes: 100, reasons: ['unraid-location-unverified'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 0, unknownBytes: 100 })
	})

	it('blocks a pack spread across cache and a different physical volume', () => {
		const episode = member('pack', '/tvshows/Season/episode.mkv', 65)
		const externalSubtitle = member('pack', '/tvshows/Season/episode.srt', 10, { index: 1 })
		const plan = preview([episode, externalSubtitle], {
			volumes: [volumes[1], { ...volumes[0], id: 'unraid', torrentPath: null }],
			unraidLocations: new Map([[episode.path, { volumeId: 'unraid', verified: true }]]),
		})
		expect(plan.items).toMatchObject([
			{ id: 'pack', sourceId: 'unraid', targetId: null, bytes: 65, unknownBytes: 0, reasons: ['mixed-source'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 65, unknownBytes: 0 })
	})

	it('counts physical hardlink aliases once and blocks their release together', () => {
		const primary = member('primary', '/movies/Original/movie.mkv', 120)
		const alias = member('owner', '/movies/Alias/movie.mkv', 120)
		const location = { volumeId: 'unraid', verified: true, identity: 'device:123' }
		const plan = preview([primary, alias], {
			volumes: [volumes[1], { ...volumes[0], id: 'unraid', torrentPath: null }],
			unraidLocations: new Map([
				[primary.path, location],
				[alias.path, location],
			]),
		})
		expect(plan.items).toMatchObject([{ torrentCount: 2, bytes: 120, unknownBytes: 0, targetId: null, reasons: ['shared-payload'] }])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 120, unknownBytes: 0 })
	})

	it('places largest payloads first using one conservative reserve and budget for aliases', () => {
		const smallest = member('small', '/incoming/small.mkv', 40)
		const medium = member('medium', '/incoming/medium.mkv', 60)
		const largest = member('large', '/incoming/large.mkv', 70)
		const targets = [
			{ ...volumes[1], availableBytes: 130, reserveBytes: 20 },
			{ ...volumes[1], id: 'same-disk', torrentPath: '/disk-alias', availableBytes: 120, reserveBytes: 40 },
			{ ...volumes[1], id: 'second-disk', torrentPath: '/disk2', capacityId: 'disk2', availableBytes: 75, reserveBytes: 10 },
			{ ...volumes[1], id: 'same-source', torrentPath: '/same-source', capacityId: 'cache', availableBytes: 1000, reserveBytes: 0 },
		]
		const configured = [volumes[0], ...targets]
		const plan = preview([smallest, medium, largest], { volumes: configured })
		expect(plan.items.map(({ id, targetId, reasons }) => ({ id, targetId, reasons }))).toEqual([
			{ id: 'large', targetId: 'disk', reasons: [] },
			{ id: 'medium', targetId: 'second-disk', reasons: [] },
			{ id: 'small', targetId: null, reasons: ['insufficient-space'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 130, blockedBytes: 40, unknownBytes: 0 })
		expect(preview([largest, smallest, medium], { volumes: configured })).toEqual(plan)
	})

	it('blocks incomplete and stale torrent inventories while showing saved candidates', () => {
		const torrent = member('saved', '/incoming/saved.mkv', 50)
		const plan = preview([torrent], {
			inventory: { members: [torrent], complete: false, unresolved: [{ hash: 'unresolved' }] },
			torrentsStale: true,
		})
		expect(plan.items).toMatchObject([
			{ targetId: null, bytes: 50, unknownBytes: 0, reasons: ['stale-torrents', 'incomplete-inventory'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 50, unknownBytes: 0 })
	})

	it('requires the same exact path, torrent and index with a complete direct size match', () => {
		const fresh = member('a', '/incoming/fresh.mkv', 100)
		const stale = member('b', '/incoming/stale.mkv', 20)
		const missing = member('c', '/incoming/missing.mkv', 30)
		const wrongIndex = member('d', '/incoming/wrong-index.mkv', 40)
		const wrongSize = member('e', '/incoming/wrong-size.mkv', 10)
		const skipped = member('f', '/incoming/skipped.mkv', 50, { priority: 0 })
		const incompleteEvidence = member('g', '/incoming/incomplete-evidence.mkv', 60)
		const plan = preview([fresh, stale, missing, wrongIndex, wrongSize, skipped, incompleteEvidence], {
			files: [
				file(fresh),
				file(stale, { stale: true }),
				file(missing, { torrentPath: '/outside/file.mkv' }),
				file(wrongIndex, { torrents: [{ ...link(wrongIndex), index: 6 }] }),
				file(wrongSize, { size: 15 }),
				file(skipped),
				file(incompleteEvidence, { incomplete: true }),
			],
		})
		expect(plan.totals).toEqual({ reclaimableBytes: 100, blockedBytes: 20, unknownBytes: 190 })
		const byId = new Map(plan.items.map((item) => [item.id, item]))
		expect(byId.get('b')).toMatchObject({ targetId: null, reasons: ['stale-files'], unknownBytes: 0 })
		for (const id of ['c', 'd', 'e', 'g']) {
			expect(byId.get(id)).toMatchObject({ targetId: null, reasons: ['unverified-files'] })
		}
		expect(byId.get('f')).toMatchObject({ targetId: null, reasons: ['unverified-files', 'partial-torrent'] })
	})

	it('joins cross-seeds across source boundaries and deduplicates all shared source entries', () => {
		const original = member('original', '/incoming/episode.mkv', 100)
		const copy = member('copy', '/incoming/episode.mkv', 100)
		const alias = member('alias', '/incoming/other-name.mkv', 100)
		const offSource = member('external', '/outside/episode.mkv', 100)
		const offSourceCompanion = member('external', '/outside/nfo.txt', 10, { index: 1 })
		const singleLinked = member('single', '/incoming/single.mkv', 25)
		const plan = preview([original, copy, alias, offSource, offSourceCompanion, singleLinked], {
			files: [
				file(original, { identity: 'disk:1', torrents: [link(original), link(copy), link(offSource, 'hardlink')] }),
				file(alias, { identity: 'disk:1' }),
				file(singleLinked, { identity: 'disk:2' }),
			],
		})
		expect(plan.items).toMatchObject([
			{ id: 'alias', torrentCount: 4, targetId: null, bytes: 100, unknownBytes: 0, reasons: ['mixed-source', 'shared-payload'] },
			{ id: 'single', torrentCount: 1, targetId: null, bytes: 25, unknownBytes: 0, reasons: ['shared-payload'] },
		])
		expect(plan.totals).toEqual({ reclaimableBytes: 0, blockedBytes: 125, unknownBytes: 0 })
	})

	it('does not use unavailable volumes or a target on the source filesystem', () => {
		const torrent = member('a', '/incoming/file.mkv', 10)
		const sameCapacity = { ...volumes[1], capacityId: 'cache' }
		const unreachable = { ...volumes[1], id: 'unknown', torrentPath: '/unreachable', capacityId: null, availableBytes: null }
		expect(preview([torrent], { volumes: [volumes[0], sameCapacity, unreachable] }).items).toMatchObject([
			{ targetId: null, reasons: ['target-unavailable'] },
		])
		expect(preview([torrent], { volumes: [{ ...volumes[0], availableBytes: null }, volumes[1]] }).items).toMatchObject([
			{ targetId: null, reasons: ['source-unavailable'] },
		])
	})

	it('distinguishes no configured storage and no saved inventory', () => {
		expect(preview([], { volumes: [] })).toMatchObject({ status: 'unconfigured', items: [] })
		expect(preview([], { inventory: null })).toMatchObject({
			status: 'inventory-unavailable',
			inventory: { torrentsAt: date, filesystemAt: date },
			items: [],
		})
	})
})
