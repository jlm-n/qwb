import { AboutPage } from '@/pages/about'
import { LibraryFilesPage } from '@/pages/library-files'
import type { LibraryRefreshSource, LibraryScanProgress, LibraryStatus } from '@/types/library-inventory'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryLayout, LibraryTablePage, useLibraryRefreshes } from './LibraryLayout.tsx'

const previousTime = '2026-12-03T10:00:00.000Z'
const nextTime = '2026-12-03T11:00:00.000Z'
const tmdbNotice = 'This product uses the TMDB API but is not endorsed or certified by TMDB.'

function fixtureStatus(): LibraryStatus {
	return {
		scanning: false,
		lastScanAt: previousTime,
		roots: [],
		torrentInventory: 'ready',
		providers: { tmdb: true, tvdb: true },
		refreshes: {
			filesystem: { lastRefreshedAt: previousTime, running: false, stale: false, error: null },
			movies: { lastRefreshedAt: previousTime, running: false, stale: false, error: null },
			tvshows: { lastRefreshedAt: previousTime, running: false, stale: true, error: null },
			torrents: { lastRefreshedAt: previousTime, running: false, stale: true, error: 'qBittorrent was unreachable.' },
			tvdb: { lastRefreshedAt: previousTime, running: false, stale: false, error: null },
			tmdb: { lastRefreshedAt: previousTime, running: false, stale: false, error: null },
			metadata: { lastRefreshedAt: null, running: false, stale: true, error: null },
		},
	}
}

function FixturePage({ title }: { title?: string }) {
	const { revision } = useLibraryRefreshes()
	const contents = (
		<>
			{title && <h1>{title}</h1>}
			<input aria-label={title ? 'Search movie files' : 'Search files'} />
			<p>Data revision {revision}</p>
		</>
	)
	return title ? (
		contents
	) : (
		<LibraryTablePage title="Files" label="Library inventory">
			{contents}
		</LibraryTablePage>
	)
}

function showLayout(url = '/library/files', files = <FixturePage />) {
	return render(
		<MemoryRouter initialEntries={[url]}>
			<Routes>
				<Route element={<LibraryLayout />}>
					<Route index={true} element={<FixturePage />} />
					<Route path="about" element={<AboutPage />} />
					<Route path="library/files" element={files} />
					<Route path="library/movies/:key" element={<FixturePage title="Fixture Film (2026)" />} />
					<Route path="library/youtube" element={<FixturePage title="YouTube" />} />
					<Route path="library/youtube/:id" element={<FixturePage title="Fixture channel" />} />
				</Route>
			</Routes>
		</MemoryRouter>
	)
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test.each([
	['/library/youtube', 'YouTube'],
	['/library/youtube/1', 'Fixture channel'],
])('opens %s independently of the movie and TV library API', async (path, title) => {
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 })))
	showLayout(path)
	expect(await screen.findByRole('heading', { name: title })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Library refresh' })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'QWB navigation' }))
	expect(screen.getByRole('link', { name: 'YouTube' }).getAttribute('href')).toBe('/library/youtube')
})

