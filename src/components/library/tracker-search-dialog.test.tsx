import type {
	TorrentAddJob,
	TorrentAddOutcome,
	TorrentAddPreview,
	TrackerRelease,
	TrackerSearchOptions,
	TrackerSearchResponse,
	TrackerTargetRef,
} from '@/types/library-acquisition'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { TrackerSearchDialog } from './TrackerSearchButton.tsx'

const release: TrackerRelease = {
	id: 'tracker-result',
	name: 'Fixture.Show.S01E02',
	tracker: 'Aither',
	size: 4096,
	seeders: 2,
	completed: 5,
	detailsUrl: 'https://aither.cc/torrents/99',
}
const preview: TorrentAddPreview = {
	id: 'preview-job',
	release,
	savePath: '/tvshows/Fixture Show',
	paths: ['/tvshows/Fixture Show/Fixture.Show.S01E02.mkv'],
	warnings: [],
	existing: false,
}
const stopped: TorrentAddOutcome = {
	id: 'download-job',
	status: 'added',
	hash: 'a'.repeat(40),
	savePath: preview.savePath,
	message: 'Torrent added stopped in qBittorrent.',
}
const episodeTarget: TrackerTargetRef = { kind: 'episode', showKey: 'fixture-show', episodeId: 2 }
const crossSeedSourceName = 'Fixture.Show.S01E02.1080p.WEB-DL-SOURCE'
const viewTrackerRelease = /^View /
const vividGroup = /^vivid$/i
const defaultTagColorClass = /^(bg|text)-(default|primary)/
const trackSummaryText = /audio tracks?|No subtitles/
const c411Release: TrackerRelease = { ...release, id: 'c411-media', name: 'C411 release', tracker: 'C411', mediaInfoAvailable: true }
const trackerMediaInfoPath = '/api/library/v1/media/tracker-release-mediainfo'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function finderOptions(target: TrackerTargetRef, trackers = ['Aither']): TrackerSearchOptions {
	const defaults = { query: 'Fixture Show', trackers, criteria: {}, trackerCriteria: [] }
	switch (target.kind) {
		case 'episode':
			return { ...defaults, criteria: { tvdbId: 7, season: 1, episode: 2, mediaType: 'tv' } }
		case 'season':
			return { ...defaults, criteria: { tvdbId: 7, season: target.season, mediaType: 'tv' } }
		case 'show':
			return { ...defaults, criteria: { tvdbId: 7, mediaType: 'tv' } }
		case 'movie':
			return { ...defaults, query: 'Fixture Movie 2025', criteria: { tmdbId: target.tmdbId, mediaType: 'movie' } }
		case 'folder':
		case 'file':
			return { ...defaults, query: target.path.split('/').at(-1) || defaults.query }
		default:
			return defaults
	}
}

function stubFinderSearch(requests: ReturnType<typeof vi.fn<typeof fetch>>, options: TrackerSearchOptions) {
	const prefill = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(options)))
	vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
		return new URL(String(input)).pathname.endsWith('/tracker-search-options') ? prefill(input, init) : requests(input, init)
	})
	return prefill
}

async function submitFinder(panel: ReturnType<typeof within>) {
	const search = panel.getByRole('button', { name: 'Search' }) as HTMLButtonElement
	await waitFor(() => expect(search.disabled).toBe(false))
	fireEvent.click(search)
}

async function openFinder(
	target: TrackerTargetRef,
	outcome = stopped,
	releases = [release],
	more: TrackerSearchResponse['more'] = [],
	trackers?: string[],
	paging?: {
		trackerCriteria: TrackerSearchResponse['trackerCriteria']
		load: (id: string) => Response | Promise<Response>
	}
) {
	const requests = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const path = new URL(String(input)).pathname.split('/').at(-1)
		switch (path) {
			case 'tracker-search': {
				const request = JSON.parse(String(init?.body))
				if (request.continuationId && paging) {
					return Promise.resolve(paging.load(request.continuationId))
				}
				const results = request.continuationId
					? { releases: [], more: [] }
					: {
							releases: releases.filter(({ tracker }) => !request.trackers || request.trackers.includes(tracker)),
							more: more.filter(({ tracker }) => !request.trackers || request.trackers.includes(tracker)),
							trackers,
						}
				const targetLabel = target.kind === 'cross-seed' ? crossSeedSourceName : 'Fixture Show'
				return Promise.resolve(
					Response.json({
						targetLabel,
						...results,
						criteria: request.criteria,
						trackerCriteria: paging?.trackerCriteria,
						errors: [],
					})
				)
			}
			case 'add-previews':
				return Promise.resolve(Response.json(preview))
			case 'adds':
				return Promise.resolve(Response.json(outcome))
			default:
				throw new Error(`Unexpected fixture endpoint: ${path}`)
		}
	})
	const availableTrackers = trackers ?? Array.from(new Set(releases.map(({ tracker }) => tracker)))
	const prefill = stubFinderSearch(requests, finderOptions(target, availableTrackers))
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label="Fixture Show" onClose={() => undefined} />
		</MemoryRouter>
	)
	const drawer = await screen.findByRole('dialog')
	const panel = within(drawer)
	await submitFinder(panel)
	await panel.findAllByRole('link', { name: viewTrackerRelease })
	const sent = () =>
		requests.mock.calls.slice(1).map(([url, init]) => [init?.method, new URL(String(url)).pathname, JSON.parse(String(init?.body))])
	return { drawer, panel, sent, requests, prefill }
}

test('shows reported audio track counts and subtitle languages on the matching release', async () => {
	const releases = [
		{
			...release,
			id: 'media-report',
			name: 'Reported streams',
			audioTrackCount: 3,
			subtitleLanguages: ['es', 'eng', 'fr-CA', 'pt-BR', 'ja', 'ES'],
		},
		{ ...release, id: 'no-subtitles', name: 'Without subtitles', audioTrackCount: 1, subtitleLanguages: [] },
		{ ...release, id: 'no-report', name: 'Unreported streams' },
	]
	const { panel, sent } = await openFinder(episodeTarget, stopped, releases)
	const releaseRow = (title: string) => within(panel.getByRole('rowheader', { name: (name) => name.startsWith(title) }))
	const reported = releaseRow('Reported streams')
	expect(reported.getByText('3 audio tracks')).toBeTruthy()
	const subtitles = within(reported.getByRole('list', { name: 'Subtitle languages' }))
	const [french, english] = subtitles.getAllByRole('listitem')
	expect(within(french).getByText('FR-CA')).toBeTruthy()
	expect(within(english).getByText('EN')).toBeTruthy()
	const more = subtitles.getByRole('button', { name: 'Show 3 more subtitle languages', expanded: false })
	expect(more.textContent).toBe('+3')
	expect(reported.queryByRole('list', { name: 'Other subtitle languages' })).toBeNull()
	fireEvent.click(more)
	const others = within(reported.getByRole('list', { name: 'Other subtitle languages' }))
	expect(others.getAllByRole('listitem')).toHaveLength(3)
	for (const language of ['ES', 'PT-BR', 'JA']) {
		expect(others.getByText(language)).toBeTruthy()
	}
	fireEvent.click(subtitles.getByRole('button', { name: 'Hide 3 more subtitle languages', expanded: true }))
	expect(reported.queryByRole('list', { name: 'Other subtitle languages' })).toBeNull()
	expect(sent()).toEqual([])
	const noSubtitles = releaseRow('Without subtitles')
	expect(noSubtitles.getByText('1 audio track')).toBeTruthy()
	expect(noSubtitles.getByText('No subtitles')).toBeTruthy()
	const unknown = releaseRow('Unreported streams')
	expect(unknown.queryByText(trackSummaryText)).toBeNull()
	expect(unknown.queryByRole('list', { name: 'Subtitle languages' })).toBeNull()
})

test('sorts by release priority and shows the reasons for the score', async () => {
	const preferred = {
		...release,
		id: 'preferred-priority',
		name: 'Fixture.Show.S01E02.2160p.WEB-DL.DVP8.HDR.HEVC-NTb',
		subtitleLanguages: ['fr-CA', 'eng'],
	}
	const otherTracker = { ...preferred, id: 'alternate-tracker', tracker: 'Blutopia', name: 'Fixture.Show.S01E02.2160p.WEB-DL.HEVC-Other' }
	const popular = { ...release, id: 'popular-release', name: 'Fixture.Show.S01E02.1080p.WEB-DL.AVC-RANDOMGRP', completed: 200 }
	const { panel } = await openFinder(episodeTarget, stopped, [popular, otherTracker, preferred])
	const table = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	const firstRelease = () => table.getAllByRole('link', { name: viewTrackerRelease })[0].getAttribute('aria-label')
	expect(firstRelease()).toBe(`View ${popular.name} on ${popular.tracker}`)
	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(menu.getByRole('menuitemradio', { name: 'Priority descending' }))
	await waitFor(() => expect(firstRelease()).toBe(`View ${preferred.name} on ${preferred.tracker}`))
	const score = table.getByRole('button', { name: (name) => name.startsWith('Priority score ') && name.endsWith(preferred.name) })
	fireEvent.click(score)
	const breakdown = within(await screen.findByLabelText('Priority score breakdown'))
	expect(breakdown.getByText('Release group')).toBeTruthy()
	expect(breakdown.getByText((text) => text.includes('NTb') && text.includes('Tier'))).toBeTruthy()
	expect(breakdown.getByText('1 other tracker matches size and resolution')).toBeTruthy()
	expect(breakdown.getByText('French, English')).toBeTruthy()
})

test('scores generic torrent alternatives with the explicitly submitted TV profile', async () => {
	const target = { kind: 'torrent', hash: 'b'.repeat(40) } as const
	const alternative = { ...release, name: 'Fixture.Title.1080p.BluRay.x264-NTb' }
	const { panel, requests } = await openFinder(target, stopped, [alternative])
	const mediaType = panel.getByRole('button', { name: (name) => name.includes('Media type') })
	fireEvent.keyDown(mediaType, { key: 'ArrowDown' })
	fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'TV' }))
	await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
	await submitFinder(panel)
	await waitFor(() => expect(requests).toHaveBeenCalledTimes(2))
	expect(JSON.parse(String(requests.mock.calls[1][1]?.body)).criteria).toEqual({ mediaType: 'tv' })

	const score = await panel.findByRole('button', {
		name: (name) => name.startsWith('Priority score ') && name.endsWith(alternative.name),
	})
	fireEvent.click(score)
	const breakdown = within(await screen.findByLabelText('Priority score breakdown'))
	expect(breakdown.getByText('NTb · HD Blu-ray · Tier 1 · Sonarr')).toBeTruthy()
})

