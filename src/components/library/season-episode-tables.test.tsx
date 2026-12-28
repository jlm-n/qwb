import type { LibraryFile, LibraryTorrentLink } from '@/types/library-inventory'
import type { MediaEpisode, MediaTitleDetail } from '@/types/library-media'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { SeasonEpisodeTables } from './SeasonEpisodeTables.tsx'

const specialsLabel = /^Specials/
const series = { id: 12, title: 'Fixture Show', year: 2020, slug: null, aliases: [] }
const episodeDrawerName = /^Episode details/
const mediaInfoDialogName = /^MediaInfo/
const seasonHeading = /^(Season \d+|Specials)/
const tableResultCount = /^\d+ results?$/

function episode(season: number, number: number, title: string, localStatus: MediaEpisode['localStatus'] = 'absent'): MediaEpisode {
	return {
		id: season * 100 + number,
		season,
		number,
		title,
		airDate: '2020-01-01',
		localStatus,
		torrentStatus: 'none',
		files: [],
		torrents: [],
	}
}

function showEpisodes(
	episodes: MediaEpisode[],
	id = series.id,
	canSearch = true,
	onFilesDeleted?: () => void,
	onMediaInfoSaved?: () => void
) {
	const detail: MediaTitleDetail = {
		title: {
			key: `tvdb_${id}`,
			kind: 'show',
			title: series.title,
			year: series.year,
			folder: 'Fixture Show',
			matchStatus: 'matched',
			metadata: { ...series, id },
			localStatus: 'present',
			torrentStatus: 'none',
			fileCount: 1,
		},
		files: [],
		episodes,
	}
	const tables = (currentEpisodes: MediaEpisode[]) => (
		<MemoryRouter>
			<SeasonEpisodeTables
				detail={{ ...detail, episodes: currentEpisodes }}
				canSearch={canSearch}
				onFilesDeleted={onFilesDeleted}
				onMediaInfoSaved={onMediaInfoSaved}
			/>
		</MemoryRouter>
	)
	const view = render(tables(episodes))
	return (nextEpisodes: MediaEpisode[]) => view.rerender(tables(nextEpisodes))
}

