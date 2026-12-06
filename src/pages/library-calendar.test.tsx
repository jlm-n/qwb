import { localDateKey } from '@/components/library/mediaDates'
import type { MediaCalendarEpisode, MediaCalendarResponse } from '@/types/library-media'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LibraryCalendarPage } from './library-calendar.tsx'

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

function calendarFixture(episodes: MediaCalendarEpisode[] = []) {
	const queries: URLSearchParams[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input) => {
			const { pathname, searchParams } = new URL(String(input))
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
	const open = () =>
		render(
			<MemoryRouter>
				<LibraryCalendarPage />
			</MemoryRouter>
		)
	const expectRange = (from: string, to: string) =>
		waitFor(() => expect(Object.fromEntries(queries[queries.length - 1])).toEqual({ from, to }))
	return { open, expectRange }
}

function airedEpisodes(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		...aired,
		id: 100 + index,
		title: `Earlier episode ${index + 1}`,
		airDate: localDateKey(index - count),
	}))
}

function calendarPager() {
	return within(screen.getByRole('navigation', { name: 'Calendar episodes pages' }))
}

test('shows aired, same-day, and upcoming episodes in a single rolling calendar', async () => {
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
	const table = screen.getByRole('grid', { name: 'Calendar episodes' })
	expect(screen.getAllByRole('grid')).toEqual([table])
	const calendar = within(table)
	expect(await calendar.findByText(aired.title)).toBeTruthy()
	expect(calendar.getByText(today.title)).toBeTruthy()
	expect(calendar.getByText(upcoming.title)).toBeTruthy()
	expect(calendar.getAllByRole('link').map((link) => link.textContent)).toEqual([aired.showTitle, today.showTitle, upcoming.showTitle])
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

test('restores custom dates, availability, and sort and can reset the date range', async () => {
	const { open, expectRange } = calendarFixture([upcoming, today, aired])
	open()
	await screen.findByText(aired.title)
	fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '2026-11-12' } })
	fireEvent.change(screen.getByLabelText('Through', { selector: 'input' }), { target: { value: '2026-12-12' } })
	fireEvent.change(screen.getByRole('combobox', { name: 'Availability' }), { target: { value: 'missing' } })
	fireEvent.click(screen.getByRole('columnheader', { name: 'Air date' }))
	await expectRange('2026-11-12', '2026-12-12')
	cleanup()

	vi.setSystemTime(new Date(2026, 11, 4, 12))
	open()
	await expectRange('2026-11-12', '2026-12-12')
	const calendar = within(screen.getByRole('grid', { name: 'Calendar episodes' }))
	expect(await calendar.findByText(upcoming.title)).toBeTruthy()
	expect(calendar.getAllByRole('link').map((link) => link.textContent)).toEqual([upcoming.showTitle, aired.showTitle])
	const availability = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Availability' })
	expect(availability.value).toBe('missing')

	fireEvent.click(screen.getByRole('button', { name: 'Reset dates' }))
	await expectRange(localDateKey(-30), localDateKey(90))
	expect(screen.queryByRole('button', { name: 'Reset dates' })).toBeNull()
	expect(availability.value).toBe('missing')
	cleanup()

	vi.setSystemTime(new Date(2026, 11, 5, 12))
	open()
	await expectRange(localDateKey(-30), localDateKey(90))
})

