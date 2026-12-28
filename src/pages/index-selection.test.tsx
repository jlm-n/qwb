import { LibraryLayout } from '@/components/library/LibraryLayout'
import { SettingsProvider } from '@/contexts/SettingsProvider'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { IndexPage } from './index.tsx'

const otherTorrentRow = /Fixture Other/
const firstTorrentHash = '01'.padStart(40, 'a')
const firstTorrentRow = /Torrent 01/
const validAddedDateRow = /Valid added date/
const seventhTorrentRow = /Torrent 07/
const twelfthTorrentRow = /Torrent 12/
const eightHundredthTorrentRow = /Torrent 800/
const fixtureReleaseRow = /Fixture Release/
const longReleaseSuffix = 'The complete synthetic release name with separated words and a final marker.mkv'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function torrent(name: string, added_on: number) {
	return { name, added_on, progress: 1, total_size: 4_096 }
}

function press(element: HTMLElement, shiftKey = false) {
	const pointer = { pointerType: 'mouse', pointerId: 1, button: 0, shiftKey }
	fireEvent.pointerDown(element, pointer)
	fireEvent.pointerUp(element, pointer)
	fireEvent.click(element, { shiftKey, detail: 1 })
}

function renderedRowHeight(row: HTMLElement) {
	if (row.classList.contains('h-[var(--torrent-row-height)]')) {
		return row.closest<HTMLElement>('[role="grid"]')?.style.getPropertyValue('--torrent-row-height')
	}
}

function fullSingleLineName(row: HTMLElement, name: string) {
	const label = within(row).getByTitle(name)
	return label.classList.contains('whitespace-nowrap') && !label.closest('.truncate, .text-ellipsis') ? label.textContent : null
}

it('extends and shrinks Shift selection in displayed order across filtered and expanded torrent rows', async () => {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name']))
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				Response.json({
					rid: 1,
					full_update: true,
					torrents: {
						first: torrent('Fixture First', 6),
						original: torrent('Fixture Release', 5),
						hidden: torrent('Unrelated', 4),
						bridge: torrent('Fixture Bridge', 3),
						last: torrent('Fixture Last', 2),
						copy: torrent('Fixture Release', 1),
					},
				})
			)
		)
	)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<IndexPage />
			</SettingsProvider>
		</MemoryRouter>
	)
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	await table.findByRole('row', { name: 'Unrelated' })
	fireEvent.change(screen.getByRole('textbox', { name: 'Search torrents' }), { target: { value: 'Fixture' } })
	await waitFor(() => expect(table.queryByRole('row', { name: 'Unrelated' })).toBeNull())
	press(table.getByRole('button', { name: 'Show copies of Fixture Release' }))
	const visible = table.getAllByRole('row', { selected: false })
	expect(visible.map((row) => row.dataset.key)).toEqual(['first', 'original', 'copy', 'bridge', 'last'])
	const [first, original, , , last] = visible
	const selectedKeys = () => table.getAllByRole('row', { selected: true }).map((row) => row.dataset.key)

	press(first)
	expect(selectedKeys()).toEqual(['first'])
	press(last, true)
	expect(selectedKeys()).toEqual(['first', 'original', 'copy', 'bridge', 'last'])
	press(original, true)
	expect(selectedKeys()).toEqual(['first', 'original'])

	press(table.getByRole('button', { name: 'Hide copies of Fixture Release' }))
	press(last, true)
	expect(selectedKeys()).toEqual(['first', 'original', 'bridge', 'last'])
})