function specialsButton() {
	return screen.getByRole('button', { name: specialsLabel })
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('shows regular seasons in numeric order and collapses only Specials', () => {
	const all = [
		episode(10, 1, 'Tenth premiere'),
		episode(0, 1, 'Behind the scenes'),
		episode(2, 1, 'Second premiere'),
		episode(2, 2, 'Second finale'),
		episode(1, 1, 'First premiere', 'present'),
	]
	const updateEpisodes = showEpisodes(all)
	const episodes = screen.getByRole('region', { name: 'Episodes' })
	const seasonLabels = ['Season 1', 'Season 2', 'Season 10']
	const headings = within(episodes).getAllByRole('heading', { level: 2, name: seasonHeading })
	expect(headings.map((heading) => heading.textContent?.match(seasonHeading)?.[0])).toEqual([...seasonLabels, 'Specials'])
	for (const label of seasonLabels) {
		const heading = within(episodes).getByRole('heading', { level: 2, name: label })
		const table = within(episodes).getByRole('grid', { name: label })
		expect(heading.querySelector('button')).toBeNull()
		expect(table).toBeTruthy()
	}
	const specials = specialsButton()
	expect(specials.getAttribute('aria-expanded')).toBe('false')
	expect(episodes.lastElementChild?.contains(specials)).toBe(true)

	const second = within(episodes).getByRole('grid', { name: 'Season 2' })
	expect(within(second).getByText('Second premiere')).toBeTruthy()
	expect(within(second).queryByText('First premiere')).toBeNull()
	expect(within(second).getByRole('button', { name: 'Find torrents for Fixture Show S02E01' })).toBeTruthy()
	fireEvent.click(within(second).getByRole('columnheader', { name: 'Episode' }))
	expect(within(second).getAllByRole('rowheader')[0].textContent).toContain('Second finale')
	fireEvent.click(specials)
	updateEpisodes([...all])
	expect(specials.getAttribute('aria-expanded')).toBe('true')
	expect(within(screen.getByRole('grid', { name: 'Specials' })).getByText('Behind the scenes')).toBeTruthy()
	fireEvent.click(specials)
	expect(specials.getAttribute('aria-expanded')).toBe('false')
	expect(within(second).getByText('Second premiere')).toBeTruthy()

	cleanup()
	showEpisodes(all, 13)
	const otherShow = within(screen.getByRole('grid', { name: 'Season 2' }))
	expect(otherShow.getAllByRole('rowheader')[0].textContent).toContain('Second premiere')

	cleanup()
	showEpisodes(all)
	const restored = within(screen.getByRole('grid', { name: 'Season 2' }))
	expect(restored.getAllByRole('rowheader')[0].textContent).toContain('Second finale')
})

test('shows every episode in a season and in expanded Specials without pagination', () => {
	const regular = Array.from({ length: 12 }, (_, index) => episode(1, index + 1, `Episode ${index + 1}`))
	const specials = Array.from({ length: 8 }, (_, index) => episode(0, index + 1, `Special ${index + 1}`))
	localStorage.setItem(`library.rowsPerPage.show-tvdb_${series.id}-season-1`, JSON.stringify('5'))
	localStorage.setItem(`library.rowsPerPage.show-tvdb_${series.id}-season-0`, JSON.stringify('5'))

	showEpisodes([...regular, ...specials], series.id, false)
	const seasonTable = within(screen.getByRole('grid', { name: 'Season 1' }))
	expect(seasonTable.getAllByRole('rowheader')).toHaveLength(regular.length)
	expect(seasonTable.getByText('Episode 12')).toBeTruthy()
	expect(screen.queryByRole('navigation', { name: 'Season 1 pages' })).toBeNull()

	fireEvent.click(specialsButton())
	const specialsTable = within(screen.getByRole('grid', { name: 'Specials' }))
	expect(specialsTable.getAllByRole('rowheader')).toHaveLength(specials.length)
	expect(specialsTable.getByText('Special 8')).toBeTruthy()
	expect(screen.queryByRole('navigation', { name: 'Specials pages' })).toBeNull()
	expect(screen.queryByLabelText('Rows per page')).toBeNull()
	expect(screen.queryByText(tableResultCount)).toBeNull()
})

test('shows indexed file sizes and counts a shared episode file once in the season total', () => {
	const shared: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Fixture.Show.S01E01E02.mkv',
		size: 2_000_000,
		modifiedAt: '2020-01-01T00:00:00.000Z',
		association: 'unassociated',
		stale: false,
		torrents: [],
	}
	showEpisodes(
		[
			{ ...episode(1, 1, 'First'), files: [shared, { ...shared, path: 'Fixture Show/first.mkv', size: 500_000 }] },
			{ ...episode(1, 2, 'Second'), files: [shared, { ...shared, path: 'Fixture Show/second.mkv', size: 1_000_000 }] },
			episode(1, 3, 'Missing'),
			{ ...episode(0, 1, 'Special'), files: [{ ...shared, path: 'Fixture Show/special.mkv', size: 50_000 }] },
		],
		series.id,
		false
	)
	const season = within(screen.getByRole('grid', { name: 'Season 1' }))
	expect(season.getByRole('columnheader', { name: 'Size' })).toBeTruthy()
	for (const [code, size] of [
		['S01E01', '2.5 MB'],
		['S01E02', '3 MB'],
		['S01E03', '0 B'],
	]) {
		expect(within(season.getByRole('row', { name: new RegExp(code) })).getByText(size)).toBeTruthy()
	}
	expect(screen.getByText('3.5 MB')).toBeTruthy()
	expect(within(specialsButton()).getByText('50 kB')).toBeTruthy()

	fireEvent.change(screen.getByRole('textbox', { name: 'Filter episodes' }), { target: { value: 'Missing' } })
	expect(season.queryByText('First')).toBeNull()
	expect(screen.getByText('3.5 MB')).toBeTruthy()
})