test('marks exact qBittorrent copies and can hide them without hiding unverified releases', async () => {
	const present = { ...release, id: 'existing', name: 'Existing release', alreadyInQbittorrent: true }
	const other = { ...release, id: 'unverified', name: 'Unverified release' }
	const { panel, sent } = await openFinder(episodeTarget, stopped, [present, other])
	const status = panel.getByRole<HTMLButtonElement>('button', { name: `Already in qBittorrent for ${present.name}` })
	expect(status.disabled).toBe(true)
	expect(panel.getByRole<HTMLButtonElement>('button', { name: `Add stopped: ${other.name}` }).disabled).toBe(false)
	fireEvent.click(status)
	await toggleTechnicalFilter(panel, 'Hide already in qBittorrent')
	expect(panel.queryByText(present.name)).toBeNull()
	expect(panel.getByText(other.name)).toBeTruthy()
	await toggleTechnicalFilter(panel, 'Hide already in qBittorrent')
	expect(panel.getByText(present.name)).toBeTruthy()
	expect(sent()).toEqual([])
})

test('shows a completed tracker while others are waiting and retries only the tracker that failed', async () => {
	const retried = { ...release, id: 'blu-after-retry', tracker: 'Blutopia', name: 'Result after retry' }
	const trackers = ['Aither', 'Blutopia']
	const encoder = new TextEncoder()
	let push: (text: string) => void = () => undefined
	let close: () => void = () => undefined
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			push = (text) => controller.enqueue(encoder.encode(text))
			close = () => controller.close()
		},
	})
	const requests = vi.fn<typeof fetch>().mockImplementation((_, init) => {
		const input = JSON.parse(String(init?.body))
		if (input.trackers) {
			return Promise.resolve(Response.json({ targetLabel: 'Fixture Show', releases: [retried], errors: [], more: [] }))
		}
		expect(new Headers(init?.headers).get('Accept')).toBe('application/x-ndjson')
		return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } }))
	})
	const options = finderOptions(episodeTarget, trackers)
	stubFinderSearch(requests, options)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={episodeTarget} label="Fixture Show" onClose={() => undefined} />
		</MemoryRouter>
	)
	const panel = within(await screen.findByRole('dialog'))
	expect(requests).not.toHaveBeenCalled()
	await submitFinder(panel)
	await waitFor(() => expect(requests).toHaveBeenCalledTimes(1))
	const write = (event: object) => push(`${JSON.stringify(event)}\n`)
	await act(() => {
		write({ type: 'start', traceId: 'fixture', targetLabel: 'Fixture Show', trackers, selectedTrackers: trackers, criteria: {} })
		const first = JSON.stringify({ type: 'tracker', tracker: 'Aither', releases: [release], errors: [], more: [], trackerCriteria: [] })
		push(first.slice(0, 40))
		push(`${first.slice(40)}\n`)
	})
	expect(await panel.findByText(release.name)).toBeTruthy()
	expect(panel.getByLabelText('Aither status').textContent).toBe('1 result')
	expect(panel.getByLabelText('Blutopia status').textContent).toBe('Searching…')
	expect(within(panel.getByRole('group', { name: 'Release type' })).getByRole('button', { name: 'All 1', pressed: true })).toBeTruthy()
	await act(() => {
		write({ type: 'tracker', tracker: 'Blutopia', releases: [], errors: [{ tracker: 'Blutopia', message: 'Fixture error' }], more: [] })
		write({ type: 'done' })
		close()
	})
	const retry = await panel.findByRole('button', { name: 'Retry Blutopia' })
	fireEvent.change(panel.getByLabelText('Tracker search query'), { target: { value: 'edited but not submitted' } })
	fireEvent.click(retry)
	expect(await panel.findByText(retried.name)).toBeTruthy()
	expect(panel.getByText(release.name)).toBeTruthy()
	expect(within(panel.getByRole('group', { name: 'Release type' })).getByRole('button', { name: 'All 2', pressed: true })).toBeTruthy()
	fireEvent.click(panel.getByRole('button', { name: '2 trackers responded' }))
	expect((await screen.findByLabelText('Blutopia status')).textContent).toBe('1 result')
	expect(screen.queryByRole('button', { name: 'Retry Blutopia' })).toBeNull()
	expect(requests).toHaveBeenCalledTimes(2)
	expect(JSON.parse(String(requests.mock.calls[1][1]?.body))).toEqual({
		target: episodeTarget,
		trackers: ['Blutopia'],
		query: options.query,
		criteria: options.criteria,
	})
})

test('loads C411 tracks once on demand and keeps the summary in the search results', async () => {
	const qualifiedRelease = { ...c411Release, name: 'C411 release 1080p WEB-DL AVC-Fixture' }
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [qualifiedRelease, release])
	const action = panel.getByRole('button', { name: `MediaInfo for ${qualifiedRelease.name}` })
	const readPriority = () =>
		Number(
			panel.getByRole('button', { name: (name) => name.startsWith('Priority score ') && name.endsWith(qualifiedRelease.name) })
				.textContent
		)
	const beforeReport = readPriority()
	expect(panel.getAllByRole('button', { name: (name) => name.startsWith('MediaInfo for ') })).toEqual([action])
	expect(sent()).toEqual([])
	let finish: (value: Response) => void = () => undefined
	requests.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				finish = resolve
			})
	)
	fireEvent.click(action)
	fireEvent.click(action)
	await waitFor(() => expect(panel.getByText('Loading MediaInfo')).toBeTruthy())
	expect(sent()).toEqual([['POST', trackerMediaInfoPath, { resultId: c411Release.id }]])
	await act(() => finish(Response.json({ available: true, audioTrackCount: 2, subtitleLanguages: ['fr', 'en'] })))
	expect(await panel.findByText('2 audio tracks')).toBeTruthy()
	const subtitles = within(panel.getByRole('list', { name: 'Subtitle languages' }))
	expect(subtitles.getByText('FR')).toBeTruthy()
	expect(subtitles.getByText('EN')).toBeTruthy()
	expect(readPriority()).toBeGreaterThan(beforeReport)
	fireEvent.click(action)
	expect(action.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(action)
	expect(action.getAttribute('aria-expanded')).toBe('true')
	expect(panel.getByRole('list', { name: 'Subtitle languages' })).toBeTruthy()
	expect(sent()).toHaveLength(1)
})

test('can retry a C411 MediaInfo error and caches a missing report', async () => {
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [c411Release])
	requests.mockResolvedValueOnce(Response.json({ error: 'Could not load the tracker report.' }, { status: 502 }))
	fireEvent.click(panel.getByRole('button', { name: 'MediaInfo for C411 release' }))
	expect(await panel.findByText('Could not load the tracker report.')).toBeTruthy()
	requests.mockResolvedValueOnce(Response.json({ available: false }))
	fireEvent.click(panel.getByRole('button', { name: 'Retry MediaInfo for C411 release' }))
	expect(await panel.findByText('No track information available.')).toBeTruthy()
	const action = panel.getByRole('button', { name: 'MediaInfo for C411 release' })
	fireEvent.click(action)
	fireEvent.click(action)
	const mediaInfoRequest = ['POST', trackerMediaInfoPath, { resultId: c411Release.id }]
	expect(sent()).toEqual([mediaInfoRequest, mediaInfoRequest])
})

test('loads omitted Blutopia tracks on demand', async () => {
	const blutopia: TrackerRelease = {
		...release,
		id: 'blutopia-report',
		name: 'Blutopia release 1080p WEB-DL AVC-Fixture',
		tracker: 'Blutopia',
		detailsUrl: 'https://blutopia.cc/torrents/99',
		mediaInfoAvailable: true,
	}
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [blutopia])
	const readPriority = () =>
		Number(
			panel.getByRole('button', { name: (name) => name.startsWith('Priority score ') && name.endsWith(blutopia.name) }).textContent
		)
	const initialScore = readPriority()
	const row = within(panel.getByRole('rowheader', { name: (name) => name.startsWith(blutopia.name) }))
	expect(row.queryByText('1 audio track')).toBeNull()
	expect(sent()).toEqual([])
	requests.mockResolvedValueOnce(Response.json({ available: true, audioTrackCount: 1, subtitleLanguages: ['ja', 'en', 'fr'] }))
	const action = row.getByRole('button', { name: `MediaInfo for ${blutopia.name}` })
	fireEvent.click(action)
	const languages = within(await row.findByRole('list', { name: 'Subtitle languages' }))
	expect(languages.getByText('FR')).toBeTruthy()
	expect(languages.getByText('EN')).toBeTruthy()
	fireEvent.click(languages.getByRole('button', { name: 'Show 1 more subtitle language' }))
	expect(within(row.getByRole('list', { name: 'Other subtitle languages' })).getByText('JA')).toBeTruthy()
	expect(row.getByText('1 audio track')).toBeTruthy()
	expect(readPriority()).toBeGreaterThan(initialScore)
	fireEvent.click(action)
	expect(row.queryByRole('list', { name: 'Subtitle languages' })).toBeNull()
	fireEvent.click(action)
	expect(row.getByRole('list', { name: 'Subtitle languages' })).toBeTruthy()
	expect(sent()).toEqual([['POST', trackerMediaInfoPath, { resultId: blutopia.id }]])
})

