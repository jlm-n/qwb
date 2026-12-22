import type { LibraryRefreshSource, LibraryStatus } from '@/types/library-inventory'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryRefreshControls } from './LibraryRefreshControls.tsx'

const lastRefreshedAt = '2026-12-03T10:00:00.000Z'
const fixtureStatus = {
	scanning: false,
	lastScanAt: lastRefreshedAt,
	roots: [],
	torrentInventory: 'ready',
	providers: { tmdb: true, tvdb: false },
	refreshes: {
		filesystem: { lastRefreshedAt, running: false, stale: false, error: null },
		torrents: { lastRefreshedAt, running: false, stale: true, error: 'qBittorrent was unreachable.' },
		metadata: { lastRefreshedAt: null, running: false, stale: true, error: null },
	},
} satisfies LibraryStatus
const providerStatus = {
	...fixtureStatus,
	refreshes: {
		...fixtureStatus.refreshes,
		tmdb: { lastRefreshedAt, running: false, stale: false, error: null },
		tvdb: { lastRefreshedAt: null, running: false, stale: true, error: null },
	},
} satisfies LibraryStatus

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('opens the source actions and keeps their refresh status visible while running', async () => {
	const refresh = vi.fn<(source: LibraryRefreshSource) => void>()
	const { rerender } = render(<LibraryRefreshControls status={fixtureStatus} actions={{}} onRefresh={refresh} />)
	const trigger = screen.getByRole('button', { name: 'Library refresh' })
	expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull()
	fireEvent.click(trigger)
	const panel = await screen.findByRole('region', { name: 'Library refresh actions' })
	const content = within(panel)
	expect(content.queryByRole('combobox', { name: 'TVDB metadata language' })).toBeNull()
	const source = within(content.getByRole('status', { name: 'Refresh torrent state status' }))
	expect(source.getByText('Stale data')).toBeTruthy()
	expect(source.getByText(new Date(lastRefreshedAt).toLocaleString()).getAttribute('dateTime')).toBe(lastRefreshedAt)
	expect(content.getByRole('alert').textContent).toBe('qBittorrent was unreachable.')
	expect(content.getByText('No saved refresh')).toBeTruthy()

	const action = content.getByRole('button', { name: 'Refresh torrent state' })
	action.focus()
	fireEvent.click(action)
	expect(refresh).toHaveBeenCalledExactlyOnceWith('torrents')
	rerender(<LibraryRefreshControls status={fixtureStatus} actions={{ torrents: { pending: true } }} onRefresh={refresh} />)
	expect(source.getByText('Refreshing…')).toBeTruthy()
	expect(action.getAttribute('aria-disabled')).toBe('true')
	expect(document.activeElement).toBe(action)
	fireEvent.click(action)
	expect(refresh).toHaveBeenCalledTimes(1)
	expect((content.getByRole('button', { name: 'Refresh filesystem' }) as HTMLButtonElement).disabled).toBe(false)

	fireEvent.keyDown(action, { key: 'Escape' })
	await waitFor(() => expect(screen.queryByRole('region', { name: 'Library refresh actions' })).toBeNull())
})

test('keeps TV show file refresh available while movie files are refreshing', async () => {
	const refresh = vi.fn<(source: LibraryRefreshSource) => void>()
	const status: LibraryStatus = {
		...fixtureStatus,
		refreshes: {
			...fixtureStatus.refreshes,
			movies: { lastRefreshedAt, running: true, stale: false, error: null },
			tvshows: { lastRefreshedAt: null, running: false, stale: true, error: null },
		},
	}
	render(<LibraryRefreshControls status={status} actions={{}} onRefresh={refresh} />)
	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const panel = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	const movies = panel.getByRole('button', { name: 'Refresh movie files' })
	const tvshows = panel.getByRole('button', { name: 'Refresh TV show files' })
	expect(movies.getAttribute('aria-busy')).toBe('true')
	expect(tvshows.getAttribute('aria-busy')).toBe('false')
	expect(within(panel.getByRole('status', { name: 'Refresh TV show files status' })).getByText('Refresh needed')).toBeTruthy()
	fireEvent.click(movies)
	fireEvent.click(tvshows)
	expect(refresh).toHaveBeenCalledExactlyOnceWith('tvshows')
})