test('keeps global search in the header and local filters in the view across routes', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(fixtureStatus())))
	)
	showLayout('/library/movies/tmdb_42')
	const header = within(screen.getByRole('banner'))
	const logo = header.getByRole('button', { name: 'QWB navigation' })
	expect(logo.getAttribute('aria-expanded')).toBe('false')
	const search = header.getByRole('combobox', { name: 'Search QWB' })
	const detailSearch = await within(screen.getByRole('main')).findByRole('textbox', { name: 'Search movie files' })
	const refresh = header.getByRole('button', { name: 'Library refresh' })
	expect(logo.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(search.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	expect(header.queryByRole('textbox')).toBeNull()
	expect(detailSearch).toBeTruthy()
	expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull()
	fireEvent.click(logo)
	const navigation = header.getByRole('navigation', { name: 'QWB views' })
	const torrentGroup = within(navigation).getByRole('region', { name: 'qBittorrent' })
	expect(within(torrentGroup).getByRole('link', { name: 'Monitoring' }).getAttribute('href')).toBe('/monitoring')
	expect(within(torrentGroup).getByRole('link', { name: 'Add history' }).getAttribute('href')).toBe('/library/add-history')
	expect(within(navigation).queryByRole('link', { name: 'Cross-seed' })).toBeNull()
	for (const link of within(navigation).getAllByRole('link')) {
		expect(link.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
	}
	const files = await within(navigation).findByRole('link', { name: 'Files' })
	expect(await screen.findAllByRole('heading', { level: 1 })).toHaveLength(1)
	expect(within(screen.getByRole('main')).getByRole('heading', { name: 'Fixture Film (2026)', level: 1 })).toBeTruthy()
	expect(header.queryByRole('heading', { level: 1 })).toBeNull()
	fireEvent.click(files)
	expect(await screen.findByRole('heading', { name: 'Files' })).toBeTruthy()
	expect(within(screen.getByRole('main')).getByRole('textbox', { name: 'Search files' })).toBeTruthy()
	expect(header.getByRole('combobox', { name: 'Search QWB' })).toBe(search)
	expect(screen.queryByRole('textbox', { name: 'Search movie files' })).toBeNull()
	expect(logo.getAttribute('aria-expanded')).toBe('false')
})

test('shows provider credits only on the About page linked from the logo menu', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(fixtureStatus())))
	)
	showLayout()
	await screen.findByRole('textbox', { name: 'Search files' })
	expect(screen.queryByText(tmdbNotice)).toBeNull()
	expect(screen.queryByRole('link', { name: 'TV metadata from TheTVDB' })).toBeNull()

	const logo = screen.getByRole('button', { name: 'QWB navigation' })
	fireEvent.click(logo)
	fireEvent.click(screen.getByRole('link', { name: 'About' }))
	expect(await screen.findAllByRole('heading', { level: 1 })).toHaveLength(1)
	expect(screen.getByRole('heading', { name: 'About QWB', level: 1 })).toBeTruthy()
	expect(screen.getByRole('combobox', { name: 'Search QWB' })).toBeTruthy()
	const credits = within(screen.getByRole('region', { name: 'Metadata credits' }))
	expect(credits.getByText(tmdbNotice)).toBeTruthy()
	expect(credits.getByRole('link', { name: 'The Movie Database' }).getAttribute('href')).toBe('https://www.themoviedb.org')
	expect(credits.getByRole('link', { name: 'TV metadata from TheTVDB' }).getAttribute('href')).toBe('https://www.thetvdb.com')

	fireEvent.click(logo)
	fireEvent.click(screen.getByRole('link', { name: 'Files' }))
	await screen.findByRole('textbox', { name: 'Search files' })
	expect(screen.queryByText(tmdbNotice)).toBeNull()
})

test('opens About from the logo menu when the library API is unavailable', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })))
	)
	showLayout()
	await screen.findByText('The library API is unavailable. The Torrents view can still connect to qBittorrent.')
	fireEvent.click(screen.getByRole('button', { name: 'QWB navigation' }))
	expect(screen.queryByRole('link', { name: 'Add history' })).toBeNull()
	fireEvent.click(screen.getByRole('link', { name: 'About' }))
	expect(await screen.findByText(tmdbNotice)).toBeTruthy()
})

