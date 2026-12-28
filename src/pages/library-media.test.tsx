import { DeleteMediaTitleDialog } from '@/components/library/DeleteMediaTitleDialog'
import { LibraryLayout } from '@/components/library/LibraryLayout'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { SettingsProvider } from '@/contexts/SettingsProvider'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaCandidate, MediaEpisode, MediaKind, MediaTitle, MediaTitlesResponse, TvShowHeader } from '@/types/library-media'
import type { MediaInfoRefreshStatus, MediaInfoShowScope } from '@/types/media-info'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { IndexPage } from './index.tsx'
import { LibraryMediaPage, LibraryMediaTitlePage } from './library-media.tsx'
import { LibraryWatchlistPage } from './library-watchlist.tsx'

const specialsLabel = /^Specials/
const api = '/api/library/v1/media'
const moviePoster = 'https://image.tmdb.org/t/p/w185/fixture.jpg'
const showPoster = 'https://artworks.thetvdb.com/banners/posters/fixture.jpg'
const providerPoster = 'https://artworks.thetvdb.com/banners/posters/provider-fixture.jpg'
const episodeDrawerName = /^Episode details/
const linkedRegularEpisode = /S01E02/
const linkedSpecialEpisode = /S00E02/
const findTorrentsName = /Find torrents/
const missingCountZero = /^Missing\s*0$/
const unknownEpisodeCount = /^(Episodes|Missing)\s*—$/
const tvdbLanguageName = /TVDB metadata language/
const seriesStatusLabels = ['All statuses', 'Running', 'Completed', 'Upcoming'] as const
const numericBadge = /^\d+$/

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

async function openTitleActions(kind: MediaKind) {
	const actions = within(await screen.findByRole('region', { name: kind === 'show' ? 'TV show actions' : 'Movie actions' }))
	fireEvent.keyDown(actions.getByRole('button', { name: 'Actions' }), { key: 'Enter' })
	return within(await screen.findByRole('menu', { name: 'Actions' }))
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
	expect(table.queryByRole('checkbox')).toBeNull()
	expect(screen.queryByRole('button', { name: 'Batch actions' })).toBeNull()
	expect(table.getAllByRole('link').map((entry) => entry.textContent)).toEqual([small.title, large.title])
})

test.each(['movie', 'show'] as const)('keeps sorting and filtering in the %s poster view and remembers the presentation', async (kind) => {
	const feature = mediaTitle(kind, 'feature', 'Fixture Feature')
	const finale = mediaTitle(kind, 'finale', 'Fixture Finale')
	const another = mediaTitle(kind, 'other', 'Another Title')
	const openLibrary = () => showLibrary(kind, () => titlesResponse([finale, another, feature]))
	openLibrary()

	const label = kind === 'movie' ? 'Movies' : 'TV Shows'
	const filterLabel = kind === 'movie' ? 'Filter movies' : 'Filter TV shows'
	await screen.findByRole('link', { name: feature.title })
	fireEvent.change(screen.getByRole('textbox', { name: filterLabel }), { target: { value: 'fixture' } })
	fireEvent.click(screen.getByRole('columnheader', { name: 'Title' }))
	fireEvent.click(screen.getByRole('button', { name: 'Posters' }))
	expect(screen.getByRole('button', { name: 'Posters', pressed: true })).toBeTruthy()
	expect(screen.queryByRole('grid', { name: label })).toBeNull()
	expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([finale.title, feature.title])
	expect(screen.getByRole('button', { name: `Actions for ${feature.title}` })).toBeTruthy()
	expect(screen.getByRole('link', { name: feature.title }).getAttribute('href')).toBe(
		`/library/${kind === 'movie' ? 'movies' : 'tv'}/${feature.key}`
	)

	cleanup()
	openLibrary()
	await screen.findByRole('link', { name: feature.title })
	expect(screen.getByRole('button', { name: 'Posters', pressed: true })).toBeTruthy()
	expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual([finale.title, feature.title])
	fireEvent.click(screen.getByRole('button', { name: 'Table' }))
	expect(screen.getByRole('grid', { name: label })).toBeTruthy()
	expect(screen.queryByRole('link', { name: another.title })).toBeNull()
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
	expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('4')).toBeTruthy()
	expect(screen.queryByRole('columnheader', { name: 'Episodes' })).toBeNull()
	expect(screen.queryByRole('columnheader', { name: 'Missing' })).toBeNull()
	expect(screen.queryByRole('columnheader', { name: 'Status' })).toBeNull()
	expect(screen.queryByRole('columnheader', { name: 'Next air date' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Missing episodes' })).toBeNull()
	const staleLocalStatus = within(rowFor(screen.getByRole('link', { name: lastKnown.title }))).getByText('On disk (last known)')
	expect(staleLocalStatus.classList.contains('sr-only')).toBe(true)
	expect(staleLocalStatus.parentElement?.classList.contains('text-warning-700')).toBe(true)
	const uncertainRow = within(rowFor(screen.getByRole('link', { name: uncertain.title })))
	expect(uncertainRow.getByText('Unknown')).toBeTruthy()
	expect(uncertainRow.queryByText('Unknown (last known)')).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'Needs review' }))
	expect(screen.getByRole('link', { name: needingReview.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: unqueued.title })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Needs review' }))

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched' }))
	fireEvent.keyDown(screen.getByRole('button', { name: 'All statuses Availability' }), { key: 'Enter' })
	fireEvent.click(await screen.findByRole('option', { name: 'Missing and not queued' }))
	expect(await screen.findByRole('link', { name: unqueued.title })).toBeTruthy()
	expect(within(screen.getByRole('button', { name: 'Unmatched', pressed: true })).getByText('1')).toBeTruthy()
	expect(screen.queryByRole('link', { name: queued.title })).toBeNull()
	expect(screen.queryByRole('link', { name: uncertain.title })).toBeNull()

	cleanup()
	openMovies()
	await screen.findByRole('link', { name: unqueued.title })
	expect(screen.getByRole('button', { name: 'Unmatched', pressed: true })).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Missing and not queued Availability' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: queued.title })).toBeNull()
})

