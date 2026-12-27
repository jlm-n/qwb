import type { GlobalSearchResponse } from '@/types/global-search'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { GlobalSearch, type GlobalSearchHandle } from './GlobalSearch.tsx'

const hash = 'a'.repeat(40)
const results: GlobalSearchResponse = {
	groups: [
		{
			kind: 'movie',
			total: 2,
			results: [
				{ kind: 'movie', key: 'harbor/movie', title: 'The Harbor', year: 2020, posterUrl: null },
				{ kind: 'movie', watchlistId: 25, title: 'New Harbor', year: 2027, posterUrl: null },
			],
		},
		{ kind: 'show', total: 1, results: [{ kind: 'show', key: 'harbor/show', title: 'Harbor Lights', year: 2024, posterUrl: null }] },
		{
			kind: 'episode',
			total: 1,
			results: [
				{
					kind: 'episode',
					showKey: 'harbor/show',
					showTitle: 'Harbor Lights',
					episodeId: 407,
					title: 'Across the Harbor',
					season: 2,
					number: 3,
					airDate: null,
					posterUrl: null,
				},
			],
		},
		{
			kind: 'torrent',
			total: 1,
			results: [{ kind: 'torrent', hash, title: 'Harbor Lights S02E03 WEB-DL', state: 'uploading', size: 4000 }],
		},
	],
	unavailable: [],
}

function Location() {
	const { pathname, search } = useLocation()
	return (
		<output aria-label="Location">
			{pathname}
			{search}
		</output>
	)
}

function mount(path = '/library/files') {
	render(
		<MemoryRouter initialEntries={[path]}>
			<GlobalSearch />
			<Location />
		</MemoryRouter>
	)
	return screen.getByRole('combobox', { name: 'Search QWB' })
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test.each([
	{ kind: 'Movies', name: /The Harbor/, path: '/library/movies/harbor%2Fmovie' },
	{ kind: 'Movies', name: /New Harbor.*Watchlist/, path: '/library/watchlist?movie=25' },
	{ kind: 'TV Shows', name: /Harbor Lights/, path: '/library/tv/harbor%2Fshow' },
	{ kind: 'Episodes', name: /Across the Harbor.*S02E03/, path: '/library/tv/harbor%2Fshow/episodes/407' },
	{ kind: 'Torrents', name: /Harbor Lights S02E03 WEB-DL/, path: `/?page=5&torrent=${hash}&torrentView=details` },
])('opens the exact $kind result from a grouped search', async ({ kind, name, path }) => {
	const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(results))
	vi.stubGlobal('fetch', request)
	const input = mount('/?page=5')
	fireEvent.change(input, { target: { value: 'Harbor' } })
	const group = await screen.findByRole('group', { name: kind })
	fireEvent.click(within(group).getByRole('option', { name }))
	expect(screen.getByLabelText('Location').textContent).toBe(path)
	expect(screen.queryByRole('listbox')).toBeNull()
	expect(request.mock.calls[0]?.[0]).toBe('/api/search/v1?q=Harbor')
})

test('opens with the keyboard shortcut and supports arrows, Enter, and Escape', async () => {
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(results)))
	const input = mount()
	fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
	expect(document.activeElement).toBe(input)
	fireEvent.change(input, { target: { value: 'Harbor' } })
	await screen.findByRole('group', { name: 'Episodes' })
	fireEvent.keyDown(input, { key: 'ArrowDown' })
	fireEvent.keyDown(input, { key: 'ArrowDown' })
	fireEvent.keyDown(input, { key: 'ArrowDown' })
	expect(screen.getByRole('option', { selected: true }).textContent).toContain('Across the Harbor')
	fireEvent.keyDown(input, { key: 'Enter' })
	expect(screen.getByLabelText('Location').textContent).toBe('/library/tv/harbor%2Fshow/episodes/407')
	fireEvent.keyDown(document.body, { key: 'k', metaKey: true })
	expect(screen.getByRole('listbox')).toBeTruthy()
	fireEvent.keyDown(input, { key: 'Escape' })
	expect(screen.queryByRole('listbox')).toBeNull()
})

test('retains reachable results and ignores a superseded request', async () => {
	const request = vi.fn<typeof fetch>()
	let finishEarlier: ((response: Response) => void) | undefined
	request.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finishEarlier = resolve
			})
	)
	request.mockResolvedValueOnce(Response.json({ groups: [results.groups[3]], unavailable: ['library'] }))
	vi.stubGlobal('fetch', request)
	const input = mount()
	fireEvent.change(input, { target: { value: 'old request' } })
	await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
	fireEvent.change(input, { target: { value: 'Harbor' } })
	expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
	await screen.findByText('Search unavailable for Library.')
	expect(screen.getByRole('group', { name: 'Torrents' })).toBeTruthy()
	await act(async () => finishEarlier?.(Response.json(results)))
	expect(screen.queryByRole('group', { name: 'Movies' })).toBeNull()
})

test('displays a nonempty error for an invalid global search pattern', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'Enter a valid regular expression.' }, { status: 400 }))
	)
	const input = mount()
	fireEvent.change(input, { target: { value: '/[' } })
	await screen.findByText('Enter a valid regular expression.')
	expect(screen.queryByRole('option')).toBeNull()
})

test('mobile search opens from the dock and changes scope without refetching or clearing the query', async () => {
	const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(results))
	vi.stubGlobal('fetch', request)
	const search = createRef<GlobalSearchHandle>()
	render(
		<MemoryRouter>
			<button type="button" onClick={(event) => search.current?.show(event.currentTarget)}>
				Search
			</button>
			<GlobalSearch ref={search} mobile={true} />
		</MemoryRouter>
	)
	const trigger = screen.getByRole('button', { name: 'Search' })
	expect(screen.queryByRole('combobox', { name: 'Search QWB' })).toBeNull()
	fireEvent.click(trigger)
	expect(screen.getByRole('heading', { name: 'Search', level: 1 })).toBeTruthy()
	const input = screen.getByRole('combobox', { name: 'Search QWB' })
	expect(document.activeElement).toBe(input)
	fireEvent.change(input, { target: { value: 'Harbor' } })
	await screen.findByRole('group', { name: 'Movies' })
	fireEvent.click(within(screen.getByRole('group', { name: 'Search scope' })).getByRole('button', { name: 'Torrents' }))
	expect(screen.queryByRole('group', { name: 'Movies' })).toBeNull()
	expect(screen.getByRole('group', { name: 'Torrents' })).toBeTruthy()
	expect(input).toHaveProperty('value', 'Harbor')
	expect(request).toHaveBeenCalledTimes(1)
	fireEvent.keyDown(input, { key: 'Escape' })
	expect(document.activeElement).toBe(trigger)
	expect(screen.queryByRole('listbox')).toBeNull()
})
