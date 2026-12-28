import type { LibraryFile, LibraryFolder, LibraryFolderChild, LibraryFolderPage } from '@/types/library-inventory'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryFilesPage } from './library-files.tsx'

const modifiedAt = '2026-12-01T10:15:00Z'

function openFiles() {
	return render(
		<MemoryRouter>
			<LibraryFilesPage />
		</MemoryRouter>
	)
}

const showFolder: LibraryFolder = {
	root: 'tvshows',
	path: 'Example Show',
	size: 3_000,
	modifiedAt,
	association: 'mixed',
	stale: false,
	fileCount: 3,
	counts: { linked: 1, unassociated: 1, unknown: 1 },
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('sizes Auto pages to the available height and does not render bulk controls', async () => {
	const folders = Array.from({ length: 10 }, (_, index) => ({ ...showFolder, path: `Folder ${index + 1}` }))
	const pageRequests = vi.fn<(limit: number) => void>()
	let wrapperHeight = 260
	const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
		const height = this.firstElementChild?.matches('table') ? wrapperHeight : this.matches('thead, [data-list-table-row]') ? 40 : 0
		return new DOMRect(0, 0, 800, height)
	})
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const limit = Number(new URL(String(input)).searchParams.get('limit'))
			pageRequests(limit)
			return Promise.resolve(Response.json({ folders: folders.slice(0, limit), total: folders.length }))
		})
	)
	try {
		openFiles()
		await screen.findByText('Folder 5')
		expect(pageRequests).toHaveBeenLastCalledWith(5)
		const table = within(screen.getByRole('grid', { name: 'Library folders' }))
		expect(table.queryByRole('checkbox')).toBeNull()
		expect(screen.queryByRole('button', { name: 'Batch actions' })).toBeNull()
		expect(screen.getByText('10 folders')).toBeTruthy()
		pageRequests.mockClear()

		wrapperHeight = 220
		fireEvent.resize(window)
		await waitFor(() => expect(pageRequests).toHaveBeenCalledExactlyOnceWith(4))
		await waitFor(() => expect(table.queryByText('Folder 5')).toBeNull())
	} finally {
		geometry.mockRestore()
	}
})