test('preloads one page for each tracker using a provider ID and keeps other continuations manual', async () => {
	const first = { ...release, name: 'Initial release' }
	const aither = { ...release, id: 'aither-second', name: 'Aither second release' }
	const blutopia = { ...release, id: 'blutopia-second', name: 'Blutopia second release', tracker: 'Blutopia' }
	const final = { ...release, id: 'manual-result', name: 'Manually loaded release' }
	const searchPath = '/api/library/v1/media/tracker-search'
	const nextAither = { tracker: 'Aither', id: 'aither-page-3' }
	let finishFirst: (value: Response) => void = () => undefined
	const { panel, sent } = await openFinder(
		episodeTarget,
		stopped,
		[first],
		[
			{ tracker: 'C411', id: 'c411-page-2' },
			{ tracker: 'Aither', id: 'aither-page-2' },
			{ tracker: 'Blutopia', id: 'blutopia-page-2' },
		],
		['Aither', 'Blutopia', 'C411'],
		{
			trackerCriteria: [
				{ tracker: 'Aither', criteria: { tvdbId: 7 } },
				{ tracker: 'Blutopia', criteria: { imdbId: 'tt0070000' } },
				{ tracker: 'C411', criteria: { season: 1, episode: 2 } },
			],
			load(id) {
				if (id === 'aither-page-2') {
					return new Promise<Response>((resolve) => {
						finishFirst = resolve
					})
				}
				if (id === 'blutopia-page-2') {
					return Response.json({ targetLabel: 'Fixture Show', releases: [blutopia], errors: [], more: [] })
				}
				expect(id).toBe(nextAither.id)
				return Response.json({ targetLabel: 'Fixture Show', releases: [final], errors: [], more: [] })
			},
		}
	)
	await waitFor(() => expect(panel.getByText('Loading more from Aither…')).toBeTruthy())
	expect(panel.getByText('1 loaded')).toBeTruthy()
	expect(panel.getByText(first.name)).toBeTruthy()
	await act(() => finishFirst(Response.json({ targetLabel: 'Fixture Show', releases: [aither], errors: [], more: [nextAither] })))
	expect(await panel.findByText(blutopia.name)).toBeTruthy()
	expect(panel.getByText('3 loaded')).toBeTruthy()
	expect(sent()).toEqual([
		['POST', searchPath, { continuationId: 'aither-page-2' }],
		['POST', searchPath, { continuationId: 'blutopia-page-2' }],
	])
	const localFilter = panel.getByLabelText('Filter releases')
	fireEvent.change(localFilter, { target: { value: 'Blutopia second' } })
	expect(panel.getByText('1 of 3 loaded')).toBeTruthy()
	fireEvent.change(localFilter, { target: { value: '' } })
	expect(panel.getByRole('button', { name: 'More from C411' })).toBeTruthy()
	fireEvent.click(panel.getByRole('button', { name: 'More from Aither' }))
	expect(await panel.findByText(final.name)).toBeTruthy()
	expect(sent().at(-1)).toEqual(['POST', searchPath, { continuationId: nextAither.id }])
})

test('keeps a tracker continuation manual after the initial ID search returns 100 releases', async () => {
	const firstPage = Array.from({ length: 100 }, (_, index) => ({
		...release,
		id: `aither-${index}`,
		name: `Initial release ${index + 1}`,
	}))
	const extra = { ...release, id: 'aither-extra', name: 'Manually loaded release', completed: 50 }
	const next = { tracker: 'Aither', id: 'aither-page-2' }
	const { panel, sent } = await openFinder(episodeTarget, stopped, firstPage, [next], ['Aither'], {
		trackerCriteria: [{ tracker: 'Aither', criteria: { tvdbId: 7 } }],
		load(id) {
			expect(id).toBe(next.id)
			return Response.json({ targetLabel: 'Fixture Show', releases: [extra], errors: [], more: [] })
		},
	})
	expect(panel.getByText('100 loaded')).toBeTruthy()
	expect(sent()).toEqual([])
	fireEvent.click(panel.getByRole('button', { name: 'More from Aither' }))
	expect(await panel.findByText(extra.name)).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: next.id }]])
})

test('searches only the selected trackers and remembers the selection when reopening the panel', async () => {
	const alternate = { ...release, id: 'alternate-result', name: 'Fixture.Show.S01E02.Blu', tracker: 'Blutopia' }
	const animeRelease = { ...release, id: 'anime-result', name: 'Fixture.Show.S01E02.ANZ', tracker: 'AnimeZ' }
	const trackers = ['Aither', 'Blutopia', 'AnimeZ']
	const releases = [release, alternate, animeRelease]
	const more = [{ tracker: 'Aither', id: 'more-aither' }]
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, releases, more, trackers)
	const options = finderOptions(episodeTarget, trackers)
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({
		target: episodeTarget,
		query: options.query,
		criteria: options.criteria,
	})
	const button = panel.getByRole('button', { name: 'All trackers' })
	fireEvent.keyDown(button, { key: 'ArrowDown' })
	const menu = await screen.findByRole('menu')
	const aither = within(menu).getByRole('menuitemcheckbox', { name: 'Aither' })
	expect(aither.getAttribute('aria-checked')).toBe('true')
	fireEvent.click(aither)
	expect(aither.getAttribute('aria-checked')).toBe('false')
	expect(within(menu).getByRole('menuitemcheckbox', { name: 'Blutopia' }).getAttribute('aria-checked')).toBe('true')
	expect(within(menu).getByRole('menuitemcheckbox', { name: 'AnimeZ' }).getAttribute('aria-checked')).toBe('true')
	expect(requests).toHaveBeenCalledTimes(1)
	fireEvent.keyDown(aither, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
	expect(panel.getByRole('button', { name: 'Trackers (2 selected)' })).toBeTruthy()
	await submitFinder(panel)

	await waitFor(() => expect(panel.queryByRole('button', { name: 'More from Aither' })).toBeNull())
	expect(await panel.findByText(animeRelease.name)).toBeTruthy()
	expect(panel.getByText(alternate.name)).toBeTruthy()
	expect(panel.queryByText(release.name)).toBeNull()
	const selected = { target: episodeTarget, query: options.query, criteria: options.criteria, trackers: ['Blutopia', 'AnimeZ'] }
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', selected]])

	cleanup()
	const reopened = await openFinder(episodeTarget, stopped, releases, more, trackers)
	expect(JSON.parse(String(reopened.requests.mock.calls[0][1]?.body))).toEqual(selected)
	expect(reopened.panel.getByRole('button', { name: 'Trackers (2 selected)' })).toBeTruthy()
})

test('loads the initial tracker inputs without searching and submits exactly the visible fields', async () => {
	const target = { kind: 'movie', tmdbId: 1161657, movieKey: 'tmdb_1161657' } as const
	const options = finderOptions(target)
	const searchRequest = vi
		.fn<typeof fetch>()
		.mockImplementation(() => Promise.resolve(Response.json({ targetLabel: 'Fixture Movie', releases: [release], errors: [] })))
	const prefill = stubFinderSearch(searchRequest, options)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label="Fixture Movie" onClose={() => undefined} />
		</MemoryRouter>
	)
	const panel = within(await screen.findByRole('dialog'))
	const query = panel.getByLabelText<HTMLInputElement>('Tracker search query')
	const tmdb = panel.getByLabelText<HTMLInputElement>('TMDB ID')
	const imdb = panel.getByLabelText<HTMLInputElement>('IMDb ID')
	const search = panel.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	const body = () => JSON.parse(String(searchRequest.mock.calls.at(-1)?.[1]?.body))
	await waitFor(() => expect(query.value).toBe(options.query))
	expect(prefill.mock.calls.map(([, request]) => [request?.method, JSON.parse(String(request?.body))])).toEqual([['POST', { target }]])
	expect(searchRequest).not.toHaveBeenCalled()
	expect(panel.getByText('Press Search to find releases.')).toBeTruthy()
	expect(panel.queryByRole('button', { name: 'Advanced search' })).toBeNull()
	expect(tmdb.value).toBe('1161657')
	for (const label of ['TVDB ID', 'Season', 'Episode']) {
		expect(panel.getByLabelText<HTMLInputElement>(label).value).toBe('')
	}
	await submitFinder(panel)
	await panel.findByText(release.name)
	expect(body()).toEqual({ target, query: options.query, criteria: options.criteria })

	fireEvent.change(tmdb, { target: { value: '' } })
	fireEvent.change(query, { target: { value: '' } })
	expect(search.disabled).toBe(true)
	fireEvent.change(imdb, { target: { value: 'garbage' } })
	expect(search.disabled).toBe(true)
	fireEvent.change(imdb, { target: { value: 'tt19848676' } })
	await submitFinder(panel)
	await waitFor(() => expect(body()).toEqual({ target, query: '', criteria: { imdbId: 'tt19848676', mediaType: 'movie' } }))

	fireEvent.click(panel.getByRole('button', { name: 'Clear criteria' }))
	fireEvent.change(query, { target: { value: 'Riley' } })
	await submitFinder(panel)
	await waitFor(() => expect(body()).toEqual({ target, query: 'Riley', criteria: {} }))
})

test('retries source options without searching or losing edits made before the prefill arrives', async () => {
	const target = { kind: 'movie', tmdbId: 44 } as const
	let finishOptions: (options: Response) => void = () => undefined
	const pendingOptions = new Promise<Response>((resolve) => {
		finishOptions = resolve
	})
	const prefill = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ error: 'Could not load search fields.' }, { status: 503 }))
		.mockReturnValueOnce(pendingOptions)
	const search = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		if (new URL(String(input)).pathname.endsWith('/tracker-search-options')) {
			return prefill(input, init)
		}
		return Promise.resolve(Response.json({ targetLabel: 'Fixture Movie', releases: [release], errors: [] }))
	})
	vi.stubGlobal('fetch', search)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label="Fixture Movie" onClose={() => undefined} />
		</MemoryRouter>
	)
	const panel = within(await screen.findByRole('dialog'))
	const query = panel.getByLabelText<HTMLInputElement>('Tracker search query')
	const tmdb = panel.getByLabelText<HTMLInputElement>('TMDB ID')
	const submit = panel.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	const retry = await panel.findByRole('button', { name: 'Retry loading fields' })
	expect(submit.disabled).toBe(true)
	expect(search).toHaveBeenCalledTimes(1)
	fireEvent.click(retry)
	await waitFor(() => expect(prefill).toHaveBeenCalledTimes(2))
	expect(submit.disabled).toBe(true)
	fireEvent.change(query, { target: { value: 'Edited title' } })
	fireEvent.change(tmdb, { target: { value: '219' } })
	await act(() =>
		finishOptions(Response.json({ ...finderOptions(target), criteria: { ...finderOptions(target).criteria, imdbId: 'tt0070000' } }))
	)
	expect(query.value).toBe('Edited title')
	expect(tmdb.value).toBe('219')
	expect(panel.getByLabelText<HTMLInputElement>('IMDb ID').value).toBe('tt0070000')
	expect(search.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
		'/api/library/v1/media/tracker-search-options',
		'/api/library/v1/media/tracker-search-options',
	])
	await submitFinder(panel)
	await panel.findByText(release.name)
	expect(JSON.parse(String(search.mock.calls[2][1]?.body))).toEqual({
		target,
		query: 'Edited title',
		criteria: { tmdbId: 219, imdbId: 'tt0070000', mediaType: 'movie' },
	})
})