test('shares episode filters across seasons and restores them for this show only', async () => {
	const episodes = [
		episode(1, 1, 'Night Shift', 'present'),
		episode(1, 2, 'Quiet morning'),
		episode(2, 1, 'Night Watch'),
		episode(2, 2, 'Quiet afternoon'),
	]
	showEpisodes(episodes)
	const first = within(screen.getByRole('grid', { name: 'Season 1' }))
	const second = within(screen.getByRole('grid', { name: 'Season 2' }))
	fireEvent.change(screen.getByRole('textbox', { name: 'Filter episodes' }), { target: { value: '/NIGHT\\s+(SHIFT|WATCH)' } })
	expect(first.getByText('Night Shift')).toBeTruthy()
	expect(second.getByText('Night Watch')).toBeTruthy()
	expect(screen.queryByText('Quiet morning')).toBeNull()
	expect(screen.queryByText('Quiet afternoon')).toBeNull()
	fireEvent.keyDown(screen.getByRole('button', { name: 'All statuses Availability' }), { key: 'Enter' })
	fireEvent.click(await screen.findByRole('option', { name: 'Missing files' }))
	expect(first.queryByText('Night Shift')).toBeNull()
	expect(second.getByText('Night Watch')).toBeTruthy()

	cleanup()
	showEpisodes(episodes, 13)
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter episodes' }).value).toBe('')
	expect(screen.getByRole('button', { name: 'All statuses Availability' })).toBeTruthy()
	expect(screen.getByText('Night Shift')).toBeTruthy()

	cleanup()
	showEpisodes(episodes)
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter episodes' }).value).toBe('/NIGHT\\s+(SHIFT|WATCH)')
	expect(screen.getByRole('button', { name: 'Missing files Availability' })).toBeTruthy()
	expect(screen.getByText('Night Watch')).toBeTruthy()
	expect(screen.queryByText('Night Shift')).toBeNull()
	expect(screen.queryByText('Quiet afternoon')).toBeNull()
})

test.each([
	{ label: 'S02E01', target: { kind: 'episode', showKey: 'tvdb_12', episodeId: 201 } },
	{ label: 'Season 2', target: { kind: 'season', showKey: 'tvdb_12', season: 2 } },
	{ label: 'Specials', target: { kind: 'season', showKey: 'tvdb_12', season: 0 } },
])('opens the shared tracker search for $label when episodes are already present', async ({ label, target }) => {
	const query = 'Fixture Show'
	const criteria = { tvdbId: 12, season: target.season ?? 2, episode: target.kind === 'episode' ? 1 : undefined, mediaType: 'tv' }
	const search = vi.fn<typeof fetch>().mockImplementation((input) => {
		const path = new URL(String(input)).pathname
		return Promise.resolve(
			Response.json(
				path.endsWith('/tracker-search-options')
					? { trackers: ['Aither'], query, criteria, trackerCriteria: [] }
					: { targetLabel: `${query} ${label}`, releases: [], errors: [] }
			)
		)
	})
	vi.stubGlobal('fetch', search)
	showEpisodes([{ ...episode(2, 1, 'On disk', 'present'), torrentStatus: 'complete' }, episode(0, 1, 'Behind the scenes', 'present')])

	if (target.season === 0) {
		fireEvent.click(specialsButton())
	}
	fireEvent.click(screen.getByRole('button', { name: `Find torrents for ${query} ${label}` }))
	const dialog = within(await screen.findByRole('dialog'))
	expect(dialog.getByText(`${query} ${label}`)).toBeTruthy()
	const input = dialog.getByLabelText<HTMLInputElement>('Tracker search query')
	await waitFor(() => expect(input.value).toBe(query))
	expect(dialog.getByLabelText<HTMLInputElement>('Season').value).toBe(String(criteria.season))
	expect(dialog.getByLabelText<HTMLInputElement>('Episode').value).toBe(criteria.episode === undefined ? '' : String(criteria.episode))
	expect(search).toHaveBeenCalledTimes(1)
	expect(new URL(String(search.mock.calls[0][0])).pathname).toBe('/api/library/v1/media/tracker-search-options')
	const submit = dialog.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(submit.disabled).toBe(false))
	fireEvent.click(submit)
	await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
	const [url, init] = search.mock.calls[1]
	expect(new URL(String(url)).pathname).toBe('/api/library/v1/media/tracker-search')
	expect(init?.method).toBe('POST')
	expect(JSON.parse(String(init?.body))).toEqual({ target, query, criteria })
})

