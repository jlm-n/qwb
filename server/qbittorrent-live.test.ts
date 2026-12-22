import { afterEach, expect, test, vi } from 'vitest'
import type { QBittorrentMaindata } from '../src/types/QBittorrentMaindata.ts'
import { QbittorrentLiveError, createQbittorrentLive } from './qbittorrent-live.ts'

const target = new URL('http://qbittorrent.test/wrapped/qbit/')
const apiKey = 'fixture-token'
const trackerA = 'https://tracker-a.test/announce'
const trackerB = 'https://tracker-b.test/announce'

function upstreamResponse(data: QBittorrentMaindata) {
	return Response.json(data)
}

function deferredResponse() {
	let resolve: (value: Response) => void = () => undefined
	const promise = new Promise<Response>((complete) => {
		resolve = complete
	})
	return { promise, resolve }
}

afterEach(() => {
	vi.useRealTimers()
})

function repeatingUpstream() {
	let rid = 0
	return vi.fn<typeof fetch>().mockImplementation(() => {
		rid += 1
		return Promise.resolve(upstreamResponse({ rid, full_update: rid === 1 }))
	})
}

test('shares the initial poll across clients and keeps browser cursors separate from upstream', async () => {
	const firstResponse = deferredResponse()
	const request = vi.fn<typeof fetch>().mockReturnValueOnce(firstResponse.promise)
	const onSnapshot = vi.fn()
	const live = createQbittorrentLive({ target, apiKey, fetch: request, onSnapshot })
	live.start()
	live.start()
	try {
		const readers = [live.read(0), live.read(29), live.read(100)]
		expect(live.status()).toEqual({ connected: false, lastSampleAt: null, error: null })
		expect(request).toHaveBeenCalledExactlyOnceWith(new URL('http://qbittorrent.test/wrapped/qbit/api/v2/sync/maindata?rid=0'), {
			headers: { Authorization: `Bearer ${apiKey}` },
			redirect: 'error',
			signal: expect.any(AbortSignal),
		})
		const upstream = { rid: 29, full_update: true, torrents: { a: { name: 'First' } } }
		firstResponse.resolve(upstreamResponse(upstream))
		const [first, ...others] = await Promise.all(readers)
		expect(first).toMatchObject({ full_update: true, torrents: { a: { name: 'First' } } })
		expect(first.rid).toBeGreaterThan(1_000_000)
		expect(first.rid).toBeLessThanOrEqual(2 ** 31 - 1)
		expect(others).toEqual([first, first])
		expect(await live.read(first.rid)).toEqual({ rid: first.rid })
		expect(request).toHaveBeenCalledTimes(1)
		expect(live.status()).toMatchObject({ connected: true, lastSampleAt: expect.any(Number), error: null })
		expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(first, live.status().lastSampleAt, upstream)
	} finally {
		live.close()
	}
})

test('samples immediately and stays at one poll per minute without activity', async () => {
	vi.useFakeTimers()
	const request = repeatingUpstream()
	const live = createQbittorrentLive({ target, apiKey, fetch: request })
	live.start()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(59_999)
		expect(await live.read(first.rid)).toEqual({ rid: first.rid })
		expect(request).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		expect(request).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(60_000)
		expect(request).toHaveBeenCalledTimes(3)
	} finally {
		live.close()
	}
	live.activity()
	await vi.advanceTimersByTimeAsync(60_000)
	expect(request).toHaveBeenCalledTimes(3)
})

test('wakes an idle poller once for concurrent activity and returns to idle when the active window expires', async () => {
	vi.useFakeTimers()
	const request = repeatingUpstream()
	const live = createQbittorrentLive({ target, apiKey, fetch: request, idleIntervalMs: 10_000, activeWindowMs: 3_000 })
	live.start()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(5_000)
		const readers = Array.from({ length: 10 }, () => {
			live.activity()
			return live.read(first.rid)
		})
		expect(await Promise.all(readers)).toEqual(Array.from({ length: 10 }, () => ({ rid: first.rid })))
		expect(request).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(999)
		expect(request).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(1_001)
		expect(request).toHaveBeenCalledTimes(4)
		await vi.advanceTimersByTimeAsync(9_999)
		expect(request).toHaveBeenCalledTimes(4)
		await vi.advanceTimersByTimeAsync(1)
		expect(request).toHaveBeenCalledTimes(5)
	} finally {
		live.close()
	}
})

