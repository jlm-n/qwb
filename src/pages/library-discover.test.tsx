import type { DiscoverCatalogItem, DiscoverRegionsResponse, DiscoverResponse } from '@/types/library-discover'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryDiscoverPage } from './library-discover.tsx'

const initialItem: DiscoverCatalogItem = {
	id: 1,
	kind: 'show',
	title: 'Fixture show',
	year: 2026,
	posterUrl: null,
	tmdbUrl: 'https://www.themoviedb.org/tv/1',
	membership: null,
}
const initialResponse: DiscoverResponse = {
	status: 'ready',
	feed: 'trending',
	kind: 'show',
	period: 'day',
	page: 3,
	totalPages: 4,
	region: null,
	watchlistAvailable: false,
	items: [initialItem],
}
const regions: DiscoverRegionsResponse = {
	defaultRegion: 'FR',
	regions: [
		{ code: 'FR', name: 'France' },
		{ code: 'US', name: 'United States' },
	],
}

function DiscoverLocation() {
	return <output aria-label="Discover route search">{useLocation().search}</output>
}

function discoverFixture(responses: DiscoverResponse[], write?: (path: string) => Response | Promise<Response>) {
	const queries: URLSearchParams[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname, searchParams } = new URL(String(input))
			if (init?.method === 'PUT' && write) {
				return Promise.resolve(write(pathname))
			}
			if (pathname === '/api/discover/v1/regions') {
				return Promise.resolve(Response.json(regions))
			}
			if (pathname !== '/api/discover/v1') {
				throw new Error(`Unexpected fixture endpoint: ${pathname}`)
			}
			queries.push(searchParams)
			return Promise.resolve(Response.json(responses[queries.length - 1]))
		})
	)
	const open = (params = '') =>
		render(
			<MemoryRouter initialEntries={[`/library/discover${params}`]}>
				<LibraryDiscoverPage />
				<DiscoverLocation />
			</MemoryRouter>
		)
	const expectQuery = (query: Record<string, string>) =>
		waitFor(() => expect(Object.fromEntries(queries[queries.length - 1])).toEqual(query))
	return { open, expectQuery }
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('restores a Discover selection and resets pagination when switching feeds', async () => {
	const { open, expectQuery } = discoverFixture([
		initialResponse,
		{ ...initialResponse, page: 4 },
		{ ...initialResponse, feed: 'streaming', page: 1, region: 'FR' },
		{ ...initialResponse, feed: 'rent', kind: 'movie', page: 1, region: 'FR' },
		{ ...initialResponse, feed: 'on-tv', page: 1 },
	])
	open('?feed=trending&kind=show&period=day&page=3')
	await expectQuery({ feed: 'trending', kind: 'show', period: 'day', page: '3' })
	expect(screen.getByText('Global')).toBeTruthy()
	expect(screen.queryByLabelText('Region', { selector: 'button' })).toBeNull()
	expect(screen.getByRole('button', { name: '24 hours' }).getAttribute('aria-pressed')).toBe('true')
	expect(screen.getByRole('button', { name: 'TV Shows' }).getAttribute('aria-pressed')).toBe('true')
	expect((await screen.findByRole('link', { name: 'View Fixture show on TMDB' })).getAttribute('href')).toBe(
		'https://www.themoviedb.org/tv/1'
	)
	expect(screen.queryByRole('button', { name: 'Add Fixture show to watchlist' })).toBeNull()
	expect(screen.getByText('QWB watchlist is unavailable.')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	await expectQuery({ feed: 'trending', kind: 'show', period: 'day', page: '4' })
	expect(screen.getByLabelText('Discover route search').textContent).toBe('?feed=trending&kind=show&period=day&page=4')

	fireEvent.click(screen.getByRole('button', { name: 'Streaming' }))
	await expectQuery({ feed: 'streaming', kind: 'show', period: 'day', page: '1' })
	expect(await screen.findByText('France', { selector: 'button span' })).toBeTruthy()
	expect(screen.queryByRole('button', { name: '24 hours' })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'For Rent' }))
	await expectQuery({ feed: 'rent', kind: 'movie', period: 'day', page: '1' })
	expect(screen.queryByRole('button', { name: 'TV Shows' })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'On TV' }))
	await expectQuery({ feed: 'on-tv', kind: 'show', period: 'day', page: '1' })
	await screen.findByRole('link', { name: 'View Fixture show on TMDB' })
	expect(screen.queryByLabelText('Region', { selector: 'button' })).toBeNull()
})

test('keeps the selected region across feeds and resets regional pagination', async () => {
	const streaming = { ...initialResponse, feed: 'streaming', region: 'FR' } satisfies DiscoverResponse
	const { open, expectQuery } = discoverFixture([
		streaming,
		{ ...streaming, page: 1, region: 'US' },
		{ ...initialResponse, page: 1 },
		{ ...initialResponse, feed: 'rent', kind: 'movie', page: 1, region: 'US' },
		{ ...initialResponse, feed: 'rent', kind: 'movie', page: 1, region: 'US' },
	])
	open('?feed=streaming&kind=show&period=day&page=3&region=fr')
	await expectQuery({ feed: 'streaming', kind: 'show', period: 'day', page: '3', region: 'FR' })
	fireEvent.click(await screen.findByText('France', { selector: 'button span' }))
	fireEvent.click(await screen.findByRole('option', { name: 'United States' }))
	await expectQuery({ feed: 'streaming', kind: 'show', period: 'day', page: '1', region: 'US' })

	fireEvent.click(await screen.findByRole('button', { name: 'Trending' }))
	await expectQuery({ feed: 'trending', kind: 'show', period: 'day', page: '1' })
	expect(screen.getByLabelText('Discover route search').textContent).toBe('?feed=trending&kind=show&period=day&page=1&region=US')
	expect(screen.queryByLabelText('Region', { selector: 'button' })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'For Rent' }))
	await expectQuery({ feed: 'rent', kind: 'movie', period: 'day', page: '1', region: 'US' })
	expect(await screen.findByText('United States', { selector: 'button span' })).toBeTruthy()
	const reloaded = screen.getByLabelText('Discover route search').textContent ?? ''
	cleanup()
	open(reloaded)
	await expectQuery({ feed: 'rent', kind: 'movie', period: 'day', page: '1', region: 'US' })
	expect(await screen.findByText('United States', { selector: 'button span' })).toBeTruthy()
})