it('shows live status counts for individual torrents and keeps them when applying a status filter', async () => {
	localStorage.setItem('groupTorrentCopies', 'true')
	const fetchMaindata = vi.fn<typeof fetch>()
	fetchMaindata.mockResolvedValueOnce(
		Response.json({
			rid: 1,
			full_update: true,
			torrents: {
				original: { ...torrent('Fixture Release', 3), state: 'uploading' },
				copy: { ...torrent('Fixture Release', 2), state: 'stoppedUP' },
				other: { ...torrent('Fixture Other', 1), state: 'stalledDL' },
			},
		})
	)
	fetchMaindata.mockResolvedValueOnce(
		Response.json({ rid: 2, torrents: { copy: { state: 'uploading' } }, torrents_removed: ['original'] })
	)
	vi.stubGlobal('fetch', fetchMaindata)

	renderTorrentPage('/')
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	await table.findByRole('button', { name: 'Show copies of Fixture Release' })
	const statusButton = screen.getByRole('button', { name: 'Status' })
	fireEvent.keyDown(statusButton, { key: 'ArrowDown' })

	const menu = await screen.findByRole('menu')
	const options = within(menu)
	expect(options.getByText('All (3)')).toBeTruthy()
	expect(options.getByText('Stopped (1)')).toBeTruthy()
	expect(options.getByText('Missing Files (0)')).toBeTruthy()
	fireEvent.click(options.getByText('Active (1)'))
	await waitFor(() => expect(table.queryByText('Fixture Other')).toBeNull())
	expect(options.getByText('All (3)')).toBeTruthy()

	fireEvent.keyDown(menu, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
	fireEvent.click(await screen.findByText('Refresh'))
	await waitFor(() => expect(fetchMaindata).toHaveBeenCalledTimes(2))
	fireEvent.keyDown(statusButton, { key: 'ArrowDown' })
	const updated = within(await screen.findByRole('menu'))
	expect(await updated.findByText('All (2)')).toBeTruthy()
	expect(updated.getByText('Active (1)')).toBeTruthy()
	expect(updated.queryByText('Stopped (1)')).toBeNull()
})

it('opens a tracker torrent page from its comment without selecting the torrent or making another API call', async () => {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name', 'tracker']))
	const tracker = 'https://announce.blutopia.cc/fixture-passkey/announce'
	const fetchMaindata = vi.fn<typeof fetch>().mockResolvedValue(
		Response.json({
			rid: 1,
			full_update: true,
			torrents: {
				original: {
					...torrent('Fixture Original', 2),
					tracker,
					comment: 'Uploaded here: (https://blutopia.cc/torrents/118988?token=fixture#comments)',
				},
				other: {
					...torrent('Fixture Other', 1),
					tracker,
					comment: 'https://blutopia.cc.example/torrents/123 https://blutopia.cc/torrents/download/123.fixture',
				},
			},
		})
	)
	vi.stubGlobal('fetch', fetchMaindata)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<IndexPage />
			</SettingsProvider>
		</MemoryRouter>
	)
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	const link = await table.findByRole('link', { name: 'Open original torrent on blutopia.cc' })
	expect(link.getAttribute('href')).toBe('https://blutopia.cc/torrents/118988')
	expect(link.getAttribute('target')).toBe('_blank')
	expect(link.getAttribute('rel')).toContain('noreferrer')
	const otherRow = table.getByRole('row', { name: otherTorrentRow })
	expect(within(otherRow).queryByRole('link')).toBeNull()

	press(otherRow)
	press(link)
	expect(table.getAllByRole('row', { selected: true })).toEqual([otherRow])
	expect(fetchMaindata).toHaveBeenCalledTimes(1)
})

it.each([
	{ status: 403, message: 'qBittorrent API token configured on the QWB server' },
	{ status: 504, message: 'The torrent list request timed out' },
])('keeps the Torrents view available after HTTP $status and offers a retry', async ({ status, message }) => {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name']))
	const fetchMaindata = vi.fn<typeof fetch>()
	fetchMaindata
		.mockResolvedValueOnce(new Response(null, { status }))
		.mockResolvedValueOnce(Response.json({ rid: 1, full_update: true, torrents: { recovered: torrent('Recovered torrent', 1) } }))
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
		String(input).startsWith('/api/v2/') ? fetchMaindata(input, init) : Promise.resolve(new Response(null, { status: 404 }))
	)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route path="/" element={<IndexPage />} />
					</Route>
				</Routes>
			</SettingsProvider>
		</MemoryRouter>
	)
	const alert = await screen.findByRole('alert')
	expect(alert.textContent).toContain(message)
	expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }))
	await screen.findByText('Recovered torrent')
	expect(screen.queryByRole('alert')).toBeNull()
	expect(fetchMaindata).toHaveBeenLastCalledWith('/api/v2/sync/maindata?rid=0', { credentials: 'include', method: 'GET' })
})

