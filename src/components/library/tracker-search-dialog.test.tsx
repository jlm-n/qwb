import type {
	TorrentAddJob,
	TorrentAddOutcome,
	TorrentAddPreview,
	TrackerRelease,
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
const viewTrackerRelease = /^View /

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

async function openFinder(
	target: TrackerTargetRef,
	outcome = stopped,
	releases = [release],
	more: TrackerSearchResponse['more'] = [],
	trackers?: string[]
) {
	const requests = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const path = new URL(String(input)).pathname.split('/').at(-1)
		switch (path) {
			case 'tracker-search': {
				const request = JSON.parse(String(init?.body))
				const results = request.continuationId
					? { releases: [], more: [] }
					: {
							releases: releases.filter(({ tracker }) => !request.trackers || request.trackers.includes(tracker)),
							more: more.filter(({ tracker }) => !request.trackers || request.trackers.includes(tracker)),
							trackers,
						}
				return Promise.resolve(Response.json({ targetLabel: 'Fixture Show', ...results, errors: [] }))
			}
			case 'add-previews':
				return Promise.resolve(Response.json(preview))
			case 'adds':
				return Promise.resolve(Response.json(outcome))
			default:
				throw new Error(`Unexpected fixture endpoint: ${path}`)
		}
	})
	vi.stubGlobal('fetch', requests)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label="Fixture Show" onClose={() => undefined} />
		</MemoryRouter>
	)
	const drawer = await screen.findByRole('dialog')
	const panel = within(drawer)
	await panel.findAllByRole('link', { name: viewTrackerRelease })
	const sent = () =>
		requests.mock.calls.slice(1).map(([url, init]) => [init?.method, new URL(String(url)).pathname, JSON.parse(String(init?.body))])
	return { drawer, panel, sent, requests }
}

test('searches only the selected trackers and remembers the selection when reopening the panel', async () => {
	const alternate = { ...release, id: 'alternate-result', name: 'Fixture.Show.S01E02.Blu', tracker: 'Blutopia' }
	const animeRelease = { ...release, id: 'anime-result', name: 'Fixture.Show.S01E02.ANZ', tracker: 'AnimeZ' }
	const trackers = ['Aither', 'Blutopia', 'AnimeZ']
	const releases = [release, alternate, animeRelease]
	const more = [{ tracker: 'Aither', id: 'more-aither' }]
	const { panel, requests, sent } = await openFinder(episodeTarget, stopped, releases, more, trackers)
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({ target: episodeTarget })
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
	fireEvent.click(panel.getByRole('button', { name: 'Search' }))

	await waitFor(() => expect(panel.queryByRole('button', { name: 'More from Aither' })).toBeNull())
	expect(await panel.findByText(animeRelease.name)).toBeTruthy()
	expect(panel.getByText(alternate.name)).toBeTruthy()
	expect(panel.queryByText(release.name)).toBeNull()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { target: episodeTarget, trackers: ['Blutopia', 'AnimeZ'] }]])

	cleanup()
	const reopened = await openFinder(episodeTarget, stopped, releases, more, trackers)
	expect(JSON.parse(String(reopened.requests.mock.calls[0][1]?.body))).toEqual({
		target: episodeTarget,
		trackers: ['Blutopia', 'AnimeZ'],
	})
	expect(reopened.panel.getByRole('button', { name: 'Trackers (2 selected)' })).toBeTruthy()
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
		expect(drawer.classList.contains('h-[85dvh]')).toBe(true)
		expect(table.parentElement?.classList.contains('overflow-auto')).toBe(true)
		expect(body).toBeTruthy()
		expect(body?.lastElementChild).toBe(pager)
		expect(moreButton.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

		fireEvent.click(moreButton)
		await waitFor(() => expect(panel.queryByRole('button', { name: 'More from Aither' })).toBeNull())
		expect(sent()).toEqual([['POST', '/api/library/v1/media/tracker-search', { continuationId: 'more-results' }]])
		fireEvent.change(panel.getByLabelText('Tracker search query'), { target: { value: '/not found/' } })
		expect(panel.getByText('No releases found.')).toBeTruthy()
		expect(body?.lastElementChild).toBe(pager)
		expect(drawer.classList.contains('h-[85dvh]')).toBe(true)
	}
)