test('hides season and episode search when trackers are unavailable', () => {
	showEpisodes([episode(2, 1, 'Second premiere', 'present')], series.id, false)
	expect(screen.getByText('Second premiere')).toBeTruthy()
	expect(screen.queryByText('Find torrents')).toBeNull()
})

test('expands episode files inline with saved MediaInfo tags independently', () => {
	const firstFile: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Season 1/first.mkv',
		size: 1_000,
		modifiedAt: '2020-01-01T00:00:00.000Z',
		association: 'unassociated',
		stale: false,
		torrents: [],
		mediaInfo: { videoCodecs: ['H265'], hdr: ['HDR10'], audio: ['fr'], subtitles: ['en'] },
	}
	const alternate = { ...firstFile, path: 'Fixture Show/Season 1/first-alt.mkv', mediaInfo: undefined }
	const secondFile = { ...alternate, path: 'Fixture Show/Season 1/second.mkv' }
	showEpisodes([
		{ ...episode(1, 1, 'First', 'present'), files: [firstFile, alternate] },
		{ ...episode(1, 2, 'Second', 'present'), files: [secondFile] },
	])
	const seasonTable = within(screen.getByRole('grid', { name: 'Season 1' }))
	const showFirst = seasonTable.getByRole('button', { name: 'Show files for S01E01' })
	expect(showFirst.getAttribute('aria-expanded')).toBe('false')
	expect(seasonTable.queryByRole('list', { name: 'Files for S01E01' })).toBeNull()
	fireEvent.click(showFirst)
	const hideFirst = seasonTable.getByRole('button', { name: 'Hide files for S01E01' })
	const firstFiles = seasonTable.getByRole('list', { name: 'Files for S01E01' })
	expect(hideFirst.getAttribute('aria-expanded')).toBe('true')
	expect(hideFirst.getAttribute('aria-controls')).toBe(firstFiles.id)
	const detailsRow = hideFirst.closest('tr')?.nextElementSibling
	expect(detailsRow?.contains(firstFiles)).toBe(true)
	expect(firstFiles.closest('td')?.colSpan).toBe(seasonTable.getAllByRole('columnheader').length)
	const details = within(firstFiles)
	expect(details.getByText('first.mkv')).toBeTruthy()
	expect(details.getByText('first-alt.mkv')).toBeTruthy()
	expect(details.getByText('H265')).toBeTruthy()
	expect(details.getByText('HDR10')).toBeTruthy()
	expect(within(details.getByRole('list', { name: 'Audio languages' })).getByText('FR')).toBeTruthy()
	expect(within(details.getByRole('list', { name: 'Subtitle languages' })).getByText('EN')).toBeTruthy()

	fireEvent.click(seasonTable.getByRole('button', { name: 'Show files for S01E02' }))
	expect(within(seasonTable.getByRole('list', { name: 'Files for S01E02' })).getByText('second.mkv')).toBeTruthy()
	fireEvent.click(seasonTable.getByRole('columnheader', { name: 'Episode' }))
	expect(seasonTable.getAllByRole('rowheader')[0].textContent).toContain('Second')
	expect(hideFirst.closest('tr')?.nextElementSibling?.contains(firstFiles)).toBe(true)
	fireEvent.click(hideFirst)
	expect(seasonTable.queryByRole('list', { name: 'Files for S01E01' })).toBeNull()
	expect(seasonTable.getByRole('list', { name: 'Files for S01E02' })).toBeTruthy()
	expect(screen.queryByRole('dialog')).toBeNull()
})