test.each<TrackerTargetRef>([episodeTarget, { kind: 'cross-seed', hash: 'b'.repeat(40) }])(
	'keeps the pagination below the $kind results when a tracker page is exhausted or filters change',
	async (target) => {
		const alternate = { ...release, id: 'alternate-result', name: 'Fixture.Show.S01E03' }
		const { drawer, panel, sent } = await openFinder(target, stopped, [release, alternate], [{ tracker: 'Aither', id: 'more-results' }])
		const pager = panel.getByRole('navigation', { name: 'Tracker releases pages' }).closest('[data-table-pagination]')
		const table = panel.getByRole('grid', { name: 'Tracker releases' })
		const body = table.closest('[data-library-table-fill]')
		const moreButton = panel.getByRole('button', { name: 'More from Aither' })
		expect(drawer.classList.contains('h-[85%]')).toBe(true)
		expect(table.parentElement?.classList.contains('overflow-auto')).toBe(true)
		expect(body).toBeTruthy()
		expect(body?.lastElementChild).toBe(pager)
		expect(table.compareDocumentPosition(moreButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(moreButton.compareDocumentPosition(pager as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

		fireEvent.click(moreButton)
		await waitFor(() => expect(panel.queryByRole('button', { name: 'More from Aither' })).toBeNull())
		expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-results' }]])
		fireEvent.change(panel.getByLabelText('Tracker search query'), { target: { value: '/not found/' } })
		expect(panel.getByText('No releases found.')).toBeTruthy()
		expect(body?.lastElementChild).toBe(pager)
		expect(drawer.classList.contains('h-[85%]')).toBe(true)
	}
)

test.each<{ target: TrackerTargetRef; name: string }>([
	{ target: episodeTarget, name: release.name },
	{ target: { kind: 'season', showKey: 'fixture-show', season: 1 }, name: 'Fixture.Show.S01' },
	{ target: { kind: 'show', showKey: 'fixture-show' }, name: 'Fixture.Show.S01-S03' },
	{ target: { kind: 'movie', tmdbId: 7, movieKey: 'tmdb_7' }, name: 'Fixture.Film.2025.2160p' },
])('adds a $target.kind release stopped directly from its result row', async ({ target, name }) => {
	const result = { ...release, name }
	const { panel, requests, sent } = await openFinder(target, stopped, [result])
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({
		target,
		query: finderOptions(target).query,
		criteria: finderOptions(target).criteria,
	})
	expect(panel.getByRole('link', { name: `View ${name} on Aither` }).getAttribute('href')).toBe(result.detailsUrl)
	expect(panel.queryByRole('button', { name: 'Preview' })).toBeNull()
	expect(panel.getByRole('button', { name: `Add stopped: ${name}` }).textContent).toBe('Add stopped')
	fireEvent.click(panel.getByRole('button', { name: `Add stopped: ${name}` }))
	expect(await panel.findByRole('button', { name: `Added stopped for ${name}` })).toBeTruthy()
	expect(panel.queryByText(stopped.message)).toBeNull()
	expect(panel.getByRole('grid', { name: 'Tracker releases' })).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/adds', { resultId: result.id }]])
})

test.each<TrackerTargetRef>([episodeTarget, { kind: 'movie', tmdbId: 7 }])(
	'sorts compact $kind results without duplicating release actions or issuing a new search',
	async (target) => {
		const smaller = { ...release, id: 'small-release', name: 'Smaller Release', size: 1024, completed: 1 }
		const { panel, drawer, sent } = await openFinder(target, stopped, [release, smaller])
		const trackerLinks = () => panel.getAllByRole('link', { name: viewTrackerRelease }).map((link) => link.getAttribute('aria-label'))
		expect(drawer.classList.contains('max-md:h-full')).toBe(true)
		expect(trackerLinks()).toEqual([`View ${release.name} on Aither`, `View ${smaller.name} on Aither`])

		fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
		const sortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
		fireEvent.click(sortMenu.getByRole('menuitemradio', { name: 'Size ascending' }))
		await waitFor(() => expect(trackerLinks()).toEqual([`View ${smaller.name} on Aither`, `View ${release.name} on Aither`]))
		expect(panel.getAllByRole('button', { name: `Add stopped: ${smaller.name}` })).toHaveLength(1)
		expect(sent()).toEqual([])
	}
)

test('displays tags and release groups in separate sortable columns and keeps Tracker by Add stopped', async () => {
	const examples = [
		{ name: 'Fixture.Show.S01E02.2160p.DV.HDR10+-VIVID', resolution: '2160p', group: 'VIVID', formats: ['DV', 'HDR'] },
		{ name: 'Fixture.Show.S01E02.1080p.BluRay.x264-SCENE', resolution: '1080p', group: 'SCENE' },
		{ name: 'Fixture.Show.S01E02.720p.WEB-DL-AIR', resolution: '720p', group: 'AIR' },
		{ name: 'Fixture.Show.S01E02.DVDRip', resolution: 'Other' },
	]
	const releases = examples.map(({ name }, index) => ({ ...release, id: `result-${index}`, name }))
	const { panel, sent } = await openFinder(episodeTarget, stopped, releases)
	const grid = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	const headers = grid.getAllByRole('columnheader').map((header) => header.textContent)
	expect(headers.slice(0, 5)).toEqual(['Release', 'Tags', 'Release group', 'Priority', 'Size'])
	expect(headers.slice(-2)).toEqual(['Tracker', 'Add stopped'])
	for (const { name, resolution, group, formats = [] } of examples) {
		const titleCell = grid.getByRole('rowheader', { name })
		const tagsCell = within(titleCell.nextElementSibling as HTMLElement)
		const groupCell = within(titleCell.nextElementSibling?.nextElementSibling as HTMLElement)
		const tracker = grid.getByRole('link', { name: `View ${name} on Aither` })
		const download = grid.getByRole('button', { name: `Add stopped: ${name}` })
		expect(tracker.closest('td')?.nextElementSibling?.contains(download)).toBe(true)
		expect(tagsCell.getByText(resolution)).toBeTruthy()
		for (const tag of formats) {
			expect(tagsCell.getByText(tag)).toBeTruthy()
		}
		if (group) {
			expect(groupCell.getByRole('button', { name: group })).toBeTruthy()
			expect(tagsCell.queryByText(group)).toBeNull()
		}
	}

	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const sortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(sortMenu.getByRole('menuitemradio', { name: 'Tags ascending' }))
	await waitFor(() => {
		expect(grid.getByRole('columnheader', { name: 'Tags' }).getAttribute('aria-sort')).toBe('ascending')
		expect(grid.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(
			[examples[2], examples[1], examples[0], examples[3]].map(({ name }) => name)
		)
	})
	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const groupSortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(groupSortMenu.getByRole('menuitemradio', { name: 'Release group ascending' }))
	await waitFor(() => expect(grid.getByRole('columnheader', { name: 'Release group' }).getAttribute('aria-sort')).toBe('ascending'))
	fireEvent.change(panel.getByRole('textbox', { name: 'Filter releases' }), { target: { value: 'Other' } })
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(1))
	expect(panel.getByText(examples[3].name)).toBeTruthy()
	expect(sent()).toEqual([])
})

test('counts and filters release types across a flat, sortable list', async () => {
	const disc = { ...release, id: 'disc', name: 'Fixture.S01.BluRay.x265-DISC', releaseType: 'Full Disc', resolution: '2160p', size: 900 }
	const dvd = { ...release, id: 'dvd', name: 'Fixture.S01.NTSC.4xDVD9-DVD', tracker: 'C411', size: 200, completed: 2 }
	const remux = { ...release, id: 'remux', name: 'Fixture.S01.720p.WEB-DL-CUT', releaseType: 'Remux', resolution: '1080p', size: 300 }
	const web = { ...release, id: 'web', name: 'Fixture.S01.720p.WEB-DL-STREAM', tracker: 'C411', size: 50, completed: 10 }
	const { panel, requests } = await openFinder(episodeTarget, stopped, [web, remux, disc, dvd])
	const grid = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	const names = () => grid.getAllByRole('link', { name: viewTrackerRelease }).map((link) => link.getAttribute('aria-label'))
	const expected = (...rows: TrackerRelease[]) => rows.map(({ name, tracker }) => `View ${name} on ${tracker}`)
	const details = (row: TrackerRelease) => within(grid.getByRole('rowheader', { name: row.name }).closest('tr') as HTMLTableRowElement)

	const types = within(panel.getByRole('group', { name: 'Release type' }))
	expect(grid.queryByRole('heading')).toBeNull()
	expect(panel.queryByRole('button', { name: 'Group by type' })).toBeNull()
	expect(types.getByRole('button', { name: 'All 4', pressed: true })).toBeTruthy()
	expect(types.getByRole('button', { name: 'Full Disc 2', pressed: false })).toBeTruthy()
	expect(types.getByRole('button', { name: 'Remux 1', pressed: false })).toBeTruthy()
	expect(types.getByRole('button', { name: 'WEB-DL 1', pressed: false })).toBeTruthy()
	expect(details(disc).getByText('Blu-ray')).toBeTruthy()
	expect(details(dvd).getByText('DVD')).toBeTruthy()
	expect(details(remux).getByRole('button', { name: '1080p', pressed: false })).toBeTruthy()

	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const sortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(sortMenu.getByRole('menuitemradio', { name: 'Size ascending' }))
	await waitFor(() => expect(names()).toEqual(expected(web, dvd, remux, disc)))
	fireEvent.click(types.getByRole('button', { name: 'Remux 1', pressed: false }))
	expect(details(remux).getByRole('button', { name: 'Remux', pressed: true })).toBeTruthy()
	expect(names()).toEqual(expected(remux))
	fireEvent.click(types.getByRole('button', { name: 'Full Disc 2', pressed: false }))
	expect(names()).toEqual(expected(dvd, remux, disc))
	expect(types.getByRole('button', { name: 'All 4', pressed: false })).toBeTruthy()
	const localFilter = panel.getByRole('textbox', { name: 'Filter releases' })
	fireEvent.change(localFilter, { target: { value: 'CUT' } })
	expect(types.getByRole('button', { name: 'Full Disc 0', pressed: true })).toBeTruthy()
	fireEvent.click(types.getByRole('button', { name: 'All 1', pressed: false }))
	expect(names()).toEqual(expected(remux))
	fireEvent.change(localFilter, { target: { value: '' } })
	fireEvent.click(types.getByRole('button', { name: 'WEB-DL 1', pressed: false }))
	expect(names()).toEqual(expected(web))
	expect(requests).toHaveBeenCalledTimes(1)

	cleanup()
	const reopened = await openFinder(episodeTarget, stopped, [web, remux, disc, dvd])
	expect(
		within(reopened.panel.getByRole('group', { name: 'Release type' })).getByRole('button', { name: 'WEB-DL 1', pressed: true })
	).toBeTruthy()
})

test('filters by exact TMDB ID and updates the release type counts', async () => {
	const web = { ...release, id: 'tmdb-web', name: 'Matched WEB-DL', releaseType: 'WEB-DL', tmdbId: 123 }
	const remux = { ...release, id: 'tmdb-remux', name: 'Matched remux', releaseType: 'Remux', tmdbId: 123 }
	const disc = { ...release, id: 'tmdb-disc', name: 'Different disc', releaseType: 'Full Disc', tmdbId: 1234 }
	const unknown = { ...release, id: 'tmdb-unknown', name: 'Missing TMDB ID' }
	const { panel, requests } = await openFinder(episodeTarget, stopped, [web, remux, disc, unknown])
	const grid = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	const types = within(panel.getByRole('group', { name: 'Release type' }))
	const tmdbColumn = grid.getByRole('columnheader', { name: 'TMDB' }) as HTMLTableCellElement
	const unknownRow = grid.getByRole('rowheader', { name: unknown.name }).closest('tr')
	expect(unknownRow?.cells[tmdbColumn.cellIndex]?.textContent?.trim()).toBe('—')

	fireEvent.click(grid.getAllByRole('button', { name: 'Filter by TMDB ID 123' })[0])
	await waitFor(() => expect(grid.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([web.name, remux.name]))
	expect(types.getByRole('button', { name: 'All 2', pressed: true })).toBeTruthy()
	expect(types.getByRole('button', { name: 'WEB-DL 1' })).toBeTruthy()
	expect(types.getByRole('button', { name: 'Remux 1' })).toBeTruthy()
	expect(types.queryByRole('button', { name: (name) => name.startsWith('Full Disc') })).toBeNull()
	fireEvent.click(grid.getAllByRole('button', { name: 'Filter by TMDB ID 123' })[0])
	await waitFor(() => expect(grid.getAllByRole('rowheader')).toHaveLength(4))

	const filters = await openTechnicalFilters(panel)
	const input = filters.getByLabelText<HTMLInputElement>('Filter by TMDB ID')
	fireEvent.change(input, { target: { value: '1234' } })
	await closeTechnicalFilters()
	await waitFor(() => expect(grid.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([disc.name]))
	expect(types.getByRole('button', { name: 'Full Disc 1' })).toBeTruthy()
	fireEvent.change((await openTechnicalFilters(panel)).getByLabelText('Filter by TMDB ID'), { target: { value: '' } })
	await closeTechnicalFilters()
	await waitFor(() => expect(grid.getAllByRole('rowheader')).toHaveLength(4))
	expect(requests).toHaveBeenCalledTimes(1)
})

test('sorts the TMDB column by numeric ID', async () => {
	const releases = [
		{ ...release, id: 'hundred', name: 'TMDB 100', tmdbId: 100 },
		{ ...release, id: 'ten', name: 'TMDB 10', tmdbId: 10 },
		{ ...release, id: 'two', name: 'TMDB 2', tmdbId: 2 },
	]
	const { panel } = await openFinder(episodeTarget, stopped, releases)
	const grid = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(menu.getByRole('menuitemradio', { name: 'TMDB ascending' }))
	await waitFor(() => {
		expect(grid.getByRole('columnheader', { name: 'TMDB' }).getAttribute('aria-sort')).toBe('ascending')
		expect(grid.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['TMDB 2', 'TMDB 10', 'TMDB 100'])
	})
})

test('finds a TMDB ID on a later tracker page', async () => {
	const matching = { ...release, id: 'later-match', name: 'TMDB match on the next page', tmdbId: 321, releaseType: 'Remux' }
	const next = { tracker: 'Aither', id: 'page-2' }
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [release], [next])
	expect(panel.getByRole('button', { name: 'More from Aither' })).toBeTruthy()
	requests.mockResolvedValueOnce(Response.json({ targetLabel: 'Fixture Show', releases: [matching], errors: [], more: [] }))
	const filters = await openTechnicalFilters(panel)
	fireEvent.change(filters.getByLabelText('Filter by TMDB ID'), { target: { value: '321' } })
	await closeTechnicalFilters()
	expect(await panel.findByRole('rowheader', { name: matching.name })).toBeTruthy()
	expect(panel.queryByRole('rowheader', { name: release.name })).toBeNull()
	expect(within(panel.getByRole('group', { name: 'Release type' })).getByRole('button', { name: 'Remux 1' })).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: next.id }]])
})

test('remembers visible columns for each result table while keeping TMDB filtering available', async () => {
	const matched = { ...release, id: 'tmdb-matched', name: 'Has an ID', tmdbId: 321 }
	const releases = [matched, release]
	const { panel } = await openFinder(episodeTarget, stopped, releases)
	const grid = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	await toggleResultColumn(panel, 'TMDB', true)
	await toggleResultColumn(panel, 'Size', true)
	expect(grid.getByRole('columnheader', { name: 'Release' })).toBeTruthy()
	expect(grid.queryByRole('columnheader', { name: 'TMDB' })).toBeNull()
	expect(grid.queryByRole('columnheader', { name: 'Size' })).toBeNull()

	const filters = await openTechnicalFilters(panel)
	fireEvent.change(filters.getByLabelText('Filter by TMDB ID'), { target: { value: '321' } })
	await closeTechnicalFilters()
	await waitFor(() => expect(grid.getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([matched.name]))

	cleanup()
	const file = await openFinder({ kind: 'file', root: 'tvshows', path: 'Fixture/Fixture.Show.S01E02.mkv' }, stopped, releases)
	expect(file.panel.getByRole('columnheader', { name: 'TMDB' })).toBeTruthy()
	expect(file.panel.getByRole('columnheader', { name: 'Size' })).toBeTruthy()
	cleanup()
	const reopened = await openFinder(episodeTarget, stopped, releases)
	expect(reopened.panel.queryByRole('columnheader', { name: 'TMDB' })).toBeNull()
	expect(reopened.panel.queryByRole('columnheader', { name: 'Size' })).toBeNull()
	await toggleResultColumn(reopened.panel, 'TMDB', false)
	await toggleResultColumn(reopened.panel, 'Size', false)
	expect(reopened.panel.getByRole('columnheader', { name: 'TMDB' })).toBeTruthy()
	expect(reopened.panel.getByRole('columnheader', { name: 'Size' })).toBeTruthy()
})

async function toggleResultColumn(panel: ReturnType<typeof within>, name: string, checked: boolean) {
	fireEvent.keyDown(panel.getByRole('button', { name: 'Columns' }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: 'Columns' }))
	fireEvent.click(menu.getByRole('menuitemcheckbox', { name, checked }))
	const openMenu = screen.queryByRole('menu', { name: 'Columns' })
	if (openMenu) {
		fireEvent.keyDown(within(openMenu).getByRole('menuitemcheckbox', { name }), { key: 'Escape' })
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Columns' })).toBeNull())
	}
}

async function openTechnicalFilters(panel: ReturnType<typeof within>) {
	const existing = screen.queryByRole('dialog', { name: 'Release filters' })
	if (existing) {
		return within(existing)
	}
	fireEvent.click(panel.getByRole('button', { name: 'Filters' }))
	return within(await screen.findByRole('dialog', { name: 'Release filters' }))
}

async function closeTechnicalFilters() {
	const filters = screen.queryByRole('dialog', { name: 'Release filters' })
	if (filters) {
		fireEvent.keyDown(filters, { key: 'Escape' })
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Release filters' })).toBeNull())
	}
}

async function toggleTechnicalFilter(panel: ReturnType<typeof within>, name: string) {
	const filters = await openTechnicalFilters(panel)
	fireEvent.click(filters.getByRole('checkbox', { name }))
	await closeTechnicalFilters()
}

async function clearTagFilters(panel: ReturnType<typeof within>) {
	const filters = await openTechnicalFilters(panel)
	fireEvent.click(filters.getByRole('button', { name: 'Clear tag filters' }))
	await closeTechnicalFilters()
}

async function selectReleaseFilters(panel: ReturnType<typeof within>, label: string, names: (string | RegExp)[]) {
	const filters = await openTechnicalFilters(panel)
	fireEvent.keyDown(filters.getByRole('button', { name: label }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: label }))
	for (const name of names) {
		fireEvent.click(menu.getByRole('menuitemcheckbox', { name }))
	}
	fireEvent.keyDown(menu.getByRole('menuitemcheckbox', { name: names.at(-1) }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: label })).toBeNull())
	await closeTechnicalFilters()
}