test.each<{ target: TrackerTargetRef; name: string }>([
	{ target: { kind: 'season', showKey: 'fixture-show', season: 1 }, name: 'Fixture.Show.S01' },
	{ target: { kind: 'show', showKey: 'fixture-show' }, name: 'Fixture.Show.S01-S03' },
	{ target: { kind: 'movie', tmdbId: 7, movieKey: 'tmdb_7' }, name: 'Fixture.Film.2025.2160p' },
])('downloads a $target.kind release stopped from its result row', async ({ target, name }) => {
	const result = { ...release, name }
	const { panel, requests, sent } = await openFinder(target, stopped, [result])
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({ target })
	expect(panel.getByRole('link', { name: `View ${name} on Aither` }).getAttribute('href')).toBe(result.detailsUrl)
	expect(panel.queryByRole('button', { name: `Preview download of ${name}` })).toBeNull()
	fireEvent.click(panel.getByRole('button', { name: `Download ${name} stopped` }))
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
		expect(drawer.classList.contains('max-md:h-[100dvh]')).toBe(true)
		expect(trackerLinks()).toEqual([`View ${release.name} on Aither`, `View ${smaller.name} on Aither`])

		fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
		const sortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
		fireEvent.click(sortMenu.getByRole('menuitemradio', { name: 'Size ascending' }))
		await waitFor(() => expect(trackerLinks()).toEqual([`View ${smaller.name} on Aither`, `View ${release.name} on Aither`]))
		expect(panel.getAllByRole('button', { name: `Download ${smaller.name} stopped` })).toHaveLength(1)
		expect(sent()).toEqual([])
	}
)

test('restores tracker result patterns without resubmitting tracker search drafts', async () => {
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
	expect(trackerQuery(crossSeed.panel).value).toBe('')
	fireEvent.change(trackerQuery(crossSeed.panel), { target: { value: 'unsubmitted lookup' } })

	cleanup()
	const restored = await openFinder(episodeTarget, stopped, results)
	expect(trackerQuery(restored.panel).value).toBe('/E02$')
	expect(restored.panel.queryByText(alternate.name)).toBeNull()
	expect(restored.requests).toHaveBeenCalledTimes(1)
	expect(JSON.parse(String(restored.requests.mock.calls[0][1]?.body))).toEqual({ target: episodeTarget })

	cleanup()
	const reopened = await openFinder(source, stopped, results)
	expect(trackerQuery(reopened.panel).value).toBe('')
})

test('shows progress only on the chosen download and keeps its result status when filtering', async () => {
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
	const download = panel.getByRole('button', { name: `Download ${release.name} stopped` })
	const other = panel.getByRole('button', { name: `Download ${alternate.name} stopped` })
	fireEvent.click(download)
	expect(download.getAttribute('aria-busy')).toBe('true')
	expect(other.getAttribute('aria-busy')).toBe('false')
	expect(panel.getByRole('navigation', { name: 'Tracker releases pages' })).toBeTruthy()
	expect(drawer.classList.contains('h-[85dvh]')).toBe(true)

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

	fireEvent.click(panel.getByRole('button', { name: `Download ${release.name} stopped` }))
	expect((await panel.findByRole('button', { name: `Adding stopped for ${release.name}` })).getAttribute('aria-busy')).toBe('true')
	expect(panel.queryByRole('link', { name: 'Open Add history' })).toBeNull()
	expect(panel.queryByText(pending.message)).toBeNull()
	expect(new URL(String(requests.mock.calls[2][0])).pathname).toBe('/api/library/v1/media/add-jobs/download-job')

	await act(async () => respond(Response.json(job)))
	expect((await panel.findByRole('button', { name: `Added stopped for ${release.name}` })).getAttribute('aria-busy')).toBe('false')
	expect(panel.queryByText(stopped.message)).toBeNull()
})