test('opens MediaInfo and confirms deletion for the exact expanded episode file', async () => {
	const file: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Season 1/first.mkv',
		size: 1_000,
		modifiedAt: '2020-01-01T00:00:00.000Z',
		association: 'linked',
		stale: false,
		torrents: [],
	}
	const target = { kind: 'file', root: file.root, path: file.path }
	const onMediaInfoSaved = vi.fn()
	const onFilesDeleted = vi.fn()
	const request = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json({ name: 'first.mkv', text: 'Format : Matroska', saved: true }))
		.mockResolvedValueOnce(Response.json({ ...target, id: 'preview-1', files: [file] }))
		.mockResolvedValueOnce(Response.json({ deleted: 1, errors: [] }))
	vi.stubGlobal('fetch', request)
	showEpisodes([{ ...episode(1, 1, 'First', 'present'), files: [file] }], series.id, true, onFilesDeleted, onMediaInfoSaved)

	fireEvent.click(screen.getByRole('button', { name: 'Show files for S01E01' }))
	const files = within(screen.getByRole('list', { name: 'Files for S01E01' }))
	fireEvent.click(files.getByRole('button', { name: 'MediaInfo for first.mkv' }))
	const report = within(await screen.findByRole('dialog', { name: mediaInfoDialogName }))
	await report.findByText('Format : Matroska')
	expect(onMediaInfoSaved).toHaveBeenCalledTimes(1)
	fireEvent.click(report.getByText('Close', { selector: 'button' }))
	await waitFor(() => expect(screen.queryByRole('dialog', { name: mediaInfoDialogName })).toBeNull())

	fireEvent.click(files.getByRole('button', { name: `Delete indexed file /${file.root}/${file.path}` }))
	const confirmation = within(await screen.findByRole('dialog', { name: 'Delete indexed file' }))
	expect(await confirmation.findByText('This file is linked to a torrent.')).toBeTruthy()
	expect(request).toHaveBeenCalledTimes(2)
	fireEvent.click(confirmation.getByRole('button', { name: 'Delete file' }))
	await waitFor(() => expect(onFilesDeleted).toHaveBeenCalledTimes(1))

	expect(request.mock.calls.map(([url, options]) => [new URL(String(url)).pathname, JSON.parse(String(options?.body))])).toEqual([
		['/api/library/v1/mediainfo', { ...target, preferSaved: true }],
		['/api/library/v1/folders/delete-preview', target],
		['/api/library/v1/folders/delete', { id: 'preview-1' }],
	])
})