test('pages the cached folder inventory and restores its sorting and filters on remount', async () => {
	const cachedFolders: LibraryFolder[] = Array.from({ length: 61 }, (_, offset) => ({
		root: 'movies',
		path: `Film ${String(offset + 1).padStart(2, '0')}`,
		size: 1_000 + offset,
		modifiedAt,
		association: 'unassociated',
		stale: offset === 0,
		fileCount: 1,
		counts: { linked: 0, unassociated: 1, unknown: 0 },
	}))
	const queries: URLSearchParams[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const { pathname, searchParams } = new URL(String(input))
			expect(pathname).toBe('/api/library/v1/folders')
			queries.push(searchParams)
			const offset = Number(searchParams.get('offset'))
			const limit = Number(searchParams.get('limit'))
			const sorted =
				searchParams.get('sort') === 'size' && searchParams.get('direction') === 'desc'
					? [...cachedFolders].reverse()
					: cachedFolders
			return Promise.resolve(
				Response.json({ folders: sorted.slice(offset, offset + limit), total: sorted.length } satisfies LibraryFolderPage)
			)
		})
	)
	const rowsPerPage = () => screen.getByLabelText('Rows per page', { selector: 'button' })
	const filterButton = (label: string) =>
		within(screen.getByRole('group', { name: 'File filters' })).getByLabelText(label, { selector: 'button' })
	async function chooseFilter(label: string, option: string) {
		await waitFor(() => expect(filterButton(label)).toBeTruthy())
		fireEvent.keyDown(filterButton(label), { key: 'Enter' })
		fireEvent.click(await screen.findByRole('option', { name: option }))
		await waitFor(() => expect(within(filterButton(label)).getByText(option)).toBeTruthy())
	}
	openFiles()

	await screen.findByText('Film 01')
	const table = within(screen.getByRole('grid', { name: 'Library folders' }))
	const expectQuery = (sort: string, direction: string, offset: string, limit: string) =>
		waitFor(() => {
			const latest = queries[queries.length - 1]
			expect(Object.fromEntries(latest)).toMatchObject({ sort, direction, offset, limit })
		})
	expect(screen.getByText('Includes stale file records')).toBeTruthy()
	expect(screen.getAllByRole('row')[1].querySelector('time')?.dateTime).toBe(modifiedAt)
	expect(screen.queryByRole('combobox', { name: 'Sort' })).toBeNull()
	const filesColumn = table.getByRole('columnheader', { name: 'Files' })
	const queryCountBeforeClick = queries.length
	fireEvent.click(filesColumn)
	expect(filesColumn.getAttribute('aria-sort')).toBeNull()
	expect(queries).toHaveLength(queryCountBeforeClick)
	expect(within(rowsPerPage()).getByText('auto')).toBeTruthy()
	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: '50' }))
	await expectQuery('path', 'asc', '0', '50')
	await screen.findByText('Film 50')

	fireEvent.click(await screen.findByRole('button', { name: 'next page button' }))
	await screen.findByText('Film 51')
	await expectQuery('path', 'asc', '50', '50')

	fireEvent.click(table.getByRole('columnheader', { name: 'Size' }))
	await expectQuery('size', 'asc', '0', '50')
	fireEvent.click(table.getByRole('columnheader', { name: 'Size' }))
	await expectQuery('size', 'desc', '0', '50')
	await screen.findByText('Film 61')
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	await expectQuery('size', 'desc', '50', '50')
	await screen.findByText('Film 11')

	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: '5' }))
	await expectQuery('size', 'desc', '0', '5')
	await waitFor(() => expect(table.getAllByRole('rowheader')).toHaveLength(5))
	expect(table.queryByText('Film 56')).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	await expectQuery('size', 'desc', '5', '5')
	await screen.findByText('Film 56')

	fireEvent.click(table.getByRole('columnheader', { name: 'Modified' }))
	await expectQuery('modified', 'asc', '0', '5')
	fireEvent.click(table.getByRole('columnheader', { name: 'Links' }))
	await expectQuery('association', 'asc', '0', '5')
	fireEvent.click(table.getByRole('columnheader', { name: 'Links' }))
	await expectQuery('association', 'desc', '0', '5')
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	await expectQuery('association', 'desc', '5', '5')

	const query = '/^Film 0[12]\\.mkv$'
	const savedRequest = {
		root: 'movies',
		type: 'video',
		association: 'mixed',
		q: query,
		sort: 'association',
		direction: 'desc',
		offset: '0',
		limit: '5',
	}
	await chooseFilter('Library root', 'Movies')
	await chooseFilter('File type', 'Video')
	await chooseFilter('Torrent association', 'Mixed')
	fireEvent.change(screen.getByRole('textbox', { name: 'Search files' }), { target: { value: query } })
	await waitFor(() => expect(Object.fromEntries(queries[queries.length - 1])).toMatchObject(savedRequest))

	const queryCount = queries.length
	cleanup()
	openFiles()
	await screen.findByText('Film 01')
	expect(queries.length).toBeGreaterThan(queryCount)
	expect(Object.fromEntries(queries[queryCount])).toMatchObject(savedRequest)
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search files' }).value).toBe(query)
	expect(within(filterButton('Library root')).getByText('Movies')).toBeTruthy()
	expect(within(filterButton('File type')).getByText('Video')).toBeTruthy()
	expect(within(filterButton('Torrent association')).getByText('Mixed')).toBeTruthy()
	expect(within(rowsPerPage()).getByText('5')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
	await waitFor(() =>
		expect(Object.fromEntries(queries[queries.length - 1])).toEqual({ ...savedRequest, root: 'all', type: 'all', association: 'all' })
	)
	expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull()
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search files' }).value).toBe(query)
})