test('starts a MediaInfo scan and shows its progress beside the refresh sources', async () => {
	const refresh = vi.fn<(source: LibraryRefreshSource) => void>()
	const job = { root: null, startedAt: null, running: false, processed: 0, total: 0, failed: 0, skipped: 0, lastRefreshedAt, error: null }
	const state = { lastRefreshedAt, running: false, stale: false, error: null }
	const status: LibraryStatus = {
		...fixtureStatus,
		mediainfo: job,
		refreshes: { ...fixtureStatus.refreshes, mediainfo: state },
	}
	const { rerender } = render(<LibraryRefreshControls status={status} actions={{}} onRefresh={refresh} />)
	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const panel = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	const button = panel.getByRole('button', { name: 'Scan MediaInfo' })
	fireEvent.click(button)
	expect(refresh).toHaveBeenCalledExactlyOnceWith('mediainfo')

	rerender(
		<LibraryRefreshControls
			status={{
				...status,
				mediainfo: { ...job, running: true, processed: 2, total: 5, skipped: 1 },
				refreshes: { ...fixtureStatus.refreshes, mediainfo: { ...state, running: true } },
			}}
			actions={{}}
			onRefresh={refresh}
		/>
	)
	expect(panel.getByRole('progressbar', { name: 'MediaInfo scan progress' }).getAttribute('aria-valuenow')).toBe('2')
	expect(panel.getByText('2 of 5 files · 1 skipped')).toBeTruthy()
	fireEvent.click(button)
	expect(refresh).toHaveBeenCalledTimes(1)
})

test('keeps metadata details available when no metadata provider is configured', async () => {
	const refresh = vi.fn()
	render(<LibraryRefreshControls status={{ ...fixtureStatus, providers: undefined }} actions={{}} onRefresh={refresh} />)
	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const panel = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	fireEvent.click(panel.getByRole('button', { name: 'Refresh metadata' }))
	expect(refresh).not.toHaveBeenCalled()
	expect(panel.getByText('Configure TMDB or TVDB to refresh metadata.')).toBeTruthy()
})

test('disables only the provider missing from server configuration', async () => {
	const refresh = vi.fn()
	render(<LibraryRefreshControls status={providerStatus} actions={{}} onRefresh={refresh} />)
	fireEvent.click(screen.getByRole('button', { name: 'Library refresh' }))
	const panel = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	const tvdb = panel.getByRole('button', { name: 'Refresh TVDB metadata' })
	expect(tvdb.getAttribute('aria-disabled')).toBe('true')
	expect(panel.getByText('Configure TVDB to refresh its metadata.')).toBeTruthy()
	expect(panel.queryByRole('button', { name: 'Refresh metadata' })).toBeNull()
	fireEvent.click(tvdb)
	fireEvent.click(panel.getByRole('button', { name: 'Refresh TMDB metadata' }))
	expect(refresh).toHaveBeenCalledExactlyOnceWith('tmdb')
})

test('loads and saves the TVDB metadata language without triggering a refresh', async () => {
	const refresh = vi.fn<(source: LibraryRefreshSource) => void>()
	const languages = [
		{ id: 'eng', name: 'English' },
		{ id: 'fra', name: 'French' },
	]
	const save = vi.fn<(body: { language: string | null }) => void>()
	let language: string | null = null
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			if (init?.method === 'PUT') {
				expect(pathname).toBe('/api/library/v1/media/tvdb/language')
				const body: { language: string | null } = JSON.parse(String(init.body))
				save(body)
				language = body.language
			} else {
				expect(init?.method).toBe('GET')
				expect(pathname).toBe('/api/library/v1/media/tvdb/languages')
			}
			return Promise.resolve(Response.json({ language, languages }))
		})
	)
	render(
		<LibraryRefreshControls
			status={{ ...providerStatus, providers: { tmdb: true, tvdb: true } }}
			actions={{ tmdb: { pending: true } }}
			onRefresh={refresh}
		/>
	)
	const trigger = screen.getByRole('button', { name: 'Library refresh' })
	fireEvent.click(trigger)
	const panel = within(await screen.findByRole('region', { name: 'Library refresh actions' }))
	const select = await panel.findByRole<HTMLSelectElement>('combobox', { name: 'TVDB metadata language' })
	const options = within(select)
	const original = await options.findByRole<HTMLOptionElement>('option', { name: 'Original language', selected: true })
	const french = await options.findByRole<HTMLOptionElement>('option', { name: 'French' })
	expect(options.getByRole('option', { name: 'English' })).toBeTruthy()

	fireEvent.change(select, { target: { value: french.value } })
	await waitFor(() => {
		expect(save).toHaveBeenCalledExactlyOnceWith({ language: 'fra' })
		expect(select.value).toBe(french.value)
		expect(select.disabled).toBe(false)
	})
	fireEvent.change(select, { target: { value: original.value } })
	await waitFor(() => {
		expect(save.mock.calls).toEqual([[{ language: 'fra' }], [{ language: null }]])
		expect(select.value).toBe(original.value)
		expect(select.disabled).toBe(false)
	})
	expect(refresh).not.toHaveBeenCalled()
	const tmdb = panel.getByRole('button', { name: 'Refresh TMDB metadata' })
	const tvdb = panel.getByRole('button', { name: 'Refresh TVDB metadata' })
	expect(tmdb.getAttribute('aria-busy')).toBe('true')
	expect(tvdb.getAttribute('aria-busy')).toBe('false')
	fireEvent.click(tmdb)
	fireEvent.click(tvdb)
	expect(refresh).toHaveBeenCalledExactlyOnceWith('tvdb')
})