test('keeps fresh cached data and extends polling when activity arrives just before expiry', async () => {
	vi.useFakeTimers()
	const request = repeatingUpstream()
	const live = createQbittorrentLive({ target, apiKey, fetch: request })
	live.start()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(500)
		live.activity()
		expect(await live.read(0)).toEqual(first)
		expect(request).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(500)
		expect(request).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(29_250)
		expect(request).toHaveBeenCalledTimes(31)
		live.activity()
		await vi.advanceTimersByTimeAsync(750)
		expect(request).toHaveBeenCalledTimes(32)
		await vi.advanceTimersByTimeAsync(29_000)
		expect(request).toHaveBeenCalledTimes(61)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(request).toHaveBeenCalledTimes(61)
	} finally {
		live.close()
	}
})

test('aggregates recent deltas and delivers complete merged snapshots to observers', async () => {
	vi.useFakeTimers()
	const request = vi.fn<typeof fetch>()
	request.mockResolvedValueOnce(
		upstreamResponse({
			rid: 101,
			full_update: true,
			torrents: { a: { name: 'First', progress: 0 }, b: { name: 'Second' } },
			categories: { movies: { name: 'movies', savePath: '/old' }, tv: { name: 'tv', savePath: '/tvshows' } },
			trackers: { [trackerA]: ['a', 'b'], [trackerB]: ['a'] },
			tags: ['original', 'other'],
			server_state: { dl_info_speed: 0, up_info_speed: 10 },
		})
	)
	request.mockResolvedValueOnce(
		upstreamResponse({
			rid: 102,
			torrents: { a: { progress: 0.5 }, c: { name: 'Third' } },
			categories: { movies: { savePath: '/new' } },
			trackers: { [trackerA]: ['a', 'c'] },
			tags: ['new'],
			tags_removed: ['original'],
			server_state: { dl_info_speed: 50 },
		})
	)
	request.mockResolvedValueOnce(
		upstreamResponse({
			rid: 103,
			torrents: { a: { state: 'uploading' } },
			torrents_removed: ['b'],
			categories_removed: ['tv'],
			trackers_removed: [trackerB],
			tags: ['original'],
			tags_removed: ['other'],
			server_state: { up_info_speed: 20 },
		})
	)
	const onSnapshot = vi.fn()
	const live = createQbittorrentLive({ target, apiKey, fetch: request, onSnapshot })
	live.start()
	live.activity()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(1_000)
		const second = await live.read(first.rid)
		await vi.advanceTimersByTimeAsync(1_000)
		const third = await live.read(second.rid)
		expect(third.torrents).toEqual({ a: { state: 'uploading' } })
		expect(await live.read(first.rid)).toEqual({
			rid: third.rid,
			torrents: { a: { progress: 0.5, state: 'uploading' }, c: { name: 'Third' } },
			torrents_removed: ['b'],
			categories: { movies: { savePath: '/new' } },
			categories_removed: ['tv'],
			trackers: { [trackerA]: ['a', 'c'] },
			trackers_removed: [trackerB],
			tags: ['new', 'original'],
			tags_removed: ['other'],
			server_state: { dl_info_speed: 50, up_info_speed: 20 },
		})
		expect(await live.read(0)).toEqual({
			rid: third.rid,
			full_update: true,
			torrents: { a: { name: 'First', progress: 0.5, state: 'uploading' }, c: { name: 'Third' } },
			categories: { movies: { name: 'movies', savePath: '/new' } },
			trackers: { [trackerA]: ['a', 'c'] },
			tags: ['new', 'original'],
			server_state: { dl_info_speed: 50, up_info_speed: 20 },
		})
		expect(request.mock.calls.map(([url]) => (url as URL).searchParams.get('rid'))).toEqual(['0', '101', '102'])
		expect(onSnapshot).toHaveBeenCalledTimes(3)
		expect(onSnapshot).toHaveBeenLastCalledWith(
			await live.read(0),
			live.status().lastSampleAt,
			expect.objectContaining({ rid: 103, torrents_removed: ['b'] })
		)
	} finally {
		live.close()
	}
})

