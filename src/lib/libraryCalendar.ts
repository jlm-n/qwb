import { episodeSearchFields } from '@/components/library/mediaEvidence'
import { type MediaAvailability, isMediaAvailability, matchesAvailability } from '@/components/library/mediaStatus'
import type { WatchlistMovie } from '@/types/library-acquisition'
import type { MediaCalendarEpisode } from '@/types/library-media'

export type CalendarEvent =
	| { kind: 'episode'; date: string; episode: MediaCalendarEpisode }
	| { kind: 'movie'; date: string; movie: WatchlistMovie }

export interface CalendarDateRange {
	from: string
	to: string
}

export type CalendarAvailability = MediaAvailability | 'to-acquire'

interface CalendarDay {
	date: string
	events: CalendarEvent[]
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/
const titleCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const cinemaReleases = new Set(['Theatrical', 'Limited theatrical', 'Premiere'])

export function parseCalendarDay(date: string) {
	return new Date(`${date}T00:00:00Z`)
}

export function isCalendarDay(value: string) {
	if (!datePattern.test(value)) {
		return false
	}
	const date = parseCalendarDay(value)
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function offsetCalendarDay(date: string, days: number) {
	const day = parseCalendarDay(date)
	day.setUTCDate(day.getUTCDate() + days)
	return day.toISOString().slice(0, 10)
}

export function calendarWeekStart(date: string) {
	return offsetCalendarDay(date, -((parseCalendarDay(date).getUTCDay() + 6) % 7))
}

export function calendarEvents(
	episodes: readonly MediaCalendarEpisode[],
	movies: readonly WatchlistMovie[],
	{ from, to }: CalendarDateRange
): CalendarEvent[] {
	const events: CalendarEvent[] = []
	function inRange(date: string | null): date is string {
		return date !== null && date >= from && date <= to && isCalendarDay(date)
	}

	for (const episode of episodes) {
		if (episode.season >= 1 && inRange(episode.airDate)) {
			events.push({ kind: 'episode', date: episode.airDate, episode })
		}
	}
	for (const movie of movies) {
		if (inRange(movie.releaseDate)) {
			events.push({ kind: 'movie', date: movie.releaseDate, movie })
		}
	}
	return events
}

export function calendarEventKey(event: CalendarEvent) {
	return event.kind === 'episode' ? `episode:${event.episode.showKey}:${event.episode.id}` : `movie:${event.movie.metadata.id}`
}

export function calendarEventEvidence(event: CalendarEvent) {
	return event.kind === 'episode' ? event.episode : event.movie
}

function title(event: CalendarEvent) {
	return event.kind === 'episode' ? event.episode.showTitle : event.movie.metadata.title
}

function compareEvents(left: CalendarEvent, right: CalendarEvent) {
	const order = left.date.localeCompare(right.date) || titleCollator.compare(title(left), title(right))
	if (order === 0 && left.kind === 'episode' && right.kind === 'episode') {
		return left.episode.season - right.episode.season || left.episode.number - right.episode.number
	}
	return order
}

export function groupCalendarEvents(events: readonly CalendarEvent[]): CalendarDay[] {
	const days: CalendarDay[] = []
	for (const event of [...events].sort(compareEvents)) {
		const last = days[days.length - 1]
		if (last?.date === event.date) {
			last.events.push(event)
		} else {
			days.push({ date: event.date, events: [event] })
		}
	}
	return days
}

export function isCalendarAvailability(value: unknown): value is CalendarAvailability {
	return value === 'to-acquire' || isMediaAvailability(value)
}

export function isCalendarCinemaRelease(releaseType: string | null | undefined) {
	return cinemaReleases.has(releaseType ?? '')
}

export function matchesCalendarAvailability(event: CalendarEvent, availability: CalendarAvailability, today: string) {
	const evidence = calendarEventEvidence(event)
	if (availability !== 'to-acquire') {
		return matchesAvailability(evidence, availability)
	}
	if (event.kind === 'movie' && isCalendarCinemaRelease(event.movie.releaseType)) {
		return false
	}
	return event.date <= today && !evidence.localEvidenceStale && matchesAvailability(evidence, 'not-queued')
}

export function calendarSearchFields(event: CalendarEvent) {
	if (event.kind === 'episode') {
		return [event.episode.showTitle, ...episodeSearchFields(event.episode)]
	}
	const { metadata, releaseType, releaseRegion, localStatus, torrentStatus } = event.movie
	return [
		metadata.title,
		String(metadata.year ?? ''),
		...metadata.aliases,
		event.date,
		releaseType ?? '',
		releaseRegion ?? '',
		localStatus,
		torrentStatus,
	]
}