test('shows a compact file count and keeps the file drawer open after deleting one copy', async () => {
	const file: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Season 1/Fixture.Show.S01E01.720p.mkv',
		size: 1_000,
		modifiedAt: '2020-01-01T00:00:00.000Z',
		association: 'unassociated',
		stale: false,
		torrents: [],
	}
	const selected = {
		...file,
		path: 'Fixture Show/Season 1/Fixture.Show.S01E01.1080p.mkv',
		association: 'linked' as const,
		mediaInfo: { videoCodecs: ['H264'], hdr: [], audio: ['fr', 'und'], subtitles: ['en'] },
	}
	const target = { kind: 'file', root: selected.root, path: selected.path }
	const preview = vi.fn()
	const remove = vi.fn()
	const onFilesDeleted = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, options) => {
			const { pathname } = new URL(String(input))
			if (pathname === '/api/library/v1/folders/delete-preview') {
				preview(JSON.parse(String(options?.body)))
				return Promise.resolve(Response.json({ ...target, id: 'preview-1', files: [selected] }))
			}
			expect(pathname).toBe('/api/library/v1/folders/delete')
			remove(JSON.parse(String(options?.body)))
			return Promise.resolve(Response.json({ deleted: 1, errors: [] }))
		})
	)
	const current = { ...episode(1, 1, 'The fixture episode', 'present'), files: [file, selected] }
	const updateEpisodes = showEpisodes([current], series.id, true, onFilesDeleted)
	const openFiles = screen.getByRole('button', { name: 'View 2 files for S01E01' })
	expect(openFiles.textContent).toBe('2 files')
	expect(screen.queryByRole('list', { name: 'Episode files' })).toBeNull()

	fireEvent.click(openFiles)
	const drawer = within(await screen.findByRole('dialog', { name: episodeDrawerName }))
	expect(drawer.getByRole('tab', { name: 'Files', selected: true })).toBeTruthy()
	const evidence = within(drawer.getByRole('list', { name: 'Episode files' }))
	expect(within(evidence.getByRole('list', { name: 'Video formats' })).getByText('H264')).toBeTruthy()
	const audioLanguages = within(evidence.getByRole('list', { name: 'Audio languages' }))
	expect(audioLanguages.getByText('FR')).toBeTruthy()
	expect(audioLanguages.getByText('UND')).toBeTruthy()
	expect(audioLanguages.queryByText('🇺🇸')).toBeNull()
	expect(within(evidence.getByRole('list', { name: 'Subtitle languages' })).getByText('EN')).toBeTruthy()
	const location = `/${selected.root}/${selected.path}`
	expect(evidence.getByRole('button', { name: `Delete indexed file /${file.root}/${file.path}` })).toBeTruthy()
	fireEvent.click(evidence.getByRole('button', { name: `Delete indexed file ${location}` }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Delete indexed file' }))
	const confirm = await dialog.findByRole('button', { name: 'Delete file' })
	expect(dialog.getByText('This file is linked to a torrent.')).toBeTruthy()
	expect(
		within(dialog.getByRole('list', { name: 'Files to delete' }))
			.getAllByRole('listitem')
			.map((item) => item.textContent)
	).toEqual([location])
	expect(preview).toHaveBeenCalledExactlyOnceWith(target)
	expect(remove).not.toHaveBeenCalled()
	fireEvent.click(confirm)
	await waitFor(() => expect(onFilesDeleted).toHaveBeenCalledTimes(1))
	expect(remove).toHaveBeenCalledExactlyOnceWith({ id: 'preview-1' })
	await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete indexed file' })).toBeNull())
	updateEpisodes([{ ...current, files: [file] }])
	const visible = within(screen.getByRole('dialog', { name: episodeDrawerName }))
	expect(visible.queryByRole('list', { name: 'Video formats' })).toBeNull()
	expect(visible.queryByRole('button', { name: `Delete indexed file ${location}` })).toBeNull()
	expect(visible.getByRole('button', { name: `Delete indexed file /${file.root}/${file.path}` })).toBeTruthy()
	fireEvent.click(visible.getByRole('tab', { name: 'Torrents' }))
	expect(await visible.findByText('No linked torrents for this episode.')).toBeTruthy()
})