test('loads All folders in one request, restores it on remount and leaves folder children lazy', async () => {
	localStorage.setItem('library.rowsPerPage.files', JSON.stringify('5'))
	const folders = Array.from({ length: 7 }, (_, index) => ({ ...showFolder, path: `Example Show ${index + 1}` }))
	const listing = vi.fn<(query: { offset: string | null; limit: string | null }) => void>()
	const children = vi.fn<(query: Record<string, string>) => void>()
	const last = folders[6]
	const child: LibraryFile = {
		root: last.root,
		path: `${last.path}/Episode.mkv`,
		size: 1_000,
		modifiedAt,
		association: 'unassociated',
		stale: false,
		torrents: [],
	}
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const { pathname, searchParams } = new URL(String(input))
			if (pathname === '/api/library/v1/folders/children') {
				children(Object.fromEntries(searchParams))
				return Promise.resolve(Response.json({ entries: [{ kind: 'file', file: child }], total: 1 }))
			}
			expect(pathname).toBe('/api/library/v1/folders')
			const limit = searchParams.get('limit')
			const offset = searchParams.get('offset')
			listing({ offset, limit })
			const start = Number(offset)
			const end = limit === 'all' ? undefined : start + Number(limit)
			return Promise.resolve(Response.json({ folders: folders.slice(start, end), total: folders.length }))
		})
	)
	const rowsPerPage = () => screen.getByLabelText('Rows per page', { selector: 'button' })
	const table = () => within(screen.getByRole('grid', { name: 'Library folders' }))
	const visibleFolders = () =>
		table()
			.getAllByRole('rowheader')
			.map(({ textContent }) => textContent)
	openFiles()
	await screen.findByText(folders[0].path)
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	await screen.findByText(last.path)
	expect(listing).toHaveBeenLastCalledWith({ limit: '5', offset: '5' })

	listing.mockClear()
	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: 'All' }))
	await waitFor(() => expect(visibleFolders()).toEqual(folders.map(({ path }) => path)))
	expect(listing).toHaveBeenCalledExactlyOnceWith({ limit: 'all', offset: '0' })
	expect(screen.queryByRole('navigation', { name: 'Library folders pages' })).toBeNull()
	expect(within(rowsPerPage()).getByText('All')).toBeTruthy()
	expect(children).not.toHaveBeenCalled()
	expect(localStorage.getItem('library.rowsPerPage.files')).toBe(JSON.stringify('all'))

	cleanup()
	listing.mockClear()
	openFiles()
	await screen.findByText(last.path)
	expect(listing).toHaveBeenCalledExactlyOnceWith({ limit: 'all', offset: '0' })
	expect(screen.queryByRole('button', { name: 'next page button' })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: `Expand /tvshows/${last.path}` }))
	expect(await screen.findByText('Episode.mkv')).toBeTruthy()
	expect(children).toHaveBeenCalledExactlyOnceWith({ root: last.root, path: last.path, limit: '50', offset: '0' })

	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: '5' }))
	await screen.findByRole('navigation', { name: 'Library folders pages' })
	await waitFor(() => expect(visibleFolders()).toEqual(folders.slice(0, 5).map(({ path }) => path)))
	expect(listing).toHaveBeenLastCalledWith({ limit: '5', offset: '0' })
})

