import { useGetIncrementalMaindata } from '@/api/useGetMaindata'
import { renderCell } from '@/components/torrentTable/cells/renderCells'
import { sortAndFilterTorrents } from '@/components/torrentTable/sortAndFilterTorrents'
import type { TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'
import type { QBittorrentTorrentData } from '@/types/QBittorrentTorrent'
import type { Selection } from '@heroui/react'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useQBittorrentMaindata } from './useQBittorrentMaindata.tsx'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('advances the sync cursor and updates searchable torrents from a sparse response', async () => {
	const fetchMaindata = vi.fn<typeof fetch>()
	fetchMaindata.mockResolvedValueOnce(
		Response.json({
			rid: 42,
			full_update: true,
			torrents: {
				retained: { name: 'Old name', tags: 'temporary', priority: 2, dlspeed: 128 },
				removed: { name: 'Removed torrent' },
			},
		})
	)
	fetchMaindata.mockResolvedValueOnce(
		Response.json({
			rid: 43,
			torrents: { retained: { name: 'Renamed torrent', tags: '', priority: 0 } },
			torrents_removed: ['removed'],
		})
	)
	vi.stubGlobal('fetch', fetchMaindata)

	const { result } = renderHook(() => {
		const [getMaindata, , , rid] = useGetIncrementalMaindata()
		const { mergeMaindata, TORRENTS } = useQBittorrentMaindata()
		return { getMaindata, mergeMaindata, torrents: TORRENTS, rid }
	})

	await act(async () => {
		const data = await result.current.getMaindata()
		if (!data) {
			throw new Error('Missing fixture maindata')
		}
		result.current.mergeMaindata(data)
	})
	expect(result.current.torrents.get('removed')?.name).toBe('Removed torrent')

	await act(async () => {
		const data = await result.current.getMaindata()
		if (!data) {
			throw new Error('Missing fixture maindata')
		}
		result.current.mergeMaindata(data)
	})
	expect(fetchMaindata.mock.calls.map(([url]) => url)).toEqual(['/api/v2/sync/maindata?rid=0', '/api/v2/sync/maindata?rid=42'])
	expect(result.current.rid).toBe(43)
	expect(result.current.torrents.has('removed')).toBe(false)
	expect(result.current.torrents.get('retained')).toMatchObject({
		name: 'Renamed torrent',
		dlspeed: 128,
		normalized_tags: [],
		normalized_priority: Number.POSITIVE_INFINITY,
	})

	const { pagedTorrents } = sortAndFilterTorrents(
		Array.from(result.current.torrents.values()),
		'renamed torrent',
		'all',
		'all',
		'all',
		'all',
		{ column: 'name', direction: 'ascending' },
		20,
		1
	)
	expect(pagedTorrents.map(({ hash }) => hash)).toEqual(['retained'])
})

test('shows torrent tracker alerts from incremental maindata and clears resolved alerts', () => {
	const { result } = renderHook(useQBittorrentMaindata)
	let rid = 0
	const statusCell = (update: Partial<QBittorrentTorrentData>) => {
		const { torrents } = result.current.mergeMaindata({ rid: ++rid, torrents: { example: update } })
		return renderCell('state', torrents[0])
	}
	const { rerender } = render(statusCell({ state: 'stalledUP', tags: 'seed' }))
	expect(screen.getByTitle('stalledUP').querySelectorAll('svg')).toHaveLength(1)

	rerender(statusCell({ has_tracker_warning: true }))
	expect(screen.getByTitle('stalledUP · Tracker warning').querySelector('.bg-warning')).toBeTruthy()

	rerender(statusCell({ has_other_announce_error: true }))
	expect(screen.getByTitle('stalledUP · Announce error · Tracker warning').querySelector('.bg-danger')).toBeTruthy()

	rerender(statusCell({ has_tracker_error: true }))
	expect(screen.getByText('stalledUP · Tracker error · Announce error · Tracker warning')).toBeTruthy()

	rerender(statusCell({ has_tracker_warning: false, has_tracker_error: false, has_other_announce_error: false }))
	expect(screen.getByTitle('stalledUP').querySelector('.bg-warning, .bg-danger')).toBeNull()
})

test('counts and filters tracker alerts across full and incremental maindata', () => {
	const { result } = renderHook(useQBittorrentMaindata)
	const snapshot = result.current.mergeMaindata({
		rid: 1,
		full_update: true,
		torrents: {
			announce: { name: 'Announce', state: 'stalledUP', has_other_announce_error: true },
			both: { name: 'Both', state: 'uploading', has_tracker_error: true, has_other_announce_error: true, has_tracker_warning: true },
			error: { name: 'Error', state: 'stalledUP', has_tracker_error: true },
			unrelated: { name: 'Unrelated', state: 'error' },
			warning: { name: 'Warning', state: 'stalledUP', has_tracker_warning: true },
		},
	})

	const matching = (filter: TrackerAlertFilter, status: Selection = 'all') =>
		sortAndFilterTorrents(
			snapshot.torrents,
			'',
			status,
			'all',
			'all',
			'all',
			{ column: 'name', direction: 'ascending' },
			20,
			1,
			filter
		).pagedTorrents.map(({ hash }) => hash)

	expect(snapshot.trackerAlertCounts).toEqual({ any: 4, error: 3, warning: 2 })
	expect(matching('error')).toEqual(['announce', 'both', 'error'])
	expect(matching('warning')).toEqual(['both', 'warning'])
	expect(matching('any')).toEqual(['announce', 'both', 'error', 'warning'])
	expect(matching('error', new Set(['uploading']))).toEqual(['both'])
	expect(matching('all')).toHaveLength(5)

	const delta = result.current.mergeMaindata({
		rid: 2,
		torrents: { warning: { has_tracker_warning: false } },
		torrents_removed: ['announce'],
	})
	expect(delta.trackerAlertCounts).toEqual({ any: 2, error: 2, warning: 1 })
	expect(result.current.mergeMaindata({ rid: 3, full_update: true }).trackerAlertCounts).toEqual({ any: 0, error: 0, warning: 0 })
})