it('applies the saved copy grouping from App Settings and shows transfer speeds in the footer', async () => {
	const releaseName = `Fixture Release ${longReleaseSuffix}`
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('groupTorrentCopies', 'true')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name']))
	vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
		Promise.resolve(
			String(input).startsWith('/api/v2/sync/maindata')
				? Response.json({
						rid: 1,
						full_update: true,
						torrents: { original: torrent(releaseName, 2), copy: torrent(releaseName, 1) },
						server_state: { dl_info_speed: 4_000, dl_info_data: 20_000, up_info_speed: 3_000, up_info_data: 10_000 },
					})
				: new Response(null, { status: 404 })
		)
	)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route path="/" element={<IndexPage />} />
					</Route>
				</Routes>
			</SettingsProvider>
		</MemoryRouter>
	)
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	const groupToggle = await table.findByRole('button', { name: `Show copies of ${releaseName}` })
	expect(groupToggle.textContent).toBe('2 copies')
	const groupRow = table.getByRole('row', { name: fixtureReleaseRow })
	expect(fullSingleLineName(groupRow, releaseName)).toBe(releaseName)
	expect(renderedRowHeight(groupRow)).toBe('40px')
	const footer = screen.getByText('4 kB/s (20 kB)').closest('[data-table-pagination]') as HTMLElement
	expect(within(footer).getByText('3 kB/s (10 kB)')).toBeTruthy()
	expect(screen.queryByRole('switch', { name: 'Group copies' })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
	const grouping = await screen.findByRole('switch', { name: 'Group copies', checked: true })
	fireEvent.click(grouping)
	expect(localStorage.getItem('groupTorrentCopies')).toBe('false')
	fireEvent.click(screen.getByRole('button', { name: 'Close' }))
	await waitFor(() => {
		const rows = table.getAllByRole('row', { name: fixtureReleaseRow })
		expect(rows).toHaveLength(2)
		expect(rows.map(renderedRowHeight)).toEqual(['36px', '36px'])
		for (const row of rows) {
			expect(fullSingleLineName(row, releaseName)).toBe(releaseName)
		}
	})
})

function TorrentLocation() {
	const { search } = useLocation()
	const navigate = useNavigate()
	return (
		<>
			<output data-testid="torrent-location">{search}</output>
			<button type="button" onClick={() => navigate(-1)}>
				Back to previous page
			</button>
			<button type="button" onClick={() => navigate(torrentDetailsPath(firstTorrentHash, search))}>
				Open global torrent result
			</button>
		</>
	)
}

function renderTorrentPage(url: string, pageSize?: string, withSettings = false) {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name', 'added_on']))
	if (pageSize !== undefined || !localStorage.getItem('rowsPerPage')) {
		localStorage.setItem('rowsPerPage', JSON.stringify(pageSize ?? '5'))
	}
	const page = (
		<>
			<IndexPage />
			<TorrentLocation />
		</>
	)
	return render(
		<MemoryRouter initialEntries={[url]}>
			<SettingsProvider>
				{withSettings ? (
					<Routes>
						<Route element={<LibraryLayout />}>
							<Route index={true} element={page} />
						</Route>
					</Routes>
				) : (
					page
				)}
			</SettingsProvider>
		</MemoryRouter>
	)
}

function pagedSnapshot(length = 12) {
	return Response.json({
		rid: 1,
		full_update: true,
		torrents: Object.fromEntries(
			Array.from({ length }, (_, index) => {
				const number = String(index + 1).padStart(2, '0')
				return [number.padStart(40, 'a'), torrent(`Torrent ${number}`, index + 1)]
			})
		),
	})
}

function torrentQuery() {
	return screen.getByTestId('torrent-location').textContent
}

async function toggleCopyGrouping(checked: boolean) {
	fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
	fireEvent.click(await screen.findByRole('switch', { name: 'Group copies', checked }))
	fireEvent.click(screen.getByRole('button', { name: 'Close' }))
}

