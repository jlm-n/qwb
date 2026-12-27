import type { MovieWatchlistResponse, WatchlistMovie } from '@/types/library-acquisition'
import type { MediaCalendarEpisode, MediaCalendarResponse } from '@/types/library-media'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LibraryAcquirePage, LibraryHomePage } from './library-home.tsx'

const aired: MediaCalendarEpisode = {
	id: 42,
	showKey: 'tvdb_800',
	showTitle: 'Harbor Lights',
	showPosterUrl: 'https://artworks.example.test/harbor.jpg',
	season: 2,
	number: 3,
	title: 'Signal Fire',
	airDate: '2026-12-01',
	localStatus: 'absent',
	torrentStatus: 'none',
	files: [],
	torrents: [],
}
const future: WatchlistMovie = {
	metadata: { id: 713, title: 'The Glass Coast', year: 2026, slug: null, aliases: [] },
	releaseDate: '2026-12-10',
	releaseType: 'Digital',
	addedAt: '2026-12-02T00:00:00Z',
	localStatus: 'absent',
	torrentStatus: 'none',
}
const foregroundEpisode = /Signal Fire/
const upcomingMovie = /The Glass Coast/
const downloadingEpisode = /Downpour/
const youtubeEpisode = /Winter Above the Tree Line/

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date(2026, 11, 3, 12))
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

function openLibrary(path = '/library') {
	render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route element={<Outlet context={{ revision: 0, trackers: true }} />}>
					<Route path="/library" element={<LibraryHomePage />} />
					<Route path="/library/to-acquire" element={<LibraryAcquirePage />} />
				</Route>
			</Routes>
		</MemoryRouter>
	)
}

test('links the library overview to exact episode and watchlist entries and groups releases by status', async () => {
	const requests = vi.fn<typeof fetch>().mockImplementation((input) => {
		const { pathname } = new URL(String(input))
		if (pathname === '/api/library/v1/media/calendar') {
			return Promise.resolve(
				Response.json({
					episodes: [
						aired,
						{ ...aired, id: 43, title: 'Behind the Scenes', season: 0 },
						{ ...aired, id: 44, title: 'Downpour', airDate: '2026-12-02', torrentStatus: 'downloading' },
						{ ...aired, id: 45, title: 'Stale signal', airDate: '2026-12-03', localEvidenceStale: true },
					],
					refreshing: false,
					providers: { tvdb: true, tmdb: true },
				} satisfies MediaCalendarResponse)
			)
		}
		if (pathname === '/api/library/v1/media/watchlist') {
			return Promise.resolve(Response.json({ movies: [future], tmdb: true, trackers: [] } satisfies MovieWatchlistResponse))
		}
		if (pathname === '/api/library/v1/media/overview') {
			return Promise.resolve(Response.json({ shows: 2, movies: 3, folders: 4 }))
		}
		if (pathname === '/api/youtube/v1/overview') {
			return Promise.resolve(
				Response.json({
					sources: 1,
					recent: [
						{
							sourceId: 7,
							sourceName: 'Field Notes',
							id: 'm_a5pkdzGpw',
							title: 'Winter Above the Tree Line',
							airDate: '2026-12-03',
							local: false,
							downloadState: 'running',
							progress: 64,
						},
					],
				})
			)
		}
		throw new Error(`Unexpected fixture endpoint: ${pathname}`)
	})
	vi.stubGlobal('fetch', requests)
	openLibrary()

	const featured = await screen.findByText('1 missing · 1 in progress')
	expect(within(featured.closest('header') as HTMLElement).getByText(aired.title)).toBeTruthy()
	expect(screen.getByRole('link', { name: foregroundEpisode }).getAttribute('href')).toBe('/library/tv/tvdb_800/episodes/42')
	const upcoming = screen.getByRole('region', { name: 'Upcoming releases' })
	expect(within(upcoming).getByRole('link', { name: upcomingMovie }).getAttribute('href')).toBe('/library/watchlist?movie=713')
	expect(screen.queryByText('Behind the Scenes')).toBeNull()
	const recent = screen.getByRole('region', { name: 'Recent episodes' })
	expect(within(recent).getByRole('link', { name: youtubeEpisode }).getAttribute('href')).toBe('/library/youtube/7')
	expect(within(recent).getByText('Downloading · 64%')).toBeTruthy()
	expect(screen.getByText('2 series')).toBeTruthy()
	expect(screen.getByText('4 folders')).toBeTruthy()
	fireEvent.click(screen.getByRole('link', { name: 'Review releases' }))

	const missing = await screen.findByRole('region', { name: 'Missing files' })
	expect(within(missing).getByRole('button', { name: 'Find torrents for Harbor Lights S02E03' })).toBeTruthy()
	expect(within(missing).queryByText('Stale signal')).toBeNull()
	const pending = screen.getByRole('region', { name: 'In progress' })
	expect(within(pending).getByText('Downpour')).toBeTruthy()
	expect(within(pending).getByRole('link', { name: downloadingEpisode }).getAttribute('href')).toBe('/library/tv/tvdb_800/episodes/44')
	expect(requests.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
})

test('shows collection links and reports unavailable releases when the library API is disabled', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(null, { status: 404 })))
	)
	openLibrary()
	const collections = screen.getByRole('region', { name: 'Collections' })
	expect(within(collections).getByRole('link', { name: 'Files' }).getAttribute('href')).toBe('/library/files')
	expect(within(collections).getByRole('link', { name: 'YouTube' }).getAttribute('href')).toBe('/library/youtube')
	expect(await screen.findByText('Release information is unavailable.')).toBeTruthy()
	expect(screen.queryByText('No recent episodes in this date range.')).toBeNull()
})
