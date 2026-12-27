import type { MovieWatchlistResponse, ShowWatchlistResponse, WatchlistMovie } from '@/types/library-acquisition'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryWatchlistPage } from './library-watchlist.tsx'

function movie(id: number, title: string): WatchlistMovie {
	return {
		metadata: { id, title, year: null, slug: null, aliases: [] },
		addedAt: '2026-03-01T10:00:00Z',
		releaseDate: null,
		localStatus: 'unknown',
		torrentStatus: 'none',
	}
}

afterEach(() => {
	cleanup()
	localStorage.clear()
	vi.unstubAllGlobals()
})

test('opens the exact watchlist movie even when the TV tab and a movie filter were saved', async () => {
	localStorage.setItem('library.kind.watchlist', JSON.stringify('shows'))
	localStorage.setItem('library.search.watchlist', JSON.stringify('A different movie'))
	const response: MovieWatchlistResponse = {
		movies: [movie(25, 'Harbor Lights'), movie(26, 'A different movie')],
		tmdb: false,
		trackers: [],
	}
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(response)))
	render(
		<MemoryRouter initialEntries={['/library/watchlist?movie=25']}>
			<LibraryWatchlistPage />
		</MemoryRouter>
	)
	expect(await screen.findByRole('link', { name: 'Harbor Lights' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'A different movie' })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Show full movie watchlist' }))
	expect(await screen.findByRole('link', { name: 'A different movie' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Harbor Lights' })).toBeNull()
})

test('uses compact secondary columns and a truncating title in both watchlist tables', async () => {
	const title = 'Harbor Lights and the Long Story of the Other Side of the Bay'
	const watchedMovie: WatchlistMovie = {
		...movie(25, title),
		libraryTitleKey: 'tmdb_25',
		releaseType: 'Digital',
		releaseRegion: 'US',
		localStatus: 'present',
		localEvidenceStale: true,
		torrentStatus: 'complete',
	}
	const movies: MovieWatchlistResponse = { movies: [watchedMovie], tmdb: true, trackers: ['Aither'] }
	const shows: ShowWatchlistResponse = {
		shows: [
			{
				kind: 'show',
				key: 'tvdb_25',
				title,
				folder: '',
				year: null,
				matchStatus: 'matched',
				metadata: watchedMovie.metadata,
				addedAt: watchedMovie.addedAt,
				localStatus: 'unknown',
				torrentStatus: 'queued',
				torrentEvidenceStale: true,
				fileCount: 0,
				nextEpisode: { id: 1, season: 1, number: 2, title, airDate: '2026-03-16' },
			},
		],
		tvdb: true,
		trackers: ['Aither'],
	}
	vi.stubGlobal(
		'fetch',
		vi
			.fn<typeof fetch>()
			.mockImplementation((input) =>
				Promise.resolve(Response.json(new URL(String(input)).pathname.endsWith('/shows') ? shows : movies))
			)
	)
	render(
		<MemoryRouter>
			<LibraryWatchlistPage />
		</MemoryRouter>
	)

	const movieTable = within(await screen.findByRole('grid', { name: 'Movie watchlist' }))
	const movieLink = await movieTable.findByRole('link', { name: title })
	expect(movieLink.getAttribute('title')).toBe(title)
	expect(within(movieLink).getByText(title).classList.contains('truncate')).toBe(true)
	expect(movieTable.getByRole('link', { name: 'View on TMDB' }).getAttribute('href')).toBe('https://www.themoviedb.org/movie/25')
	expect(movieTable.getByRole('columnheader', { name: 'Movie' }).classList.contains('w-px')).toBe(false)
	expect(movieTable.getByRole('columnheader', { name: 'Release date' }).classList.contains('w-px')).toBe(true)
	expect(movieTable.getByText('TBD').classList.contains('sr-only')).toBe(true)
	expect(movieTable.getByText('Complete').classList.contains('sr-only')).toBe(true)
	expect(movieTable.getByText('On disk (last known)').closest('.text-warning-700')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'TV shows' }))
	const showTable = within(await screen.findByRole('grid', { name: 'TV show watchlist' }))
	const showLink = await showTable.findByRole('link', { name: title })
	expect(showLink.getAttribute('title')).toBe(title)
	expect(within(showLink).getByText(title).classList.contains('truncate')).toBe(true)
	expect(showTable.getByTitle(`S01E02 · ${title}`).classList.contains('truncate')).toBe(true)
	expect(showTable.getByRole('columnheader', { name: 'TV show' }).classList.contains('w-px')).toBe(false)
	expect(showTable.getByRole('columnheader', { name: 'Next episode' }).classList.contains('w-px')).toBe(true)
	expect(showTable.getByText('Queued (last known)').closest('.text-warning-700')).toBeTruthy()
})