test('preserves the client cursor on polls without changes while continuing to observe samples', async () => {
	vi.useFakeTimers()
	const request = vi.fn<typeof fetch>()
	request.mockResolvedValueOnce(upstreamResponse({ rid: 1, full_update: true }))
	request.mockResolvedValueOnce(upstreamResponse({ rid: 2, torrents: {}, tags: [], server_state: {} }))
	request.mockResolvedValueOnce(upstreamResponse({ rid: 3, tags: ['new'] }))
	const onSnapshot = vi.fn()
	const live = createQbittorrentLive({ target, apiKey, fetch: request, onSnapshot })
	live.start()
	live.activity()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(await live.read(first.rid)).toEqual({ rid: first.rid })
		expect(onSnapshot).toHaveBeenLastCalledWith(first, live.status().lastSampleAt, { rid: 2, torrents: {}, tags: [], server_state: {} })
		expect(onSnapshot).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(await live.read(first.rid)).toEqual({ rid: first.rid + 1, tags: ['new'] })
		expect(request.mock.calls.map(([url]) => (url as URL).searchParams.get('rid'))).toEqual(['0', '1', '2'])
	} finally {
		live.close()
	}
})

test('keeps scheduled requests serialized and serves cached data while the next poll is pending', async () => {
	vi.useFakeTimers()
	const nextResponse = deferredResponse()
	const request = vi.fn<typeof fetch>()
	request.mockResolvedValueOnce(upstreamResponse({ rid: 1, full_update: true }))
	request.mockReturnValueOnce(nextResponse.promise)
	const onSnapshot = vi.fn()
	const live = createQbittorrentLive({ target, apiKey, fetch: request, onSnapshot })
	live.start()
	live.activity()
	try {
		const first = await live.read(0)
		await vi.advanceTimersByTimeAsync(3_000)
		live.activity()
		live.activity()
		expect(request).toHaveBeenCalledTimes(2)
		expect(await live.read(0)).toEqual(first)
		live.close()
		const signal = request.mock.calls[1][1]?.signal
		expect(signal?.aborted).toBe(true)
		nextResponse.resolve(upstreamResponse({ rid: 2 }))
		await vi.advanceTimersByTimeAsync(3_000)
		expect(request).toHaveBeenCalledTimes(2)
		expect(onSnapshot).toHaveBeenCalledTimes(1)
		await expect(live.read(0)).rejects.toMatchObject({ status: 503 })
	} finally {
		live.close()
	}
})