it.each([
	{ target: 'a selected row', outsideSelection: false },
	{ target: 'a different row', outsideSelection: true },
])('keeps the selected torrents as context menu targets when right-clicking $target', async ({ outsideSelection }) => {
	const command = '/api/v2/torrents/setForceStart'
	const fetchMaindata = vi.fn<typeof fetch>((input) => Promise.resolve(input === command ? new Response() : pagedSnapshot()))
	vi.stubGlobal('fetch', fetchMaindata)
	renderTorrentPage('/')
	const table = within(await screen.findByRole('grid', { name: 'Torrent list' }))
	await table.findByRole('row', { name: twelfthTorrentRow })
	const [first, , third, outside] = table.getAllByRole('row', { selected: false })
	press(first)
	press(third, true)
	const selected = table.getAllByRole('row', { selected: true })
	expect(selected).toHaveLength(3)

	const target = within(outsideSelection ? outside : third).getAllByRole('gridcell')[0]
	const rightButton = { button: 2, buttons: 2, clientX: 120, pointerType: 'mouse', pointerId: 1 }
	fireEvent.pointerDown(target, rightButton)
	fireEvent.contextMenu(target, rightButton)
	fireEvent.pointerUp(target, { ...rightButton, buttons: 0 })
	const action = await screen.findByRole('menuitem', { name: 'Force start' })
	expect(outside.getAttribute('aria-selected')).toBe('false')
	expect(selected.map((row) => row.getAttribute('aria-selected'))).toEqual(['true', 'true', 'true'])

	fireEvent.click(action)
	await waitFor(() => {
		const request = fetchMaindata.mock.calls.find(([input]) => input === command)
		const hashes = (request?.[1]?.body as URLSearchParams | undefined)?.get('hashes')?.split('|')
		expect(hashes?.sort()).toEqual(selected.map((row) => row.dataset.key).sort())
	})
})

it('keeps the page from the URL while loading and restores it when navigating back', async () => {
	let completeLoad: (response: Response) => void = () => undefined
	vi.stubGlobal(
		'fetch',
		vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					completeLoad = resolve
				})
		)
	)
	renderTorrentPage('/?page=2&extra=keep')
	expect(torrentQuery()).toBe('?page=2&extra=keep')
	await act(async () => {
		completeLoad(pagedSnapshot())
		await Promise.resolve()
	})
	await screen.findByText('Torrent 07')
	expect(screen.queryByText('Torrent 12')).toBeNull()
	expect(torrentQuery()).toBe('?page=2&extra=keep')

	fireEvent.click(screen.getByRole('button', { name: 'pagination item 3' }))
	await screen.findByText('Torrent 02')
	expect(torrentQuery()).toBe('?page=3&extra=keep')

	fireEvent.click(screen.getByRole('button', { name: 'Back to previous page' }))
	await screen.findByText('Torrent 07')
	expect(torrentQuery()).toBe('?page=2&extra=keep')
})

it('shows, filters, sorts and selects across all torrents, and remembers All until numeric paging is restored', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => pagedSnapshot())
	)
	const view = renderTorrentPage('/?page=2&extra=keep')
	const pagedRow = await screen.findByRole('row', { name: seventhTorrentRow })
	expect(renderedRowHeight(pagedRow)).toBe('40px')
	const rowsPerPage = () => screen.getByLabelText('Rows per page', { selector: 'button' })
	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: 'All' }))
	const table = within(await screen.findByRole('grid', { name: 'Torrent list' }))
	const allRow = await table.findByRole('row', { name: firstTorrentRow })
	expect(renderedRowHeight(allRow)).toBe('40px')
	expect(torrentQuery()).toBe('?page=1&extra=keep')
	expect(screen.queryByRole('button', { name: 'next page button' })).toBeNull()
	fireEvent.click(table.getByRole('columnheader', { name: 'NAME' }))
	await waitFor(() => expect(table.getAllByRole('row', { selected: false })[0].textContent).toContain('Torrent 01'))
	press(table.getByRole('row', { name: firstTorrentRow }))
	press(table.getByRole('row', { name: twelfthTorrentRow }), true)
	expect(table.getAllByRole('row', { selected: true })).toHaveLength(12)
	fireEvent.change(screen.getByRole('textbox', { name: 'Search torrents' }), { target: { value: '/Torrent 0[123]' } })
	await waitFor(() => expect(table.getAllByRole('row', { selected: true })).toHaveLength(3))

	view.unmount()
	expect(localStorage.getItem('rowsPerPage')).toBe(JSON.stringify('all'))
	renderTorrentPage('/?page=2&extra=keep')
	await screen.findByText('Torrent 12')
	expect(screen.getByText('Torrent 01')).toBeTruthy()
	expect(torrentQuery()).toBe('?page=1&extra=keep')
	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: '5' }))
	await waitFor(() => expect(screen.queryByText('Torrent 12')).toBeNull())
	fireEvent.click(await screen.findByRole('button', { name: 'next page button' }))
	await screen.findByText('Torrent 07')
	expect(torrentQuery()).toBe('?page=2&extra=keep')
})

