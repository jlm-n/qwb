import { DeleteMediaTitleDialog } from '@/components/library/DeleteMediaTitleDialog'
import { LibraryLayout } from '@/components/library/LibraryLayout'
import { localDateKey } from '@/components/library/mediaDates'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaCandidate, MediaEpisode, MediaKind, MediaTitle, MediaTitlesResponse, TvShowHeader } from '@/types/library-media'
import type { MediaInfoRefreshStatus, MediaInfoShowScope } from '@/types/media-info'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryMediaPage, LibraryMediaTitlePage } from './library-media.tsx'
import { LibraryWatchlistPage } from './library-watchlist.tsx'

const api = '/api/library/v1/media'
const moviePoster = 'https://image.tmdb.org/t/p/w185/fixture.jpg'
const showPoster = 'https://artworks.thetvdb.com/banners/posters/fixture.jpg'
const providerPoster = 'https://artworks.thetvdb.com/banners/posters/provider-fixture.jpg'
const episodeDrawerName = /^Episode details/

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function mediaTitle(kind: MediaKind, key: string, title: string, metadata: MediaCandidate | null = null): MediaTitle {
	return {
		kind,
		key,
		title,
		metadata,
		folder: `${key} (2024)`,
		year: 2024,
		matchStatus: metadata ? 'matched' : 'unmatched',
		trackerLinks: [],
		localStatus: 'present',
		torrentStatus: 'complete',
		fileCount: 1,
		totalFileSize: 1_000,
	}
}

function candidate(id: number, title: string, posterUrl?: string | null): MediaCandidate {
	return { id, title, year: 2024, slug: null, aliases: [], posterUrl }
}

function titlesResponse(titles: MediaTitle[]): Response {
	const payload: MediaTitlesResponse = { titles, refreshing: false, providers: { tmdb: true, tvdb: true } }
	return Response.json(payload)
}

function showSavePathResponse() {
	return Response.json({ root: '/tvshows', folder: null, relocation: null, refreshing: false })
}

function showLibrary(kind: MediaKind, respond: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => Promise.resolve(respond(new URL(String(input)), init)))
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter>
			<LibraryMediaPage kind={kind} />
		</MemoryRouter>
	)
	return fetchRequest
}

function rowFor(titleLink: HTMLElement): HTMLTableRowElement {
	const row = titleLink.closest('tr')
	if (!row) {
		throw new Error('The rendered media title is missing its table row.')
	}
	return row
}

function detailsHeaderFor(heading: HTMLElement) {
	const header = heading.closest('header')
	if (!header) {
		throw new Error('The rendered media title is missing its details header.')
	}
	return header
}

test.each(['movie', 'show'] as const)('shows and sorts the indexed total sizes in the %s library', async (kind) => {
	const large = { ...mediaTitle(kind, 'large', 'A large title'), totalFileSize: 1_500_000 }
	const small = { ...mediaTitle(kind, 'small', 'A small title'), totalFileSize: 800_000 }
	showLibrary(kind, () => titlesResponse([large, small]))
	const link = await screen.findByRole('link', { name: large.title })
	expect(within(rowFor(link)).getByText('1.5 MB')).toBeTruthy()
	expect(within(rowFor(screen.getByRole('link', { name: small.title }))).getByText('800 kB')).toBeTruthy()
	fireEvent.click(screen.getByRole('columnheader', { name: 'Total size' }))
	const table = within(screen.getByRole('grid', { name: kind === 'movie' ? 'Movies' : 'TV Shows' }))
	expect(table.getAllByRole('link').map((entry) => entry.textContent)).toEqual([small.title, large.title])
})