test('reports sanitized upstream failures without returning stale data and starts over on recovery', async () => {
	vi.useFakeTimers()
	const request = vi.fn<typeof fetch>()
	request.mockResolvedValueOnce(upstreamResponse({ rid: 201, full_update: true, torrents: { a: { name: 'Old' } } }))
	request.mockResolvedValueOnce(new Response('private response', { status: 401 }))
	request.mockResolvedValueOnce(new Response('private response', { status: 403 }))
	request.mockResolvedValueOnce(Response.json({ rid: 'invalid' }))
	request.mockResolvedValueOnce(upstreamResponse({ rid: 1, full_update: true, torrents: { b: { name: 'New' } } }))
	const onSnapshot = vi.fn().mockImplementationOnce(() => {
		throw new Error('observer failure')
	})
	onSnapshot.mockRejectedValueOnce(new Error('async observer failure'))
	const onDisconnected = vi.fn().mockImplementationOnce(() => {
		throw new Error('disconnect observer failure')
	})
	const live = createQbittorrentLive({ target, apiKey, fetch: request, onSnapshot, onDisconnected })
	live.start()
	live.activity()
	try {
		const old = await live.read(0)
		const { lastSampleAt } = live.status()
		for (const status of [401, 403, 502]) {
			await vi.advanceTimersByTimeAsync(1_000)
			await expect(live.read(old.rid)).rejects.toBeInstanceOf(QbittorrentLiveError)
			await expect(live.read(old.rid)).rejects.toMatchObject({ status })
			expect(live.status()).toMatchObject({ connected: false, lastSampleAt, error: expect.any(String) })
			expect(live.status().error).not.toContain('private response')
		}
		await vi.advanceTimersByTimeAsync(1_000)
		const recovered = await live.read(old.rid)
		expect(recovered).toMatchObject({ full_update: true, torrents: { b: { name: 'New' } } })
		expect(recovered.torrents?.a).toBeUndefined()
		expect(live.status()).toMatchObject({ connected: true, error: null })
		expect(onSnapshot).toHaveBeenCalledTimes(2)
		expect(onDisconnected).toHaveBeenCalledTimes(1)
		expect(request.mock.calls.map(([url]) => (url as URL).searchParams.get('rid'))).toEqual(['0', '201', '0', '0', '0'])
	} finally {
		live.close()
	}
})

test('returns a full reset when a cursor predates a reload or the bounded history', async () => {
	vi.useFakeTimers()
	let upstreamRid = 0
	const request = vi.fn<typeof fetch>().mockImplementation(() => {
		upstreamRid += 1
		return Promise.resolve(
			upstreamResponse({ rid: upstreamRid, full_update: upstreamRid <= 2, torrents: { a: { progress: upstreamRid } } })
		)
	})
	const live = createQbittorrentLive({ target, apiKey, fetch: request, intervalMs: 100 })
	live.start()
	live.activity()
	try {
		const initial = await live.read(0)
		await vi.advanceTimersByTimeAsync(100)
		const reset = await live.read(initial.rid)
		expect(reset.full_update).toBe(true)
		await vi.advanceTimersByTimeAsync(100)
		const recent = await live.read(reset.rid)
		expect(recent).toEqual({ rid: recent.rid, torrents: { a: { progress: 3 } } })
		await vi.advanceTimersByTimeAsync(3_200)
		expect(await live.read(reset.rid)).toMatchObject({ full_update: true, torrents: { a: { progress: 35 } } })
		const restarted = createQbittorrentLive({
			target,
			apiKey,
			fetch: () => Promise.resolve(upstreamResponse({ rid: 1, full_update: true })),
		})
		try {
			expect(await restarted.read(recent.rid)).toMatchObject({ full_update: true })
		} finally {
			restarted.close()
		}
	} finally {
		live.close()
	}
})

test('resets a slow client when a removed torrent reappears with new metadata', async () => {
	vi.useFakeTimers()
	const request = vi.fn<typeof fetch>()
	request.mockResolvedValueOnce(
		upstreamResponse({ rid: 1, full_update: true, torrents: { a: { name: 'Old name', comment: 'Old comment' } } })
	)
	request.mockResolvedValueOnce(upstreamResponse({ rid: 2, torrents_removed: ['a'] }))
	request.mockResolvedValueOnce(upstreamResponse({ rid: 3, torrents: { a: { name: 'New name' } } }))
	const live = createQbittorrentLive({ target, apiKey, fetch: request })
	live.start()
	live.activity()
	try {
		const initial = await live.read(0)
		await vi.advanceTimersByTimeAsync(1_000)
		const removed = await live.read(initial.rid)
		expect(removed.torrents_removed).toEqual(['a'])
		await vi.advanceTimersByTimeAsync(1_000)
		const restored = await live.read(removed.rid)
		expect(restored).toEqual({ rid: restored.rid, torrents: { a: { name: 'New name' } } })
		const reset = await live.read(initial.rid)
		expect(reset.full_update).toBe(true)
		expect(reset.torrents).toEqual({ a: { name: 'New name' } })
	} finally {
		live.close()
	}
})