test.each([
	['Resolution', '2160p'],
	['Release group', 'VIVID'],
	['Codec', 'H264'],
	['Codec', 'AV1'],
	['Video formats', 'DV'],
])('uses matching tag colors for unchecked and checked %s menu options', async (filterName, tagName) => {
	const candidate = { ...release, name: `Fixture.Show.S01E02.2160p.DV.WEB-DL.${tagName === 'AV1' ? 'AV01' : 'AVC'}-VIVID` }
	const { panel } = await openFinder(episodeTarget, stopped, [candidate])
	const row = within(panel.getByRole('rowheader', { name: candidate.name }).closest('tr') as HTMLTableRowElement)
	const colorClasses = (chip: HTMLElement | null) =>
		Array.from(chip?.classList ?? [])
			.filter((name) => name.includes('--tag-color') || defaultTagColorClass.test(name))
			.sort()
	const rowColors = (pressed: boolean) => colorClasses(row.getByRole('button', { name: tagName, pressed }))
	const uncheckedColors = rowColors(false)
	expect(uncheckedColors.length).toBeGreaterThan(0)

	const filters = await openTechnicalFilters(panel)
	fireEvent.keyDown(filters.getByRole('button', { name: filterName }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: filterName }))
	const unselectedOption = menu.getByRole('menuitemcheckbox', { name: tagName, checked: false })
	const optionColors = (option: HTMLElement) => {
		const label = within(option)
		expect(label.queryByRole('button')).toBeNull()
		return colorClasses(label.getByText(tagName, { exact: true }).parentElement)
	}
	expect(optionColors(unselectedOption)).toEqual(uncheckedColors)

	fireEvent.click(unselectedOption)
	const selectedOption = await menu.findByRole('menuitemcheckbox', { name: tagName, checked: true })
	const checkedColors = optionColors(selectedOption)
	expect(checkedColors).not.toEqual(uncheckedColors)
	fireEvent.keyDown(selectedOption, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: filterName })).toBeNull())
	await closeTechnicalFilters()
	expect(rowColors(true)).toEqual(checkedColors)
})

