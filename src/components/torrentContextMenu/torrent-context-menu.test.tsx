import { LibraryLayout } from '@/components/library/LibraryLayout'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import { SettingsProvider } from '@/contexts/SettingsProvider'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { TRACKER_QUERY_MAX_LENGTH, type TrackerRelease } from '@/types/library-acquisition'
import type { LibraryStatus } from '@/types/library-inventory'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { TorrentChangeLocationModal } from './TorrentChangeLocationModal.tsx'
import { TorrentContextMenu } from './TorrentContextMenu.tsx'

const completedHash = 'a'.repeat(40)
const incompleteHash = 'b'.repeat(40)
const completedName = 'Fixture.Show.2024.S02E03.2160p.WEB-DL.DV.HEVC-RELEASE'
const incompleteName = '/[Fixture]--Incomplete. (release)'
const incompleteQuery = '/[Fixture] Incomplete release'
const completedQuery = 'Fixture Show 2024 S02E03'
const completedCriteria = { tvdbId: 12, season: 2, episode: 3, mediaType: 'tv' }
const searchOptionsPath = '/api/library/v1/media/tracker-search-options'
const torrents = new Map([
	[completedHash, { hash: completedHash, name: completedName, progress: 1 } as QBittorrentTorrent],
	[incompleteHash, { hash: incompleteHash, name: incompleteName, progress: 0.5 } as QBittorrentTorrent],
])

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function requestsWithoutOptions(request: ReturnType<typeof vi.fn<typeof fetch>>) {
	return request.mock.calls.filter(([url]) => new URL(String(url)).pathname !== searchOptionsPath)
}

async function openActions(
	hashes: string[],
	capabilities: Pick<LibraryStatus, 'crossSeedAvailable' | 'trackerSearchAvailable'>,
	releases: TrackerRelease[] = []
) {
	const [sourceHash] = hashes
	const sourceName = torrents.get(sourceHash)?.name
	const firstOptions = {
		trackers: ['Aither', 'Blutopia'],
		query: sourceHash === completedHash ? completedQuery : incompleteQuery,
		criteria: sourceHash === completedHash ? completedCriteria : {},
		trackerCriteria: [],
		sourceTorrent: { name: sourceName, size: 30_000_000_000 },
	}
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) => {
		const path = new URL(String(input)).pathname
		switch (path) {
			case '/api/library/v1/status':
				return Promise.resolve(Response.json({ roots: [], scanning: false, torrentInventory: 'ready', ...capabilities }))
			case searchOptionsPath:
				return Promise.resolve(Response.json(firstOptions))
			case '/api/library/v1/media/tracker-search':
				return Promise.resolve(
					Response.json({
						targetLabel: sourceName,
						releases,
						errors: [],
						trackers: firstOptions.trackers,
						more: releases.length > 0 ? [{ tracker: 'Aither', id: 'aither-page' }] : [],
					})
				)
			case '/api/library/v1/media/adds':
				return Promise.resolve(
					Response.json({ status: 'added', hash: 'c'.repeat(40), savePath: '/downloads', message: 'Added stopped' })
				)
			default:
				return Promise.reject(new Error(`Unexpected request for ${path}`))
		}
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<SettingsProvider>
			<MemoryRouter>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route index={true} element={<TorrentContextMenu torrentHashes={hashes} torrents={torrents} tags={[]} />} />
					</Route>
				</Routes>
			</MemoryRouter>
		</SettingsProvider>
	)
	const logo = screen.getByRole('button', { name: 'QWB navigation' })
	fireEvent.click(logo)
	await screen.findByRole('link', { name: 'Files' })
	fireEvent.click(logo)
	fireEvent.keyDown(screen.getByRole('button', { name: 'Torrent actions' }), { key: 'ArrowDown' })
	await screen.findByRole('menuitem', { name: 'Start' })
	return fetchRequest
}