test('opens at today’s episode and jumps back to that page on demand', async () => {
	const earlier = airedEpisodes(9)
	localStorage.setItem('library.rowsPerPage.calendar', JSON.stringify('5'))
	const { open } = calendarFixture([...earlier, today, upcoming])
	open()
	const pages = calendarPager()
	const targetRow = (await screen.findByText(today.title)).closest('tr')
	expect(targetRow?.hasAttribute('data-table-jump-target')).toBe(true)
	expect(pages.getByRole('button', { name: 'pagination item 2 active', current: true })).toBeTruthy()
	expect(screen.queryByText(earlier[0].title)).toBeNull()
	expect(screen.queryByText(upcoming.title)).toBeNull()

	const table = screen.getByRole<HTMLTableElement>('grid', { name: 'Calendar episodes' })
	const viewport = table.parentElement
	if (!(targetRow && table.tHead && viewport)) {
		throw new Error('Missing Calendar table geometry.')
	}
	const headerBounds = vi.spyOn(table.tHead, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 40))
	const rowBounds = vi.spyOn(targetRow, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 140, 500, 40))
	viewport.scrollTop = 20
	fireEvent.click(screen.getByRole('button', { name: 'Today' }))
	expect(viewport.scrollTop).toBe(120)
	headerBounds.mockRestore()
	rowBounds.mockRestore()

	fireEvent.click(pages.getByRole('button', { name: 'previous page button' }))
	expect(screen.getByText(earlier[0].title)).toBeTruthy()
	expect(screen.queryByText(today.title)).toBeNull()
	fireEvent.click(screen.getByRole('button', { name: 'Today' }))
	expect(await screen.findByText(today.title)).toBeTruthy()
	expect(pages.getByRole('button', { name: 'pagination item 2 active', current: true })).toBeTruthy()

	fireEvent.click(pages.getByRole('button', { name: 'previous page button' }))
	cleanup()
	open()
	expect(await screen.findByText(today.title)).toBeTruthy()
	expect(calendarPager().getByRole('button', { name: 'pagination item 2 active', current: true })).toBeTruthy()
})

test('jumps to the earliest matching episode with the saved filters and sort applied', async () => {
	localStorage.setItem('library.rowsPerPage.calendar', JSON.stringify('5'))
	localStorage.setItem('library.sort.calendar', JSON.stringify({ column: 'date', direction: 'descending' }))
	localStorage.setItem('library.availability.calendar', JSON.stringify('missing'))
	localStorage.setItem('library.search.calendar', JSON.stringify('Matching'))
	const target = { ...upcoming, title: 'Matching next episode', airDate: localDateKey(2) }
	const filteredToday = { ...today, title: 'Matching same-day episode' }
	const filteredNext = { ...upcoming, id: 4, title: 'Other upcoming episode', airDate: localDateKey(1) }
	const previous = { ...aired, title: 'Matching earlier episode' }
	const later = Array.from({ length: 5 }, (_, index) => ({
		...upcoming,
		id: 200 + index,
		title: `Matching future episode ${index + 1}`,
		airDate: localDateKey(5 + index),
	}))
	const { open } = calendarFixture([...later, filteredNext, filteredToday, previous, target])
	open()
	const pages = calendarPager()
	expect(await screen.findByText(target.title)).toBeTruthy()
	expect(pages.getByRole('button', { name: 'pagination item 2 active', current: true })).toBeTruthy()
	fireEvent.click(pages.getByRole('button', { name: 'previous page button' }))
	expect(screen.getByText(later[0].title)).toBeTruthy()

	fireEvent.click(screen.getByRole('button', { name: 'Today' }))
	expect(await screen.findByText(target.title)).toBeTruthy()
	expect(screen.queryByText(filteredToday.title)).toBeNull()
	expect(screen.queryByText(filteredNext.title)).toBeNull()
	expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search calendar' }).value).toBe('Matching')
	expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Availability' }).value).toBe('missing')
	expect(screen.getByRole('columnheader', { name: 'Air date' }).getAttribute('aria-sort')).toBe('descending')
})

test('keeps the current page when there is no episode airing today or later', async () => {
	localStorage.setItem('library.rowsPerPage.calendar', JSON.stringify('5'))
	const earlier = airedEpisodes(6)
	const { open } = calendarFixture(earlier)
	open()
	expect(await screen.findByText(earlier[0].title)).toBeTruthy()
	const pages = calendarPager()
	expect(pages.getByRole('button', { name: 'pagination item 1 active', current: true })).toBeTruthy()
	fireEvent.click(pages.getByRole('button', { name: 'next page button' }))
	expect(screen.getByText(earlier[5].title)).toBeTruthy()

	const todayButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Today' })
	expect(todayButton.disabled).toBe(true)
	fireEvent.click(todayButton)
	expect(pages.getByRole('button', { name: 'pagination item 2 active', current: true })).toBeTruthy()
	expect(screen.getByText(earlier[5].title)).toBeTruthy()
})