test('toggles tags in the shared filters without replacing other selections or querying trackers', async () => {
	const names = [
		'Fixture.Show.S01E02.2160p.DV.HDR.WEB-DL-FIRST',
		'Fixture.Show.S01E02.1080p.DV.HDR.REMUX-SECOND',
		'Fixture.Show.S01E02.1080p.HDR.WEBRip-ALT',
		'Fixture.Show.S01E02.1080p.DV.REMUX-FIRST',
		'Fixture.Show.S01E02.720p.DV.HDR.WEB-DL-FIRST',
		'Fixture.Show.S01E02.1080p.DV.HDR.BluRay.x264-SCENE',
	]
	const releases = names.map((name, index) => ({ ...release, id: `result-${index}`, name }))
	const { panel, requests } = await openFinder(episodeTarget, stopped, releases)
	const shown = () => names.flatMap((name, index) => (panel.queryByRole('rowheader', { name }) ? [index] : []))
	const tag = (index: number, label: string, pressed: boolean) => {
		const row = panel.getByRole('rowheader', { name: names[index] }).closest('tr')
		return within(row as HTMLTableRowElement).getByRole('button', { name: label, pressed })
	}

	expect(tag(0, 'WEB-DL', false)).toBeTruthy()
	await selectReleaseFilters(panel, 'Resolution', ['2160p', '1080p'])
	fireEvent.click(tag(0, 'HDR', false))
	expect(tag(0, 'HDR', true)).toBeTruthy()
	expect(shown()).toEqual([0, 1, 2, 5])
	fireEvent.click(tag(0, '2160p', true))
	expect(tag(1, '1080p', true)).toBeTruthy()
	expect(shown()).toEqual([1, 2, 5])

	fireEvent.click(tag(1, 'Remux', false))
	expect(tag(1, 'Remux', true)).toBeTruthy()
	expect(shown()).toEqual([1])
	const types = within(panel.getByRole('group', { name: 'Release type' }))
	fireEvent.click(types.getByRole('button', { name: 'Encode 1' }))
	fireEvent.click(types.getByRole('button', { name: 'WEBRip 1' }))
	expect(shown()).toEqual([1, 2, 5])
	fireEvent.click(tag(2, 'WEBRip', true))
	expect(tag(5, 'Encode', true)).toBeTruthy()
	expect(shown()).toEqual([1, 5])
	fireEvent.click(tag(1, 'SECOND', false))
	expect(shown()).toEqual([1])
	fireEvent.click(tag(1, 'SECOND', true))
	expect(shown()).toEqual([1, 5])
	expect(requests).toHaveBeenCalledTimes(1)

	cleanup()
	const reopened = await openFinder(episodeTarget, stopped, releases)
	const visible = reopened.panel
		.getAllByRole('rowheader')
		.filter((cell) => cell.closest('tr')?.hasAttribute('data-list-table-row'))
		.map((cell) => cell.textContent)
	expect(visible).toEqual([names[1], names[5]])
	expect(reopened.requests).toHaveBeenCalledTimes(1)
})

test('shares the H264, H265 and AV1 selections between codec tags and the Codec menu', async () => {
	const names = [
		'Fixture.Show.S01E02.1080p.WEB-DL.AVC-FIRST',
		'Fixture.Show.S01E02.1080p.WEB-DL.HEVC-SECOND',
		'Fixture.Show.S01E02.2160p.WEB-DL.x265-FIRST',
		'Fixture.Show.S01E02.1080p.BluRay.x264-SCENE',
		'Fixture.Show.S01E02.1080p.WEB-DL.AV1-THIRD',
		'Fixture.Show.S01E02.2160p.WEB-DL.AV01-ALT',
		'Fixture.Show.S01E02.1080p.WEB-DL.VP9-FOURTH',
	]
	const releases = names.map((name, index) => ({ ...release, id: `result-${index}`, name }))
	const { panel, requests } = await openFinder(episodeTarget, stopped, releases)
	const shown = () => names.flatMap((name, index) => (panel.queryByRole('rowheader', { name }) ? [index] : []))
	const tag = (index: number, label: string, pressed: boolean) => {
		const row = panel.getByRole('rowheader', { name: names[index] }).closest('tr')
		return within(row as HTMLTableRowElement).getByRole('button', { name: label, pressed })
	}
	expect(tag(1, 'H265', false)).toBeTruthy()
	expect(tag(4, 'AV1', false)).toBeTruthy()
	expect(tag(5, 'AV1', false)).toBeTruthy()
	fireEvent.click(tag(0, 'H264', false))
	expect(shown()).toEqual([0, 3])

	const filters = await openTechnicalFilters(panel)
	fireEvent.keyDown(filters.getByRole('button', { name: 'Codec' }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: 'Codec' }))
	expect(menu.getByRole('menuitemcheckbox', { name: 'H264', checked: true })).toBeTruthy()
	fireEvent.click(menu.getByRole('menuitemcheckbox', { name: 'H265', checked: false }))
	fireEvent.click(menu.getByRole('menuitemcheckbox', { name: 'AV1', checked: false }))
	fireEvent.keyDown(menu.getByRole('menuitemcheckbox', { name: 'AV1', checked: true }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Codec' })).toBeNull())
	await closeTechnicalFilters()
	expect(shown()).toEqual([0, 1, 2, 3, 4, 5])
	expect(tag(1, 'H265', true)).toBeTruthy()
	expect(tag(5, 'AV1', true)).toBeTruthy()

	await selectReleaseFilters(panel, 'Resolution', ['1080p'])
	expect(shown()).toEqual([0, 1, 3, 4])
	fireEvent.click(tag(4, 'AV1', true))
	expect(shown()).toEqual([0, 1, 3])
	fireEvent.click(tag(0, 'H264', true))
	expect(shown()).toEqual([1])
	expect(tag(1, 'H265', true)).toBeTruthy()
	await clearTagFilters(panel)
	expect(shown()).toEqual([0, 1, 2, 3, 4, 5, 6])

	const query = panel.getByLabelText('Tracker search query')
	fireEvent.change(query, { target: { value: '/^H264$/' } })
	expect(shown()).toEqual([0, 3])
	fireEvent.change(query, { target: { value: '/^H265$/' } })
	expect(shown()).toEqual([1, 2])
	fireEvent.change(query, { target: { value: '/^AV1$/' } })
	expect(shown()).toEqual([4, 5])
	expect(requests).toHaveBeenCalledTimes(1)
})

test('combines multiple resolution, release group, and video format filters with cross-seed opportunities', async () => {
	const entries = [
		{ name: 'Fixture.Show.S01E02.2160p.DVP8.HDR-VIVID', tracker: 'Aither', size: 4096 },
		{ name: 'Fixture.Show.S01E02.2160p.DoVi.HDR-ALT', tracker: 'Blutopia', size: 4096 },
		{ name: 'Fixture.Show.S01E02.1080p.DV.HDR10-SCENE', tracker: 'Aither', size: 8192 },
		{ name: 'Fixture.Show.S01E02.2160p.DV-vivid', tracker: 'Aither', size: 2048 },
		{ name: 'Fixture.Show.S01E02.1080p.HDR-SCENE', tracker: 'C411', size: 2049 },
		{ name: 'Fixture.Show.S01E02.720p.DV.HDR-VIVID', tracker: 'C411', size: 4096 },
	]
	const releases = entries.map((entry, index) => ({ ...release, ...entry, id: `result-${index}` }))
	const { panel, requests } = await openFinder(episodeTarget, stopped, releases)
	const tags = within(panel.getByText(entries[0].name).closest('tr') as HTMLTableRowElement)
	expect(tags.getByRole('button', { name: 'DV', pressed: false })).toBeTruthy()
	expect(tags.getByText('HDR')).toBeTruthy()
	const shown = () => entries.flatMap(({ name }, index) => (panel.queryByText(name) ? [index] : []))

	await selectReleaseFilters(panel, 'Resolution', ['2160p', '1080p'])
	expect(shown()).toEqual([0, 1, 2, 3, 4])
	const query = panel.getByLabelText('Tracker search query')
	for (const value of ['/^DV$/', '/^Dolby Vision$/']) {
		fireEvent.change(query, { target: { value } })
		expect(shown()).toEqual([0, 1, 2, 3])
	}
	fireEvent.change(query, { target: { value: '' } })
	await selectReleaseFilters(panel, 'Release group', [vividGroup, 'SCENE'])
	expect(shown()).toEqual([0, 2, 3, 4])
	await selectReleaseFilters(panel, 'Video formats', ['DV', 'HDR'])
	expect(shown()).toEqual([0, 2])
	fireEvent.change(query, { target: { value: '/^DV$/' } })
	await toggleTechnicalFilter(panel, 'Cross-seed opportunities')
	expect(shown()).toEqual([0])
	await clearTagFilters(panel)
	expect(shown()).toEqual([0, 1])
	expect(requests).toHaveBeenCalledTimes(1)
})

test('keeps loading tracker pages through zero matches while a tag filter is active', async () => {
	const first = { ...release, name: 'Fixture.Show.S01E02.1080p.WEB-DL-FIRST' }
	const second = { ...release, id: 'release-2', name: 'Fixture.Show.S01E02.720p.WEB-DL-SECOND' }
	const third = { ...release, id: 'release-3', name: 'Fixture.Show.S01E02.2160p.WEB-DL-THIRD' }
	const next = { tracker: 'Aither', id: 'page-2' }
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [first], [next])
	expect(panel.getByRole('button', { name: 'More from Aither' })).toBeTruthy()
	expect(sent()).toEqual([])

	let respond: (response: Response) => void = () => undefined
	requests
		.mockReturnValueOnce(
			new Promise((resolve) => {
				respond = resolve
			})
		)
		.mockResolvedValueOnce(Response.json({ targetLabel: 'Fixture Show', releases: [third], errors: [], more: [] }))
	await selectReleaseFilters(panel, 'Resolution', ['2160p'])
	await waitFor(() => expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: 'page-2' }]]))
	expect(panel.queryByText(first.name)).toBeNull()
	await act(async () =>
		respond(Response.json({ targetLabel: 'Fixture Show', releases: [second], errors: [], more: [{ ...next, id: 'page-3' }] }))
	)
	expect(await panel.findByText(third.name)).toBeTruthy()
	expect(panel.queryByText(second.name)).toBeNull()
	const types = within(panel.getByRole('group', { name: 'Release type' }))
	expect(types.getByRole('button', { name: 'WEB-DL 1' })).toBeTruthy()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'page-2' }],
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'page-3' }],
	])
	await clearTagFilters(panel)
	expect(panel.getByText(first.name)).toBeTruthy()
	expect(panel.getByText(second.name)).toBeTruthy()
	expect(panel.getByText(third.name)).toBeTruthy()
	expect(types.getByRole('button', { name: 'WEB-DL 3' })).toBeTruthy()
	expect(requests).toHaveBeenCalledTimes(3)
})