test('prefills a completed torrent’s title, year and episode for Find alternatives before searching', async () => {
	const fetchRequest = await openActions([completedHash], { crossSeedAvailable: true, trackerSearchAvailable: true })
	expect(screen.queryByRole('menuitem', { name: 'Cross-seed search' })).toBeNull()

	fireEvent.click(screen.getByRole('menuitem', { name: 'Find alternatives' }))
	const panel = within(await screen.findByRole('dialog'))
	await panel.findByText('Press Search to find releases.')
	await waitFor(() => expect(panel.getByLabelText<HTMLInputElement>('Tracker search query').value).toBe(completedQuery))
	await waitFor(() => expect(panel.getByLabelText<HTMLInputElement>('TVDB ID').value).toBe('12'))
	expect(panel.getByLabelText<HTMLInputElement>('Season').value).toBe('2')
	expect(panel.getByLabelText<HTMLInputElement>('Episode').value).toBe('3')
	expect(panel.queryByRole('button', { name: 'Advanced search' })).toBeNull()
	const source = within(panel.getByRole('region', { name: 'Source torrent' }))
	expect(source.getByText('30 GB')).toBeTruthy()
	expect(source.getByText('2160p')).toBeTruthy()
	expect(source.getByText('H265')).toBeTruthy()
	expect(source.getByText('DV')).toBeTruthy()
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(1)
	expect(new URL(String(fetchRequest.mock.calls[1][0])).pathname).toBe(searchOptionsPath)

	fireEvent.click(panel.getByRole('button', { name: 'Search' }))
	await panel.findByText('No releases found.')
	const searches = requestsWithoutOptions(fetchRequest)
	expect(searches).toHaveLength(2)
	expect(new URL(String(searches[1][0])).pathname).toBe('/api/library/v1/media/tracker-search')
	expect(JSON.parse(String(searches[1][1]?.body))).toEqual({
		target: { kind: 'torrent', hash: completedHash },
		query: completedQuery,
		criteria: completedCriteria,
	})
})

