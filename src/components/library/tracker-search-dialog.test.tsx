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
const crossSeedSourceName = 'Fixture.Show.S01E02.1080p.WEB-DL-SOURCE'
const viewTrackerRelease = /^View /
const vividGroup = /^vivid$/i
const defaultTagColorClass = /^(bg|text)-(default|primary)/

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
				const targetLabel = target.kind === 'cross-seed' ? crossSeedSourceName : 'Fixture Show'
				return Promise.resolve(Response.json({ targetLabel, ...results, errors: [] }))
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

test('shows detected IDs and lets the user override them or search by title', async () => {
	const target = { kind: 'movie', tmdbId: 1161657, movieKey: 'tmdb_1161657' } as const
	const criteria = { tmdbId: target.tmdbId }
	const searchRequest = vi.fn<typeof fetch>().mockImplementation(() =>
		Promise.resolve(
			Response.json({
				targetLabel: 'Fixture Movie',
				releases: [release],
				errors: [],
				trackers: ['Aither'],
				criteria,
				trackerCriteria: [{ tracker: 'Aither', criteria }],
			})
		)
	)
	vi.stubGlobal('fetch', searchRequest)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label="Fixture Movie" onClose={() => undefined} />
		</MemoryRouter>
	)
	const panel = within(await screen.findByRole('dialog'))
	await panel.findByText(release.name)
	expect(panel.getByText('TMDB ID 1161657')).toBeTruthy()
	fireEvent.click(panel.getByRole('button', { name: 'Advanced search' }))
	const tmdb = panel.getByLabelText<HTMLInputElement>('TMDB ID')
	const imdb = panel.getByLabelText<HTMLInputElement>('IMDb ID')
	const search = panel.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	const body = () => JSON.parse(String(searchRequest.mock.calls.at(-1)?.[1]?.body))
	expect(tmdb.value).toBe('1161657')
	fireEvent.change(tmdb, { target: { value: '' } })
	fireEvent.change(imdb, { target: { value: 'garbage' } })
	expect(search.disabled).toBe(true)
	fireEvent.change(imdb, { target: { value: 'tt19848676' } })
	fireEvent.click(search)
	await panel.findByText(release.name)
	expect(body()).toEqual({ target, criteria: { imdbId: 'tt19848676' } })

	fireEvent.click(panel.getByRole('button', { name: 'Use title only' }))
	fireEvent.change(panel.getByLabelText('Tracker search query'), { target: { value: 'Riley' } })
	fireEvent.click(search)
	await panel.findByText(release.name)
	expect(body()).toEqual({ target, query: 'Riley', criteria: {} })

	fireEvent.click(panel.getByRole('button', { name: 'Use detected criteria' }))
	expect(tmdb.value).toBe('1161657')
	fireEvent.click(search)
	await panel.findByText(release.name)
	expect(body()).toEqual({ target, query: 'Riley' })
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

test('displays tags and release groups in separate sortable columns and keeps Tracker by Download', async () => {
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
	expect(headers.slice(0, 4)).toEqual(['Release', 'Tags', 'Release group', 'Size'])
	expect(headers.slice(-2)).toEqual(['Tracker', 'Download'])
	for (const { name, resolution, group, formats = [] } of examples) {
		const titleCell = grid.getByRole('rowheader', { name })
		const tagsCell = within(titleCell.nextElementSibling as HTMLElement)
		const groupCell = within(titleCell.nextElementSibling?.nextElementSibling as HTMLElement)
		const tracker = grid.getByRole('link', { name: `View ${name} on Aither` })
		const download = grid.getByRole('button', { name: `Download ${name} stopped` })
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

async function selectReleaseFilters(panel: ReturnType<typeof within>, label: string, names: (string | RegExp)[]) {
	fireEvent.keyDown(panel.getByRole('button', { name: label }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: label }))
	for (const name of names) {
		fireEvent.click(menu.getByRole('menuitemcheckbox', { name }))
	}
	fireEvent.keyDown(menu.getByRole('menuitemcheckbox', { name: names.at(-1) }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: label })).toBeNull())
}

test.each([
	['Resolution', '2160p'],
	['Release group', 'VIVID'],
	['Release type', 'WEB-DL'],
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

	fireEvent.keyDown(panel.getByRole('button', { name: filterName }), { key: 'ArrowDown' })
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
	await selectReleaseFilters(panel, 'Release type', ['Encode', 'WEBRip'])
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
	const visible = reopened.panel.getAllByRole('rowheader').map((cell) => cell.textContent)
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

	fireEvent.keyDown(panel.getByRole('button', { name: 'Codec' }), { key: 'ArrowDown' })
	const menu = within(await screen.findByRole('menu', { name: 'Codec' }))
	expect(menu.getByRole('menuitemcheckbox', { name: 'H264', checked: true })).toBeTruthy()
	fireEvent.click(menu.getByRole('menuitemcheckbox', { name: 'H265', checked: false }))
	fireEvent.click(menu.getByRole('menuitemcheckbox', { name: 'AV1', checked: false }))
	fireEvent.keyDown(menu.getByRole('menuitemcheckbox', { name: 'AV1', checked: true }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Codec' })).toBeNull())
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
	fireEvent.click(panel.getByRole('button', { name: 'Clear tag filters' }))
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
		{ name: 'Fixture.Show.S01E02.2160p.DV.HDR-VIVID', tracker: 'Aither', size: 4096 },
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
	fireEvent.click(panel.getByRole('checkbox', { name: 'Cross-seed opportunities' }))
	expect(shown()).toEqual([0])
	fireEvent.click(panel.getByRole('button', { name: 'Clear tag filters' }))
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
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'page-2' }],
		['POST', '/api/library/v1/media/tracker-search', { continuationId: 'page-3' }],
	])
	fireEvent.click(panel.getByRole('button', { name: 'Clear tag filters' }))
	expect(panel.getByText(first.name)).toBeTruthy()
	expect(panel.getByText(second.name)).toBeTruthy()
	expect(panel.getByText(third.name)).toBeTruthy()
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
	fireEvent.click(panel.getByRole('button', { name: 'Clear tag filters' }))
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
	fireEvent.keyDown(panel.getByRole('button', { name: 'Release group' }), { key: 'ArrowDown' })
	const initialMenu = within(await screen.findByRole('menu', { name: 'Release group' }))
	expect(initialMenu.queryByRole('menuitemcheckbox', { name: 'NEW' })).toBeNull()
	fireEvent.keyDown(initialMenu.getByRole('menuitemcheckbox', { name: 'FIRST' }), { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Release group' })).toBeNull())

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

	const filter = panel.getByRole('checkbox', { name: 'Cross-seed opportunities' })
	fireEvent.click(filter)
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(2))
	for (const { name } of entries.slice(0, 2)) {
		expect(panel.getByText(name)).toBeTruthy()
	}
	const query = panel.getByLabelText('Tracker search query')
	fireEvent.change(query, { target: { value: '/-FIRST$/' } })
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(1))
	expect(panel.getByText(entries[0].name)).toBeTruthy()
	fireEvent.change(query, { target: { value: '' } })
	fireEvent.click(filter)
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
	fireEvent.click(panel.getByRole('checkbox', { name: 'Cross-seed opportunities' }))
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
	fireEvent.click(panel.getByRole('checkbox', { name: 'Cross-seed opportunities' }))
	await waitFor(() => expect(panel.getAllByRole('link', { name: viewTrackerRelease })).toHaveLength(1))
	expect(panel.getByRole('button', { name: `Preview cross-seed for ${match.name}` })).toBeTruthy()
	expect(requests).toHaveBeenCalledTimes(1)
})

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
	expect(sizeCell?.textContent).toContain('Size difference')
	const headers = panel.getAllByRole('columnheader').map((header) => header.textContent)
	expect(headers.slice(0, 4)).toEqual(['Release', 'Tags', 'Release group', 'Size'])
	expect(headers.slice(-3)).toEqual(['Size difference', 'Tracker', 'Cross-seed'])
	const trackerCell = panel.getByRole('link', { name: `View ${release.name} on Aither` }).closest('td')
	const previewButton = panel.getByRole('button', { name: `Preview cross-seed for ${release.name}` })
	expect(sizeCell?.nextElementSibling).toBe(trackerCell)
	expect(trackerCell?.classList.contains('max-lg:col-span-2')).toBe(true)
	expect(previewButton.closest('td')?.classList.contains('max-lg:col-span-2')).toBe(true)
	expect(trackerCell?.nextElementSibling?.contains(previewButton)).toBe(true)
	expect(panel.queryByRole('button', { name: `Download ${release.name} stopped` })).toBeNull()
	fireEvent.click(previewButton)
	fireEvent.click(await panel.findByRole('button', { name: 'Recheck and seed' }))
	expect(await panel.findByText('Checking existing files.')).toBeTruthy()
	expect(sent()).toEqual([
		['POST', '/api/library/v1/media/add-previews', { resultId: release.id }],
		['POST', '/api/library/v1/media/adds', { previewId: preview.id }],
	])
})
