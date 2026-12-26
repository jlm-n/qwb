import { localDateKey } from '@/components/library/mediaDates'
import type { MovieWatchlistResponse, WatchlistMovie } from '@/types/library-acquisition'
import type { MediaCalendarEpisode, MediaCalendarResponse } from '@/types/library-media'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LibraryCalendarPage } from './library-calendar.tsx'

const episodeLinkName = / episode$/
const upcomingEpisodeLinkName = /Upcoming episode/
const agendaName = 'Agenda by day'
const availabilityLabel = /Availability/

function availabilitySelect() {
	return screen.getByRole('button', { name: availabilityLabel })
}

async function setAvailability(label: string) {
	fireEvent.keyDown(availabilitySelect(), { key: 'Enter' })
	fireEvent.click(await screen.findByRole('option', { name: label }))
	await waitFor(() => expect(within(availabilitySelect()).getByText(label)).toBeTruthy())
}

const aired: MediaCalendarEpisode = {
	id: 1,
	showKey: 'tvdb_12',
	showTitle: 'Previously aired show',
	season: 1,
	number: 1,
	title: 'Aired episode',
	airDate: '2026-11-13',
	localStatus: 'absent',
	torrentStatus: 'none',
	files: [],
	torrents: [],
}
const today: MediaCalendarEpisode = {
	...aired,
	id: 2,
	showKey: 'tvdb_13',
	showTitle: 'Same day show',
	title: 'Same day episode',
	airDate: '2026-12-03',
	localStatus: 'present',
}
const upcoming: MediaCalendarEpisode = {
	...aired,
	id: 3,
	showKey: 'tvdb_14',
	showTitle: 'Upcoming show',
	title: 'Upcoming episode',
	airDate: '2026-12-09',
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date(2026, 11, 3, 12))
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	vi.useRealTimers()
	localStorage.clear()
})

function watchlistMovie(id: number, title: string, releaseDate: string | null, fields: Partial<WatchlistMovie> = {}): WatchlistMovie {
	return {
		metadata: { id, title, year: 2026, slug: null, aliases: [] },
		addedAt: '2026-10-01T04:30:00Z',
		releaseDate,
		releaseType: 'Digital',
		releaseRegion: 'FR',
		localStatus: 'absent',
		torrentStatus: 'none',
		...fields,
	}
}

function CalendarLocation() {
	const { search } = useLocation()
	return <output aria-label="Calendar route search">{search}</output>
}

function calendarFixture(episodes: MediaCalendarEpisode[] = [], movies: WatchlistMovie[] = []) {
	const queries: URLSearchParams[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const { pathname, searchParams } = new URL(String(input))
			if (pathname === '/api/library/v1/media/watchlist') {
				return Promise.resolve(Response.json({ movies, tmdb: true, trackers: ['Blutopia'] } satisfies MovieWatchlistResponse))
			}
			if (pathname !== '/api/library/v1/media/calendar') {
				throw new Error(`Unexpected fixture endpoint: ${pathname}`)
			}
			queries.push(searchParams)
			const from = searchParams.get('from') ?? ''
			const to = searchParams.get('to') ?? ''
			return Promise.resolve(
				Response.json({
					episodes: episodes.filter(({ airDate }) => airDate && airDate >= from && airDate <= to),
					refreshing: false,
					providers: { tmdb: false, tvdb: true },
				} satisfies MediaCalendarResponse)
			)
		})
	)
	const open = (params = '') =>
		render(
			<MemoryRouter initialEntries={[`/library/calendar${params}`]}>
				<LibraryCalendarPage />
				<CalendarLocation />
			</MemoryRouter>
		)
	const expectRange = (from: string, to: string) =>
		waitFor(() => expect(Object.fromEntries(queries[queries.length - 1])).toEqual({ from, to }))
	return { open, expectRange }
}