it('virtualizes a large All torrent list and supports keyboard ranges through unmounted rows', async () => {
	const releaseName = `Torrent 800 ${longReleaseSuffix}`
	const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
	const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360)
	const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
		const rowIndex = Number(this.getAttribute('aria-rowindex'))
		const viewport = this.closest<HTMLElement>('[aria-label="Torrent list"]')
		const top = rowIndex ? (rowIndex - 1) * 40 - (viewport?.scrollTop ?? 0) : 0
		return new DOMRect(0, top, 800, rowIndex ? 40 : 360)
	})
	const testStyles = document.createElement('style')
	testStyles.textContent = '[aria-label="Torrent list"] { overflow: auto; }'
	document.head.append(testStyles)
	const fetchMaindata = vi.fn<typeof fetch>(async (input) => {
		if (input === '/api/v2/torrents/setForceStart') {
			return new Response()
		}
		if (!String(input).startsWith('/api/v2/sync/maindata')) {
			return new Response(null, { status: 404 })
		}
		const snapshot = await pagedSnapshot(800).json()
		snapshot.torrents['800'.padStart(40, 'a')] = torrent(releaseName, 800)
		snapshot.torrents.copy = torrent(releaseName, 0)
		return Response.json(snapshot)
	})
	vi.stubGlobal('fetch', fetchMaindata)
	try {
		renderTorrentPage('/', 'all', true)
		const first = await screen.findByRole('row', { name: eightHundredthTorrentRow })
		const grid = screen.getByRole('grid', { name: 'Torrent list' })
		const table = within(grid)
		expect(fullSingleLineName(first, releaseName)).toBe(releaseName)
		expect(first.parentElement?.style.height).toBe('40px')
		expect(grid.getAttribute('aria-rowcount')).toBe('801')
		expect(table.getAllByRole('row').length).toBeLessThan(30)
		expect(table.queryByText('Torrent 01')).toBeNull()
		const groupToggle = table.getByRole('button', { name: `Show copies of ${releaseName}` })
		expect(groupToggle.textContent).toBe('2 copies')
		press(groupToggle)
		await waitFor(() => expect(grid.getAttribute('aria-rowcount')).toBe('802'))
		expect(table.getAllByRole('row', { name: eightHundredthTorrentRow })).toHaveLength(2)
		press(table.getByRole('button', { name: `Hide copies of ${releaseName}` }))
		await waitFor(() => expect(grid.getAttribute('aria-rowcount')).toBe('801'))
		press(first)
		act(() => first.focus())
		fireEvent.keyDown(first, { key: 'End', ctrlKey: true, shiftKey: true })
		const last = await table.findByRole('row', { name: firstTorrentRow, selected: true })
		expect(last.getAttribute('aria-rowindex')).toBe('801')
		await waitFor(() => expect(last.contains(document.activeElement)).toBe(true))
		await waitFor(() => expect(grid.scrollTop).toBeGreaterThan(0))
		fireEvent.scroll(grid)
		expect(table.queryByText(releaseName)).toBeNull()
		fireEvent.contextMenu(last, { clientX: 120 })
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Force start' }))
		await waitFor(() => {
			const request = fetchMaindata.mock.calls.find(([input]) => input === '/api/v2/torrents/setForceStart')
			const hashes = (request?.[1]?.body as URLSearchParams | undefined)?.get('hashes')?.split('|')
			expect(hashes).toHaveLength(800)
			expect(hashes).toContain(firstTorrentHash)
			expect(hashes).not.toContain('copy')
		})
		grid.scrollTop = 0
		fireEvent.scroll(grid)
		await toggleCopyGrouping(true)
		await waitFor(() => {
			const row = table.getByRole('row', { name: eightHundredthTorrentRow })
			expect(row.parentElement?.style.height).toBe('36px')
			expect(fullSingleLineName(row, releaseName)).toBe(releaseName)
		})
	} finally {
		testStyles.remove()
		bounds.mockRestore()
		width.mockRestore()
		height.mockRestore()
	}
})

it.each([
	{ requested: '99', page: '3', firstRow: 'Torrent 02' },
	{ requested: '1.5', page: '1', firstRow: 'Torrent 12' },
])('normalizes page $requested to $page after the torrent list loads', async ({ requested, page, firstRow }) => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => pagedSnapshot())
	)
	renderTorrentPage(`/?page=${requested}&extra=keep`)
	await screen.findByRole('row', { name: new RegExp(firstRow) })
	expect(torrentQuery()).toBe(`?page=${page}&extra=keep`)
})