test('keeps actionable errors visible on a direct download', async () => {
	const failed = {
		...stopped,
		status: 'needs-review',
		message: 'qBittorrent reports that the torrent has started.',
	} satisfies TorrentAddOutcome
	const { panel } = await openFinder(episodeTarget, failed)
	fireEvent.click(panel.getByRole('button', { name: `Download ${release.name} stopped` }))
	expect(await panel.findByRole('button', { name: `Needs review for ${release.name}` })).toBeTruthy()
	expect(panel.getByRole('alert').textContent).toBe(failed.message)
	expect(panel.queryByRole('link', { name: 'Open Add history' })).toBeNull()
})

test('previews the planned destination and requires the Add stopped action to upload', async () => {
	const { panel, sent } = await openFinder(episodeTarget)
	const trackerLink = panel.getByRole('link', { name: `View ${release.name} on Aither` })
	expect(trackerLink.getAttribute('href')).toBe(release.detailsUrl)
	expect(within(trackerLink).getByText('ATH')).toBeTruthy()

	fireEvent.click(panel.getByRole('button', { name: `Preview download of ${release.name}` }))
	expect(await panel.findByText(preview.savePath)).toBeTruthy()
	expect(panel.getByText('Torrent file paths (1)')).toBeTruthy()
	expect(sent()).toEqual([['POST', '/api/library/v1/media/add-previews', { resultId: release.id }]])

	fireEvent.click(panel.getByRole('button', { name: 'Add stopped' }))
	expect(await panel.findByText(stopped.message)).toBeTruthy()
	expect(sent().at(-1)).toEqual(['POST', '/api/library/v1/media/adds', { previewId: preview.id }])
})

const seasonFolder = 'Fixture Show/Season 1'
const fileSearchTargets: TrackerTargetRef[] = [
	{ kind: 'folder', root: 'tvshows', path: seasonFolder },
	{ kind: 'file', root: 'tvshows', path: `${seasonFolder}/Fixture.Show.S01E02.Old.mkv` },
]

test.each(fileSearchTargets)('searches by $kind and shows the stopped status on the download button', async (target) => {
	const outcome = { ...stopped, savePath: '/downloads' }
	const { drawer, panel, requests, sent } = await openFinder(target, outcome)
	expect(drawer.classList.contains('max-md:h-[100dvh]')).toBe(true)
	expect(panel.getByRole('button', { name: 'Sort tracker releases' })).toBeTruthy()
	expect(JSON.parse(String(requests.mock.calls[0][1]?.body))).toEqual({ target })
	expect(panel.getByRole('link', { name: `View ${release.name} on Aither` }).getAttribute('href')).toBe(release.detailsUrl)
	expect(panel.queryByRole('button', { name: `Preview download of ${release.name}` })).toBeNull()

	const input = panel.getByLabelText('Tracker search query')
	fireEvent.change(input, { target: { value: 'Fixture Show S01' } })
	fireEvent.click(panel.getByRole('button', { name: 'Search' }))
	fireEvent.click(await panel.findByRole('button', { name: `Download ${release.name} stopped` }))
	expect(await panel.findByRole('button', { name: `Added stopped for ${release.name}` })).toBeTruthy()
	expect(panel.queryByText(outcome.savePath)).toBeNull()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/tracker-search', { target, query: 'Fixture Show S01' }],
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
	expect(drawer.classList.contains('max-md:h-[100dvh]')).toBe(true)
	const sizeCell = panel.getByText('Exact size').closest('td')
	expect(sizeCell?.classList.contains('max-md:col-span-2')).toBe(true)
	expect(sizeCell?.textContent).toContain('Size difference')
	expect(panel.queryByRole('button', { name: `Download ${release.name} stopped` })).toBeNull()
	fireEvent.click(panel.getByRole('button', { name: `Preview cross-seed for ${release.name}` }))
	fireEvent.click(await panel.findByRole('button', { name: 'Recheck and seed' }))
	expect(await panel.findByText('Checking existing files.')).toBeTruthy()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/add-previews', { resultId: release.id }],
		['POST', '/api/library/v1/media/adds', { previewId: preview.id }],
	])
})