test('returns to the first results page when a tag filter is changed or cleared', async () => {
	localStorage.setItem('library.rowsPerPage.tracker-releases', JSON.stringify('5'))
	const releases = Array.from({ length: 10 }, (_, index) => ({
		...release,
		id: `result-${index}`,
		name: `Fixture.Show.S01E02.${index < 8 ? '1080p' : '2160p'}.WEB-DL-GROUP${index}`,
		completed: 10 - index,
	}))
	const { panel, sent } = await openFinder(episodeTarget, stopped, releases)
	const pagination = within(panel.getByRole('navigation', { name: 'Tracker releases pages' }))
	const goToPageTwo = () => fireEvent.click(pagination.getByRole('button', { name: 'pagination item 2' }))
	const currentPage = () => pagination.getByRole('button', { current: true }).textContent
	goToPageTwo()
	expect(currentPage()).toBe('2')
	const row = within(panel.getByRole('rowheader', { name: releases[5].name }).closest('tr') as HTMLTableRowElement)
	fireEvent.click(row.getByRole('button', { name: '1080p', pressed: false }))
	await waitFor(() => expect(currentPage()).toBe('1'))
	expect(panel.getByText(releases[0].name)).toBeTruthy()
	expect(panel.queryByText(releases[5].name)).toBeNull()
	goToPageTwo()
	expect(currentPage()).toBe('2')
	await clearTagFilters(panel)
	await waitFor(() => expect(currentPage()).toBe('1'))
	expect(panel.getByText(releases[0].name)).toBeTruthy()
	expect(sent()).toEqual([])
})

test('lets other trackers continue and allows manual retry after an automatic page load fails', async () => {
	const initial = { ...release, name: 'Fixture.Show.S01E02.1080p.WEB-DL-FIRST' }
	const aither = { ...release, id: 'aither-2', name: 'Fixture.Show.S01E02.1080p.WEB-DL-AITHER' }
	const blutopia = { ...release, id: 'blutopia-2', name: 'Fixture.Show.S01E02.1080p.WEB-DL-BLU', tracker: 'Blutopia' }
	const { panel, requests, sent } = await openFinder(
		episodeTarget,
		stopped,
		[initial],
		[
			{ tracker: 'Aither', id: 'more-aither' },
			{ tracker: 'Blutopia', id: 'more-blutopia' },
		]
	)
	requests
		.mockResolvedValueOnce(Response.json({ error: 'Could not load more releases for this tracker.' }, { status: 502 }))
		.mockResolvedValueOnce(
			Response.json({
				targetLabel: 'Fixture Show',
				releases: [blutopia],
				errors: [{ tracker: 'Blutopia', message: 'Tracker returned HTTP 503.' }],
				more: [],
			})
		)
		.mockResolvedValueOnce(Response.json({ targetLabel: 'Fixture Show', releases: [aither], errors: [], more: [] }))
	fireEvent.click(panel.getByRole('button', { name: '1080p', pressed: false }))
	expect(await panel.findByText(blutopia.name)).toBeTruthy()
	expect(panel.getByText('Blutopia — Tracker returned HTTP 503.')).toBeTruthy()
	expect(panel.getByText(initial.name)).toBeTruthy()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-aither' }],
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-blutopia' }],
	])
	const retry = panel.getByRole<HTMLButtonElement>('button', { name: 'More from Aither' })
	expect(retry.disabled).toBe(false)
	fireEvent.click(retry)
	expect(await panel.findByText(aither.name)).toBeTruthy()
	expect(sent().at(-1)).toEqual(['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-aither' }])
	expect(requests).toHaveBeenCalledTimes(4)
})

test('offers release groups from newly loaded tracker pages', async () => {
	const initial = { ...release, name: 'Fixture.Show.S01E02.1080p.WEB-DL-FIRST' }
	const candidate = { ...release, id: 'later-page', name: 'Fixture.Show.S01E02.2160p.WEB-DL-NEW', tracker: 'Blutopia' }
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [initial], [{ tracker: 'Blutopia', id: 'more-blutopia' }])
	const filters = await openTechnicalFilters(panel)
	fireEvent.keyDown(filters.getByRole('button', { name: 'Release group' }), { key: 'ArrowDown' })
	const initialMenu = within(await screen.findByRole('menu', { name: 'Release group' }))
	expect(initialMenu.queryByRole('menuitemcheckbox', { name: 'NEW' })).toBeNull()
	fireEvent.keyDown(initialMenu.getByRole('menuitemcheckbox', { name: 'FIRST' }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Release group' })).toBeNull())
	await closeTechnicalFilters()

	requests.mockResolvedValueOnce(Response.json({ targetLabel: 'Fixture Show', releases: [candidate], errors: [], more: [] }))
	fireEvent.click(panel.getByRole('button', { name: 'More from Blutopia' }))
	expect(await panel.findByText(candidate.name)).toBeTruthy()
	await selectReleaseFilters(panel, 'Release group', ['NEW'])
	expect(panel.queryByText(initial.name)).toBeNull()
	expect(panel.getByText(candidate.name)).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-blutopia' }]])
})

test('filters cross-seed opportunities using exact sizes and resolutions across distinct trackers', async () => {
	const entries = [
		{ name: 'Fixture.Show.S01E02.2160p.WEB-DL-FIRST', tracker: 'Aither', size: 4096 },
		{ name: 'Fixture.Show.S01E02.2160p.WEB-DL-MATCH', tracker: 'Blutopia', size: 4096 },
		{ name: 'Fixture.Show.S01E02.2160p.WEB-DL-SMALL', tracker: 'Blutopia', size: 4095 },
		{ name: 'Fixture.Show.S01E02.720p.WEB-DL-LOW', tracker: 'Blutopia', size: 4096 },
		{ name: 'Fixture.Show.S01E02.1080p.BluRay-SINGLE', tracker: 'C411', size: 2048 },
		{ name: 'Fixture.Show.S01E02.1080p.BluRay-DUPE', tracker: 'C411', size: 2048 },
	]
	const releases = entries.map((entry, index) => ({ ...release, ...entry, id: `result-${index}` }))
	const { panel, requests } = await openFinder({ kind: 'movie', tmdbId: 7 }, stopped, releases)
	for (const { name } of entries) {
		expect(panel.getByText(name)).toBeTruthy()
	}

	await toggleTechnicalFilter(panel, 'Cross-seed opportunities')
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(2))
	for (const { name } of entries.slice(0, 2)) {
		expect(panel.getByText(name)).toBeTruthy()
	}
	const query = panel.getByLabelText('Tracker search query')
	fireEvent.change(query, { target: { value: '/-FIRST$/' } })
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(1))
	expect(panel.getByText(entries[0].name)).toBeTruthy()
	fireEvent.change(query, { target: { value: '' } })
	await toggleTechnicalFilter(panel, 'Cross-seed opportunities')
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(entries.length))
	expect(requests).toHaveBeenCalledTimes(1)
})

test('finds a cross-seed opportunity after loading a page from another tracker', async () => {
	const initial = { ...release, name: 'Fixture.Show.S01E02.1080p.WEB-DL-FIRST' }
	const candidate = {
		...release,
		id: 'second-tracker',
		name: 'Fixture.Show.S01E02.1080p.WEB-DL-SECOND',
		tracker: 'Blutopia',
		detailsUrl: 'https://blutopia.cc/torrents/99',
	}
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, [initial], [{ tracker: 'Blutopia', id: 'more-blutopia' }])
	await toggleTechnicalFilter(panel, 'Cross-seed opportunities')
	await waitFor(() => expect(panel.queryByText(initial.name)).toBeNull())
	requests.mockResolvedValueOnce(Response.json({ targetLabel: 'Fixture Show', releases: [candidate], errors: [], more: [] }))
	fireEvent.click(panel.getByRole('button', { name: 'More from Blutopia' }))
	expect(await panel.findByText(initial.name)).toBeTruthy()
	expect(panel.getByText(candidate.name)).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-blutopia' }]])
})