test('reviews and confirms a TMDB match directly from the filtered Movies table', async () => {
	const review: MediaTitle = {
		...mediaTitle('movie', 'fixture-review', 'Fixture Harbor'),
		matchStatus: 'needs-review',
		matchReview: { reason: 'multiple-same-year', sameYearCount: 3 },
		torrentStatus: 'none',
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
			case `${api}/titles/${review.key}/auto-match`:
				return Response.json({ title: current })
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
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter movies' })
	fireEvent.change(search, { target: { value: '/share the 2024/' } })
	expect(screen.getByRole('link', { name: review.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: otherReview.title })).toBeNull()
	fireEvent.change(search, { target: { value: 'fixture' } })
	expect(screen.queryByRole('link', { name: unmatched.title })).toBeNull()
	const reason = '3 TMDB candidates share the 2024 release year.'
	const row = rowFor(screen.getByRole('link', { name: review.title }))
	expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull()
	expect(within(row).queryByRole('button', { name: `Actions for ${review.title}` })).toBeNull()
	const metadataHeader = screen.getByRole<HTMLTableCellElement>('columnheader', { name: 'Metadata' })
	const metadata = within(row.cells[metadataHeader.cellIndex])
	expect(metadata.queryByText(reason)).toBeNull()
	expect(metadata.queryByText('Needs review', { exact: true })).toBeNull()
	fireEvent.click(metadata.getByRole('button', { name: `Review match for ${review.title}` }))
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
	const matchRequests = fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith(`${api}/titles/${review.key}/`))
	expect(matchRequests.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[`${api}/titles/${review.key}/auto-match`, 'POST'],
		[`${api}/titles/${review.key}/matches`, 'GET'],
		[`${api}/titles/${review.key}/match`, 'PUT'],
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
	fireEvent.click((await openTitleActions('show')).getByRole('menuitem', { name: 'Scan MediaInfo' }))
	await actions.findByRole('progressbar', { name: 'Refreshing MediaInfo · Fixture Show', value: { now: 2, max: 5 } })
	expect(actions.getByRole('button', { name: 'Actions' }).getAttribute('aria-busy')).toBe('true')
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
	{ kind: 'movie', searchLabel: 'Filter movies' },
	{ kind: 'show', searchLabel: 'Filter TV shows' },
] as const)('filters unmatched $kind titles separately from Needs review and preserves search', async ({ kind, searchLabel }) => {
	const unmatched = mediaTitle(kind, 'unmatched-title', 'Pilot Unmatched')
	const other = mediaTitle(kind, 'other-title', 'Other Unmatched')
	const review = { ...mediaTitle(kind, 'review-title', 'Pilot Review'), matchStatus: 'needs-review' as const }
	const matched = mediaTitle(kind, 'matched-title', 'Pilot Matched', candidate(12, 'Pilot Matched'))
	showLibrary(kind, () => titlesResponse([unmatched, other, review, matched]))
	await screen.findByRole('link', { name: matched.title })

	expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('2')).toBeTruthy()
	expect(within(screen.getByRole('button', { name: 'Needs review' })).getByText('1')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: false }))
	expect(screen.getByRole('link', { name: unmatched.title })).toBeTruthy()
	expect(screen.getByRole('link', { name: other.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: review.title })).toBeNull()
	expect(screen.queryByRole('link', { name: matched.title })).toBeNull()

	const search = screen.getByRole<HTMLInputElement>('textbox', { name: searchLabel })
	fireEvent.change(search, { target: { value: 'pilot' } })
	expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('1')).toBeTruthy()
	expect(within(screen.getByRole('button', { name: 'Needs review' })).getByText('1')).toBeTruthy()
	expect(screen.queryByRole('link', { name: other.title })).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Needs review', pressed: false }))
	expect(within(screen.getByRole('button', { name: 'Unmatched', pressed: false })).getByText('1')).toBeTruthy()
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
	const search = screen.getByRole('textbox', { name: 'Filter movies' })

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

test.each([
	{ kind: 'show', label: 'TV Shows', filterLabel: 'Filter TV shows', key: 'tv-shows', otherKey: 'movies' },
	{ kind: 'movie', label: 'Movies', filterLabel: 'Filter movies', key: 'movies', otherKey: 'tv-shows' },
] as const)(
	'shows all matching $label rows without page buttons and saves the choice independently',
	async ({ kind, label, filterLabel, key, otherKey }) => {
		const preference = `library.rowsPerPage.${key}`
		const otherPreference = `library.rowsPerPage.${otherKey}`
		localStorage.setItem(preference, JSON.stringify('5'))
		localStorage.setItem(otherPreference, JSON.stringify('20'))
		const shows = Array.from({ length: 11 }, (_, index) => {
			const id = index + 1
			return mediaTitle(kind, `series-${id}`, `Series ${String(id).padStart(2, '0')}`)
		})
		const other = mediaTitle(kind, 'other', 'Another title')
		const openTitles = () => showLibrary(kind, () => titlesResponse([...shows, other]))
		const table = () => screen.getByRole('grid', { name: label })
		const rowsPerPage = () => screen.getByLabelText('Rows per page', { selector: 'button' })
		const visibleTitles = () =>
			within(table())
				.getAllByRole('link')
				.map(({ textContent }) => textContent)
		openTitles()
		await screen.findByRole('link', { name: 'Series 01' })
		fireEvent.change(screen.getByRole('textbox', { name: filterLabel }), { target: { value: 'series' } })
		fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
		expect(screen.getByRole('link', { name: 'Series 06' })).toBeTruthy()
		expect(screen.queryByRole('link', { name: 'Series 01' })).toBeNull()
		const scrollArea = table().parentElement
		expect(scrollArea?.classList.contains('overflow-auto')).toBe(true)

		fireEvent.click(rowsPerPage())
		fireEvent.click(await screen.findByRole('option', { name: 'All' }))
		await waitFor(() => expect(visibleTitles()).toEqual(shows.map(({ title }) => title)))
		expect(table().parentElement).toBe(scrollArea)
		expect(screen.queryByRole('navigation', { name: `${label} pages` })).toBeNull()
		expect(screen.queryByRole('button', { name: 'next page button' })).toBeNull()
		expect(rowsPerPage().textContent?.toLowerCase()).toContain('all')
		expect(localStorage.getItem(preference)).toBe(JSON.stringify('all'))
		expect(localStorage.getItem(otherPreference)).toBe(JSON.stringify('20'))

		cleanup()
		openTitles()
		await screen.findByRole('link', { name: 'Series 11' })
		expect(visibleTitles()).toEqual(shows.map(({ title }) => title))
		expect(screen.queryByRole('navigation', { name: `${label} pages` })).toBeNull()
		expect(rowsPerPage().textContent?.toLowerCase()).toContain('all')

		fireEvent.click(rowsPerPage())
		fireEvent.click(await screen.findByRole('option', { name: '5' }))
		await screen.findByRole('navigation', { name: `${label} pages` })
		expect(visibleTitles()).toEqual(shows.slice(0, 5).map(({ title }) => title))
		fireEvent.click(screen.getByRole('button', { name: 'next page button' }))
		expect(visibleTitles()).toEqual(shows.slice(5, 10).map(({ title }) => title))
	}
)

test.each(['desktop', 'compact'] as const)('virtualizes the large All Movies list in the %s layout', async (layout) => {
	const desktop = layout === 'desktop'
	const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(desktop ? 1200 : 430)
	const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360)
	const rowHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(desktop ? 76 : 200)
	vi.stubGlobal('matchMedia', (media: string) => ({
		media,
		matches: desktop && media === '(min-width: 1024px)',
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	}))
	localStorage.setItem('library.rowsPerPage.movies', JSON.stringify('all'))
	const movies = Array.from({ length: 240 }, (_, index) => mediaTitle('movie', `feature-${index + 1}`, `Feature ${index + 1}`))

	try {
		showLibrary('movie', () => titlesResponse(movies))
		const first = await screen.findByRole('link', { name: 'Feature 1' })
		const grid = screen.getByRole('grid', { name: 'Movies' })
		const visible = within(grid)
		expect(visible.getAllByRole('row').length).toBeLessThan(30)
		expect(Boolean(visible.queryByRole('columnheader', { name: 'Title' }))).toBe(desktop)
		expect(screen.queryByRole('navigation', { name: 'Movies pages' })).toBeNull()
		expect(visible.queryByRole('link', { name: 'Feature 240' })).toBeNull()

		const firstRow = first.closest<HTMLElement>('[role=row]')
		if (!firstRow) {
			throw new Error('The rendered media title is missing its virtual row.')
		}
		act(() => firstRow.focus())
		fireEvent.keyDown(firstRow, { key: 'End', ctrlKey: true })
		const last = await visible.findByRole('link', { name: 'Feature 240' })
		await waitFor(() => expect(last.closest('[role=row]')?.contains(document.activeElement)).toBe(true))
		expect(visible.getAllByRole('row').length).toBeLessThan(30)
	} finally {
		width.mockRestore()
		height.mockRestore()
		rowHeight.mockRestore()
	}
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
	expect(within(completeRow).getByRole('gridcell', { name: missingCountZero })).toBeTruthy()
	const unmatchedRow = rowFor(screen.getByRole('link', { name: unmatched.title }))
	expect(within(unmatchedRow).getAllByRole('gridcell', { name: unknownEpisodeCount })).toHaveLength(2)
	const table = within(screen.getByRole('grid', { name: 'TV Shows' }))
	const orderedTitles = () => table.queryAllByRole('link').map((link) => link.textContent)
	fireEvent.click(table.getByRole('columnheader', { name: 'Episodes' }))
	expect(orderedTitles()).toEqual([zebra.title, complete.title, alpha.title, unmatched.title])
	fireEvent.click(table.getByRole('columnheader', { name: 'Missing' }))
	expect(orderedTitles()).toEqual([complete.title, alpha.title, zebra.title, unmatched.title])

	const missingFilter = screen.getByRole('button', { name: 'Missing episodes', pressed: false })
	expect(within(missingFilter).getByText('2')).toBeTruthy()
	fireEvent.click(missingFilter)
	expect(orderedTitles()).toEqual([alpha.title, zebra.title])
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter TV shows' })
	fireEvent.change(search, { target: { value: '/^zebra$/i' } })
	expect(orderedTitles()).toEqual([zebra.title])
	expect(within(missingFilter).getByText('1')).toBeTruthy()
	fireEvent.change(search, { target: { value: '' } })

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: false }))
	expect(orderedTitles()).toEqual([])
	expect(within(missingFilter).getByText('0')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: true }))
	expect(orderedTitles()).toEqual([unmatched.title])
	expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('1')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Unmatched', pressed: true }))
	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: false }))
	cleanup()
	openShows()
	await screen.findByRole('link', { name: alpha.title })
	expect(screen.getByRole('button', { name: 'Missing episodes', pressed: true })).toBeTruthy()
	expect(screen.queryByRole('link', { name: complete.title })).toBeNull()
	expect(screen.queryByRole('link', { name: unmatched.title })).toBeNull()
})