test('opens the Library torrent search drawer for a folder', async () => {
	const rootLevel: LibraryFolder = { ...showFolder, root: 'movies', path: '', stale: true }
	const search = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, options) => {
			const { pathname } = new URL(String(input))
			if (pathname === '/api/library/v1/folders') {
				return Promise.resolve(Response.json({ folders: [showFolder, rootLevel], total: 2 }))
			}
			if (pathname === '/api/library/v1/media/tracker-search-options') {
				return Promise.resolve(Response.json({ query: 'Example Show', criteria: {}, trackers: ['Aither'], trackerCriteria: [] }))
			}
			expect(pathname).toBe('/api/library/v1/media/tracker-search')
			expect(options?.method).toBe('POST')
			search(JSON.parse(String(options?.body)))
			return Promise.resolve(Response.json({ targetLabel: 'Example Show', releases: [], errors: [] }))
		})
	)
	openFiles()

	const row = (await screen.findByText('Example Show')).closest('tr') as HTMLTableRowElement
	const table = within(screen.getByRole('grid', { name: 'Library folders' }))
	expect(table.getByRole('columnheader', { name: 'Name' }).classList.contains('w-px')).toBe(false)
	for (const name of ['Files', 'Size', 'Modified', 'Links', 'Actions']) {
		const { classList } = table.getByRole('columnheader', { name })
		expect(classList.contains('w-px')).toBe(true)
		expect(classList.contains('whitespace-nowrap')).toBe(true)
	}
	expect(within(row).queryByText('/tvshows/Example Show')).toBeNull()
	expect(within(row).queryByText('3 files')).toBeNull()
	expect(within(row).getByRole('gridcell', { name: '3' })).toBeTruthy()
	expect(within(row).getByText('3 kB')).toBeTruthy()
	expect(within(row).getByText('Mixed')).toBeTruthy()
	const counts = within(within(row).getByRole('list', { name: 'Association breakdown' })).getAllByRole('listitem')
	expect(counts).toHaveLength(3)
	for (const [index, association] of ['linked', 'unassociated', 'unknown'].entries()) {
		const count = within(counts[index])
		expect(count.getByText('1')).toBeTruthy()
		expect(count.getByText(`1 ${association}`).classList.contains('sr-only')).toBe(true)
	}
	const rootRow = (await screen.findByText('Root files (Movies)')).closest('tr') as HTMLTableRowElement
	expect(within(rootRow).queryByText('/movies')).toBeNull()
	expect(within(rootRow).getByText('Mixed').classList.contains('sr-only')).toBe(false)
	expect(within(rootRow).getByText('Mixed (last known)').classList.contains('sr-only')).toBe(true)

	fireEvent.click(within(row).getByRole('button', { name: 'Search trackers for /tvshows/Example Show' }))
	const dialog = within(await screen.findByRole('dialog'))
	expect(dialog.getByText('Find torrents')).toBeTruthy()
	const submit = dialog.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(submit.disabled).toBe(false))
	expect(dialog.getByLabelText<HTMLInputElement>('Tracker search query').value).toBe('Example Show')
	expect(search).not.toHaveBeenCalled()
	fireEvent.click(submit)
	expect(await dialog.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenCalledExactlyOnceWith({
		target: { kind: 'folder', root: 'tvshows', path: 'Example Show', normalizeLocation: true },
		query: 'Example Show',
		criteria: {},
	})
})