test('prefills the normalized name of an incomplete torrent and waits for Search before finding alternatives', async () => {
	localStorage.setItem('library.trackerPattern.torrent-tracker-releases', JSON.stringify('/^unrelated$/'))
	const release = { tracker: 'Aither', seeders: null, detailsUrl: null }
	const entries = [
		{ ...release, id: 'hd', name: 'Fixture.1080p', size: 2000, sizeDifference: -2000, completed: 12 },
		{ ...release, id: 'uhd', name: 'Fixture.2160p', size: 4500, sizeDifference: 500, completed: 4 },
	]
	const fetchRequest = await openActions([incompleteHash], { crossSeedAvailable: true, trackerSearchAvailable: true }, entries)
	const target = { kind: 'torrent', hash: incompleteHash }
	expect(screen.queryByRole('menuitem', { name: 'Cross-seed search' })).toBeNull()
	fireEvent.click(screen.getByRole('menuitem', { name: 'Find alternatives' }))
	const panel = within(await screen.findByRole('dialog'))
	expect(panel.getByText('Find torrents')).toBeTruthy()
	const input = panel.getByLabelText<HTMLInputElement>('Tracker search query')
	await waitFor(() => expect(input.value).toBe(incompleteQuery))
	await panel.findByText('Press Search to find releases.')
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(1)
	const search = panel.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(search.disabled).toBe(false))
	fireEvent.click(search)
	await panel.findByText(entries[0].name)
	expect(panel.getByText(entries[1].name)).toBeTruthy()
	expect(panel.getByRole('button', { name: 'All trackers' })).toBeTruthy()
	expect(panel.getByRole('button', { name: 'More from Aither' })).toBeTruthy()
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(2)
	expect(JSON.parse(String(requestsWithoutOptions(fetchRequest)[1][1]?.body))).toEqual({ target, query: incompleteQuery, criteria: {} })
	const table = within(panel.getByRole('grid', { name: 'Tracker releases' }))
	const sizeDifference = table.getByRole('columnheader', { name: 'Size difference' })
	expect(
		within(table.getByRole('rowheader', { name: entries[0].name }).closest('tr') as HTMLTableRowElement).getByText('-2 kB')
	).toBeTruthy()
	expect(
		within(table.getByRole('rowheader', { name: entries[1].name }).closest('tr') as HTMLTableRowElement).getByText('+500 B')
	).toBeTruthy()
	expect(table.getByRole('columnheader', { name: 'Completed' }).getAttribute('aria-sort')).toBe('descending')
	fireEvent.keyDown(panel.getByRole('button', { name: 'Sort tracker releases' }), { key: 'ArrowDown' })
	const sortMenu = within(await screen.findByRole('menu', { name: 'Sort tracker releases' }))
	fireEvent.click(sortMenu.getByRole('menuitemradio', { name: 'Size difference ascending' }))
	await waitFor(() => {
		expect(sizeDifference.getAttribute('aria-sort')).toBe('ascending')
		const releases = table.getAllByRole('rowheader').filter((cell) => cell.closest('tr')?.hasAttribute('data-list-table-row'))
		expect(releases.map((cell) => cell.textContent)).toEqual([entries[1].name, entries[0].name])
	})
	expect(panel.queryByRole('button', { name: `Preview cross-seed for ${entries[1].name}` })).toBeNull()
	expect(panel.queryByRole('button', { name: 'Preview' })).toBeNull()
	expect(panel.queryByRole('button', { name: 'Recheck and seed' })).toBeNull()

	fireEvent.change(input, { target: { value: '/2160p$' } })
	expect(panel.queryByText(entries[0].name)).toBeNull()
	expect(panel.getByText(entries[1].name)).toBeTruthy()
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(2)
	fireEvent.change(input, { target: { value: '' } })
	expect(input.value).toBe('')
	const editedQuery = 'Edited.Query-(720p)'
	fireEvent.change(input, { target: { value: editedQuery } })
	fireEvent.click(panel.getByRole('button', { name: 'Search' }))
	await panel.findByText(entries[0].name)
	expect(JSON.parse(String(requestsWithoutOptions(fetchRequest)[2][1]?.body))).toEqual({ target, query: editedQuery, criteria: {} })

	fireEvent.click(panel.getByRole('button', { name: `Add stopped: ${entries[1].name}` }))
	expect(await panel.findByRole('button', { name: `Added stopped for ${entries[1].name}` })).toBeTruthy()
	const download = requestsWithoutOptions(fetchRequest)[3]
	expect(new URL(String(download[0])).pathname).toBe('/api/library/v1/media/adds')
	expect(JSON.parse(String(download[1]?.body))).toEqual({ resultId: entries[1].id })
})

test('requires a valid visible query for a long torrent name', async () => {
	const name = 'x'.repeat(TRACKER_QUERY_MAX_LENGTH + 1)
	const target = { kind: 'torrent', hash: completedHash } as const
	const fetchRequest = vi
		.fn<typeof fetch>()
		.mockImplementation((input) =>
			Promise.resolve(
				Response.json(
					new URL(String(input)).pathname === searchOptionsPath
						? { query: name, criteria: {}, trackers: ['Aither'], trackerCriteria: [] }
						: { targetLabel: name, releases: [], errors: [] }
				)
			)
		)
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={target} label={name} onClose={() => undefined} />
		</MemoryRouter>
	)
	await screen.findByText('Press Search to find releases.')
	const input = screen.getByLabelText<HTMLInputElement>('Tracker search query')
	await waitFor(() => expect(input.value).toBe(name))
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(0)
	const search = screen.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	expect(search.disabled).toBe(true)
	fireEvent.change(input, { target: { value: 'Shortened title' } })
	await waitFor(() => expect(search.disabled).toBe(false))
	fireEvent.click(search)
	await screen.findByText('No releases found.')
	expect(requestsWithoutOptions(fetchRequest).map(([, request]) => JSON.parse(String(request?.body)))).toEqual([
		{ target, query: 'Shortened title', criteria: {} },
	])
})