test('shows known membership and adds individual titles without leaving the feed', async () => {
	const notListed = { libraryKey: null, watchlisted: false }
	const items: DiscoverCatalogItem[] = [
		{ ...initialItem, membership: { libraryKey: 'tvdb_123', watchlisted: true } },
		{ ...initialItem, id: 2, title: 'Addable show', membership: notListed, tmdbUrl: 'https://www.themoviedb.org/tv/2' },
		{ ...initialItem, id: 3, title: 'Another show', membership: notListed, tmdbUrl: 'https://www.themoviedb.org/tv/3' },
		{ ...initialItem, id: 4, title: 'Unknown show', tmdbUrl: 'https://www.themoviedb.org/tv/4' },
		{ ...initialItem, id: 5, title: 'Library-only show', membership: { libraryKey: 'tvdb_456', watchlisted: false } },
	]
	const response = { ...initialResponse, watchlistAvailable: true, items }
	let finishWrite: (response: Response) => void = () => undefined
	const pendingWrite = new Promise<Response>((resolve) => {
		finishWrite = resolve
	})
	const write = vi
		.fn<(path: string) => Response | Promise<Response>>()
		.mockReturnValueOnce(pendingWrite)
		.mockReturnValueOnce(Response.json({ error: 'Could not add this show.' }, { status: 409 }))
		.mockReturnValueOnce(Response.json({ membership: { ...notListed, watchlisted: true } }))
	const { open, expectQuery } = discoverFixture([response, { ...response, feed: 'streaming', page: 1 }], write)
	open('?feed=trending&kind=show&period=day&page=3')
	await expectQuery({ feed: 'trending', kind: 'show', period: 'day', page: '3' })
	const libraryLink = await screen.findByRole('link', { name: 'Open Fixture show in library' })
	expect(libraryLink.getAttribute('href')).toBe('/library/tv/tvdb_123')
	expect(within(libraryLink).getByText('Fixture show')).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'View Fixture show on TMDB' })).toBeNull()
	expect(screen.getAllByText('In library')).toHaveLength(2)
	expect(screen.queryByRole('button', { name: 'Add Library-only show to watchlist' })).toBeNull()
	expect(screen.getByText('On watchlist')).toBeTruthy()
	expect(screen.getByText('Status unavailable')).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Add Unknown show to watchlist' })).toBeTruthy()

	const add = screen.getByRole('button', { name: 'Add Addable show to watchlist' })
	const addAnother = screen.getByRole('button', { name: 'Add Another show to watchlist' })
	fireEvent.click(add)
	await waitFor(() => expect(write).toHaveBeenNthCalledWith(1, '/api/discover/v1/watchlist/show/2'))
	expect(add.hasAttribute('disabled')).toBe(true)
	expect(addAnother.hasAttribute('disabled')).toBe(false)
	finishWrite(Response.json({ membership: { ...notListed, watchlisted: true } }))
	await waitFor(() => expect(screen.getAllByText('On watchlist')).toHaveLength(2))

	fireEvent.click(addAnother)
	expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not add this show.')
	fireEvent.click(addAnother)
	await waitFor(() => expect(screen.getAllByText('On watchlist')).toHaveLength(3))
	expect(write).toHaveBeenNthCalledWith(3, '/api/discover/v1/watchlist/show/3')
	expect(screen.queryByRole('alert')).toBeNull()
	expect(screen.getByLabelText('Discover route search').textContent).toBe('?feed=trending&kind=show&period=day&page=3')

	fireEvent.click(screen.getByRole('button', { name: 'Streaming' }))
	await expectQuery({ feed: 'streaming', kind: 'show', period: 'day', page: '1' })
	const titles = await screen.findByRole('list', { name: 'TMDB titles' })
	expect(within(titles).getAllByText('On watchlist')).toHaveLength(1)
	expect(within(titles).getByRole('button', { name: 'Add Addable show to watchlist' })).toBeTruthy()
})

test.each([
	['unconfigured', 'Configure TMDB credentials on your QWB server to browse Discover.'],
	['ready', 'No titles for this selection.'],
] as const)('shows a distinct message for a %s response with no titles', async (status, message) => {
	const { open, expectQuery } = discoverFixture([
		{ ...initialResponse, status, kind: 'movie', period: 'week', page: 1, totalPages: 0, items: [] },
	])
	open()
	await expectQuery({ feed: 'trending', kind: 'movie', period: 'week', page: '1' })
	expect(await screen.findByText(message)).toBeTruthy()
	expect(screen.queryByLabelText('Discover pages')).toBeNull()
})