test('expands, paginates, and reuses cached folder branches recursively', async () => {
	const requests: URLSearchParams[] = []
	const season = { ...showFolder, path: `${showFolder.path}/Season 1`, fileCount: 52 }
	const extras = { ...showFolder, path: `${season.path}/Extras`, fileCount: 1 }
	const files: LibraryFile[] = Array.from({ length: 51 }, (_, index) => ({
		root: showFolder.root,
		path: `${season.path}/Episode ${String(index + 1).padStart(2, '0')}.mkv`,
		size: 1_000,
		modifiedAt,
		association: index === 0 ? 'linked' : 'unassociated',
		stale: false,
		mediaInfo: index === 0 ? { videoCodecs: ['AV1'], hdr: ['HDR10+'], audio: ['en'], subtitles: ['fr'] } : undefined,
		torrents:
			index === 0
				? [{ hash: 'a'.repeat(40), index: 0, name: 'Example Show S01E01', progress: 1, priority: 1, evidence: 'path' }]
				: [],
	}))
	const folder: LibraryFolder = {
		...showFolder,
		fileCount: season.fileCount,
		size: season.fileCount * 1_000,
		counts: { linked: 1, unassociated: 51, unknown: 0 },
	}
	const bonus = { ...files[1], path: `${extras.path}/Episode 01.mkv` }
	const childEntries = new Map<string, LibraryFolderChild[]>([
		[folder.path, [{ kind: 'folder', folder: season }]],
		[season.path, [{ kind: 'folder', folder: extras }, ...files.map((file) => ({ kind: 'file' as const, file }))]],
		[extras.path, [{ kind: 'file', file: bonus }]],
	])
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const { pathname, searchParams } = new URL(String(input))
			if (pathname === '/api/library/v1/folders') {
				return Promise.resolve(Response.json({ folders: [folder], total: 1 }))
			}
			expect(pathname).toBe('/api/library/v1/folders/children')
			requests.push(searchParams)
			const offset = Number(searchParams.get('offset'))
			const limit = Number(searchParams.get('limit'))
			const entries = childEntries.get(searchParams.get('path') ?? '')
			if (!entries) {
				throw new Error('Unexpected folder')
			}
			return Promise.resolve(Response.json({ entries: entries.slice(offset, offset + limit), total: entries.length }))
		})
	)
	openFiles()

	const expandShow = await screen.findByRole('button', { name: 'Expand /tvshows/Example Show' })
	expect(expandShow.querySelector('svg')?.getAttribute('width')).toBe('16')
	expect(expandShow.getAttribute('aria-expanded')).toBe('false')
	expect(requests).toHaveLength(0)
	fireEvent.click(expandShow)
	expect(screen.getByRole('button', { name: 'Collapse /tvshows/Example Show' }).getAttribute('aria-expanded')).toBe('true')
	const expandSeason = await screen.findByRole('button', { name: 'Expand /tvshows/Example Show/Season 1' })
	expect(requests).toHaveLength(1)
	expect(within(expandSeason.closest('tr') as HTMLTableRowElement).getByRole('gridcell', { name: '52' })).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Delete indexed files in /tvshows/Example Show/Season 1' })).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Search trackers for /tvshows/Example Show/Season 1' })).toBeTruthy()
	expect(screen.queryByText('Episode 01.mkv')).toBeNull()
	fireEvent.click(expandSeason)

	const first = within((await screen.findByText('Episode 01.mkv')).closest('tr') as HTMLTableRowElement)
	const location = '/tvshows/Example Show/Season 1/Episode 01.mkv'
	expect(first.queryByText(location)).toBeNull()
	const viewLinks = first.getByRole('button', { name: `View 1 torrent link for ${location}` })
	expect(viewLinks.getAttribute('aria-description')).toBe('Linked')
	expect(viewLinks.getAttribute('aria-haspopup')).toBe('dialog')
	expect(within(first.getByRole('list', { name: 'Video formats' })).getByText('AV1')).toBeTruthy()
	expect(within(first.getByRole('list', { name: 'Video formats' })).getByText('HDR10+')).toBeTruthy()
	expect(within(first.getByRole('list', { name: 'Audio languages' })).getByText('EN')).toBeTruthy()
	expect(within(first.getByRole('list', { name: 'Subtitle languages' })).getByText('🇫🇷')).toBeTruthy()
	expect(first.queryByText('Example Show S01E01')).toBeNull()
	fireEvent.click(viewLinks)
	const drawer = within(await screen.findByRole('dialog'))
	expect(drawer.getByText('Linked torrents')).toBeTruthy()
	expect(drawer.getByText(location)).toBeTruthy()
	const links = within(drawer.getByRole('list', { name: 'Torrent links for Example Show/Season 1/Episode 01.mkv' }))
	expect(links.getByText('Example Show S01E01')).toBeTruthy()
	expect(links.getByText('a'.repeat(40))).toBeTruthy()
	expect(links.getByText('Path match')).toBeTruthy()
	expect(links.getByText('Complete').classList.contains('sr-only')).toBe(true)
	expect(links.getByText('100%')).toBeTruthy()
	expect(first.queryByText('Example Show S01E01')).toBeNull()
	fireEvent.click(drawer.getByText('Close'))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	const unlinked = within((await screen.findByText('Episode 02.mkv')).closest('tr') as HTMLTableRowElement)
	const unlinkedStatus = within(unlinked.getByRole('gridcell', { name: 'Unassociated' }))
	expect(unlinkedStatus.getByText('Unlinked')).toBeTruthy()
	expect(unlinkedStatus.queryByRole('button')).toBeNull()
	expect(Object.fromEntries(requests[0])).toEqual({ root: folder.root, path: folder.path, offset: '0', limit: '50' })
	expect(Object.fromEntries(requests[1])).toEqual({ root: season.root, path: season.path, offset: '0', limit: '50' })

	expect(first.queryByRole('checkbox')).toBeNull()
	expect(screen.getByRole('button', { name: 'Load more items in /tvshows/Example Show/Season 1' })).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Expand /tvshows/Example Show/Season 1/Extras' }))
	await waitFor(() => expect(screen.getAllByText('Episode 01.mkv')).toHaveLength(2))
	expect(Object.fromEntries(requests[2])).toEqual({ root: extras.root, path: extras.path, offset: '0', limit: '50' })

	fireEvent.click(screen.getByRole('button', { name: 'Collapse /tvshows/Example Show' }))
	expect(screen.queryByText('Episode 01.mkv')).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Expand /tvshows/Example Show' }))
	expect(screen.getAllByText('Episode 01.mkv')).toHaveLength(2)
	expect(requests).toHaveLength(3)

	fireEvent.click(screen.getByRole('button', { name: 'Load more items in /tvshows/Example Show/Season 1' }))
	expect(await screen.findByText('Episode 51.mkv')).toBeTruthy()
	expect(screen.getAllByText('Episode 01.mkv')).toHaveLength(2)
	expect(Object.fromEntries(requests[3])).toEqual({ root: season.root, path: season.path, offset: '50', limit: '50' })
	expect(screen.getByText('1 folder')).toBeTruthy()
})