test('shows independent metadata progress after closing the refresh menu', async () => {
	const initial = fixtureStatus()
	const refreshes = initial.refreshes
	if (!(refreshes?.tvdb && refreshes.tmdb)) {
		throw new Error('Missing fixture provider refresh states')
	}
	const tvdb = { ...refreshes.tvdb, running: true, metadataProgress: { processed: 2, total: 4, failed: 1 } }
	const tmdb = { ...refreshes.tmdb, running: true }
	let current = { ...initial, refreshes: { ...refreshes, tvdb, tmdb } }
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(current)))
	)
	showLayout()
	const progress = within(await screen.findByRole('region', { name: 'Metadata refresh progress' }))
	expect(progress.getByRole('progressbar', { name: 'Refresh TVDB metadata progress' }).getAttribute('aria-valuenow')).toBe('2')
	expect(progress.getByText('2 of 4 items · 1 failed')).toBeTruthy()
	expect(progress.getByRole('progressbar', { name: 'Refresh TMDB metadata progress' }).hasAttribute('aria-valuenow')).toBe(false)

	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const menu = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	expect(menu.getByRole('progressbar', { name: 'Refresh TVDB metadata progress' }).getAttribute('aria-valuemax')).toBe('4')
	const tvdbAction = menu.getByRole('button', { name: 'Refresh TVDB metadata' })
	tvdbAction.focus()
	fireEvent.keyDown(tvdbAction, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull())
	expect(progress.getByRole('progressbar', { name: 'Refresh TVDB metadata progress' })).toBeTruthy()

	current = { ...current, refreshes: { ...current.refreshes, tvdb: { ...tvdb, running: false } } }
	await waitFor(() => expect(progress.queryByRole('progressbar', { name: 'Refresh TVDB metadata progress' })).toBeNull(), {
		timeout: 2_000,
	})
	expect(progress.getByRole('progressbar', { name: 'Refresh TMDB metadata progress' })).toBeTruthy()
})

test('uses the accepted metadata job status while waiting for the first poll', async () => {
	const initial = fixtureStatus()
	const refreshes = initial.refreshes
	if (!refreshes?.tmdb) {
		throw new Error('Missing fixture TMDB refresh state')
	}
	const running = {
		...initial,
		refreshes: { ...refreshes, tmdb: { ...refreshes.tmdb, running: true, metadataProgress: { processed: 0, total: 4, failed: 0 } } },
	}
	const pendingPoll = new Promise<Response>(() => {
		// Keep the first poll unresolved to exercise the 202 response on its own.
	})
	let started = false
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((_input, request) => {
			if (request?.method === 'POST') {
				started = true
				return Promise.resolve(Response.json(running, { status: 202 }))
			}
			return started ? pendingPoll : Promise.resolve(Response.json(initial))
		})
	)
	showLayout()
	fireEvent.click(await screen.findByRole('button', { name: 'Library refresh' }))
	const menu = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	const tmdbAction = menu.getByRole('button', { name: 'Refresh TMDB metadata' })
	tmdbAction.focus()
	fireEvent.click(tmdbAction)
	fireEvent.keyDown(tmdbAction, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull())
	const progress = within(await screen.findByRole('region', { name: 'Metadata refresh progress' }))
	expect(progress.getByRole('progressbar', { name: 'Refresh TMDB metadata progress' }).getAttribute('aria-valuemax')).toBe('4')
})

test.each([
	{ page: '/library/files', label: 'Library scan progress' },
	{ page: '/library/movies/tmdb_42', label: 'qBittorrent inventory progress' },
])('shows qBittorrent inventory progress on $page before and after the torrent count arrives', async ({ page, label }) => {
	const initial = fixtureStatus()
	const refreshes = initial.refreshes
	if (!refreshes) {
		throw new Error('Missing fixture refresh states')
	}
	const reading: LibraryScanProgress = { phase: 'reading-torrents', filesFound: 0, torrentFilesChecked: 0, torrentFilesTotal: 0 }
	let current: LibraryStatus = {
		...initial,
		scanning: true,
		progress: reading,
		refreshes: { ...refreshes, torrents: { ...refreshes.torrents, running: true, progress: reading } },
	}
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const isFolders = new URL(String(input), document.baseURI).pathname.endsWith('/folders')
			return Promise.resolve(Response.json(isFolders ? { folders: [], total: 0 } : current))
		})
	)
	showLayout(page, <LibraryFilesPage />)
	const bar = await screen.findByRole('progressbar', { name: label })
	expect(bar.hasAttribute('aria-valuenow')).toBe(false)
	expect(screen.queryByText('0 files found')).toBeNull()
	const progress = { ...reading, torrentsRead: 2, torrentsTotal: 5 }
	current = { ...current, progress, refreshes: { ...refreshes, torrents: { ...refreshes.torrents, running: true, progress } } }
	await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('2'), { timeout: 2_000 })
	expect(bar.getAttribute('aria-valuemax')).toBe('5')
	expect(screen.getByText('2 of 5 torrents checked')).toBeTruthy()
	expect(screen.getAllByRole('progressbar')).toHaveLength(1)
	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const menu = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	expect(menu.getByRole('progressbar', { name: 'Refresh torrent state progress' }).getAttribute('aria-valuenow')).toBe('2')
	const torrentAction = menu.getByRole('button', { name: 'Refresh torrent state' })
	torrentAction.focus()
	fireEvent.keyDown(torrentAction, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull())
	current = initial
	await waitFor(() => expect(screen.queryByRole('progressbar', { name: label })).toBeNull(), { timeout: 2_000 })
})