test('shows aired, same-day, and upcoming episodes in a single rolling calendar', async () => {
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
	const calendar = within(screen.getByRole('list', { name: agendaName }))
	expect(await calendar.findByText(aired.title)).toBeTruthy()
	expect(calendar.getByText(today.title)).toBeTruthy()
	expect(calendar.getByText(upcoming.title)).toBeTruthy()
	expect(calendar.getAllByRole('link', { name: episodeLinkName }).map((link) => link.textContent)).toEqual([
		expect.stringContaining(aired.title),
		expect.stringContaining(today.title),
		expect.stringContaining(upcoming.title),
	])
	expect(calendar.getByRole('link', { name: upcomingEpisodeLinkName }).getAttribute('href')).toBe('/library/tv/tvdb_14?episode=3')
	expect(screen.queryByRole('button', { name: 'Past' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Upcoming' })).toBeNull()
	cleanup()

	vi.setSystemTime(new Date(2026, 11, 4, 12))
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
})

test.each(['past', 'upcoming'])('uses the rolling window for a saved %s period', async (period) => {
	localStorage.setItem('library.dateRange.calendar', JSON.stringify({ period }))
	const { open, expectRange } = calendarFixture()
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
})

test('restores custom dates and availability and can reset the date range', async () => {
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await screen.findByText(aired.title)
	fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '2026-11-12' } })
	fireEvent.change(screen.getByLabelText('Through', { selector: 'input' }), { target: { value: '2026-12-12' } })
	await setAvailability('Missing files')
	await expectRange('2026-11-12', '2026-12-12')
	cleanup()

	vi.setSystemTime(new Date(2026, 11, 4, 12))
	open()
	await expectRange('2026-11-12', '2026-12-12')
	const calendar = within(screen.getByRole('list', { name: agendaName }))
	expect(await calendar.findByText(upcoming.title)).toBeTruthy()
	expect(calendar.getAllByRole('link', { name: episodeLinkName }).map((link) => link.textContent)).toEqual([
		expect.stringContaining(aired.title),
		expect.stringContaining(upcoming.title),
	])
	expect(within(availabilitySelect()).getByText('Missing files')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Reset dates' }))
	await expectRange(localDateKey(-30), localDateKey(90))
	expect(screen.queryByRole('button', { name: 'Reset dates' })).toBeNull()
	expect(within(availabilitySelect()).getByText('Missing files')).toBeTruthy()
	cleanup()

	vi.setSystemTime(new Date(2026, 11, 5, 12))
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
})

test('jumps the agenda to today on demand, even if today is already selected', async () => {
	const { open } = calendarFixture([aired, today, upcoming])
	open('?date=2026-11-13')
	const agenda = screen.getByRole('list', { name: agendaName })
	await within(agenda).findByText(today.title)
	const targetDay = agenda.querySelector('time[aria-current="date"]')?.closest('li')
	if (!targetDay) {
		throw new Error('Missing today’s agenda group.')
	}
	const viewportBounds = vi.spyOn(agenda, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 250))
	const dayBounds = vi.spyOn(targetDay, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 140 - agenda.scrollTop, 500, 40))
	const todayButton = screen.getByRole('button', { name: 'Today' })
	try {
		fireEvent.click(todayButton)
		expect(screen.getByLabelText<HTMLInputElement>('Go to date', { selector: 'input' }).value).toBe(today.airDate)
		expect(agenda.scrollTop).toBe(140)

		agenda.scrollTop = 20
		fireEvent.click(todayButton)
		expect(agenda.scrollTop).toBe(140)
	} finally {
		viewportBounds.mockRestore()
		dayBounds.mockRestore()
	}
})

test.each([
	{ description: 'legacy URL', preference: 'week', search: '?view=table&date=2026-12-09', date: '2026-12-09' },
	{ description: 'legacy saved view', preference: 'table', search: '', date: '2026-12-03' },
])('uses Agenda for a $description and preserves the selected date', async ({ preference, search, date }) => {
	localStorage.setItem('library.view.calendar', JSON.stringify(preference))
	const { open } = calendarFixture([today, upcoming])
	open(search)

	const agenda = within(screen.getByRole('list', { name: agendaName }))
	expect(await agenda.findByText(upcoming.title)).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Agenda', pressed: true })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Table' })).toBeNull()
	expect(screen.getByLabelText<HTMLInputElement>('Go to date', { selector: 'input' }).value).toBe(date)
})

test('browses whole weeks, jumps to the current week and keeps filters between views', async () => {
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await screen.findByText(today.title)
	fireEvent.click(screen.getByRole('button', { name: 'Week' }))
	expect(screen.queryByRole('list', { name: agendaName })).toBeNull()
	expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
	const week = within(screen.getByRole('list', { name: 'Days of the week' }))
	expect(week.getAllByRole('heading', { level: 3 })).toHaveLength(7)
	expect(week.getByText(today.title)).toBeTruthy()
	expect(week.queryByText(upcoming.title)).toBeNull()
	expect(week.getByText('On disk')).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
	const link = week.getByRole('link', { name: upcomingEpisodeLinkName })
	expect(link.getAttribute('href')).toBe('/library/tv/tvdb_14?episode=3')
	expect(screen.queryByText(today.title)).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
	expect(week.getByText(today.title)).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
	expect(week.queryByText(today.title)).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Today' }))
	expect(week.getByText(today.title)).toBeTruthy()

	fireEvent.change(screen.getByRole('textbox', { name: 'Search calendar' }), { target: { value: 'Upcoming' } })
	expect(week.queryByText(today.title)).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
	expect(week.getByText(upcoming.title)).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Agenda' }))
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search calendar' }).value).toBe('Upcoming')
	expect(screen.getByText(upcoming.title)).toBeTruthy()
	expect(screen.queryByText(today.title)).toBeNull()
	await expectRange(localDateKey(-30), localDateKey(90))
})