test('filters loaded tracker releases with a regex without starting a new tracker request', async () => {
	const release = { tracker: 'Tracker', size: null, seeders: null, completed: null, detailsUrl: null }
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) =>
		Promise.resolve(
			Response.json(
				new URL(String(input)).pathname === searchOptionsPath
					? { query: 'Fixture', criteria: {}, trackers: ['Tracker'], trackerCriteria: [] }
					: {
							targetLabel: 'Fixture',
							releases: [
								{ ...release, id: 'one', name: 'Fixture.1080p' },
								{ ...release, id: 'two', name: 'Fixture.2160p' },
							],
							errors: [],
						}
			)
		)
	)
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={{ kind: 'cross-seed', hash: completedHash }} label="Fixture" onClose={() => undefined} />
		</MemoryRouter>
	)
	const search = await screen.findByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(search.disabled).toBe(false))
	fireEvent.click(search)
	await screen.findByText('Fixture.1080p')
	fireEvent.change(screen.getByLabelText('Tracker search query'), { target: { value: '/2160p$' } })
	expect(screen.getByText('Fixture.2160p')).toBeTruthy()
	expect(screen.queryByText('Fixture.1080p')).toBeNull()
	expect(requestsWithoutOptions(fetchRequest)).toHaveLength(1)
})

test.each([
	{
		case: 'multiple selected hashes',
		hashes: [completedHash, incompleteHash],
		capabilities: { crossSeedAvailable: true, trackerSearchAvailable: true },
	},
	{
		case: 'a library without tracker search',
		hashes: [completedHash],
		capabilities: { crossSeedAvailable: false, trackerSearchAvailable: false },
	},
])('hides Find alternatives for $case', async ({ hashes, capabilities }) => {
	const fetchRequest = await openActions(hashes, capabilities)
	expect(screen.queryByRole('menuitem', { name: 'Find alternatives' })).toBeNull()
	expect(fetchRequest).toHaveBeenCalledTimes(1)
})

test('suggests a visible movie folder when the release starts with a bracketed group', async () => {
	const name = '[Baws] Violet Evergarden The Movie v2 (BD 4K HEVC TrueHD) [04D69662].mkv'
	const fetchFiles = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{ name }]))
	vi.stubGlobal('fetch', fetchFiles)
	render(
		<TorrentChangeLocationModal
			isOpen={true}
			torrentHashes={[completedHash]}
			currentLocation="/downloads"
			currentName={name}
			onClose={() => undefined}
		/>
	)
	fireEvent.click(screen.getByTitle('Normalize location'))
	const location = screen.getByLabelText<HTMLInputElement>('New location')
	await waitFor(() => expect(location.value).toBe('/movies/Baws.Violet.Evergarden.The.Movie.v2.BD.4K.HEVC.TrueHD.04D69662'))
	expect(fetchFiles.mock.calls.map(([input]) => String(input))).toEqual(['/api/v2/torrents/files'])
})

test('removes only the hashes confirmed before the selection changed', async () => {
	const deleteRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }))
	vi.stubGlobal('fetch', deleteRequest)
	const menu = (hashes: string[]) => (
		<MemoryRouter>
			<TorrentContextMenu torrentHashes={hashes} torrents={torrents} tags={[]} />
		</MemoryRouter>
	)
	const { rerender } = render(menu([completedHash]))
	fireEvent.keyDown(screen.getByRole('button', { name: 'Torrent actions' }), { key: 'ArrowDown' })
	const remove = await screen.findByRole('menuitem', { name: 'Remove w. Files' })
	expect(screen.queryByRole('menuitem', { name: 'Find alternatives' })).toBeNull()
	fireEvent.click(remove)
	const dialog = await screen.findByRole('dialog')
	expect(within(dialog).getByText(completedName)).toBeTruthy()
	rerender(menu([incompleteHash]))
	expect(within(dialog).queryByText(incompleteName)).toBeNull()
	fireEvent.click(within(dialog).getByRole('button', { name: 'Remove torrent & files' }))
	await waitFor(() => expect(deleteRequest).toHaveBeenCalledTimes(1))
	expect(deleteRequest.mock.calls[0][0]).toBe('/api/v2/torrents/delete')
	expect(String(deleteRequest.mock.calls[0][1]?.body)).toBe(`deleteFiles=true&hashes=${completedHash}`)
})