test('filters movies by review state and skips uncertain or queued missing titles', async () => {
	const needingReview = { ...mediaTitle('movie', 'needs-review', 'Needs Review'), matchStatus: 'needs-review' as const }
	const unqueued = { ...mediaTitle('movie', 'missing', 'Missing'), localStatus: 'absent' as const, torrentStatus: 'none' as const }
	const queued = { ...unqueued, key: 'queued', title: 'Queued', torrentStatus: 'queued' as const }
	const uncertain = { ...unqueued, key: 'unknown', title: 'Uncertain', localStatus: 'unknown' as const, localEvidenceStale: true }
	const lastKnown = { ...mediaTitle('movie', 'last-known', 'Last known'), localEvidenceStale: true }
	const openMovies = () => showLibrary('movie', () => titlesResponse([needingReview, unqueued, queued, uncertain, lastKnown]))
	openMovies()
	await screen.findByRole('link', { name: unqueued.title })
	expect(screen.queryByRole('columnheader', { name: 'Episodes' })).toBeNull()
	expect(screen.queryByRole('columnheader', { name: 'Missing' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Missing episodes' })).toBeNull()
	expect(within(rowFor(screen.getByRole('link', { name: lastKnown.title }))).getByText('On disk (last known)')).toBeTruthy()
	const uncertainRow = within(rowFor(screen.getByRole('link', { name: uncertain.title })))
	expect(uncertainRow.getByText('Unknown')).toBeTruthy()
	expect(uncertainRow.queryByText('Unknown (last known)')).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'Needs review' }))
	expect(screen.getByRole('link', { name: needingReview.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: unqueued.title })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Needs review' }))

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched' }))
	fireEvent.change(screen.getByRole('combobox', { name: 'Availability' }), { target: { value: 'not-queued' } })
	expect(screen.getByRole('link', { name: unqueued.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: queued.title })).toBeNull()
	expect(screen.queryByRole('link', { name: uncertain.title })).toBeNull()

	cleanup()
	openMovies()
	await screen.findByRole('link', { name: unqueued.title })
	expect(screen.getByRole('button', { name: 'Unmatched', pressed: true })).toBeTruthy()
	expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Availability' }).value).toBe('not-queued')
	expect(screen.queryByRole('link', { name: queued.title })).toBeNull()
})

test('reviews and confirms a TMDB match directly from the filtered Movies table', async () => {
	const review: MediaTitle = {
		...mediaTitle('movie', 'fixture-review', 'Fixture Harbor'),
		matchStatus: 'needs-review',
		matchReview: { reason: 'multiple-same-year', sameYearCount: 3 },
	}
	const otherReview: MediaTitle = {
		...mediaTitle('movie', 'fixture-no-year', 'Fixture Bay'),
		year: null,
		matchStatus: 'needs-review',
		matchReview: { reason: 'missing-year' },
	}
	const unmatched = mediaTitle('movie', 'fixture-unmatched', 'Fixture Unmatched')
	const proposed = candidate(34, 'Fixture Harbor', moviePoster)
	const suggestions = [proposed, candidate(35, 'Fixture Harbor Documentary'), candidate(36, 'Fixture Harbor Trailer')]
	const confirmed = mediaTitle('movie', 'tmdb_34', proposed.title, proposed)
	let current = review
	const fetch = showLibrary('movie', (url, init) => {
		switch (url.pathname) {
			case `${api}/titles`:
				return titlesResponse([current, otherReview, unmatched])
			case `${api}/titles/${review.key}/matches`:
				return Response.json({ candidates: suggestions })
			case `${api}/titles/${review.key}/match`: {
				expect(init?.method).toBe('PUT')
				expect(JSON.parse(String(init?.body))).toEqual({ id: proposed.id })
				current = confirmed
				return Response.json({ title: confirmed, files: [], episodes: [] })
			}
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})

	await screen.findByRole('link', { name: unmatched.title })
	const reviewFilter = screen.getByRole('button', { name: 'Needs review', pressed: false })
	expect(within(reviewFilter).getByText('2')).toBeTruthy()
	fireEvent.click(reviewFilter)
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search movies' })
	fireEvent.change(search, { target: { value: '/share the 2024/' } })
	expect(screen.getByRole('link', { name: review.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: otherReview.title })).toBeNull()
	fireEvent.change(search, { target: { value: 'fixture' } })
	expect(screen.queryByRole('link', { name: unmatched.title })).toBeNull()
	const reason = '3 TMDB candidates share the 2024 release year.'
	const row = within(rowFor(screen.getByRole('link', { name: review.title })))
	expect(row.getByText(reason)).toBeTruthy()
	fireEvent.click(row.getByRole('button', { name: `Review match for ${review.title}` }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Choose a TMDB match' }))
	expect(dialog.getByText(reason)).toBeTruthy()
	const tmdbLink = await dialog.findByRole('link', { name: 'View Fixture Harbor (2024) on TMDB' })
	expect(tmdbLink.getAttribute('href')).toBe('https://www.themoviedb.org/movie/34')
	expect(tmdbLink.getAttribute('target')).toBe('_blank')
	expect(tmdbLink.querySelector('img')?.getAttribute('src')).toBe(moviePoster)
	expect(
		dialog.getByRole('link', { name: 'View Fixture Harbor Documentary (2024) on TMDB' }).querySelector('[data-poster-placeholder]')
	).toBeTruthy()
	fireEvent.click(dialog.getByRole('button', { name: 'Use Fixture Harbor (2024)' }))

	await waitFor(() => expect(screen.queryByRole('link', { name: review.title })).toBeNull())
	expect(screen.queryByRole('dialog', { name: 'Choose a TMDB match' })).toBeNull()
	expect(screen.getByRole('link', { name: otherReview.title })).toBeTruthy()
	expect(within(screen.getByRole('button', { name: 'Needs review', pressed: true })).getByText('1')).toBeTruthy()
	expect(search.value).toBe('fixture')
	expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[`${api}/titles`, 'GET'],
		[`${api}/titles/${review.key}/matches`, 'GET'],
		[`${api}/titles/${review.key}/match`, 'PUT'],
		[`${api}/titles`, 'GET'],
	])
})

test('scans MediaInfo for a show, season, or episode and reloads the detail when each scan finishes', async () => {
	const title = mediaTitle('show', 'tvdb_12', 'Fixture Show', candidate(12, 'Fixture Show'))
	const file: LibraryFile = {
		root: 'tvshows',
		path: 'Fixture Show/Fixture.Show.S01E01.mkv',
		size: 1_000,
		modifiedAt: '2024-01-03T00:00:00Z',
		association: 'unassociated',
		torrents: [],
		stale: false,
	}
	const episode: MediaEpisode = {
		id: 9341,
		season: 1,
		number: 1,
		title: 'Fixture episode',
		airDate: '2024-01-01',
		localStatus: 'present',
		torrentStatus: 'none',
		files: [file],
		torrents: [],
	}
	const detailPath = `${api}/titles/${title.key}`
	const post = vi.fn<(scope: MediaInfoShowScope) => void>()
	const details = vi.fn()
	const libraryStatus = { scanning: false, roots: [], torrentInventory: 'ready' } as const
	let finishShowScan: () => void = () => undefined
	const showScanFinished = new Promise<void>((resolve) => {
		finishShowScan = resolve
	})
	const status = {
		running: false,
		root: 'tvshows',
		processed: 5,
		total: 5,
		failed: 0,
		skipped: 0,
		startedAt: '2024-01-04T00:00:00Z',
		lastRefreshedAt: '2024-01-04T00:00:01Z',
		error: null,
	} satisfies MediaInfoRefreshStatus
	const request = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		switch (pathname) {
			case detailPath: {
				details()
				return Promise.resolve(Response.json({ title, files: [file], episodes: [episode] }))
			}
			case `${detailPath}/show-header`:
				return Promise.resolve(Response.json({}))
			case '/api/library/v1/refresh/mediainfo': {
				expect(init?.method).toBe('POST')
				const scope = JSON.parse(String(init?.body)) as MediaInfoShowScope
				post(scope)
				const first = post.mock.calls.length === 1 ? { ...status, running: true, processed: 2 } : status
				return Promise.resolve(Response.json({ ...libraryStatus, mediainfo: { ...first, scope } }, { status: 202 }))
			}
			case '/api/library/v1/status': {
				expect(init?.method).toBe('GET')
				const scope = post.mock.calls.at(-1)?.[0]
				return showScanFinished.then(() => Response.json({ ...libraryStatus, mediainfo: { ...status, scope } }))
			}
			default:
				throw new Error(`Unexpected request ${pathname}`)
		}
	})
	vi.stubGlobal('fetch', request)
	render(
		<MemoryRouter initialEntries={[`/library/tv/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)

	const actions = within(await screen.findByRole('region', { name: 'TV show actions' }))
	fireEvent.click(actions.getByRole('button', { name: 'Scan MediaInfo' }))
	await actions.findByRole('progressbar', { name: 'Refreshing MediaInfo · Fixture Show', value: { now: 2, max: 5 } })
	expect((screen.getByRole('button', { name: 'Scan MediaInfo for Season 1' }) as HTMLButtonElement).disabled).toBe(true)
	finishShowScan()
	await actions.findByText('MediaInfo · Fixture Show · 5 analyzed · 0 skipped', undefined, { timeout: 3_000 })

	fireEvent.click(screen.getByRole('button', { name: 'Scan MediaInfo for Season 1' }))
	await screen.findByText('MediaInfo · Fixture Show · Season 1 · 5 analyzed · 0 skipped')
	fireEvent.click(screen.getByRole('button', { name: 'View 1 file for S01E01' }))
	const drawer = within(await screen.findByRole('dialog', { name: episodeDrawerName }))
	fireEvent.click(drawer.getByRole('button', { name: 'Scan MediaInfo for S01E01' }))
	await drawer.findByText('MediaInfo · Fixture Show · S01E01 · 5 analyzed · 0 skipped')
	fireEvent.click(drawer.getByRole('button', { name: 'Close' }))
	await waitFor(() => expect(screen.queryByRole('dialog', { name: episodeDrawerName })).toBeNull())
	expect(screen.getByText('MediaInfo · Fixture Show · S01E01 · 5 analyzed · 0 skipped')).toBeTruthy()
	expect(post.mock.calls.map(([scope]) => scope)).toEqual([
		{ showKey: title.key },
		{ showKey: title.key, season: 1 },
		{ showKey: title.key, episodeId: episode.id },
	])
	await waitFor(() => expect(details).toHaveBeenCalledTimes(4))
})

test.each([
	{ kind: 'movie', searchLabel: 'Search movies' },
	{ kind: 'show', searchLabel: 'Search TV shows' },
] as const)('filters unmatched $kind titles separately from Needs review and preserves search', async ({ kind, searchLabel }) => {
	const unmatched = mediaTitle(kind, 'unmatched-title', 'Pilot Unmatched')
	const other = mediaTitle(kind, 'other-title', 'Other Unmatched')
	const review = { ...mediaTitle(kind, 'review-title', 'Pilot Review'), matchStatus: 'needs-review' as const }
	const matched = mediaTitle(kind, 'matched-title', 'Pilot Matched', candidate(12, 'Pilot Matched'))
	showLibrary(kind, () => titlesResponse([unmatched, other, review, matched]))
	await screen.findByRole('link', { name: matched.title })

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: false }))
	expect(screen.getByRole('link', { name: unmatched.title })).toBeTruthy()
	expect(screen.getByRole('link', { name: other.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: review.title })).toBeNull()
	expect(screen.queryByRole('link', { name: matched.title })).toBeNull()

	const search = screen.getByRole<HTMLInputElement>('textbox', { name: searchLabel })
	fireEvent.change(search, { target: { value: 'pilot' } })
	expect(screen.queryByRole('link', { name: other.title })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Needs review', pressed: false }))
	expect(screen.getByRole('button', { name: 'Unmatched', pressed: false })).toBeTruthy()
	expect(screen.getByRole('link', { name: review.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: unmatched.title })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'Needs review', pressed: true }))
	expect(screen.getByRole('link', { name: unmatched.title })).toBeTruthy()
	expect(screen.getByRole('link', { name: matched.title })).toBeTruthy()
	expect(search.value).toBe('pilot')
})

test('supports regex and plain search on media tables and explains invalid patterns', async () => {
	const one = mediaTitle('movie', 'beacon-one', 'Beacon 117')
	const two = mediaTitle('movie', 'beacon-two', 'Beacon 230')
	const three = mediaTitle('movie', 'harbor-three', 'Harbor 117')
	showLibrary('movie', () => titlesResponse([one, two, three]))
	await screen.findByRole('link', { name: one.title })
	const search = screen.getByRole('textbox', { name: 'Search movies' })

	fireEvent.change(search, { target: { value: '/^beacon 1\\d+$' } })
	expect(screen.getByRole('link', { name: one.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: two.title })).toBeNull()
	expect(screen.queryByRole('link', { name: three.title })).toBeNull()

	fireEvent.change(search, { target: { value: '/[' } })
	expect(search.getAttribute('aria-invalid')).toBe('true')
	expect(screen.queryByRole('link', { name: one.title })).toBeNull()

	fireEvent.change(search, { target: { value: '230 Beacon' } })
	expect(search.getAttribute('aria-invalid')).not.toBe('true')
	expect(screen.getByRole('link', { name: two.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: one.title })).toBeNull()
})

test('paginates the library table with the shared page selector and fixed or automatic row counts', async () => {
	vi.stubGlobal('innerHeight', 500)
	const movies = Array.from({ length: 21 }, (_, index) => {
		const id = index + 1
		return mediaTitle('movie', `feature-${id}`, `Feature ${id}`)
	})
	showLibrary('movie', () => titlesResponse(movies))
	await screen.findByRole('link', { name: 'Feature 1' })
	const rowsPerPage = () => screen.getByLabelText('Rows per page', { selector: 'button' })
	expect(within(rowsPerPage()).getByText('auto')).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Feature 21' })).toBeNull()
	const table = screen.getByRole('grid', { name: 'Movies' })
	const scrollArea = table.parentElement
	const pagination = screen.getByRole('navigation', { name: 'Movies pages' })
	expect(scrollArea?.classList.contains('overflow-auto')).toBe(true)
	expect(scrollArea?.classList.contains('flex-1')).toBe(true)
	expect(pagination.closest('[data-library-table-fill]')).toBe(table.closest('[data-library-table-fill]'))
	expect(scrollArea?.contains(pagination)).toBe(false)

	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: '5' }))
	expect(await screen.findByRole('link', { name: 'Feature 5' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Feature 6' })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
	expect(screen.getByRole('link', { name: 'Feature 6' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Feature 1' })).toBeNull()

	fireEvent.click(rowsPerPage())
	fireEvent.click(await screen.findByRole('option', { name: 'auto' }))
	expect(await screen.findByRole('link', { name: 'Feature 1' })).toBeTruthy()
	expect(await screen.findByRole('link', { name: 'Feature 6' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Feature 21' })).toBeNull()
})

test('remembers separate rows-per-page preferences when Library tables remount', async () => {
	async function open(kind: MediaKind) {
		showLibrary(kind, () => titlesResponse([mediaTitle(kind, 'fixture', 'Fixture')]))
		await screen.findByRole('link', { name: 'Fixture' })
		return screen.getByLabelText('Rows per page', { selector: 'button' })
	}

	fireEvent.click(await open('movie'))
	fireEvent.click(await screen.findByRole('option', { name: '5' }))
	cleanup()

	const shows = await open('show')
	expect(within(shows).getByText('auto')).toBeTruthy()
	fireEvent.click(shows)
	fireEvent.click(await screen.findByRole('option', { name: '10' }))
	cleanup()

	expect(within(await open('movie')).getByText('5')).toBeTruthy()
	cleanup()
	expect(within(await open('show')).getByText('10')).toBeTruthy()
})

test('sorts TV episode counts and filters on the displayed Missing count', async () => {
	const alpha = { ...mediaTitle('show', 'alpha', 'Alpha', candidate(12, 'Alpha')), episodeCount: 20, missingEpisodeCount: 2 }
	const zebra = { ...mediaTitle('show', 'zebra', 'Zebra', candidate(13, 'Zebra')), episodeCount: 3, missingEpisodeCount: 3 }
	const complete = {
		...mediaTitle('show', 'complete', 'Complete', candidate(14, 'Complete')),
		episodeCount: 6,
		missingEpisodeCount: 0,
	}
	const unmatched = mediaTitle('show', 'unmatched', 'Unmatched')
	const openShows = () =>
		showLibrary('show', (url) => {
			expect(url.pathname).toBe(`${api}/titles`)
			expect(url.searchParams.get('today')).toBe(localDateKey())
			return titlesResponse([alpha, zebra, complete, unmatched])
		})
	openShows()

	const completeRow = rowFor(await screen.findByRole('link', { name: complete.title }))
	expect(within(completeRow).getByRole('gridcell', { name: '0' })).toBeTruthy()
	const unmatchedRow = rowFor(screen.getByRole('link', { name: unmatched.title }))
	expect(within(unmatchedRow).getAllByRole('gridcell', { name: '—' })).toHaveLength(2)
	const table = within(screen.getByRole('grid', { name: 'TV Shows' }))
	const orderedTitles = () => table.queryAllByRole('link').map((link) => link.textContent)
	fireEvent.click(table.getByRole('columnheader', { name: 'Episodes' }))
	expect(orderedTitles()).toEqual([zebra.title, complete.title, alpha.title, unmatched.title])
	fireEvent.click(table.getByRole('columnheader', { name: 'Missing' }))
	expect(orderedTitles()).toEqual([complete.title, alpha.title, zebra.title, unmatched.title])

	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: false }))
	expect(orderedTitles()).toEqual([alpha.title, zebra.title])
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search TV shows' })
	fireEvent.change(search, { target: { value: 'zebra' } })
	expect(orderedTitles()).toEqual([zebra.title])
	fireEvent.change(search, { target: { value: '' } })

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: false }))
	expect(orderedTitles()).toEqual([])
	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: true }))
	expect(orderedTitles()).toEqual([unmatched.title])

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: true }))
	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: false }))
	cleanup()
	openShows()
	await screen.findByRole('link', { name: alpha.title })
	expect(screen.getByRole('button', { name: 'Missing episodes', pressed: true })).toBeTruthy()
	expect(screen.queryByRole('link', { name: complete.title })).toBeNull()
	expect(screen.queryByRole('link', { name: unmatched.title })).toBeNull()
})

test('shows observed movie folders and keeps torrent search available with a saved folder preference', async () => {
	const title = {
		...mediaTitle('movie', 'tmdb_12', 'Canonical Title', candidate(12, 'Canonical Title', moviePoster)),
		observedFolders: ['Collection A/Canonical Title', 'Collection B/Canonical Title'],
		preferredFolder: 'Collection B/Canonical Title',
		trackerLinks: [{ tracker: 'Blutopia', url: 'https://blutopia.cc/movies/12' }],
	}
	const file: LibraryFile = {
		root: 'movies',
		path: 'Collection A/Canonical Title/Canonical.Title.2024.mkv',
		size: 1_500_000,
		mediaInfo: { videoCodecs: ['H265'], hdr: ['DVP8', 'HDR10'], audio: ['pt-br'], subtitles: ['en'] },
		modifiedAt: '2024-01-03T00:00:00Z',
		association: 'unassociated',
		torrents: [],
		stale: false,
	}
	const details = () => Response.json({ title, files: [file], episodes: [] })
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) => {
		const { pathname } = new URL(String(input))
		if (pathname === '/api/library/v1/status') {
			return Promise.resolve(
				Response.json({
					scanning: false,
					lastScanAt: null,
					roots: [],
					torrentInventory: 'ready',
					providers: { tmdb: true, tvdb: true },
					trackerSearchAvailable: true,
				})
			)
		}
		expect(pathname).toBe(`${api}/titles/${title.key}`)
		return Promise.resolve(details())
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`/library/movies/${title.key}`]}>
			<Routes>
				<Route element={<LibraryLayout />}>
					<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
				</Route>
			</Routes>
		</MemoryRouter>
	)
	const heading = await screen.findByRole('heading', { level: 1, name: title.title })
	expect(screen.getAllByRole('heading', { level: 1 })).toEqual([heading])
	const navbar = screen.getByRole('button', { name: 'QWB navigation' }).closest('header')
	expect(navbar?.contains(screen.getByRole('textbox', { name: 'Search movie files' }))).toBe(true)
	const header = within(detailsHeaderFor(heading))
	expect(header.getByRole('img', { name: `${title.title} poster` }).getAttribute('src')).toBe(moviePoster)
	expect(header.getByText('2024')).toBeTruthy()
	expect(header.getByText('Total file size').nextElementSibling?.textContent).toBe('1.5 MB')
	expect(header.getByText('Folder').nextElementSibling?.textContent).toBe('2 observed folders')
	const movieFiles = within(screen.getByRole('grid', { name: 'Movie files' }))
	const formats = within(movieFiles.getByRole('list', { name: 'Video formats' }))
	expect(formats.getByText('H265')).toBeTruthy()
	expect(formats.getByText('DVP8')).toBeTruthy()
	expect(formats.getByText('HDR10')).toBeTruthy()
	expect(within(movieFiles.getByRole('list', { name: 'Audio languages' })).getByText('🇧🇷')).toBeTruthy()
	const trackerLinks = within(header.getByRole('navigation', { name: 'Tracker links' }))
	const blutopia = trackerLinks.getByRole('link', { name: `View ${title.title} on Blutopia` })
	expect(blutopia.getAttribute('href')).toBe(title.trackerLinks[0].url)
	expect(blutopia.getAttribute('target')).toBe('_blank')
	expect(within(blutopia).getByText('BLU')).toBeTruthy()
	const actions = within(header.getByRole('region', { name: 'Movie actions' }))
	expect(actions.getByRole('link', { name: 'View on TMDB' }).getAttribute('href')).toBe('https://www.themoviedb.org/movie/12')
	expect(actions.getByRole('button', { name: 'Change match' })).toBeTruthy()
	expect(actions.getByRole('button', { name: `Find torrents for ${title.title}` })).toBeTruthy()
	expect(header.queryByLabelText('Save path')).toBeNull()
	expect(fetchRequest.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/show-header'))).toBe(false)
})

test('searches for movie replacements and manages individual movie files', async () => {
	const title = { ...mediaTitle('movie', 'tmdb_12', 'Fixture Movie', candidate(12, 'Fixture Movie')), fileCount: 2 }
	const file: LibraryFile = {
		root: 'movies',
		path: `${title.folder}/Fixture.Movie.2024.mkv`,
		size: 1_500_000,
		modifiedAt: '2024-01-03T00:00:00Z',
		association: 'linked',
		torrents: [
			{
				hash: 'a'.repeat(40),
				index: 0,
				name: 'Fixture Movie Release',
				progress: 1,
				priority: 1,
				evidence: 'path',
				tracker: 'aither.cc',
			},
		],
		stale: false,
	}
	const sibling: LibraryFile = {
		...file,
		path: `${title.folder}/Fixture.Movie.Alternative.mkv`,
		association: 'unassociated',
		torrents: [],
	}
	const fileTarget = { kind: 'file', root: file.root, path: file.path }
	const filePath = `/movies/${file.path}`
	const search = vi.fn()
	const preview = vi.fn()
	const remove = vi.fn()
	let files = [file, sibling]
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			switch (pathname) {
				case `${api}/titles/${title.key}`:
					return Promise.resolve(Response.json({ title: { ...title, fileCount: files.length }, files, episodes: [] }))
				case `${api}/tracker-search`: {
					search(JSON.parse(String(init?.body)))
					return Promise.resolve(Response.json({ targetLabel: title.title, releases: [], errors: [] }))
				}
				case '/api/library/v1/folders/delete-preview': {
					preview(JSON.parse(String(init?.body)))
					return Promise.resolve(Response.json({ ...fileTarget, id: 'preview-1', files: [file] }))
				}
				case '/api/library/v1/folders/delete': {
					remove(JSON.parse(String(init?.body)))
					files = [sibling]
					return Promise.resolve(Response.json({ deleted: 1, errors: [] }))
				}
				default:
					throw new Error(`Unexpected request ${pathname}`)
			}
		})
	)
	render(
		<MemoryRouter initialEntries={[`/library/movies/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
			</Routes>
		</MemoryRouter>
	)

	const heading = await screen.findByRole('heading', { level: 1, name: title.title })
	const header = within(detailsHeaderFor(heading))
	fireEvent.click(header.getByRole('button', { name: `Find torrents for ${title.title}` }))
	const movieSearch = within(await screen.findByRole('dialog'))
	expect(await movieSearch.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenNthCalledWith(1, { target: { kind: 'movie', tmdbId: title.metadata?.id, movieKey: title.key } })
	fireEvent.click(movieSearch.getByText('Close'))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

	const row = within(rowFor(screen.getByText(filePath)))
	expect(row.getByText('1 torrent link')).toBeTruthy()
	expect(row.getByTitle('aither.cc')).toBeTruthy()
	fireEvent.click(row.getByRole('button', { name: `Find torrents for ${filePath}` }))
	const fileSearch = within(await screen.findByRole('dialog'))
	expect(await fileSearch.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenNthCalledWith(2, { target: fileTarget })
	fireEvent.click(fileSearch.getByText('Close'))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

	fireEvent.click(row.getByRole('button', { name: `Delete indexed file ${filePath}` }))
	const deletion = within(await screen.findByRole('dialog'))
	expect(await deletion.findByText('Permanently delete this indexed file?')).toBeTruthy()
	expect(deletion.getByText('This file is linked to a torrent.')).toBeTruthy()
	expect(within(deletion.getByRole('list', { name: 'Files to delete' })).getByRole('listitem').textContent).toBe(filePath)
	expect(preview).toHaveBeenCalledExactlyOnceWith(fileTarget)
	expect(remove).not.toHaveBeenCalled()
	fireEvent.click(deletion.getByRole('button', { name: 'Delete file' }))
	await waitFor(() => expect(screen.queryByText(filePath)).toBeNull())
	expect(remove).toHaveBeenCalledExactlyOnceWith({ id: 'preview-1' })
	expect(screen.getByText(`/movies/${sibling.path}`)).toBeTruthy()
	expect(screen.getByRole('heading', { name: title.title })).toBeTruthy()
})

test('loads tracker links separately while refreshing only the current movie', async () => {
	const title = {
		...mediaTitle('movie', 'tmdb_12', 'Canonical Title', candidate(12, 'Canonical Title', null)),
		trackerLinks: undefined,
		fileCount: 0,
		localStatus: 'absent' as const,
		torrentStatus: 'none' as const,
	}
	const file: LibraryFile = {
		root: 'movies',
		path: `${title.folder}/Canonical.Title.2024.mkv`,
		size: 1_500_000,
		modifiedAt: '2024-01-03T00:00:00Z',
		association: 'unassociated',
		torrents: [],
		stale: false,
	}
	const detailPath = `${api}/titles/${title.key}`
	const trackerLinksPath = `${detailPath}/tracker-links`
	let resolveTrackerLinks: (response: Response) => void = () => undefined
	const pendingTrackerLinks = new Promise<Response>((resolve) => {
		resolveTrackerLinks = resolve
	})
	let refreshed = false
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		if (pathname === trackerLinksPath) {
			return pendingTrackerLinks
		}
		if (pathname === `${detailPath}/refresh-filesystem`) {
			expect(init?.method).toBe('POST')
			expect(init?.body).toBeUndefined()
			refreshed = true
			return Promise.resolve(Response.json({ folders: [title.folder], lastRefreshedAt: file.modifiedAt }))
		}
		expect(pathname).toBe(detailPath)
		return Promise.resolve(
			Response.json({
				title: refreshed ? { ...title, fileCount: 1, localStatus: 'present' } : title,
				files: refreshed ? [file] : [],
				episodes: [],
			})
		)
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`/library/movies/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
			</Routes>
		</MemoryRouter>
	)
	const heading = await screen.findByRole('heading', { level: 1, name: title.title })
	const headerElement = detailsHeaderFor(heading)
	const header = within(headerElement)
	expect(headerElement.querySelector('[data-poster-placeholder]')).toBeTruthy()
	expect(header.getByText('Total file size').nextElementSibling?.textContent).toBe('0 B')
	const actions = within(header.getByRole('region', { name: 'Movie actions' }))
	expect(actions.getByRole('button', { name: `Find torrents for ${title.title}` })).toBeTruthy()
	expect(header.queryByRole('navigation', { name: 'Tracker links' })).toBeNull()
	expect(actions.queryByRole('button', { name: 'Refresh show files' })).toBeNull()
	expect(actions.queryByRole('button', { name: 'Delete show' })).toBeNull()
	fireEvent.click(actions.getByRole('button', { name: 'Refresh movie files' }))
	expect(await screen.findByText(`/movies/${file.path}`)).toBeTruthy()
	expect(header.getByText('Total file size').nextElementSibling?.textContent).toBe('1.5 MB')
	expect(actions.getByRole('button', { name: `Find torrents for ${title.title}` })).toBeTruthy()
	expect(header.queryByRole('navigation', { name: 'Tracker links' })).toBeNull()
	const trackerUrl = 'https://blutopia.cc/movies/12'
	resolveTrackerLinks(Response.json([{ tracker: 'Blutopia', url: trackerUrl }]))
	expect((await header.findByRole('link', { name: `View ${title.title} on Blutopia` })).getAttribute('href')).toBe(trackerUrl)
	expect(fetchRequest.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[detailPath, 'GET'],
		[trackerLinksPath, 'GET'],
		[`${detailPath}/refresh-filesystem`, 'POST'],
		[detailPath, 'GET'],
	])
})

test.each([
	{ status: 'ended', endYear: 2024, savedPoster: showPoster, years: '2021–2024' },
	{ status: 'continuing', endYear: null, savedPoster: null, years: '2021–Present' },
] as const)(
	'shows the poster, years, indexed file size, and controls for a $status show',
	async ({ status, endYear, savedPoster, years }) => {
		const title = {
			...mediaTitle('show', 'tvdb_12', 'Fixture Show', candidate(12, 'Fixture Show', savedPoster)),
			observedFolders: ['Fixture Show', 'Other/Fixture Show'],
			trackerLinks: [
				{ tracker: 'Blutopia', url: 'https://blutopia.cc/tv/34' },
				{ tracker: 'Aither', url: 'https://aither.cc/tv/34' },
			],
		}
		const detailPath = `${api}/titles/${title.key}`
		const first: LibraryFile = {
			root: 'tvshows',
			path: 'Fixture Show/Fixture.Show.S01E01.mkv',
			size: 1_500_000,
			modifiedAt: '2024-01-03T00:00:00Z',
			association: 'unassociated',
			torrents: [],
			stale: false,
		}
		const second = { ...first, path: 'Fixture Show/Fixture.Show.S01E02.mkv', size: 1_000_000 }
		const header: TvShowHeader = { posterUrl: providerPoster, startYear: 2021, endYear, status }
		const search = vi.fn()
		let resolveHeader: (response: Response) => void = () => undefined
		const pendingHeader = new Promise<Response>((resolve) => {
			resolveHeader = resolve
		})
		const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			switch (pathname) {
				case '/api/library/v1/status':
					return Promise.resolve(
						Response.json({
							scanning: false,
							lastScanAt: null,
							roots: [],
							torrentInventory: 'ready',
							providers: { tmdb: true, tvdb: true },
							trackerSearchAvailable: true,
						})
					)
				case detailPath:
					return Promise.resolve(Response.json({ title, files: [first, second, first], episodes: [] }))
				case `${detailPath}/preferred-folder`:
					return Promise.resolve(showSavePathResponse())
				case `${detailPath}/show-header`:
					return pendingHeader
				case `${api}/tracker-search`: {
					search(JSON.parse(String(init?.body)))
					return Promise.resolve(Response.json({ targetLabel: title.title, releases: [], errors: [] }))
				}
				default:
					throw new Error(`Unexpected fixture endpoint: ${pathname}`)
			}
		})
		vi.stubGlobal('fetch', fetchRequest)
		render(
			<MemoryRouter initialEntries={[`/library/tv/${title.key}`]}>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
					</Route>
				</Routes>
			</MemoryRouter>
		)
		const heading = await screen.findByRole('heading', { level: 1, name: title.title })
		expect(screen.getAllByRole('heading', { level: 1 })).toEqual([heading])
		const showHeader = within(detailsHeaderFor(heading))
		const posterName = { name: `${title.title} poster` }
		expect(showHeader.getByText('2024')).toBeTruthy()
		expect(showHeader.getByText('Total file size').nextElementSibling?.textContent).toBe('2.5 MB')
		expect(showHeader.queryByRole('img', posterName)?.getAttribute('src') ?? null).toBe(savedPoster)
		expect(showHeader.getByRole('link', { name: 'View on TVDB' })).toBeTruthy()
		const trackerLinks = within(showHeader.getByRole('navigation', { name: 'Tracker links' }))
		for (const { tracker, url } of title.trackerLinks) {
			expect(trackerLinks.getByRole('link', { name: `View ${title.title} on ${tracker}` }).getAttribute('href')).toBe(url)
		}
		expect(showHeader.getByRole('button', { name: 'Refresh show files' })).toBeTruthy()
		expect(await showHeader.findByRole('button', { name: 'Change match' })).toBeTruthy()
		expect(showHeader.getByRole('button', { name: 'Delete show' })).toBeTruthy()
		expect(showHeader.queryByLabelText('Save path')).toBeNull()
		expect(fetchRequest.mock.calls.some(([url]) => new URL(String(url)).pathname === `${detailPath}/preferred-folder`)).toBe(false)
		if (status === 'ended') {
			fireEvent.click(showHeader.getByRole('button', { name: 'Set download folder' }))
		} else {
			fireEvent.keyDown(showHeader.getByRole('button', { name: 'Actions' }), { key: 'Enter' })
			const actions = within(await screen.findByRole('menu', { name: 'Actions' }))
			fireEvent.click(actions.getByRole('menuitem', { name: 'Set download folder' }))
		}
		const folderDialog = within(await screen.findByRole('dialog', { name: 'Download folder' }))
		const savePath = folderDialog.getByLabelText('Save path')
		const suggestions = document.getElementById(savePath.getAttribute('list') ?? '')
		expect(suggestions?.querySelector('option[value="Other/Fixture Show"]')).toBeTruthy()
		expect(folderDialog.getByText('Choose a download folder before adding torrents for this title.')).toBeTruthy()
		fireEvent.click(folderDialog.getByRole('button', { name: 'Close' }))
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Download folder' })).toBeNull())
		await waitFor(() =>
			expect(fetchRequest.mock.calls.some(([url]) => new URL(String(url)).pathname === `${detailPath}/show-header`)).toBe(true)
		)

		resolveHeader(Response.json(header))
		expect(await showHeader.findByText(years)).toBeTruthy()
		const poster = showHeader.getByRole('img', posterName)
		expect(poster.getAttribute('src')).toBe(savedPoster ?? providerPoster)
		fireEvent.error(poster)
		expect(showHeader.queryByRole('img', posterName)).toBeNull()
		expect(showHeader.getByRole('heading', { level: 1, name: title.title })).toBe(heading)
		fireEvent.click(showHeader.getByRole('button', { name: `Find torrents for ${title.title}` }))
		const finder = within(await screen.findByRole('dialog'))
		expect(finder.getByText(`${title.title} · Complete series`)).toBeTruthy()
		expect(await finder.findByText('No releases found.')).toBeTruthy()
		expect(search).toHaveBeenCalledExactlyOnceWith({ target: { kind: 'show', showKey: title.key } })
	}
)

test('refreshes only the current show and reloads its episode file list', async () => {
	const title = mediaTitle('show', 'tvdb_12', 'Fixture Show', candidate(12, 'Fixture Show'))
	const detailPath = `${api}/titles/${title.key}`
	const episode: MediaEpisode = {
		id: 42,
		season: 1,
		number: 2,
		title: 'The fixture episode',
		airDate: null,
		localStatus: 'absent',
		torrentStatus: 'none',
		files: [],
		torrents: [],
	}
	const file = {
		root: 'tvshows',
		path: `${title.folder}/Fixture.Show.S01E02.mkv`,
		size: 42,
		modifiedAt: '2024-01-03T00:00:00Z',
		association: 'unassociated',
		torrents: [],
		stale: false,
	}
	let refreshed = false
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		if (pathname === `${detailPath}/show-header`) {
			const header: TvShowHeader = { posterUrl: null, startYear: 2024, endYear: null, status: 'unknown' }
			return Promise.resolve(Response.json(header))
		}
		if (pathname === `${detailPath}/refresh-filesystem`) {
			expect(init?.method).toBe('POST')
			expect(init?.body).toBeUndefined()
			refreshed = true
			return Promise.resolve(Response.json({ folders: [title.folder], lastRefreshedAt: file.modifiedAt }))
		}
		expect(pathname).toBe(detailPath)
		return Promise.resolve(
			Response.json({
				title,
				files: refreshed ? [file] : [],
				episodes: [refreshed ? { ...episode, localStatus: 'present', files: [file] } : episode],
			})
		)
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`/library/tv/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)
	expect(await screen.findByText('No file')).toBeTruthy()
	fireEvent.change(screen.getByRole('textbox', { name: 'Search episodes' }), { target: { value: 'S01E02' } })
	fireEvent.click(screen.getByRole('button', { name: 'Refresh show files' }))
	expect(await screen.findByText('On disk')).toBeTruthy()
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search episodes' }).value).toBe('S01E02')
	expect(fetchRequest.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[detailPath, 'GET'],
		[`${detailPath}/show-header`, 'GET'],
		[`${detailPath}/refresh-filesystem`, 'POST'],
		[detailPath, 'GET'],
	])
})

test.each([
	{ kind: 'movie', route: '/library/movies', key: 'tmdb_12', poster: moviePoster, years: '2024', refreshedYears: '2025' },
	{ kind: 'show', route: '/library/tv', key: 'tvdb_12', poster: showPoster, years: '2020–Present', refreshedYears: '2020–2025' },
] as const)('refreshes metadata for the current $kind and preserves it when the provider fails', async (fixture) => {
	const { kind, route, key, poster, years, refreshedYears } = fixture
	const title = { ...mediaTitle(kind, key, 'Original Title', candidate(12, 'Original Title', poster)), trackerLinks: undefined }
	const newPoster = poster.replace('fixture.jpg', 'updated.jpg')
	const updatedTitle = {
		...title,
		title: 'Updated Title',
		year: 2025,
		metadata: { ...candidate(12, 'Updated Title', newPoster), year: 2025 },
	}
	const detailPath = `${api}/titles/${key}`
	const refreshPath = `${detailPath}/refresh-metadata`
	const showHeaderPath = `${detailPath}/show-header`
	const trackerLinksPath = `${detailPath}/tracker-links`
	const details = (media: MediaTitle) => ({ title: media, files: [], episodes: [], providers: { tmdb: true, tvdb: true } })
	let refreshAttempts = 0
	let refreshed = false
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		if (pathname === refreshPath) {
			expect(init?.method).toBe('POST')
			expect(init?.body).toBeUndefined()
			refreshAttempts++
			if (refreshAttempts === 1) {
				return Promise.resolve(Response.json({ error: 'The metadata provider is unavailable.' }, { status: 503 }))
			}
			refreshed = true
			return Promise.resolve(Response.json(details(updatedTitle)))
		}
		expect(init?.method).toBe('GET')
		switch (pathname) {
			case trackerLinksPath:
				return Promise.resolve(Response.json([{ tracker: 'Blutopia', url: `https://blutopia.cc/${kind}/12` }]))
			case showHeaderPath: {
				expect(kind).toBe('show')
				const header: TvShowHeader = {
					posterUrl: null,
					startYear: 2020,
					...(refreshed ? { endYear: 2025, status: 'ended' } : { endYear: null, status: 'continuing' }),
				}
				return Promise.resolve(Response.json(header))
			}
			default: {
				expect(pathname).toBe(detailPath)
				return Promise.resolve(Response.json(details(refreshed ? updatedTitle : title)))
			}
		}
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`${route}/${key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path={`${route}/:key`} />
			</Routes>
		</MemoryRouter>
	)
	const heading = await screen.findByRole('heading', { level: 1, name: title.title })
	const header = within(detailsHeaderFor(heading))
	expect(await header.findByText(years)).toBeTruthy()
	expect((await header.findByRole('link', { name: `View ${title.title} on Blutopia` })).getAttribute('href')).toBe(
		`https://blutopia.cc/${kind}/12`
	)
	const refreshButton = header.getByRole('button', { name: 'Refresh metadata' })
	fireEvent.click(refreshButton)
	expect(await screen.findByText('The metadata provider is unavailable.')).toBeTruthy()
	expect(header.getByRole('heading', { level: 1, name: title.title })).toBe(heading)
	expect(header.getByText(years)).toBeTruthy()
	expect(header.getByRole('img', { name: `${title.title} poster` }).getAttribute('src')).toBe(poster)

	fireEvent.click(refreshButton)
	const updatedHeading = await screen.findByRole('heading', { level: 1, name: updatedTitle.title })
	const updatedHeader = within(detailsHeaderFor(updatedHeading))
	expect(await updatedHeader.findByText(refreshedYears)).toBeTruthy()
	expect(updatedHeader.getByRole('img', { name: `${updatedTitle.title} poster` }).getAttribute('src')).toBe(newPoster)
	await waitFor(() =>
		expect(updatedHeader.getByRole('link', { name: `View ${updatedTitle.title} on Blutopia` }).getAttribute('href')).toBe(
			`https://blutopia.cc/${kind}/12`
		)
	)
	expect(screen.queryByText('The metadata provider is unavailable.')).toBeNull()
	const requestsTo = (path: string) => fetchRequest.mock.calls.filter(([url]) => new URL(String(url)).pathname === path)
	expect(requestsTo(refreshPath)).toHaveLength(2)
	await waitFor(() => expect(requestsTo(detailPath)).toHaveLength(2))
	expect(requestsTo(showHeaderPath)).toHaveLength(kind === 'show' ? 2 : 0)
	await waitFor(() => expect(requestsTo(trackerLinksPath)).toHaveLength(2))
})

test.each([
	{ kind: 'movie', provider: 'TMDB', poster: moviePoster },
	{ kind: 'show', provider: 'TVDB', poster: showPoster },
] as const)('shows a lazy $provider poster and uses the same fallback for absent and broken artwork', async ({ kind, poster }) => {
	const withArtwork = mediaTitle(kind, 'fixture-art', 'Fixture With Art', candidate(12, 'Fixture With Art', poster))
	const noArtwork = mediaTitle(kind, 'fixture-no-art', 'Fixture Without Art', candidate(13, 'Fixture Without Art', null))
	const unmatched = mediaTitle(kind, 'fixture-unmatched', 'Fixture Unmatched')
	showLibrary(kind, () => titlesResponse([withArtwork, noArtwork, unmatched]))

	const matchedRow = rowFor(await screen.findByRole('link', { name: withArtwork.title }))
	const thumbnail = matchedRow.querySelector('[data-media-poster] img')
	expect(thumbnail?.getAttribute('src')).toBe(poster)
	expect(thumbnail?.getAttribute('alt')).toBe('')
	expect(thumbnail?.getAttribute('loading')).toBe('lazy')
	expect(matchedRow.querySelector('[data-poster-placeholder]')).toBeNull()
	for (const title of [noArtwork.title, unmatched.title]) {
		const row = rowFor(screen.getByRole('link', { name: title }))
		expect(row.querySelector('[data-media-poster] img')).toBeNull()
		expect(row.querySelector('[data-poster-placeholder]')).toBeTruthy()
	}

	if (!thumbnail) {
		throw new Error('The artwork fixture did not render an image.')
	}
	fireEvent.error(thumbnail)
	expect(matchedRow.querySelector('[data-media-poster] img')).toBeNull()
	expect(matchedRow.querySelector('[data-poster-placeholder]')).toBeTruthy()
})

test('right-click changes the selected movie match, reloads the same row, and keeps the table filter', async () => {
	const selected = mediaTitle('movie', 'fixture-feature', 'Fixture Feature', candidate(12, 'Fixture Feature', moviePoster))
	const other = mediaTitle('movie', 'another-film', 'Another Film')
	const replacement = candidate(34, 'Fixture Feature Revised', 'https://image.tmdb.org/t/p/w185/updated-fixture.jpg')
	const unrelated = candidate(35, 'Fixture Series')
	const matched = { ...selected, title: replacement.title, metadata: replacement }
	let titleList = [selected, other]
	const fetch = showLibrary('movie', (url, init) => {
		switch (url.pathname) {
			case `${api}/titles`:
				return titlesResponse(titleList)
			case `${api}/titles/${selected.key}/matches`:
				return Response.json({ candidates: [replacement, unrelated] })
			case `${api}/titles/${selected.key}/match`: {
				expect(init?.method).toBe('PUT')
				expect(JSON.parse(String(init?.body))).toEqual({ id: replacement.id })
				titleList = [matched, other]
				return Response.json({ title: matched, episodes: [], files: [] })
			}
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})
	await screen.findByRole('link', { name: other.title })
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search movies' })
	fireEvent.change(search, { target: { value: 'feature' } })
	expect(screen.queryByRole('link', { name: other.title })).toBeNull()

	const oldLink = screen.getByRole('link', { name: selected.title })
	const href = oldLink.getAttribute('href')
	fireEvent.contextMenu(rowFor(oldLink), { clientX: 120, clientY: 90 })
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Change match' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Choose a TMDB match' }))
	await dialog.findByRole('button', { name: 'Use Fixture Series (2024)' })
	const proposedEntry = dialog.getByRole('link', { name: 'View Fixture Feature Revised (2024) on TMDB' })
	expect(proposedEntry.getAttribute('href')).toBe('https://www.themoviedb.org/movie/34')
	expect(proposedEntry.getAttribute('target')).toBe('_blank')
	expect(proposedEntry.getAttribute('rel')).toBe('noopener noreferrer')
	expect(dialog.getByRole('link', { name: 'View Fixture Series (2024) on TMDB' }).getAttribute('href')).toBe(
		'https://www.themoviedb.org/movie/35'
	)
	fireEvent.change(dialog.getByLabelText('Search TMDB'), { target: { value: '/revised$' } })
	expect(dialog.queryByRole('button', { name: 'Use Fixture Series (2024)' })).toBeNull()
	expect(dialog.queryByRole('link', { name: 'View Fixture Series (2024) on TMDB' })).toBeNull()
	fireEvent.click(dialog.getByRole('button', { name: 'Use Fixture Feature Revised (2024)' }))

	const updatedLink = await screen.findByRole('link', { name: replacement.title })
	expect(updatedLink.getAttribute('href')).toBe(href)
	expect(rowFor(updatedLink).querySelector('img')?.getAttribute('src')).toBe(replacement.posterUrl)
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search movies' }).value).toBe('feature')
	expect(screen.queryByRole('link', { name: other.title })).toBeNull()
	expect(screen.queryByRole('dialog', { name: 'Choose a TMDB match' })).toBeNull()
	expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[`${api}/titles`, 'GET'],
		[`${api}/titles/${selected.key}/matches`, 'GET'],
		[`${api}/titles/${selected.key}/match`, 'PUT'],
		[`${api}/titles`, 'GET'],
	])
})

