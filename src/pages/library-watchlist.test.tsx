import type { MovieWatchlistResponse, WatchlistMovie } from '@/types/library-acquisition'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