test('reviews exact files before confirming a deletion and reloads the folder list after a partial result', async () => {
	const confirmDelete = vi.fn()
	const files = ['Season 1/Episode 1.mkv', 'Season 2/Episode 1.mkv', 'Extras/Episode 3.srt'].map((name, index) => ({
		path: `${showFolder.path}/${name}`,
		size: 1_000,
		association: index === 0 ? 'linked' : 'unassociated',
	}))
	const failedPath = files[2].path
	let groups = [showFolder]
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, options) => {
			const { pathname } = new URL(String(input))
			if (pathname === '/api/library/v1/folders') {
				return Promise.resolve(Response.json({ folders: groups, total: groups.length }))
			}
			expect(options?.method).toBe('POST')
			if (pathname === '/api/library/v1/folders/delete-preview') {
				expect(JSON.parse(String(options?.body))).toEqual({ root: 'tvshows', path: showFolder.path })
				return Promise.resolve(Response.json({ id: 'preview-1', root: 'tvshows', path: showFolder.path, files }))
			}
			expect(pathname).toBe('/api/library/v1/folders/delete')
			confirmDelete(JSON.parse(String(options?.body)))
			groups = [
				{
					...showFolder,
					fileCount: 1,
					size: 1_000,
					counts: { linked: 0, unassociated: 1, unknown: 0 },
					association: 'unassociated',
				},
			]
			return Promise.resolve(Response.json({ deleted: 2, errors: [{ path: failedPath, message: 'File changed' }] }))
		})
	)
	openFiles()
	const deleteButton = () => screen.findByRole('button', { name: 'Delete indexed files in /tvshows/Example Show' })

	fireEvent.click(await deleteButton())
	const first = within(await screen.findByRole('dialog'))
	await first.findByText('/tvshows/Example Show/Season 1/Episode 1.mkv')
	expect(first.getByText('/tvshows/Example Show/Season 2/Episode 1.mkv')).toBeTruthy()
	expect(first.getByText('Permanently delete 3 indexed files in this group.')).toBeTruthy()
	expect(first.getByRole('list', { name: 'Files to delete' }).children).toHaveLength(3)
	expect(confirmDelete).not.toHaveBeenCalled()
	fireEvent.click(first.getByRole('button', { name: 'Cancel' }))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	expect(confirmDelete).not.toHaveBeenCalled()

	fireEvent.click(await deleteButton())
	const second = within(await screen.findByRole('dialog'))
	fireEvent.click(await second.findByRole('button', { name: 'Delete files' }))
	expect(await second.findByText('File changed')).toBeTruthy()
	expect(confirmDelete).toHaveBeenCalledExactlyOnceWith({ id: 'preview-1' })
	fireEvent.click(second.getByText('Close'))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	expect(await screen.findByText('Deleted 2 files.')).toBeTruthy()
	const row = within((await deleteButton()).closest('tr') as HTMLTableRowElement)
	expect(await row.findByRole('gridcell', { name: '1' })).toBeTruthy()
})