test('filters the dedicated cross-seed panel against the selected torrent', async () => {
	const match = { ...release, name: 'Fixture.Show.S01E02.1080p.WEB-DL-OTHER', sizeDifference: 0 }
	const releases = [
		match,
		{ ...match, id: 'mismatched-resolution', name: 'Fixture.Show.S01E02.2160p.WEB-DL-OTHER' },
		{ ...match, id: 'mismatched-size', name: 'Fixture.Show.S01E02.1080p.WEB-DL-LARGE', sizeDifference: 1 },
		{ ...match, id: 'unknown-size', name: 'Fixture.Show.S01E02.1080p.WEB-DL-UNKNOWN', sizeDifference: undefined },
	]
	const { panel, requests } = await openFinder({ kind: 'cross-seed', hash: 'b'.repeat(40) }, stopped, releases)
	await toggleTechnicalFilter(panel, 'Cross-seed opportunities')
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(1))
	expect(panel.getByRole('button', { name: `Preview cross-seed for ${match.name}` })).toBeTruthy()
	expect(requests).toHaveBeenCalledTimes(1)
})

test('uses a fresh source prefill when reopening after editing a tracker query', async () => {
	const alternate = { ...release, id: 'alternate-result', name: 'Fixture.Show.S01E03' }
	const results = [release, alternate]
	const trackerQuery = (panel: ReturnType<typeof within>): HTMLInputElement => panel.getByLabelText('Tracker search query')
	const media = await openFinder(episodeTarget, stopped, results)
	expect(media.panel.getByText(alternate.name)).toBeTruthy()
	fireEvent.change(trackerQuery(media.panel), { target: { value: '/E02$' } })
	expect(media.panel.queryByText(alternate.name)).toBeNull()

	cleanup()
	const source = { kind: 'cross-seed', hash: 'b'.repeat(40) } satisfies TrackerTargetRef
	const crossSeed = await openFinder(source, stopped, results)
	expect(trackerQuery(crossSeed.panel).value).toBe('Fixture Show')
	fireEvent.change(trackerQuery(crossSeed.panel), { target: { value: 'unsubmitted lookup' } })

	cleanup()
	const restored = await openFinder(episodeTarget, stopped, results)
	expect(trackerQuery(restored.panel).value).toBe('Fixture Show')
	expect(restored.panel.getByText(alternate.name)).toBeTruthy()
	expect(restored.requests).toHaveBeenCalledTimes(1)
	expect(JSON.parse(String(restored.requests.mock.calls[0][1]?.body))).toEqual({
		target: episodeTarget,
		query: finderOptions(episodeTarget).query,
		criteria: finderOptions(episodeTarget).criteria,
	})

	cleanup()
	const reopened = await openFinder(source, stopped, results)
	expect(trackerQuery(reopened.panel).value).toBe('Fixture Show')
})

test('shows progress only on the chosen add and keeps its result status when filtering', async () => {
	const alternate = { ...release, id: 'alternate-result', name: 'Fixture.Show.S01E03' }
	const { drawer, panel, requests, sent } = await openFinder(episodeTarget, stopped, [release, alternate])
	expect(drawer.className).toContain('bottom-0')
	expect(drawer.className).toContain('w-full')

	let respond: (response: Response) => void = () => undefined
	requests.mockReturnValueOnce(
		new Promise((resolve) => {
			respond = resolve
		})
	)
	const download = panel.getByRole('button', { name: `Add stopped: ${release.name}` })
	const other = panel.getByRole('button', { name: `Add stopped: ${alternate.name}` })
	fireEvent.click(download)
	expect(download.getAttribute('aria-busy')).toBe('true')
	expect(other.getAttribute('aria-busy')).toBe('false')
	expect(panel.getByRole('navigation', { name: 'Tracker releases pages' })).toBeTruthy()
	expect(drawer.classList.contains('h-[85%]')).toBe(true)

	const filter = panel.getByRole('textbox', { name: 'Filter releases' })
	fireEvent.change(filter, { target: { value: 'S01E03' } })
	expect(panel.queryByText(release.name)).toBeNull()
	await act(async () => respond(Response.json(stopped)))
	expect((filter as HTMLInputElement).value).toBe('S01E03')
	fireEvent.change(filter, { target: { value: '' } })
	expect(await panel.findByRole('button', { name: `Added stopped for ${release.name}` })).toBeTruthy()
	expect(panel.queryByText(stopped.message)).toBeNull()
	expect(panel.queryByText(stopped.savePath)).toBeNull()
	expect(panel.queryByRole('link', { name: 'Open Add history' })).toBeNull()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/adds', { resultId: release.id }]])
})

test('keeps progress on a pending add until qBittorrent confirms it', async () => {
	const pending = { ...stopped, status: 'pending', message: 'Waiting for qBittorrent.' } satisfies TorrentAddOutcome
	const { panel, requests } = await openFinder(episodeTarget, pending)
	const job: TorrentAddJob = {
		id: 'download-job',
		name: release.name,
		hash: stopped.hash,
		kind: 'media',
		state: 'added',
		savePath: stopped.savePath,
		message: stopped.message,
		createdAt: null,
		updatedAt: null,
		actions: [],
	}
	let respond: (response: Response) => void = () => undefined
	requests.mockResolvedValueOnce(Response.json(pending)).mockReturnValueOnce(
		new Promise((resolve) => {
			respond = resolve
		})
	)

	fireEvent.click(panel.getByRole('button', { name: `Add stopped: ${release.name}` }))
	expect((await panel.findByRole('button', { name: `Adding stopped for ${release.name}` })).getAttribute('aria-busy')).toBe('true')
	expect(panel.queryByRole('link', { name: 'Open Add history' })).toBeNull()
	expect(panel.queryByText(pending.message)).toBeNull()
	expect(new URL(String(requests.mock.calls[2][0])).pathname).toBe('/api/library/v1/media/add-jobs/download-job')

	await act(async () => respond(Response.json(job)))
	expect((await panel.findByRole('button', { name: `Added stopped for ${release.name}` })).getAttribute('aria-busy')).toBe('false')
	expect(panel.queryByText(stopped.message)).toBeNull()
})

test('keeps actionable errors visible on a direct add', async () => {
	const failed = {
		...stopped,
		status: 'needs-review',
		message: 'qBittorrent reports that the torrent has started.',
	} satisfies TorrentAddOutcome
	const { panel } = await openFinder(episodeTarget, failed)
	fireEvent.click(panel.getByRole('button', { name: `Add stopped: ${release.name}` }))
	expect(await panel.findByRole('button', { name: `Needs review for ${release.name}` })).toBeTruthy()
	expect(panel.getByRole('alert').textContent).toBe(failed.message)
	expect(panel.queryByRole('link', { name: 'Open Add history' })).toBeNull()
})

const seasonFolder = 'Fixture Show/Season 1'
const fileSearchTargets: TrackerTargetRef[] = [
	{ kind: 'folder', root: 'tvshows', path: seasonFolder },
	{ kind: 'file', root: 'tvshows', path: `${seasonFolder}/Fixture.Show.S01E02.Old.mkv` },
]

test.each(fileSearchTargets)('searches by $kind and shows the stopped status on the Add stopped button', async (target) => {
	const outcome = { ...stopped, savePath: '/downloads' }
	const { drawer, panel, requests, sent } = await openFinder(target, outcome)
	expect(drawer.classList.contains('max-md:h-full')).toBe(true)
	expect(panel.getByRole('button', { name: 'Sort tracker releases' })).toBeTruthy()
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({
		target,
		query: finderOptions(target).query,
		criteria: finderOptions(target).criteria,
	})
	expect(panel.getByRole('link', { name: `View ${release.name} on Aither` }).getAttribute('href')).toBe(release.detailsUrl)
	expect(panel.queryByRole('button', { name: 'Preview' })).toBeNull()

	const input = panel.getByLabelText('Tracker search query')
	fireEvent.change(input, { target: { value: 'Fixture Show S01' } })
	fireEvent.click(panel.getByRole('button', { name: 'Search' }))
	fireEvent.click(await panel.findByRole('button', { name: `Add stopped: ${release.name}` }))
	expect(await panel.findByRole('button', { name: `Added stopped for ${release.name}` })).toBeTruthy()
	expect(panel.queryByText(outcome.savePath)).toBeNull()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/tracker-search', { target, query: 'Fixture Show S01', criteria: {} }],
		['POST', '/api/library/v1/media/adds', { resultId: release.id }],
	])
})

test('continues to require preview and confirmation to recheck a cross-seed', async () => {
	const { drawer, panel, sent } = await openFinder(
		{ kind: 'cross-seed', hash: 'b'.repeat(40) },
		{
			...stopped,
			status: 'pending',
			message: 'Checking existing files.',
		},
		[{ ...release, sizeDifference: 0 }]
	)
	expect(drawer.classList.contains('max-md:h-full')).toBe(true)
	const sizeCell = panel.getByText('Exact size').closest('td')
	expect(sizeCell?.textContent).toContain('Size difference')
	const headers = panel.getAllByRole('columnheader').map((header) => header.textContent)
	expect(headers.slice(0, 5)).toEqual(['Release', 'Tags', 'Release group', 'Priority', 'Size'])
	expect(headers.slice(-3)).toEqual(['Size difference', 'Tracker', 'Cross-seed'])
	const trackerCell = panel.getByRole('link', { name: `View ${release.name} on Aither` }).closest('td')
	const previewButton = panel.getByRole('button', { name: `Preview cross-seed for ${release.name}` })
	expect(sizeCell?.nextElementSibling).toBe(trackerCell)
	expect(trackerCell?.classList.contains('max-lg:col-span-2')).toBe(true)
	expect(previewButton.closest('td')?.classList.contains('max-lg:col-span-2')).toBe(true)
	expect(trackerCell?.nextElementSibling?.contains(previewButton)).toBe(true)
	expect(panel.queryByRole('button', { name: `Add stopped: ${release.name}` })).toBeNull()
	fireEvent.click(previewButton)
	expect(await panel.findByText(preview.savePath)).toBeTruthy()
	expect(panel.getByText('Torrent file paths (1)')).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/add-previews', { resultId: release.id }]])
	fireEvent.click(panel.getByRole('button', { name: 'Recheck and seed' }))
	expect(await panel.findByText('Checking existing files.')).toBeTruthy()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/add-previews', { resultId: release.id }],
		['POST', '/api/library/v1/media/adds', { previewId: preview.id }],
	])
})
