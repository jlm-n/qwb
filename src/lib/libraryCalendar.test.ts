import type { WatchlistMovie } from '@/types/library-acquisition'
import type { MediaCalendarEpisode } from '@/types/library-media'
import { expect, test } from 'vitest'
import {
	type CalendarEvent,
	calendarEventKey,
	calendarEvents,
	calendarWeekStart,
	groupCalendarEvents,
	isCalendarDay,
	matchesCalendarAvailability,
	offsetCalendarDay,
} from './libraryCalendar.ts'

const releaseDate = '2026-03-08'
const range = { from: '2026-03-01', to: '2026-03-31' }
const episode: MediaCalendarEpisode = {
	id: 42,
	showKey: 'tvdb_12',
	showTitle: 'Coast',
	season: 1,
	number: 2,
	title: 'Arrival',
	airDate: releaseDate,
	localStatus: 'absent',
	torrentStatus: 'none',
	files: [],
	torrents: [],
}
const movie: WatchlistMovie = {
	metadata: { id: 42, title: 'The Shore', year: 2026, slug: null, aliases: [] },
	releaseDate,
	releaseType: 'Digital',
	addedAt: '2026-02-01T00:00:00Z',
	localStatus: 'absent',
	torrentStatus: 'none',
}

test('groups dated library events by day, sorting episodes numerically within a series', () => {
	const days = groupCalendarEvents(
		calendarEvents(
			[
				{ ...episode, id: 43, number: 10 },
				{ ...episode, id: 44, season: 0 },
				episode,
				{ ...episode, id: 45, airDate: '2026-04-01' },
				{ ...episode, id: 46, airDate: '2026-03-01' },
			],
			[
				movie,
				{ ...movie, releaseDate: null },
				{ ...movie, releaseDate: '2026-03-08T00:00:00Z' },
				{ ...movie, metadata: { ...movie.metadata, id: 43 }, releaseDate: '2026-03-31' },
			],
			range
		)
	)
	expect(days.map(({ date }) => date)).toEqual(['2026-03-01', releaseDate, '2026-03-31'])
	expect(days[1].events.map(calendarEventKey)).toEqual(['episode:tvdb_12:42', 'episode:tvdb_12:43', 'movie:42'])
})

test('validates real dates and moves across week boundaries without changing the day at a daylight saving transition', () => {
	expect(isCalendarDay('2026-02-29')).toBe(false)
	expect(isCalendarDay('2028-02-29')).toBe(true)
	expect(calendarWeekStart(releaseDate)).toBe('2026-03-02')
	expect(offsetCalendarDay(releaseDate, 1)).toBe('2026-03-09')
	expect(calendarWeekStart(offsetCalendarDay(releaseDate, 1))).toBe('2026-03-09')
})

test('to acquire requires a due release and fresh evidence of missing files without a usable torrent', () => {
	const availableEpisode: CalendarEvent = { kind: 'episode', date: releaseDate, episode }
	const availableMovie: CalendarEvent = { kind: 'movie', date: releaseDate, movie }
	const acquire = (event: CalendarEvent) => matchesCalendarAvailability(event, 'to-acquire', releaseDate)
	expect(acquire(availableEpisode)).toBe(true)
	expect(acquire({ ...availableMovie, movie: { ...movie, localStatus: 'partial' } })).toBe(true)
	expect(acquire({ ...availableEpisode, date: '2026-03-10' })).toBe(false)
	expect(acquire({ ...availableEpisode, episode: { ...episode, localEvidenceStale: true } })).toBe(false)
	expect(acquire({ ...availableEpisode, episode: { ...episode, torrentEvidenceStale: true } })).toBe(false)
	expect(acquire({ ...availableEpisode, episode: { ...episode, torrentStatus: 'queued' } })).toBe(false)
	expect(acquire({ ...availableEpisode, episode: { ...episode, torrentStatus: 'unknown' } })).toBe(false)
	expect(acquire({ ...availableMovie, movie: { ...movie, releaseType: 'Limited theatrical' } })).toBe(false)
	expect(matchesCalendarAvailability({ ...availableEpisode, date: '2026-03-10' }, 'not-queued', releaseDate)).toBe(true)
})