test('restores Week view and limits it to the saved date range', async () => {
	localStorage.setItem('library.view.calendar', JSON.stringify('week'))
	localStorage.setItem('library.dateRange.calendar', JSON.stringify({ period: 'custom', from: '2026-12-08', to: '2026-12-10' }))
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await expectRange('2026-12-08', '2026-12-10')
	await screen.findByText(upcoming.title)
	expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
	for (const name of ['Previous week', 'Today', 'Next week']) {
		expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true)
	}
	await setAvailability('Missing files')
	expect(screen.getByText(upcoming.title)).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Reset dates' }))
	await expectRange(localDateKey(-30), localDateKey(90))
	expect(within(availabilitySelect()).getByText('Missing files')).toBeTruthy()
	expect(screen.queryByText(today.title)).toBeNull()
})

test('groups dated watchlist movies and episodes on the same day in Agenda', async () => {
	const feature = watchlistMovie(125, 'Watchlist release', today.airDate)
	const earlier = watchlistMovie(124, 'Earlier watchlist release', aired.airDate)
	const undated = watchlistMovie(126, 'Undated watchlist movie', null)
	const { open } = calendarFixture([today], [feature, earlier, undated])
	open()

	const agenda = screen.getByRole('list', { name: agendaName })
	const [movie, episode] = await Promise.all([
		within(agenda).findByRole('link', { name: feature.metadata.title }),
		within(agenda).findByText(today.title),
	])
	const date = agenda.querySelector(`time[datetime="${today.airDate}"]`)
	const day = date?.closest('li')
	expect(day?.contains(movie)).toBe(true)
	expect(day?.contains(episode)).toBe(true)
	expect(movie.getAttribute('href')).toBe('/library/watchlist?movie=125')
	expect(screen.queryByText(undated.metadata.title)).toBeNull()

	expect(agenda.querySelector('time')?.dateTime).toBe(earlier.releaseDate)
})

test('To acquire shows due releases with fresh evidence of missing files and no active torrent', async () => {
	const queued = { ...aired, id: 21, title: 'Queued episode', torrentStatus: 'queued' } satisfies MediaCalendarEpisode
	const staleFile = { ...aired, id: 22, title: 'Stale local status', localEvidenceStale: true }
	const staleTorrent = { ...aired, id: 23, title: 'Stale torrent status', torrentEvidenceStale: true }
	const readyMovie = watchlistMovie(127, 'Digital movie to acquire', today.airDate, { localStatus: 'partial', torrentStatus: 'skipped' })
	const theatrical = watchlistMovie(128, 'Cinema-only release', aired.airDate, { releaseType: 'Limited theatrical' })
	const { open } = calendarFixture([aired, today, upcoming, queued, staleFile, staleTorrent], [readyMovie, theatrical])
	open()

	const agenda = within(screen.getByRole('list', { name: agendaName }))
	await Promise.all([agenda.findByText(readyMovie.metadata.title), agenda.findByText(aired.title)])
	for (const title of [queued.title, staleFile.title, staleTorrent.title, today.title, upcoming.title, theatrical.metadata.title]) {
		expect(agenda.getByText(title)).toBeTruthy()
	}

	await setAvailability('To acquire')
	expect(agenda.getByText(aired.title)).toBeTruthy()
	expect(agenda.getByText(readyMovie.metadata.title)).toBeTruthy()
	for (const title of [queued.title, staleFile.title, staleTorrent.title, today.title, upcoming.title, theatrical.metadata.title]) {
		expect(agenda.queryByText(title)).toBeNull()
	}
})

test('picks a date from Week and offers torrent search for episodes and watchlist movies', async () => {
	const feature = watchlistMovie(129, 'Midweek watchlist release', upcoming.airDate)
	const { open } = calendarFixture([today, upcoming], [feature])
	open('?view=week&date=2026-12-03')
	const week = within(screen.getByRole('list', { name: 'Days of the week' }))
	expect(await week.findByText(today.title)).toBeTruthy()
	expect(week.queryByText(upcoming.title)).toBeNull()
	expect(week.queryByRole('button', { name: 'Find torrents for Same day show S01E01' })).toBeNull()

	const date = screen.getByLabelText<HTMLInputElement>('Go to date', { selector: 'input' })
	fireEvent.change(date, { target: { value: '2026-12-09' } })
	expect(week.getByText(upcoming.title)).toBeTruthy()
	expect(week.getByText(feature.metadata.title)).toBeTruthy()
	expect(week.getByRole('button', { name: 'Find torrents for Upcoming show S01E01' })).toBeTruthy()
	expect(week.getByRole('button', { name: 'Find torrents for Midweek watchlist release' })).toBeTruthy()
	const route = new URLSearchParams(screen.getByLabelText('Calendar route search').textContent ?? '')
	expect(route.get('date')).toBe('2026-12-09')
	expect(route.get('view')).toBe('week')

	fireEvent.click(screen.getByRole('button', { name: 'Today' }))
	expect(week.getByText(today.title)).toBeTruthy()
	expect(week.queryByText(feature.metadata.title)).toBeNull()
})