test('searches and deletes an individual file without targeting its folder or sibling', async () => {
	localStorage.setItem('library.trackerPattern.file-tracker-releases', JSON.stringify('/^other file$/'))
	const file: LibraryFile = {
		root: showFolder.root,
		path: `${showFolder.path}/Episode 1.mkv`,
		size: 1_000,
		modifiedAt,
		association: 'linked',
		stale: false,
		torrents: [],
	}
	const sibling = { ...file, path: `${showFolder.path}/Episode 2.mkv` }
	const target = { kind: 'file', root: file.root, path: file.path }
	const search = vi.fn()
	const preview = vi.fn()
	const remove = vi.fn()
	let files = [file, sibling]
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, options) => {
			const { pathname } = new URL(String(input))
			switch (pathname) {
				case '/api/library/v1/folders':
					return Promise.resolve(Response.json({ folders: [{ ...showFolder, fileCount: files.length }], total: 1 }))
				case '/api/library/v1/folders/children':
					return Promise.resolve(Response.json({ entries: files.map((file) => ({ kind: 'file', file })), total: files.length }))
				case '/api/library/v1/media/tracker-search-options':
					return Promise.resolve(Response.json({ query: 'Episode 1', criteria: {}, trackers: ['Aither'], trackerCriteria: [] }))
				case '/api/library/v1/media/tracker-search': {
					search(JSON.parse(String(options?.body)))
					return Promise.resolve(Response.json({ targetLabel: 'Episode 1', releases: [], errors: [] }))
				}
				case '/api/library/v1/folders/delete-preview': {
					preview(JSON.parse(String(options?.body)))
					return Promise.resolve(Response.json({ ...target, id: 'preview-1', files: [file] }))
				}
				case '/api/library/v1/folders/delete': {
					remove(JSON.parse(String(options?.body)))
					files = [sibling]
					return Promise.resolve(Response.json({ deleted: 1, errors: [] }))
				}
				default:
					throw new Error(`Unexpected request ${pathname}`)
			}
		})
	)
	openFiles()
	fireEvent.click(await screen.findByRole('button', { name: 'Expand /tvshows/Example Show' }))
	const row = within((await screen.findByText('Episode 1.mkv')).closest('tr') as HTMLTableRowElement)
	const location = `/${file.root}/${file.path}`

	fireEvent.click(row.getByRole('button', { name: `Search trackers for ${location}` }))
	const trackerDialog = within(await screen.findByRole('dialog'))
	const trackerTarget = { ...target, normalizeLocation: true }
	const query = trackerDialog.getByLabelText<HTMLInputElement>('Tracker search query')
	const submit = trackerDialog.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(submit.disabled).toBe(false))
	expect(query.value).toBe('Episode 1')
	expect(search).not.toHaveBeenCalled()

	fireEvent.click(submit)
	expect(await trackerDialog.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenCalledExactlyOnceWith({ target: trackerTarget, query: 'Episode 1', criteria: {} })

	fireEvent.change(query, { target: { value: 'Episode 1 1080p' } })
	fireEvent.click(submit)
	await waitFor(() => expect(search).toHaveBeenLastCalledWith({ target: trackerTarget, query: 'Episode 1 1080p', criteria: {} }))
	fireEvent.click(trackerDialog.getByRole('button', { name: 'Close' }))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

	fireEvent.click(row.getByRole('button', { name: `Delete indexed file ${location}` }))
	const deleteDialog = within(await screen.findByRole('dialog'))
	expect(await deleteDialog.findByText('Permanently delete this indexed file?')).toBeTruthy()
	expect(deleteDialog.getByText('This file is linked to a torrent.')).toBeTruthy()
	const listed = within(deleteDialog.getByRole('list', { name: 'Files to delete' })).getAllByRole('listitem')
	expect(listed.map((item) => item.textContent)).toEqual([location])
	expect(preview).toHaveBeenCalledExactlyOnceWith(target)
	expect(remove).not.toHaveBeenCalled()
	fireEvent.click(deleteDialog.getByRole('button', { name: 'Delete file' }))
	await screen.findByText('Deleted 1 file.')
	expect(remove).toHaveBeenCalledExactlyOnceWith({ id: 'preview-1' })
	expect(await screen.findByText('Episode 2.mkv')).toBeTruthy()
	expect(screen.queryByText('Episode 1.mkv')).toBeNull()
})