test.each([
	{ source: 'movies', label: 'Refresh movie files', path: 'filesystem/movies' },
	{ source: 'tvshows', label: 'Refresh TV show files', path: 'filesystem/tvshows' },
	{ source: 'torrents', label: 'Refresh torrent state', path: 'torrents' },
	{ source: 'tvdb', label: 'Refresh TVDB metadata', path: 'metadata/tvdb' },
	{ source: 'tmdb', label: 'Refresh TMDB metadata', path: 'metadata/tmdb' },
] satisfies { source: LibraryRefreshSource; label: string; path: string }[])(
	'refreshes only $source and updates its persisted timestamp',
	async ({ source, label, path }) => {
		const initial = fixtureStatus()
		const finished = fixtureStatus()
		const records = finished.refreshes
		if (!records) {
			throw new Error('Missing fixture refresh state')
		}
		records[source] = { running: false, lastRefreshedAt: nextTime, stale: false, error: null }
		let current = initial
		const requests = vi.fn<typeof fetch>().mockImplementation((_input, request) => {
			if (request?.method === 'POST') {
				current = finished
			}
			return Promise.resolve(Response.json(current))
		})
		vi.stubGlobal('fetch', requests)
		showLayout()
		const header = within(screen.getByRole('banner'))
		fireEvent.click(await header.findByRole('button', { name: 'Library refresh' }))
		const controls = await screen.findByRole('region', { name: 'Library refresh actions' })
		expect(within(controls).queryByRole('button', { name: 'Refresh filesystem' })).toBeNull()
		expect(within(controls).queryByRole('button', { name: 'Refresh metadata' })).toBeNull()
		const torrentStatus = within(controls).getByRole('status', { name: 'Refresh torrent state status' })
		expect(within(torrentStatus).getByText('Stale data')).toBeTruthy()
		expect(torrentStatus.querySelector('time')?.dateTime).toBe(previousTime)
		expect(within(controls).getByText('qBittorrent was unreachable.')).toBeTruthy()
		expect(screen.getByText('Data revision 1')).toBeTruthy()
		fireEvent.click(within(controls).getByRole('button', { name: label }))
		const sourceStatus = within(controls).getByRole('status', { name: `${label} status` })
		await waitFor(() => expect(sourceStatus.querySelector('time')?.dateTime).toBe(nextTime))
		const otherFiles = source === 'movies' ? 'Refresh TV show files status' : 'Refresh movie files status'
		expect(within(controls).getByRole('status', { name: otherFiles }).querySelector('time')?.dateTime).toBe(previousTime)
		const otherProvider = source === 'tmdb' ? 'Refresh TVDB metadata status' : 'Refresh TMDB metadata status'
		expect(within(controls).getByRole('status', { name: otherProvider }).querySelector('time')?.dateTime).toBe(previousTime)
		expect(screen.getByRole('region', { name: 'Library refresh actions' })).toBe(controls)
		expect(screen.getByText('Data revision 2')).toBeTruthy()
		const posts = requests.mock.calls.filter(([, request]) => request?.method === 'POST')
		expect(posts.map(([url]) => new URL(String(url)).pathname)).toEqual([`/api/library/v1/refresh/${path}`])
	}
)