test('shows and sorts the next air date with unscheduled shows last', async () => {
	const later = { ...mediaTitle('show', 'alpha', 'Alpha', candidate(12, 'Alpha')), nextAirDate: '2027-01-03' }
	const earlier = { ...mediaTitle('show', 'zebra', 'Zebra', candidate(13, 'Zebra')), nextAirDate: '2026-12-29' }
	const unscheduled = { ...mediaTitle('show', 'complete', 'Complete', candidate(14, 'Complete')), nextAirDate: null }
	showLibrary('show', () => titlesResponse([later, earlier, unscheduled]))

	const airingRow = rowFor(await screen.findByRole('link', { name: earlier.title }))
	const time = within(airingRow).getByText(formatAirDate(earlier.nextAirDate), { selector: 'time' })
	expect(time.getAttribute('datetime')).toBe(earlier.nextAirDate)
	const table = within(screen.getByRole('grid', { name: 'TV Shows' }))
	const nextAirDate = table.getByRole<HTMLTableCellElement>('columnheader', { name: 'Next air date' })
	const unscheduledCell = rowFor(screen.getByRole('link', { name: unscheduled.title })).cells[nextAirDate.cellIndex]
	expect(within(unscheduledCell).getByText('—')).toBeTruthy()
	const orderedTitles = () => table.getAllByRole('link').map((link) => link.textContent)

	fireEvent.click(nextAirDate)
	expect(orderedTitles()).toEqual([earlier.title, later.title, unscheduled.title])
	fireEvent.click(nextAirDate)
	expect(orderedTitles()).toEqual([later.title, earlier.title, unscheduled.title])
})

test('shows and sorts TVDB series status independently of local availability', async () => {
	const show = (name: string, id: number, showStatus?: MediaTitle['showStatus']): MediaTitle => ({
		...mediaTitle('show', `tvdb_${id}`, name, candidate(id, name)),
		showStatus,
	})
	const running = {
		...show('Alpha', 12, 'continuing'),
		localEvidenceStale: true,
		torrentEvidenceStale: true,
		showStatusStale: true,
	}
	const completed = { ...show('Zebra', 13, 'ended'), localStatus: 'absent' as const }
	const upcoming = show('Upcoming show', 14, 'upcoming')
	const unknown = show('Unknown status', 15)
	showLibrary('show', () => titlesResponse([running, completed, upcoming, unknown]))
	await screen.findByRole('link', { name: running.title })

	const table = within(screen.getByRole('grid', { name: 'TV Shows' }))
	const status = table.getByRole<HTMLTableCellElement>('columnheader', { name: 'Status' })
	const statusCell = (title: MediaTitle) => within(rowFor(table.getByRole('link', { name: title.title })).cells[status.cellIndex])
	const runningRow = within(rowFor(table.getByRole('link', { name: running.title })))
	expect(runningRow.getByText('Matched').parentElement?.classList.contains('text-success-700')).toBe(true)
	for (const text of ['On disk (last known)', 'Complete (last known)']) {
		const iconLabel = runningRow.getByText(text)
		expect(iconLabel.classList.contains('sr-only')).toBe(true)
		expect(iconLabel.parentElement?.classList.contains('text-warning-700')).toBe(true)
	}
	const runningLabel = statusCell(running).getByText('Running (last known)')
	expect(runningLabel.parentElement?.classList.contains('text-warning-700')).toBe(true)
	expect(statusCell(completed).getByText('Completed')).toBeTruthy()
	expect(statusCell(upcoming).getByText('Upcoming')).toBeTruthy()
	expect(statusCell(unknown).getByText('TVDB status unavailable in cached metadata')).toBeTruthy()

	const orderedTitles = () => table.getAllByRole('link').map((link) => link.textContent)
	fireEvent.click(status)
	expect(orderedTitles()).toEqual([completed.title, running.title, upcoming.title, unknown.title])
	fireEvent.click(status)
	expect(orderedTitles()).toEqual([upcoming.title, running.title, completed.title, unknown.title])
})

async function openSeriesStatusFilters() {
	const trigger = await screen.findByRole('button', { name: 'Filter by series status' })
	fireEvent.keyDown(trigger, { key: 'ArrowDown' })
	return within(await screen.findByRole('menu', { name: 'Filter by series status' }))
}

function seriesStatusFilterState(menu: Awaited<ReturnType<typeof openSeriesStatusFilters>>) {
	const options = seriesStatusLabels.map((label) => {
		const item = menu.getByRole('menuitemradio', { name: label })
		const badge = within(item).getByText(numericBadge, { selector: '[aria-hidden="true"]' })
		return { label, count: Number(badge.textContent), checked: item.getAttribute('aria-checked') === 'true' }
	})
	return {
		counts: Object.fromEntries(options.map(({ label, count }) => [label, count])),
		selected: options.filter(({ checked }) => checked).map(({ label }) => label),
	}
}