it('keeps the automatic page stable as rows change and resizes with the viewport', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL) =>
			String(input).startsWith('/api/v2/sync/maindata') ? pagedSnapshot() : new Response(null, { status: 404 })
		)
	)
	const observers: Array<{ targets: Set<Element>; update: () => void }> = []
	vi.stubGlobal(
		'ResizeObserver',
		class {
			readonly targets = new Set<Element>()

			constructor(update: () => void) {
				observers.push({ targets: this.targets, update })
			}

			observe(target: Element) {
				this.targets.add(target)
			}

			disconnect() {
				this.targets.clear()
			}

			unobserve(target: Element) {
				this.targets.delete(target)
			}
		}
	)
	const notifyResize = (target: Element) =>
		act(() => {
			for (const { targets, update } of observers) {
				if (targets.has(target)) {
					update()
				}
			}
		})
	let viewportHeight = 200
	let rowHeight = 40
	const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewportHeight)
	const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
		if (this.tagName === 'THEAD') {
			return new DOMRect(0, 0, 800, 40)
		}
		if (this.dataset.role === 'torrent-table-row') {
			return new DOMRect(0, 0, 800, rowHeight)
		}
		return new DOMRect(0, 0, 800, viewportHeight)
	})
	try {
		renderTorrentPage('/?page=2', 'auto', true)
		const grid = screen.getByRole('grid', { name: 'Torrent list' })
		const table = within(grid)
		const viewport = grid.parentElement as HTMLElement
		const rows = () => table.getAllByRole('row', { selected: false })
		await table.findByText('Torrent 08')
		expect(rows()).toHaveLength(4)

		rowHeight = 80
		notifyResize(grid)
		expect(rows()).toHaveLength(4)
		expect(table.getByText('Torrent 08')).toBeTruthy()
		expect(torrentQuery()).toBe('?page=2')

		viewportHeight = 300
		notifyResize(viewport)
		await table.findByText('Torrent 06')
		expect(rows()).toHaveLength(6)
		expect(table.queryByText('Torrent 08')).toBeNull()
		expect(torrentQuery()).toBe('?page=2')
		expect(new Set(rows().map(renderedRowHeight))).toEqual(new Set(['40px']))

		await toggleCopyGrouping(true)
		await waitFor(() => {
			expect(rows()).toHaveLength(7)
			expect(new Set(rows().map(renderedRowHeight))).toEqual(new Set(['36px']))
		})

		await toggleCopyGrouping(false)
		await waitFor(() => {
			expect(rows()).toHaveLength(6)
			expect(new Set(rows().map(renderedRowHeight))).toEqual(new Set(['40px']))
		})
	} finally {
		bounds.mockRestore()
		clientHeight.mockRestore()
	}
})

it('keeps the sort column and direction on reload and ignores invalid saved sorts', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => pagedSnapshot())
	)
	localStorage.setItem('torrentSort', JSON.stringify({ column: 'missing-column', direction: 'ascending' }))
	const view = renderTorrentPage('/?page=2')
	await screen.findByText('Torrent 03')
	expect(screen.getByRole('columnheader', { name: 'ADDED' }).getAttribute('aria-sort')).toBe('descending')

	const nameColumn = screen.getByRole('columnheader', { name: 'NAME' })
	fireEvent.click(nameColumn)
	await screen.findByText('Torrent 10')
	expect(nameColumn.getAttribute('aria-sort')).toBe('ascending')
	expect(localStorage.getItem('torrentSort')).toBe(JSON.stringify({ column: 'name', direction: 'ascending' }))

	view.unmount()
	renderTorrentPage('/?page=2')
	await screen.findByText('Torrent 10')
	expect(screen.getByRole('columnheader', { name: 'NAME' }).getAttribute('aria-sort')).toBe('ascending')
	expect(torrentQuery()).toBe('?page=2')
})