test('opens the shared episode drawer on Torrents and counts each distinct torrent once', async () => {
	const pack: LibraryTorrentLink = {
		hash: 'a'.repeat(40),
		name: 'Fixture.Show.S01.1080p',
		index: 0,
		progress: 1,
		priority: 1,
		evidence: 'path',
		tracker: 'aither.cc',
	}
	const single: LibraryTorrentLink = {
		...pack,
		hash: 'b'.repeat(40),
		name: 'Fixture.Show.S01E01.720p',
		tracker: 'blutopia.cc',
	}
	const file: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Fixture.Show.S01E01.mkv',
		size: 1_000,
		modifiedAt: '2020-01-01T00:00:00.000Z',
		association: 'linked',
		stale: false,
		torrents: [pack],
	}
	showEpisodes([
		{
			...episode(1, 1, 'Linked episode', 'present'),
			localEvidenceStale: true,
			torrentStatus: 'complete',
			torrentEvidenceStale: true,
			files: [file],
			torrents: [pack, { ...pack, hash: pack.hash.toUpperCase(), index: 1 }, single],
		},
	])
	const grid = within(screen.getByRole('grid', { name: 'Season 1' }))
	expect(grid.getByText('On disk (last known)').classList.contains('sr-only')).toBe(true)
	expect(grid.getByText('Complete (last known)').classList.contains('sr-only')).toBe(true)
	const button = grid.getByRole('button', { name: 'View 2 torrents for S01E01' })
	expect(button.textContent).toBe('2 torrents')
	expect(grid.queryByText(pack.name)).toBeNull()

	fireEvent.click(button)
	const dialog = await screen.findByRole('dialog', { name: episodeDrawerName })
	const drawer = within(dialog)
	expect(drawer.getByRole('tab', { name: 'Torrents', selected: true })).toBeTruthy()
	const torrents = within(drawer.getByRole('list', { name: 'Episode torrents' }))
	expect(torrents.getAllByRole('listitem')).toHaveLength(2)
	expect(torrents.getByText(pack.name)).toBeTruthy()
	expect(torrents.getByText(single.name)).toBeTruthy()
	expect(torrents.getAllByText('Complete (last known)')).toHaveLength(2)
	expect(torrents.getAllByText('100%')).toHaveLength(2)
	expect(torrents.getByTitle('aither.cc').textContent).toBe('ATH')
	expect(torrents.getByTitle('blutopia.cc').textContent).toBe('BLU')

	fireEvent.click(drawer.getByRole('tab', { name: 'Files' }))
	const files = within(await drawer.findByRole('list', { name: 'Episode files' }))
	expect(files.getByText('Fixture.Show.S01E01.mkv')).toBeTruthy()
	expect(files.getByText('Linked (last known)')).toBeTruthy()
	expect(screen.getByRole('dialog', { name: episodeDrawerName })).toBe(dialog)
})

test('keeps zero torrent rows compact and opens torrents for an episode with no local files', async () => {
	const torrent: LibraryTorrentLink = {
		hash: 'c'.repeat(40),
		name: 'Fixture.Show.S01E02.1080p',
		index: 0,
		progress: 0,
		priority: 1,
		evidence: 'path',
	}
	showEpisodes(
		[episode(1, 1, 'Missing episode'), { ...episode(1, 2, 'Queued episode'), torrentStatus: 'queued', torrents: [torrent] }],
		series.id,
		false
	)
	const missing = within(screen.getByRole('row', { name: (name) => name.includes('Missing episode') }))
	expect(missing.getByText('None')).toBeTruthy()
	expect(missing.queryByRole('button')).toBeNull()
	const queued = within(screen.getByRole('row', { name: (name) => name.includes('Queued episode') }))
	expect(queued.getByText('Queued')).toBeTruthy()
	const openTorrents = queued.getByRole('button', { name: 'View 1 torrent for S01E02' })
	expect(queued.getAllByRole('button')).toEqual([openTorrents])
	fireEvent.click(openTorrents)
	const drawer = within(await screen.findByRole('dialog', { name: episodeDrawerName }))
	expect(within(drawer.getByRole('list', { name: 'Episode torrents' })).getByText(torrent.name)).toBeTruthy()
	fireEvent.click(drawer.getByRole('tab', { name: 'Files' }))
	expect(await drawer.findByText('No local files for this episode.')).toBeTruthy()
})