test('counts all pages of TV Shows by status and restores the selected status on remount', async () => {
	localStorage.setItem('library.rowsPerPage.tv-shows', JSON.stringify('5'))
	const titles = (['continuing', 'ended', 'upcoming', 'continuing', 'unknown', 'ended', 'upcoming'] as const).map((showStatus, index) => {
		const id = index + 1
		const name = `Series ${id}`
		return { ...mediaTitle('show', `tvdb_${id}`, name, candidate(id, name)), showStatus }
	})
	const openShows = () => showLibrary('show', () => titlesResponse(titles))
	const counts = { 'All statuses': 7, Running: 2, Completed: 2, Upcoming: 2 }
	openShows()
	await screen.findByRole('link', { name: 'Series 1' })
	expect(screen.getByRole('link', { name: 'Series 5' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Series 6' })).toBeNull()
	const options = await openSeriesStatusFilters()
	expect(seriesStatusFilterState(options)).toEqual({ counts, selected: ['All statuses'] })
	fireEvent.click(options.getByRole('menuitemradio', { name: 'Completed' }))
	expect(await screen.findByRole('link', { name: 'Series 6' })).toBeTruthy()
	expect(screen.getByRole('link', { name: 'Series 2' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Series 1' })).toBeNull()
	expect(screen.queryByRole('link', { name: 'Series 5' })).toBeNull()
	expect(seriesStatusFilterState(await openSeriesStatusFilters())).toEqual({ counts, selected: ['Completed'] })

	cleanup()
	openShows()
	expect(await screen.findByRole('link', { name: 'Series 6' })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'Series 1' })).toBeNull()
	const restored = await openSeriesStatusFilters()
	expect(seriesStatusFilterState(restored)).toEqual({ counts, selected: ['Completed'] })
	fireEvent.click(restored.getByRole('menuitemradio', { name: 'All statuses' }))
	expect(await screen.findByRole('link', { name: 'Series 5' })).toBeTruthy()
})

test('scopes TV Shows status counts to search, metadata and missing episodes', async () => {
	const show = (name: string, id: number, showStatus: MediaTitle['showStatus'], missingEpisodeCount: number) => ({
		...mediaTitle('show', `tvdb_${id}`, name, candidate(id, name)),
		showStatus,
		missingEpisodeCount,
	})
	const runningMissing = show('Harbor Running Partial', 1, 'continuing', 2)
	const runningComplete = show('Harbor Running Complete', 2, 'continuing', 0)
	const completed = show('Harbor Ended', 3, 'ended', 3)
	const upcoming = show('Harbor Scheduled', 4, 'upcoming', 0)
	const unmatched = mediaTitle('show', 'unmatched', 'Harbor Without Match')
	const review = { ...mediaTitle('show', 'review', 'Harbor Under Review'), matchStatus: 'needs-review' as const }
	const excluded = show('Inland Running', 5, 'continuing', 1)
	showLibrary('show', () => titlesResponse([runningMissing, runningComplete, completed, upcoming, unmatched, review, excluded]))
	await screen.findByRole('link', { name: runningMissing.title })
	fireEvent.change(screen.getByRole('textbox', { name: 'Filter TV shows' }), { target: { value: '/^Harbor/' } })
	const statusOptions = await openSeriesStatusFilters()
	expect(seriesStatusFilterState(statusOptions)).toEqual({
		counts: { 'All statuses': 6, Running: 2, Completed: 1, Upcoming: 1 },
		selected: ['All statuses'],
	})
	fireEvent.click(statusOptions.getByRole('menuitemradio', { name: 'Running' }))

	await screen.findByRole('link', { name: runningComplete.title })
	expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('0')).toBeTruthy()
	expect(within(screen.getByRole('button', { name: 'Needs review' })).getByText('0')).toBeTruthy()
	const missingFilter = screen.getByRole('button', { name: 'Missing episodes', pressed: false })
	expect(within(missingFilter).getByText('1')).toBeTruthy()
	fireEvent.click(missingFilter)
	expect(screen.queryByRole('link', { name: runningComplete.title })).toBeNull()
	const missingStatusOptions = await openSeriesStatusFilters()
	expect(seriesStatusFilterState(missingStatusOptions)).toEqual({
		counts: { 'All statuses': 2, Running: 1, Completed: 1, Upcoming: 0 },
		selected: ['Running'],
	})
	fireEvent.click(missingStatusOptions.getByRole('menuitemradio', { name: 'Completed' }))
	expect(await screen.findByRole('link', { name: completed.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: runningMissing.title })).toBeNull()

	fireEvent.click(screen.getByRole('button', { name: 'Missing episodes', pressed: true }))
	const completedOptions = await openSeriesStatusFilters()
	fireEvent.click(completedOptions.getByRole('menuitemradio', { name: 'All statuses' }))
	fireEvent.click(await screen.findByRole('button', { name: 'Needs review', pressed: false }))
	expect(screen.getByRole('link', { name: review.title })).toBeTruthy()
	const reviewOptions = await openSeriesStatusFilters()
	expect(seriesStatusFilterState(reviewOptions)).toEqual({
		counts: { 'All statuses': 1, Running: 0, Completed: 0, Upcoming: 0 },
		selected: ['All statuses'],
	})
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
	expect(navbar?.contains(screen.getByRole('textbox', { name: 'Filter movie files' }))).toBe(false)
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
	expect(actions.getByRole('button', { name: `Find torrents for ${title.title}` })).toBeTruthy()
	expect(actions.queryByRole('link', { name: 'View on TMDB' })).toBeNull()
	expect(actions.queryByRole('button', { name: 'Change match' })).toBeNull()
	expect(header.queryByLabelText('Save path')).toBeNull()
	const menu = await openTitleActions('movie')
	expect(menu.getByRole('menuitem', { name: 'View on TMDB' }).getAttribute('href')).toBe('https://www.themoviedb.org/movie/12')
	expect(menu.getByRole('menuitem', { name: 'Change match' })).toBeTruthy()
	for (const item of menu.getAllByRole('menuitem')) {
		expect(item.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
	}
	expect(menu.queryByRole('menuitem', { name: findTorrentsName })).toBeNull()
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
				case `${api}/tracker-search-options`: {
					const { target } = JSON.parse(String(init?.body))
					const movie = target.kind === 'movie'
					return Promise.resolve(
						Response.json({
							query: movie ? title.title : 'Fixture.Movie.2024',
							criteria: movie ? { tmdbId: title.metadata?.id, mediaType: 'movie' } : {},
							trackers: ['Aither'],
							trackerCriteria: [],
						})
					)
				}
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
	const movieSubmit = movieSearch.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(movieSubmit.disabled).toBe(false))
	expect(search).not.toHaveBeenCalled()
	fireEvent.click(movieSubmit)
	expect(await movieSearch.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenNthCalledWith(1, {
		target: { kind: 'movie', tmdbId: title.metadata?.id, movieKey: title.key },
		query: title.title,
		criteria: { tmdbId: title.metadata?.id, mediaType: 'movie' },
	})
	fireEvent.click(movieSearch.getByRole('button', { name: 'Close' }))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

	const row = within(rowFor(screen.getByText(filePath)))
	fireEvent.click(row.getByRole('button', { name: '1 torrent link' }))
	expect(row.getByTitle('aither.cc')).toBeTruthy()
	fireEvent.click(row.getByRole('button', { name: `Find torrents for ${filePath}` }))
	const fileSearch = within(await screen.findByRole('dialog'))
	const fileSubmit = fileSearch.getByRole<HTMLButtonElement>('button', { name: 'Search' })
	await waitFor(() => expect(fileSubmit.disabled).toBe(false))
	expect(search).toHaveBeenCalledTimes(1)
	fireEvent.click(fileSubmit)
	expect(await fileSearch.findByText('No releases found.')).toBeTruthy()
	expect(search).toHaveBeenNthCalledWith(2, { target: fileTarget, query: 'Fixture.Movie.2024', criteria: {} })
	fireEvent.click(fileSearch.getByRole('button', { name: 'Close' }))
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
		if (pathname === `${detailPath}/tvdb-language`) {
			return Promise.resolve(Response.json({ language: null, languages: [] }))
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
	const menu = await openTitleActions('movie')
	expect(menu.queryByRole('menuitem', { name: 'Refresh show files' })).toBeNull()
	expect(menu.queryByRole('menuitem', { name: 'Delete show' })).toBeNull()
	fireEvent.click(menu.getByRole('menuitem', { name: 'Refresh movie files' }))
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
				case `${api}/tracker-search-options`:
					return Promise.resolve(
						Response.json({
							query: title.title,
							criteria: { tvdbId: 12, mediaType: 'tv' },
							trackers: ['Aither'],
							trackerCriteria: [],
						})
					)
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
		expect(showHeader.queryByRole('link', { name: 'View on TVDB' })).toBeNull()
		const trackerLinks = within(showHeader.getByRole('navigation', { name: 'Tracker links' }))
		for (const { tracker, url } of title.trackerLinks) {
			expect(trackerLinks.getByRole('link', { name: `View ${title.title} on ${tracker}` }).getAttribute('href')).toBe(url)
		}
		expect(showHeader.queryByRole('button', { name: 'Refresh show files' })).toBeNull()
		expect(showHeader.queryByRole('button', { name: 'Delete show' })).toBeNull()
		expect(showHeader.queryByLabelText('Save path')).toBeNull()
		expect(fetchRequest.mock.calls.some(([url]) => new URL(String(url)).pathname === `${detailPath}/preferred-folder`)).toBe(false)
		const actions = await openTitleActions('show')
		expect(actions.getByRole('menuitem', { name: 'View on TVDB' }).getAttribute('href')).toBe(
			'https://www.thetvdb.com/dereferrer/series/12'
		)
		expect(actions.getByRole('menuitem', { name: 'Refresh show files' })).toBeTruthy()
		expect(actions.getByRole('menuitem', { name: 'Change match' })).toBeTruthy()
		expect(actions.getByRole('menuitem', { name: 'Delete show' })).toBeTruthy()
		for (const item of actions.getAllByRole('menuitem')) {
			expect(item.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
		}
		expect(actions.queryByRole('menuitem', { name: findTorrentsName })).toBeNull()
		fireEvent.click(actions.getByRole('menuitem', { name: 'Set download folder' }))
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
		expect(finder.getByText(title.title)).toBeTruthy()
		const submit = finder.getByRole<HTMLButtonElement>('button', { name: 'Search' })
		await waitFor(() => expect(submit.disabled).toBe(false))
		expect(search).not.toHaveBeenCalled()
		fireEvent.click(submit)
		expect(await finder.findByText('No releases found.')).toBeTruthy()
		expect(search).toHaveBeenCalledExactlyOnceWith({
			target: { kind: 'show', showKey: title.key },
			query: title.title,
			criteria: { tvdbId: 12, mediaType: 'tv' },
		})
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
	let finishScan: (response: Response) => void = () => undefined
	const scan = new Promise<Response>((resolve) => {
		finishScan = resolve
	})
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
			return scan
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
	fireEvent.change(screen.getByRole('textbox', { name: 'Filter episodes' }), { target: { value: 'S01E02' } })
	fireEvent.click((await openTitleActions('show')).getByRole('menuitem', { name: 'Refresh show files' }))
	const progress = await screen.findByRole('progressbar', { name: 'Refreshing TV show files' })
	expect(progress.hasAttribute('aria-valuenow')).toBe(false)
	finishScan(Response.json({ folders: [title.folder], lastRefreshedAt: file.modifiedAt }))
	expect(await within(screen.getByRole('grid', { name: 'Season 1' })).findByText('On disk')).toBeTruthy()
	expect(screen.queryByRole('progressbar', { name: 'Refreshing TV show files' })).toBeNull()
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter episodes' }).value).toBe('S01E02')
	expect(fetchRequest.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[detailPath, 'GET'],
		[`${detailPath}/show-header`, 'GET'],
		[`${detailPath}/tvdb-language`, 'GET'],
		[`${detailPath}/refresh-filesystem`, 'POST'],
		[detailPath, 'GET'],
	])
})

test('filters Torrents to the exact torrent linked from an episode drawer', async () => {
	const title = mediaTitle('show', 'tvdb_12', 'Fixture Show', candidate(12, 'Fixture Show'))
	const detailPath = `${api}/titles/${title.key}`
	const hash = 'a'.repeat(40)
	const name = 'Fixture.Show.S01E02'
	const episode: MediaEpisode = {
		id: 42,
		season: 1,
		number: 2,
		title: 'The fixture episode',
		airDate: null,
		localStatus: 'present',
		torrentStatus: 'complete',
		files: [],
		torrents: [{ hash, name, index: 0, progress: 1, priority: 1, evidence: 'path' }],
	}
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			switch (new URL(String(input), document.baseURI).pathname) {
				case '/api/library/v1/status':
					return Promise.resolve(Response.json({ scanning: false, lastScanAt: null, roots: [], torrentInventory: 'ready' }))
				case detailPath:
					return Promise.resolve(Response.json({ title, files: [], episodes: [episode] }))
				case '/api/v2/sync/maindata':
					return Promise.resolve(
						Response.json({
							rid: 1,
							full_update: true,
							torrents: {
								[hash]: { name, added_on: 1 },
								['b'.repeat(40)]: { name, added_on: 3 },
								['c'.repeat(40)]: { name: 'Another release', added_on: 2 },
							},
						})
					)
				default:
					return Promise.resolve(new Response(null, { status: 404 }))
			}
		})
	)
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('groupTorrentCopies', 'true')
	render(
		<MemoryRouter initialEntries={[`/library/tv/${title.key}`]}>
			<SettingsProvider>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
						<Route element={<IndexPage />} path="/" />
					</Route>
				</Routes>
			</SettingsProvider>
		</MemoryRouter>
	)
	fireEvent.click(await screen.findByRole('button', { name: 'View 1 torrent for S01E02' }))
	const dialog = within(await screen.findByRole('dialog', { name: episodeDrawerName }))
	const link = dialog.getByRole('link', { name })
	expect(link.getAttribute('href')).toBe(`/?torrent=${hash}`)
	fireEvent.click(link)

	const table = within(await screen.findByRole('grid', { name: 'Torrent list' }))
	expect((await table.findByRole('row', { selected: true })).dataset.key).toBe(hash)
	expect(table.queryByText('Another release')).toBeNull()
	expect(table.queryByRole('button', { name: `Show copies of ${name}` })).toBeNull()
	expect(await screen.findByRole('heading', { name })).toBeTruthy()
	const filter = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search torrents' })
	expect(filter.value).toBe(hash)

	fireEvent.change(filter, { target: { value: 'Another release' } })
	expect(await table.findByText('Another release')).toBeTruthy()
	expect(table.queryByText(name)).toBeNull()
	expect(screen.queryByRole('heading', { name })).toBeNull()
})

test('opens the exact TVDB episode through saved filters and a collapsed Specials season', async () => {
	const title = mediaTitle('show', 'tvdb_12', 'Fixture Show', candidate(12, 'Fixture Show'))
	const regular: MediaEpisode = {
		id: 42,
		season: 1,
		number: 2,
		title: 'The fixture episode',
		airDate: null,
		localStatus: 'present',
		torrentStatus: 'none',
		files: [],
		torrents: [],
	}
	const special: MediaEpisode = { ...regular, id: 43, season: 0 }
	const other: MediaEpisode = { ...regular, id: 41, number: 1, title: 'Another episode', localStatus: 'absent' }
	const path = `/library/tv/${title.key}`
	const detailPath = `${api}/titles/${title.key}`
	const searchKey = `library.search.show-${title.key}-episodes`
	const availabilityKey = `library.availability.show-${title.key}-episodes`
	localStorage.setItem(searchKey, JSON.stringify('another episode'))
	localStorage.setItem(availabilityKey, JSON.stringify('missing'))
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) => {
		const { pathname } = new URL(String(input))
		if (pathname === `${detailPath}/show-header`) {
			return Promise.resolve(
				Response.json({ posterUrl: null, startYear: 2024, endYear: null, status: 'unknown' } satisfies TvShowHeader)
			)
		}
		expect(pathname).toBe(detailPath)
		return Promise.resolve(Response.json({ title, files: [], episodes: [other, regular, special] }))
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter initialEntries={[`${path}?episode=${regular.id}`]}>
			<Link to={`${path}?episode=${special.id}`}>Open special</Link>
			<Link to={`${path}?episode=99`}>Open removed episode</Link>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)
	const season = within(await screen.findByRole('grid', { name: 'Season 1' }))
	const specialDisclosure = screen.getByRole('button', { name: specialsLabel })
	const regularRow = season.getByRole('rowheader', { name: linkedRegularEpisode })
	expect(regularRow.querySelector('[aria-current=true]')).toBe(document.activeElement)
	expect(specialDisclosure.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(screen.getByRole('link', { name: 'Open special' }))
	const specials = within(await screen.findByRole('grid', { name: 'Specials' }))
	const specialRow = specials.getByRole('rowheader', { name: linkedSpecialEpisode })
	expect(specialRow.querySelector('[aria-current=true]')).toBe(document.activeElement)
	expect(season.queryByRole('rowheader', { name: linkedRegularEpisode })).toBeNull()
	expect(localStorage.getItem(searchKey)).toBe(JSON.stringify('another episode'))
	expect(localStorage.getItem(availabilityKey)).toBe(JSON.stringify('missing'))

	fireEvent.click(screen.getByRole('link', { name: 'Open removed episode' }))
	expect(await screen.findByText('This episode is unavailable in the current TVDB match.')).toBeTruthy()
	expect(specials.queryByRole('rowheader', { name: linkedSpecialEpisode })).toBeNull()
	expect(fetchRequest.mock.calls.filter(([url]) => new URL(String(url)).pathname === detailPath)).toHaveLength(1)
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
	const languagePath = `${detailPath}/tvdb-language`
	const trackerLinksPath = `${detailPath}/tracker-links`
	const details = (media: MediaTitle) => ({ title: media, files: [], episodes: [], providers: { tmdb: true, tvdb: true } })
	let refreshAttempts = 0
	let refreshed = false
	let finishAttempt: (response: Response) => void = () => undefined
	const firstAttempt = new Promise<Response>((resolve) => {
		finishAttempt = resolve
	})
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input, init) => {
		const { pathname } = new URL(String(input))
		if (pathname === refreshPath) {
			expect(init?.method).toBe('POST')
			expect(init?.body).toBeUndefined()
			refreshAttempts++
			if (refreshAttempts === 1) {
				return firstAttempt
			}
			refreshed = true
			return Promise.resolve(Response.json(details(updatedTitle)))
		}
		expect(init?.method).toBe('GET')
		switch (pathname) {
			case languagePath: {
				expect(kind).toBe('show')
				return Promise.resolve(Response.json({ language: null, languages: [] }))
			}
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
	async function refreshMetadata() {
		const action =
			kind === 'show'
				? header.getByRole('button', { name: 'Refresh metadata' })
				: (await openTitleActions(kind)).getByRole('menuitem', { name: 'Refresh metadata' })
		fireEvent.click(action)
	}
	await refreshMetadata()
	const progress = await header.findByRole('progressbar', { name: 'Refreshing metadata' })
	expect(progress.hasAttribute('aria-valuenow')).toBe(false)
	finishAttempt(Response.json({ error: 'The metadata provider is unavailable.' }, { status: 503 }))
	expect(await screen.findByText('The metadata provider is unavailable.')).toBeTruthy()
	expect(header.queryByRole('progressbar', { name: 'Refreshing metadata' })).toBeNull()
	expect(header.getByRole('heading', { level: 1, name: title.title })).toBe(heading)
	expect(header.getByText(years)).toBeTruthy()
	expect(header.getByRole('img', { name: `${title.title} poster` }).getAttribute('src')).toBe(poster)

	await refreshMetadata()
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

test('refreshes only the current show on a TVDB language change and can recover from a refresh failure', async () => {
	const first = mediaTitle('show', 'tvdb_12', 'First show', candidate(12, 'First show'))
	const second = mediaTitle('show', 'tvdb_13', 'Second show', candidate(13, 'Second show'))
	const episode: MediaEpisode = {
		id: 42,
		season: 1,
		number: 1,
		title: 'Original episode',
		airDate: null,
		localStatus: 'absent',
		torrentStatus: 'none',
		files: [],
		torrents: [],
	}
	const languages = [
		{ id: 'eng', name: 'English' },
		{ id: 'fra', name: 'French' },
	]
	const choices: Record<string, string | null> = { [first.key]: null, [second.key]: 'eng' }
	const save = vi.fn<(key: string, body: { language: string | null; refresh: boolean }) => void>()
	const refreshes = vi.fn<(key: string) => void>()
	const details = vi.fn<(key: string) => void>()
	let translated = false
	let finishRefresh: (response: Response) => void = () => undefined
	const pendingRefresh = new Promise<Response>((resolve) => {
		finishRefresh = resolve
	})
	function saveLanguage(key: string, init: RequestInit) {
		const body: { language: string | null; refresh: boolean } = JSON.parse(String(init.body))
		save(key, body)
		if (body.language === 'eng') {
			return Promise.resolve(Response.json({ error: 'Language preference could not be saved.' }, { status: 422 }))
		}
		choices[key] = body.language
		return body.language === 'fra'
			? pendingRefresh
			: Promise.resolve(Response.json({ language: null, refreshed: false, refreshError: 'TVDB timed out.' }))
	}

	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			const title = [first, second].find(({ key }) => pathname.startsWith(`${api}/titles/${key}`))
			if (!title) {
				throw new Error(`Unexpected media request ${pathname}`)
			}
			const detailPath = `${api}/titles/${title.key}`
			switch (pathname) {
				case `${detailPath}/tvdb-language`:
					return init?.method === 'PUT'
						? saveLanguage(title.key, init)
						: Promise.resolve(Response.json({ language: choices[title.key], languages }))
				case `${detailPath}/show-header`:
					return Promise.resolve(
						Response.json({ posterUrl: null, startYear: translated ? 2025 : 2024, endYear: null, status: 'unknown' })
					)
				case `${detailPath}/refresh-metadata`: {
					expect(init?.method).toBe('POST')
					refreshes(title.key)
					translated = false
					return Promise.resolve(Response.json({ title, files: [], episodes: [episode] }))
				}
				default: {
					expect(pathname).toBe(detailPath)
					expect(init?.method).toBe('GET')
					details(title.key)
					return Promise.resolve(
						Response.json({
							title,
							files: [],
							episodes: [{ ...episode, title: translated ? 'Épisode traduit' : episode.title }],
						})
					)
				}
			}
		})
	)
	render(
		<MemoryRouter initialEntries={[`/library/tv/${first.key}`]}>
			<Link to={`/library/tv/${first.key}`}>Open first show</Link>
			<Link to={`/library/tv/${second.key}`}>Open second show</Link>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)
	const languageSelect = () => screen.getByRole<HTMLButtonElement>('button', { name: tvdbLanguageName })
	const settings = () => within(languageSelect())
	const fullRefresh = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh metadata' })
	async function selectLanguage(label: string) {
		await waitFor(() => expect(languageSelect().getAttribute('aria-disabled')).not.toBe('true'))
		fireEvent.keyDown(languageSelect(), { key: 'Enter' })
		fireEvent.click(await screen.findByRole('option', { name: label }))
	}
	await waitFor(() => expect(settings().getByText('Original language')).toBeTruthy())
	await selectLanguage('French')
	const progress = await screen.findByRole('progressbar', { name: 'Refreshing TVDB metadata' })
	expect(progress.hasAttribute('aria-valuenow')).toBe(false)
	expect(screen.getByText('Refreshing TVDB metadata…')).toBeTruthy()
	expect(settings().getByText('French')).toBeTruthy()
	expect(languageSelect().getAttribute('aria-disabled')).toBe('true')
	expect(fullRefresh().disabled).toBe(true)
	expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh metadata for Season 1' }).disabled).toBe(true)
	expect(save).toHaveBeenCalledExactlyOnceWith(first.key, { language: 'fra', refresh: true })
	expect(details).toHaveBeenCalledExactlyOnceWith(first.key)
	translated = true
	finishRefresh(Response.json({ language: 'fra', refreshed: true }))
	expect(await screen.findByText('Épisode traduit')).toBeTruthy()
	expect(await screen.findByText('2025')).toBeTruthy()
	expect(screen.queryByRole('progressbar', { name: 'Refreshing TVDB metadata' })).toBeNull()
	await settings().findByText('French')
	expect(refreshes).not.toHaveBeenCalled()

	fireEvent.click(screen.getByRole('link', { name: 'Open second show' }))
	await screen.findByRole('heading', { name: second.title })
	await settings().findByText('English')
	fireEvent.click(screen.getByRole('link', { name: 'Open first show' }))
	await screen.findByRole('heading', { name: first.title })
	await settings().findByText('French')
	const readsBeforeFailure = details.mock.calls.length
	await selectLanguage('Original language')
	await waitFor(() => expect(settings().getByText('Original language')).toBeTruthy())
	expect((await screen.findByRole('alert')).textContent).toBe('Language saved. TVDB timed out. Use Refresh metadata to try again.')
	expect(screen.getByText('Épisode traduit')).toBeTruthy()
	expect(details).toHaveBeenCalledTimes(readsBeforeFailure)
	expect(save.mock.calls).toEqual([
		[first.key, { language: 'fra', refresh: true }],
		[first.key, { language: null, refresh: true }],
	])
	expect(refreshes).not.toHaveBeenCalled()
	fireEvent.click(fullRefresh())
	expect(await screen.findByText(episode.title)).toBeTruthy()
	expect(screen.queryByRole('alert')).toBeNull()
	expect(refreshes).toHaveBeenCalledExactlyOnceWith(first.key)

	await selectLanguage('English')
	expect((await screen.findByRole('alert')).textContent).toBe('Language preference could not be saved.')
	expect(settings().getByText('Original language')).toBeTruthy()
})

test('refreshes seasons and Specials independently and reloads the detail after a success', async () => {
	const title = mediaTitle('show', 'tvdb_12', 'Fixture show', candidate(12, 'Fixture show'))
	const episode: MediaEpisode = {
		id: 42,
		season: 1,
		number: 1,
		title: 'Season episode',
		airDate: null,
		localStatus: 'absent',
		torrentStatus: 'none',
		files: [],
		torrents: [],
	}
	const special: MediaEpisode = { ...episode, id: 43, season: 0, title: 'Old special' }
	const detail = { title, files: [], episodes: [episode, special] }
	const detailPath = `${api}/titles/${title.key}`
	let current = detail
	let finishSeason: (response: Response) => void = () => undefined
	const pendingSeason = new Promise<Response>((resolve) => {
		finishSeason = resolve
	})
	const refreshed = vi.fn<(season: string | null) => void>()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname, searchParams } = new URL(String(input))
			switch (pathname) {
				case `${detailPath}/refresh-metadata`: {
					expect(init?.method).toBe('POST')
					const season = searchParams.get('season')
					refreshed(season)
					if (season === '1') {
						return pendingSeason
					}
					current = { ...detail, episodes: [episode, { ...special, title: 'New special' }] }
					return Promise.resolve(Response.json(current))
				}
				case `${detailPath}/show-header`:
					return Promise.resolve(Response.json({ posterUrl: null, startYear: 2024, endYear: null, status: 'unknown' }))
				case `${detailPath}/tvdb-language`:
					return Promise.resolve(Response.json({ language: null, languages: [] }))
				default: {
					expect(pathname).toBe(detailPath)
					return Promise.resolve(Response.json(current))
				}
			}
		})
	)
	render(
		<MemoryRouter initialEntries={[`/library/tv/${title.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
			</Routes>
		</MemoryRouter>
	)
	const firstSeason = await screen.findByRole('button', { name: 'Refresh metadata for Season 1' })
	const specialsButton = screen.getByRole('button', { name: specialsLabel })
	expect(specialsButton.getAttribute('aria-expanded')).toBe('false')
	fireEvent.click(specialsButton)
	const specials = screen.getByRole('region', { name: specialsLabel })
	const specialsRefresh = within(specials).getByRole<HTMLButtonElement>('button', { name: 'Refresh metadata for Specials' })
	fireEvent.click(firstSeason)
	const progress = await screen.findByRole('progressbar', { name: 'Refreshing metadata for Season 1' })
	expect(progress.hasAttribute('aria-valuenow')).toBe(false)
	expect(specialsRefresh.disabled).toBe(false)
	fireEvent.click(specialsRefresh)
	expect(await within(specials).findByText('New special')).toBeTruthy()
	expect(specialsButton.getAttribute('aria-expanded')).toBe('true')
	expect(firstSeason.getAttribute('aria-busy')).toBe('true')
	finishSeason(Response.json({ error: 'Season 1 is unavailable.' }, { status: 503 }))
	expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Season 1 is unavailable.')
	expect(screen.queryByRole('progressbar', { name: 'Refreshing metadata for Season 1' })).toBeNull()
	expect(within(specials).queryByRole('alert')).toBeNull()
	expect(refreshed.mock.calls).toEqual([['1'], ['0']])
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
	const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter movies' })
	fireEvent.change(search, { target: { value: 'feature' } })
	expect(screen.queryByRole('link', { name: other.title })).toBeNull()

	const oldLink = screen.getByRole('link', { name: selected.title })
	const href = oldLink.getAttribute('href')
	const row = rowFor(oldLink)
	expect(within(row).queryByRole('button', { name: `Actions for ${selected.title}` })).toBeNull()
	fireEvent.contextMenu(row, { clientX: 120, clientY: 90 })
	const dialog = within(await screen.findByRole('dialog', { name: 'Choose a TMDB match' }))
	expect(screen.queryByRole('menuitem', { name: 'Change match' })).toBeNull()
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
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter movies' }).value).toBe('feature')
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
	{ kind: 'movie', provider: 'TMDB', torrentStatus: 'complete' },
	{ kind: 'movie', provider: 'TMDB', torrentStatus: 'none' },
	{ kind: 'show', provider: 'TVDB', torrentStatus: 'complete' },
] as const)('applies an automatic $provider match with torrent status $torrentStatus', async ({ kind, provider, torrentStatus }) => {
	const selected = { ...mediaTitle(kind, 'fixture-torrent-title', 'Original title'), torrentStatus }
	const matched = mediaTitle(kind, `${provider.toLowerCase()}_78`, 'Verified catalog title', candidate(78, 'Verified catalog title'))
	let current: MediaTitle = selected
	let complete: (response: Response) => void = () => undefined
	const lookup = new Promise<Response>((resolve) => {
		complete = resolve
	})
	const action = kind === 'movie' ? 'auto-match' : 'match-from-trackers'
	const lookupPath = `${api}/titles/${selected.key}/${action}`
	const fetch = showLibrary(kind, (url) => {
		switch (url.pathname) {
			case `${api}/titles`:
				return titlesResponse([current])
			case lookupPath:
				return lookup
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})
	const row = rowFor(await screen.findByRole('link', { name: selected.title }))
	if (kind === 'movie') {
		fireEvent.click(within(row).getByRole('button', { name: `Match ${selected.title}` }))
	} else {
		fireEvent.contextMenu(row)
	}
	const dialog = within(await screen.findByRole('dialog', { name: `Choose a ${provider} match` }))
	const label = kind === 'movie' ? 'Looking for an automatic TMDB match' : 'Checking linked torrents for a match'
	expect(dialog.getByLabelText(label)).toBeTruthy()
	await waitFor(() => {
		expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
			[`${api}/titles`, 'GET'],
			[lookupPath, 'POST'],
		])
	})
	current = matched
	complete(Response.json(kind === 'movie' ? { title: matched } : { status: 'already-matched', title: matched }))
	const updated = await screen.findByRole('link', { name: matched.title })
	expect(updated.getAttribute('href')).toBe(`/library/${kind === 'movie' ? 'movies' : 'tv'}/${matched.key}`)
	expect(screen.queryByRole('dialog')).toBeNull()
	expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[`${api}/titles`, 'GET'],
		[lookupPath, 'POST'],
		[`${api}/titles`, 'GET'],
	])
})

test('opens the canonical movie details after an automatic match', async () => {
	const selected = mediaTitle('movie', 'fixture-title', 'Torrent release name')
	const metadata = candidate(91, 'Matched Movie')
	const matched = mediaTitle('movie', 'tmdb_91', metadata.title, metadata)
	const path = `${api}/titles/`
	const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((input) => {
		switch (new URL(String(input)).pathname) {
			case path + selected.key:
				return Promise.resolve(Response.json({ title: selected, files: [], episodes: [] }))
			case `${path}${selected.key}/auto-match`:
				return Promise.resolve(Response.json({ title: matched }))
			case path + matched.key:
				return Promise.resolve(Response.json({ title: matched, files: [], episodes: [] }))
			default:
				throw new Error(`Unexpected fixture endpoint: ${input}`)
		}
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter initialEntries={[`/library/movies/${selected.key}`]}>
			<Routes>
				<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
			</Routes>
		</MemoryRouter>
	)
	const actions = await openTitleActions('movie')
	fireEvent.click(actions.getByRole('menuitem', { name: 'Match title' }))
	expect(await screen.findByRole('heading', { name: matched.title, level: 1 })).toBeTruthy()
	expect(screen.queryByRole('dialog')).toBeNull()
	expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
		[path + selected.key, 'GET'],
		[`${path}${selected.key}/auto-match`, 'POST'],
		[path + matched.key, 'GET'],
	])
})

test('keeps TVDB candidates available when linked torrents disagree', async () => {
	const selected = mediaTitle('show', 'fixture-conflict', 'Torrent release name')
	const review: MediaTitle = { ...selected, matchStatus: 'needs-review', matchReview: { reason: 'tracker-id-conflict' } }
	let current = selected
	const fetch = showLibrary('show', (url) => {
		switch (url.pathname) {
			case `${api}/titles`:
				return titlesResponse([current])
			case `${api}/titles/${selected.key}/match-from-trackers`: {
				current = review
				return Response.json({ status: 'needs-review', title: review })
			}
			case `${api}/titles/${selected.key}/matches`:
				return Response.json({ candidates: [candidate(51, 'First Show'), candidate(52, 'Second Show')] })
			default:
				throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
		}
	})
	fireEvent.contextMenu(rowFor(await screen.findByRole('link', { name: selected.title })))
	const dialog = within(await screen.findByRole('dialog', { name: 'Choose a TVDB match' }))
	await dialog.findByRole('button', { name: 'Use First Show (2024)' })
	expect(dialog.getByRole('button', { name: 'Use Second Show (2024)' })).toBeTruthy()
	expect(dialog.getByText('Linked torrents point to different TVDB entries.')).toBeTruthy()
	fireEvent.change(dialog.getByLabelText('Search TVDB'), { target: { value: 'First Show' } })
	fireEvent.click(dialog.getByRole('button', { name: 'Search' }))
	await dialog.findByRole('button', { name: 'Use First Show (2024)' })
	const titlePath = `${api}/titles/${selected.key}/`
	const matchRequests = fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith(titlePath))
	expect(matchRequests.map(([url, init]) => [String(url).split(titlePath)[1], init?.method])).toEqual([
		['match-from-trackers', 'POST'],
		['matches', 'GET'],
		['matches?q=First+Show', 'GET'],
	])
	fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	expect(within(screen.getByRole('button', { name: 'Needs review' })).getByText('1')).toBeTruthy()
})

test.each([
	{ kind: 'movie', provider: 'TMDB', searchLabel: 'Filter movies' },
	{ kind: 'show', provider: 'TVDB', searchLabel: 'Filter TV shows' },
] as const)('leaves the table usable while saving a $provider match', async ({ kind, provider, searchLabel }) => {
	const selected = mediaTitle(kind, 'fixture-title', 'Fixture Original')
	const replacement = candidate(34, 'Fixture Replacement')
	const review: MediaTitle = { ...selected, matchStatus: 'needs-review', matchReview: { reason: 'title-conflict' } }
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
			case `${api}/titles/${selected.key}/auto-match`: {
				current = review
				return Response.json({ title: review })
			}
			case `${api}/titles/${selected.key}/match-from-trackers`:
				return Response.json({ status: 'no-verified-id' })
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
	expect(within(row).queryByRole('button', { name: `Actions for ${selected.title}` })).toBeNull()
	if (kind === 'movie') {
		expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('1')).toBeTruthy()
		const match = within(row).getByRole('button', { name: `Match ${selected.title}` })
		expect(match.textContent).toBe('Match')
		fireEvent.click(match)
	} else {
		fireEvent.contextMenu(row, { clientX: 120, clientY: 90 })
	}
	const dialog = within(await screen.findByRole('dialog', { name: `Choose a ${provider} match` }))
	const useMatch = await dialog.findByRole('button', { name: 'Use Fixture Replacement (2024)' })
	if (kind === 'movie') {
		expect(dialog.getByText('The same-year TMDB candidate has a different title.')).toBeTruthy()
	}
	fireEvent.click(useMatch)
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
	const matchedLink = await screen.findByRole('link', { name: replacement.title })
	if (kind === 'movie') {
		expect(within(rowFor(matchedLink)).queryByRole('button', { name: `Match ${replacement.title}` })).toBeNull()
		fireEvent.change(search, { target: { value: '' } })
		expect(within(screen.getByRole('button', { name: 'Unmatched' })).getByText('0')).toBeTruthy()
	}
	expect(screen.queryByText('Saving the match for Fixture Original…')).toBeNull()
})

test('opens the TVDB match dialog directly when right-clicking a matched show', async () => {
	const show = mediaTitle('show', 'fixture-series', 'Fixture Series')
	const different = mediaTitle('show', 'different-series', 'Different Series', candidate(51, 'Different Series', showPoster))
	const selected = candidate(75, 'Different Series Revised', showPoster)
	const fetch = showLibrary('show', (url) => {
		if (url.pathname === `${api}/titles`) {
			return titlesResponse([show, different])
		}
		if (url.pathname === `${api}/titles/${different.key}/matches`) {
			return Response.json({ candidates: [selected] })
		}
		throw new Error(`Unexpected fixture endpoint: ${url.pathname}`)
	})

	const row = rowFor(await screen.findByRole('link', { name: different.title }))
	expect(screen.queryByRole('button', { name: 'Add TV show' })).toBeNull()
	expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull()
	expect(within(row).queryByRole('button', { name: `Actions for ${different.title}` })).toBeNull()
	fireEvent.contextMenu(row)
	const dialog = await screen.findByRole('dialog', { name: 'Choose a TVDB match' })
	expect(await within(dialog).findByRole('button', { name: 'Use Different Series Revised (2024)' })).toBeTruthy()
	expect(within(dialog).queryByRole('link')).toBeNull()
	expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
		`${api}/titles`,
		`${api}/titles/${different.key}/matches`,
	])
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
	fireEvent.click((await openTitleActions('show')).getByRole('menuitem', { name: 'Delete show' }))
	const deleteDialog = () => within(screen.getByRole('dialog', { name: 'Delete Fixture Series?' }))
	expect(
		deleteDialog().getByText('This removes the show from TV Shows and Calendar. Local files and torrents stay in place.')
	).toBeTruthy()
	fireEvent.click(deleteDialog().getByRole('button', { name: 'Cancel' }))
	await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete Fixture Series?' })).toBeNull())
	expect(deletionAttempts).toBe(0)

	fireEvent.click((await openTitleActions('show')).getByRole('menuitem', { name: 'Delete show' }))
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
	const actions = await openTitleActions('movie')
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