it('opens and focuses the exact torrent while preserving the page, filter and sort', async () => {
	const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
		url.startsWith('/api/v2/sync/maindata') ? pagedSnapshot() : new Response(null, { status: 404 })
	)
	vi.stubGlobal('fetch', fetch)
	localStorage.setItem('torrentSort', JSON.stringify({ column: 'name', direction: 'ascending' }))
	renderTorrentPage('/?extra=keep')
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	await table.findByRole('row', { name: firstTorrentRow })
	const filter = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search torrents' })
	fireEvent.change(filter, { target: { value: '/Torrent (?!01)' } })
	await waitFor(() => expect(table.queryByRole('row', { name: firstTorrentRow })).toBeNull())
	fireEvent.click(screen.getByRole('button', { name: 'pagination item 2' }))
	await table.findByRole('row', { name: seventhTorrentRow })

	fireEvent.click(screen.getByRole('button', { name: 'Open global torrent result' }))
	const detailTitle = await screen.findByRole('heading', { name: 'Torrent 01' })
	expect(document.activeElement).toBe(detailTitle)
	expect(filter.value).toBe('/Torrent (?!01)')
	expect(table.queryByRole('row', { name: firstTorrentRow })).toBeNull()
	expect(table.getByRole('row', { name: seventhTorrentRow })).toBeTruthy()
	expect(table.getByRole('columnheader', { name: 'NAME' }).getAttribute('aria-sort')).toBe('ascending')
	expect(torrentQuery()).toBe(`?extra=keep&page=2&torrent=${firstTorrentHash}&torrentView=details`)
	expect(fetch.mock.calls.find(([url]) => url === '/api/v2/torrents/properties')?.[1]?.body?.toString()).toBe(`hash=${firstTorrentHash}`)

	fireEvent.click(screen.getByRole('button', { name: 'Show bottom panel' }))
	await waitFor(() => expect(screen.queryByRole('heading', { name: 'Torrent 01' })).toBeNull())
	expect(torrentQuery()).toBe('?extra=keep&page=2')
})

it('refocuses the same torrent when the link switches from filtering to showing details', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => (url.startsWith('/api/v2/sync/maindata') ? pagedSnapshot() : new Response(null, { status: 404 })))
	)
	renderTorrentPage(`/?extra=keep&page=2&torrent=${firstTorrentHash}`)
	const heading = await screen.findByRole('heading', { name: 'Torrent 01' })
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	expect(table.getByRole('row', { name: firstTorrentRow })).toBeTruthy()
	expect(table.queryByRole('row', { name: seventhTorrentRow })).toBeNull()

	const result = screen.getByRole('button', { name: 'Open global torrent result' })
	result.focus()
	fireEvent.click(result)
	expect(torrentQuery()).toBe(`?extra=keep&page=2&torrent=${firstTorrentHash}&torrentView=details`)
	expect(document.activeElement).toBe(heading)
	await table.findByRole('row', { name: seventhTorrentRow })
})

it('clears a linked torrent selection when replacing its filter', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => (url.startsWith('/api/v2/sync/maindata') ? pagedSnapshot() : new Response(null, { status: 404 })))
	)
	renderTorrentPage(`/?extra=keep&torrent=${firstTorrentHash}`)
	await screen.findByRole('heading', { name: 'Torrent 01' })
	const actions = screen.getByRole<HTMLButtonElement>('button', { name: 'Torrent actions' })
	expect(actions.disabled).toBe(false)

	fireEvent.change(screen.getByRole('textbox', { name: 'Search torrents' }), { target: { value: 'Torrent 07' } })
	await screen.findByRole('row', { name: seventhTorrentRow })
	expect(torrentQuery()).toBe('?extra=keep')
	expect(actions.disabled).toBe(true)
})

it('shows missing dates without displaying the Unix epoch or an invalid date', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () =>
			Response.json({
				rid: 1,
				full_update: true,
				torrents: {
					missing: torrent('Missing added date', 0),
					invalid: torrent('Invalid added date', Number.MAX_VALUE),
					valid: torrent('Valid added date', 1_767_225_600),
				},
			})
		)
	)
	renderTorrentPage('/')
	expect(await screen.findAllByText('Unknown date')).toHaveLength(2)
	const valid = screen.getByRole('row', { name: validAddedDateRow })
	expect(valid.querySelector('time')?.dateTime).toBe('2026-01-01T00:00:00.000Z')
})

it('reports an unavailable linked torrent alongside the existing table', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => pagedSnapshot())
	)
	renderTorrentPage('/?page=2&torrent=missing')
	expect((await screen.findByRole('alert')).textContent).toContain('This torrent isn’t in the connected client.')
	await screen.findByRole('row', { name: seventhTorrentRow })
	expect(torrentQuery()).toBe('?page=2&torrent=missing')
})