test.each([
	{ kind: 'movie', provider: 'TMDB', searchLabel: 'Search movies' },
	{ kind: 'show', provider: 'TVDB', searchLabel: 'Search TV shows' },
] as const)('leaves the table usable while saving a $provider match', async ({ kind, provider, searchLabel }) => {
	const selected = mediaTitle(kind, 'fixture-title', 'Fixture Original')
	const replacement = candidate(34, 'Fixture Replacement')
	const matched = { ...selected, title: replacement.title, metadata: replacement, matchStatus: 'matched' as const }
	let current = selected
	let writeSignal: AbortSignal | null | undefined
	let complete: (response: Response) => void = () => undefined
	const write = new Promise<Response>((resolve) => {
		complete = resolve
	})
	showLibrary(kind, (url, init) => {
		switch (url.pathname) {
			case `${api}/titles`:
				return titlesResponse([current])
			case `${api}/titles/${selected.key}/matches`:
				return Response.json({ candidates: [replacement] })
			case `${api}/titles/${selected.key}/match`: {
				writeSignal = init?.signal
				return write
			}
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})

	const row = rowFor(await screen.findByRole('link', { name: selected.title }))
	fireEvent.contextMenu(row, { clientX: 120, clientY: 90 })
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Match title' }))
	const dialog = within(await screen.findByRole('dialog', { name: `Choose a ${provider} match` }))
	fireEvent.click(await dialog.findByRole('button', { name: 'Use Fixture Replacement (2024)' }))
	const dismiss = dialog.getByRole('button', { name: 'Continue in background' })
	if (kind === 'show') {
		fireEvent.keyDown(dismiss, { key: 'Escape' })
	} else {
		fireEvent.click(dismiss)
	}
	await waitFor(() => expect(screen.queryByRole('dialog', { name: `Choose a ${provider} match` })).toBeNull())
	expect(writeSignal?.aborted).toBe(false)
	expect(screen.getByText('Saving the match for Fixture Original…')).toBeTruthy()

	const search = screen.getByRole<HTMLInputElement>('textbox', { name: searchLabel })
	fireEvent.change(search, { target: { value: 'replacement' } })
	expect(screen.queryByRole('link', { name: selected.title })).toBeNull()
	current = matched
	complete(Response.json({ title: matched, episodes: [], files: [] }))
	expect(await screen.findByRole('link', { name: replacement.title })).toBeTruthy()
	expect(screen.queryByText('Saving the match for Fixture Original…')).toBeNull()
})

test('opens the TVDB match action from an unmatched row’s ellipsis', async () => {
	const show = mediaTitle('show', 'fixture-series', 'Fixture Series')
	const different = mediaTitle('show', 'different-series', 'Different Series', candidate(51, 'Different Series', showPoster))
	const selected = candidate(75, 'Fixture Series', showPoster)
	const fetch = showLibrary('show', (url) => {
		if (url.pathname === `${api}/titles`) {
			return titlesResponse([show, different])
		}
		if (url.pathname === `${api}/titles/${show.key}/matches`) {
			return Response.json({ candidates: [selected] })
		}
		throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
	})

	const row = rowFor(await screen.findByRole('link', { name: show.title }))
	expect(screen.queryByRole('button', { name: 'Add TV show' })).toBeNull()
	fireEvent.click(within(row).getByRole('button', { name: `Actions for ${show.title}` }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Match title' }))
	const dialog = await screen.findByRole('dialog', { name: 'Choose a TVDB match' })
	expect(await within(dialog).findByRole('button', { name: 'Use Fixture Series (2024)' })).toBeTruthy()
	expect(within(dialog).queryByRole('link')).toBeNull()
	expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([`${api}/titles`, `${api}/titles/${show.key}/matches`])
})

test('adds a TVDB series from Watchlist, then removes it from TV Shows after confirmation', async () => {
	const selected = candidate(75, 'Fixture Series', showPoster)
	const show = {
		...mediaTitle('show', 'tvdb_75', selected.title, selected),
		folder: '',
		observedFolders: [],
		fileCount: 0,
		localStatus: 'absent' as const,
		torrentStatus: 'none' as const,
	}
	const detail = { title: show, files: [], episodes: [] }
	const watched = { ...show, metadata: selected, addedAt: '2024-12-01T00:00:00Z' }
	let tracked = false
	let deletionAttempts = 0
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const url = new URL(String(input))
		switch (url.pathname) {
			case `${api}/watchlist`:
				return Promise.resolve(Response.json({ movies: [], tmdb: true, trackers: [] }))
			case `${api}/watchlist/shows`:
				return Promise.resolve(Response.json({ shows: tracked ? [watched] : [], tvdb: true, trackers: [] }))
			case `${api}/titles`:
				return Promise.resolve(titlesResponse(tracked ? [show] : []))
			case `${api}/shows/search`: {
				expect(init?.method).toBe('GET')
				expect(url.searchParams.get('q')).toBe('Fixture')
				return Promise.resolve(Response.json({ candidates: [selected] }))
			}
			case `${api}/watchlist/shows/${selected.id}`: {
				expect(init?.method).toBe('PUT')
				expect(init?.body).toBeUndefined()
				tracked = true
				return Promise.resolve(Response.json({ show: watched }))
			}
			case `${api}/titles/${show.key}`: {
				if (init?.method === 'DELETE') {
					deletionAttempts++
					if (deletionAttempts === 1) {
						return Promise.resolve(Response.json({ error: 'Could not remove the series. Try again.' }, { status: 409 }))
					}
					tracked = false
					return Promise.resolve(Response.json({ deleted: true }))
				}
				expect(tracked).toBe(true)
				return Promise.resolve(Response.json(detail))
			}
			case `${api}/titles/${show.key}/show-header`:
				return Promise.resolve(Response.json({ posterUrl: null, startYear: 2024, endYear: null, status: 'unknown' }))
			case `${api}/titles/${show.key}/preferred-folder`:
				return Promise.resolve(showSavePathResponse())
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={['/library/watchlist']}>
			<Routes>
				<Route element={<LibraryWatchlistPage />} path="/library/watchlist" />
				<Route element={<LibraryMediaPage kind="show" />} path="/library/tv" />
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)
	fireEvent.click(screen.getByRole('button', { name: 'TV shows' }))
	await screen.findByText('No TV shows on your watchlist.')
	const addShow = await screen.findByRole<HTMLButtonElement>('button', { name: 'Add TV show' })
	await waitFor(() => expect(addShow.disabled).toBe(false))
	fireEvent.click(addShow)
	const addDialog = within(await screen.findByRole('dialog', { name: 'Add TV show to watchlist' }))
	fireEvent.change(addDialog.getByRole('textbox', { name: 'TV show title' }), { target: { value: 'Fixture' } })
	fireEvent.click(addDialog.getByRole('button', { name: 'Search TVDB' }))
	fireEvent.click(await addDialog.findByRole('button', { name: 'Add Fixture Series (2024)' }))

	fireEvent.click(await screen.findByRole('link', { name: show.title }))
	expect(await screen.findByText('No local folder indexed')).toBeTruthy()
	fireEvent.click(await screen.findByRole('button', { name: 'Delete show' }))
	const deleteDialog = () => within(screen.getByRole('dialog', { name: 'Delete Fixture Series?' }))
	expect(
		deleteDialog().getByText('This removes the show from TV Shows and Calendar. Local files and torrents stay in place.')
	).toBeTruthy()
	fireEvent.click(deleteDialog().getByRole('button', { name: 'Cancel' }))
	await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete Fixture Series?' })).toBeNull())
	expect(deletionAttempts).toBe(0)

	fireEvent.click(screen.getByRole('button', { name: 'Delete show' }))
	fireEvent.click(deleteDialog().getByRole('button', { name: 'Delete show' }))
	expect(await deleteDialog().findByText('Could not remove the series. Try again.')).toBeTruthy()
	fireEvent.click(deleteDialog().getByRole('button', { name: 'Delete show' }))
	await screen.findByRole('grid', { name: 'TV Shows' })
	expect(screen.queryByRole('link', { name: show.title })).toBeNull()
	expect(tracked).toBe(false)
})

test('switches between movie and TV wishlists and removes just the selected series entry', async () => {
	const metadata = candidate(75, 'Fixture Series', showPoster)
	const watched = {
		...mediaTitle('show', 'tvdb_75', metadata.title, metadata),
		addedAt: '2024-12-01T00:00:00Z',
		missingEpisodeCount: 2,
		nextEpisode: { id: 150, season: 2, number: 1, title: 'The Return', airDate: '2099-12-02' },
	}
	const movie = { metadata: candidate(73, 'Fixture Movie'), releaseDate: null, localStatus: 'absent', torrentStatus: 'none' }
	let shows = [watched]
	const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((input, init) => {
		const { pathname, searchParams } = new URL(String(input))
		switch (pathname) {
			case `${api}/watchlist`:
				return Promise.resolve(Response.json({ movies: [movie], tmdb: true, trackers: [] }))
			case `${api}/watchlist/shows`: {
				expect(searchParams.get('today')).toBe(localDateKey())
				return Promise.resolve(Response.json({ shows, tvdb: true, trackers: ['Fixture'] }))
			}
			case `${api}/watchlist/shows/75`: {
				expect(init?.method).toBe('DELETE')
				shows = []
				return Promise.resolve(Response.json({ removed: true }))
			}
			default:
				throw new Error(`Unexpected watchlist endpoint: ${pathname}`)
		}
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter>
			<LibraryWatchlistPage />
		</MemoryRouter>
	)
	await screen.findByRole('link', { name: 'Fixture Movie (2024)' })
	fireEvent.click(screen.getByRole('button', { name: 'TV shows' }))
	const link = await screen.findByRole('link', { name: 'Fixture Series' })
	expect(link.getAttribute('href')).toBe('/library/tv/tvdb_75')
	expect(screen.getByText('S02E01 · The Return')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Remove Fixture Series from watchlist' }))
	await screen.findByText('No TV shows on your watchlist.')
	fireEvent.click(screen.getByRole('button', { name: 'Movies' }))
	await screen.findByRole('link', { name: 'Fixture Movie (2024)' })
})

test('requires a preview and confirms only the selected TV show files and folders', async () => {
	const title = mediaTitle('show', 'tvdb_75', 'Fixture Series', candidate(75, 'Fixture Series'))
	const file = { path: 'Fixture Series/Fixture.Series.S01E01.mkv', size: 12, association: 'linked' }
	const folders = ['Fixture Series', 'Fixture Series/Season 1']
	const path = `${api}/titles/${title.key}`
	const onDeleted = vi.fn()
	const onFilesChanged = vi.fn()
	let previews = 0
	let resolvePreview: (response: Response) => void = () => undefined
	const firstPreview = new Promise<Response>((resolve) => {
		resolvePreview = resolve
	})
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		expect(init?.method).toBe('POST')
		if (pathname === `${path}/delete-preview`) {
			previews++
			return previews === 1 ? firstPreview : Promise.resolve(Response.json({ id: 'preview-2', files: [file], folders }))
		}
		expect(pathname).toBe(`${path}/delete-files`)
		expect(JSON.parse(String(init?.body))).toEqual({ id: `preview-${previews}` })
		return Promise.resolve(
			Response.json(
				previews === 1
					? { deleted: false, deletedFiles: 0, deletedFolders: 1, errors: [{ path: file.path, message: 'File changed.' }] }
					: { deleted: true, deletedFiles: 1, deletedFolders: 2, errors: [] }
			)
		)
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(<DeleteMediaTitleDialog title={title} onClose={vi.fn()} onDeleted={onDeleted} onFilesChanged={onFilesChanged} />)
	const dialog = within(screen.getByRole('dialog', { name: 'Delete Fixture Series?' }))
	const option = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Also delete files and folders' })
	expect(option.checked).toBe(false)
	expect(fetchRequest).not.toHaveBeenCalled()
	fireEvent.click(option)
	const confirm = () => dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete show and files' })
	expect(confirm().disabled).toBe(true)
	resolvePreview(Response.json({ id: 'preview-1', files: [file], folders }))
	const files = within(await dialog.findByRole('list', { name: 'Files to delete' }))
	expect(files.getByText(`/tvshows/${file.path}`)).toBeTruthy()
	expect(within(dialog.getByRole('list', { name: 'Folders to delete' })).getByText('/tvshows/Fixture Series/Season 1')).toBeTruthy()
	expect(dialog.getByText('One file is linked to torrents. Those torrents may show missing files.')).toBeTruthy()
	expect(fetchRequest).toHaveBeenCalledTimes(1)

	fireEvent.click(confirm())
	expect(await dialog.findByText('File changed.')).toBeTruthy()
	expect(onDeleted).not.toHaveBeenCalled()
	expect(onFilesChanged).toHaveBeenCalledTimes(1)
	expect(confirm().disabled).toBe(true)
	fireEvent.click(dialog.getByRole('button', { name: 'Refresh deletion preview' }))
	await waitFor(() => expect(confirm().disabled).toBe(false))
	fireEvent.click(confirm())
	await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
})

test('lists the linked torrents before confirming torrent-only removal', async () => {
	const title = mediaTitle('show', 'tvdb_75', 'Fixture Series', candidate(75, 'Fixture Series'))
	const torrent = { hash: 'a'.repeat(40), name: 'Fixture.Series.S01', tracker: 'aither.cc' }
	const onDeleted = vi.fn()
	const path = `${api}/titles/${title.key}`
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		expect(init?.method).toBe('POST')
		if (pathname === `${path}/delete-preview`) {
			expect(JSON.parse(String(init?.body))).toEqual({ deleteFiles: false, removeTorrents: true })
			return Promise.resolve(Response.json({ id: 'torrent-preview', files: [], folders: [], torrents: [torrent] }))
		}
		expect(pathname).toBe(`${path}/delete-files`)
		expect(JSON.parse(String(init?.body))).toEqual({ id: 'torrent-preview' })
		return Promise.resolve(Response.json({ deleted: true, deletedFiles: 0, deletedFolders: 0, deletedTorrents: 1, errors: [] }))
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(<DeleteMediaTitleDialog title={title} onClose={vi.fn()} onDeleted={onDeleted} />)
	const dialog = within(screen.getByRole('dialog', { name: 'Delete Fixture Series?' }))
	fireEvent.click(dialog.getByRole('checkbox', { name: 'Also remove linked torrents from qBittorrent' }))
	const list = within(await dialog.findByRole('list', { name: 'Torrents to remove' }))
	expect(list.getByText(torrent.name)).toBeTruthy()
	expect(list.getByTitle(torrent.hash)).toBeTruthy()
	expect(dialog.queryByRole('list', { name: 'Files to delete' })).toBeNull()
	expect(fetchRequest).toHaveBeenCalledTimes(1)

	fireEvent.click(dialog.getByRole('button', { name: 'Delete show and remove torrents' }))
	await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
	expect(fetchRequest).toHaveBeenCalledTimes(2)
})

test('previews movie files and linked torrents independently before confirming removal', async () => {
	const title = {
		...mediaTitle('movie', 'tmdb_12', 'Fixture Movie', candidate(12, 'Fixture Movie')),
		folder: 'Fixture Movie',
	}
	const file = { path: `${title.folder}/Fixture.Movie.2024.mkv`, size: 12, association: 'linked' }
	const folders = [title.folder]
	const torrent = { hash: 'b'.repeat(40), name: 'Fixture.Movie.2024', tracker: 'aither.cc' }
	const path = `${api}/titles/${title.key}`
	const reviews = [
		{ request: undefined, response: { id: 'files-preview', files: [file], folders, torrents: [] } },
		{
			request: { deleteFiles: true, removeTorrents: true },
			response: { id: 'combined-preview', files: [file], folders, torrents: [torrent] },
		},
		{
			request: { deleteFiles: false, removeTorrents: true },
			response: { id: 'torrent-preview', files: [], folders: [], torrents: [torrent] },
		},
	]
	let deleted = false
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const url = new URL(String(input))
		switch (url.pathname) {
			case path: {
				expect(init?.method).toBe('GET')
				return Promise.resolve(Response.json({ title, files: [], episodes: [] }))
			}
			case `${path}/delete-preview`: {
				expect(init?.method).toBe('POST')
				const review = reviews.shift()
				if (!review) {
					throw new Error('Unexpected request for a movie deletion preview.')
				}
				expect(init?.body && JSON.parse(String(init.body))).toEqual(review.request)
				return Promise.resolve(Response.json(review.response))
			}
			case `${path}/delete-files`: {
				expect(init?.method).toBe('POST')
				expect(JSON.parse(String(init?.body))).toEqual({ id: 'torrent-preview' })
				deleted = true
				return Promise.resolve(Response.json({ deleted: true, deletedFiles: 0, deletedFolders: 0, deletedTorrents: 1, errors: [] }))
			}
			case `${api}/titles`: {
				expect(deleted).toBe(true)
				expect(url.searchParams.get('kind')).toBe('movie')
				return Promise.resolve(titlesResponse([]))
			}
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`/library/movies/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaPage kind="movie" />} path="/library/movies" />
				<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
			</Routes>
		</MemoryRouter>
	)
	const heading = await screen.findByRole('heading', { level: 1, name: title.title })
	const header = within(detailsHeaderFor(heading))
	fireEvent.keyDown(header.getByRole('button', { name: 'Actions' }), { key: 'Enter' })
	const actions = within(await screen.findByRole('menu', { name: 'Actions' }))
	expect(actions.queryByRole('menuitem', { name: (name) => name.startsWith('Find torrents') })).toBeNull()
	fireEvent.click(actions.getByRole('menuitem', { name: 'Delete movie' }))
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Actions' })).toBeNull())
	const dialog = within(screen.getByRole('dialog', { name: 'Delete Fixture Movie?' }))
	const deleteFiles = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Also delete files and folders' })
	const removeTorrents = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Also remove linked torrents from qBittorrent' })
	expect(deleteFiles.checked).toBe(false)
	expect(removeTorrents.checked).toBe(false)
	expect(fetchRequest).toHaveBeenCalledTimes(1)

	fireEvent.click(deleteFiles)
	const files = within(await dialog.findByRole('list', { name: 'Files to delete' }))
	expect(files.getByText(`/movies/${file.path}`)).toBeTruthy()
	expect(within(dialog.getByRole('list', { name: 'Folders to delete' })).getByText(`/movies/${title.folder}`)).toBeTruthy()
	expect(dialog.queryByRole('list', { name: 'Torrents to remove' })).toBeNull()

	fireEvent.click(removeTorrents)
	const torrents = within(await dialog.findByRole('list', { name: 'Torrents to remove' }))
	expect(torrents.getByText(torrent.name)).toBeTruthy()
	expect(torrents.getByTitle(torrent.hash)).toBeTruthy()
	expect(dialog.getByRole('list', { name: 'Files to delete' })).toBeTruthy()

	fireEvent.click(deleteFiles)
	expect(await dialog.findByRole('list', { name: 'Torrents to remove' })).toBeTruthy()
	expect(dialog.queryByRole('list', { name: 'Files to delete' })).toBeNull()
	expect(dialog.queryByRole('list', { name: 'Folders to delete' })).toBeNull()
	fireEvent.click(dialog.getByRole('button', { name: 'Delete movie and remove torrents' }))
	await screen.findByRole('grid', { name: 'Movies' })
	expect(screen.queryByRole('heading', { level: 1, name: title.title })).toBeNull()
	expect(deleted).toBe(true)
})
