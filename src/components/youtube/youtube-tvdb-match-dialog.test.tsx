import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { YouTubeTVDBMatchDialog } from './YouTubeTVDBMatchDialog.tsx'
import type { YouTubeSource, YouTubeTVDBMatch } from './api.ts'

const source: YouTubeSource = {
	id: 9,
	url: 'https://www.youtube.com/@Kurtzgesagt/videos',
	kind: 'channel',
	label: '',
	paused: true,
	limit: 3,
	intervalSeconds: 0,
	videoCount: 0,
}
const resultName = 'Kurtzgesagt – In a Nutshell (2013)'
const candidate: YouTubeTVDBMatch = {
	id: 12345,
	title: 'Kurtzgesagt – In a Nutshell',
	year: 2013,
	slug: 'kurtzgesagt-in-a-nutshell',
	posterUrl: 'https://artworks.thetvdb.com/banners/fixture.jpg',
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('previews TVDB search candidates and saves only the series the user chooses', async () => {
	const requests: { method: string; path: string; query?: string; body?: unknown }[] = []
	const onMatched = vi.fn()
	let shouldFail = true
	vi.stubGlobal(
		'fetch',
		vi.fn((input: URL, init: RequestInit) => {
			const url = new URL(input)
			if (init.method === 'GET') {
				requests.push({ method: 'GET', path: url.pathname, query: url.searchParams.get('q') ?? undefined })
				return Promise.resolve(Response.json({ candidates: [candidate] }))
			}
			requests.push({ method: 'PUT', path: url.pathname, body: JSON.parse(String(init.body)) })
			if (shouldFail) {
				shouldFail = false
				return Promise.resolve(Response.json({ error: 'TVDB is temporarily unavailable.' }, { status: 502 }))
			}
			return Promise.resolve(Response.json({ ...source, tvdbMatch: candidate }))
		})
	)
	const onClose = vi.fn()
	render(<YouTubeTVDBMatchDialog source={source} onClose={onClose} onMatched={onMatched} />)
	const dialog = within(await screen.findByRole('dialog', { name: 'Match TVDB series' }))
	const viewSeries = await dialog.findByRole('link', { name: `View ${resultName} on TVDB` })
	expect(viewSeries.getAttribute('href')).toBe('https://www.thetvdb.com/series/kurtzgesagt-in-a-nutshell')
	expect(viewSeries.querySelector('img')?.getAttribute('src')).toBe(candidate.posterUrl)
	expect(requests).toEqual([{ method: 'GET', path: '/api/youtube/v1/sources/9/tvdb-matches', query: 'Kurtzgesagt' }])

	const useMatch = dialog.getByRole('button', { name: `Use ${resultName}` })
	fireEvent.click(useMatch)
	expect(await dialog.findByText('TVDB is temporarily unavailable.')).toBeTruthy()
	expect(onClose).not.toHaveBeenCalled()
	expect(onMatched).not.toHaveBeenCalled()
	fireEvent.click(useMatch)
	await vi.waitFor(() => expect(onMatched).toHaveBeenCalledWith({ ...source, tvdbMatch: candidate }))
	expect(requests.slice(1)).toEqual([
		{ method: 'PUT', path: '/api/youtube/v1/sources/9/tvdb-match', body: { id: candidate.id } },
		{ method: 'PUT', path: '/api/youtube/v1/sources/9/tvdb-match', body: { id: candidate.id } },
	])
})

test('waits for a series name before looking up an untitled playlist', async () => {
	const fetch = vi.fn(() => Promise.resolve(Response.json({ candidates: [] })))
	vi.stubGlobal('fetch', fetch)
	render(
		<YouTubeTVDBMatchDialog
			source={{ ...source, kind: 'playlist', url: 'https://www.youtube.com/playlist?list=PLabcde' }}
			onClose={vi.fn()}
			onMatched={vi.fn()}
		/>
	)
	const dialog = within(await screen.findByRole('dialog'))
	expect(fetch).not.toHaveBeenCalled()
	fireEvent.change(dialog.getByLabelText('Search TVDB'), { target: { value: '  Kurzgesagt  ' } })
	fireEvent.click(dialog.getByRole('button', { name: 'Search' }))
	expect(await dialog.findByText('No matches found. Try another title.')).toBeTruthy()
	expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ search: '?q=Kurzgesagt' }), expect.objectContaining({ method: 'GET' }))
})
