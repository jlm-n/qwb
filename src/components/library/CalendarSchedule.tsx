import {
	type CalendarEvent as Event,
	calendarEventKey,
	calendarWeekStart,
	groupCalendarEvents,
	offsetCalendarDay,
	parseCalendarDay,
} from '@/lib/libraryCalendar'
import { Spinner } from '@heroui/react'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { CalendarEvent } from './CalendarEvent.tsx'

type ScheduleView = 'agenda' | 'week'
type CalendarDay = { date: string; events: readonly Event[] }

const agendaDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const weekDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

function daysOfWeek(date: string, groups: readonly CalendarDay[]): CalendarDay[] {
	const byDate = new Map(groups.map((group) => [group.date, group.events]))
	const firstDay = calendarWeekStart(date)
	return Array.from({ length: 7 }, (_, index) => {
		const day = offsetCalendarDay(firstDay, index)
		return { date: day, events: byDate.get(day) ?? [] }
	})
}

function dayHeaderClass(agenda: boolean, active: boolean, eventCount: number) {
	if (agenda) {
		return 'pb-2.5 pt-1 text-foreground'
	}
	const surface = active ? 'bg-primary/10 text-primary' : 'bg-default-50 text-foreground'
	return `px-3 py-2 ${eventCount > 0 ? 'border-b border-divider' : ''} ${surface}`
}

function ScheduleDay({
	day,
	today,
	selectedDate,
	view,
	canSearch,
}: { day: CalendarDay; today: string; selectedDate: string; view: ScheduleView; canSearch: boolean }) {
	const agenda = view === 'agenda'
	const { date, events } = day
	const isToday = date === today
	const dateText = (agenda ? agendaDayFormat : weekDayFormat).format(parseCalendarDay(date))
	const active = isToday || date === selectedDate
	const Heading = agenda ? 'h2' : 'h3'

	return (
		<li
			data-calendar-day={date}
			className={`${agenda ? 'qwb-calendar-agenda-day' : 'qwb-content-card overflow-hidden'} min-w-0 ${events.length === 0 ? 'max-sm:hidden' : ''}`}
		>
			<div
				className={`flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 ${dayHeaderClass(agenda, active, events.length)}`}
			>
				<Heading className={`flex flex-wrap items-baseline gap-x-2 font-semibold ${agenda ? 'text-base' : 'text-small'}`}>
					<time dateTime={date} aria-current={isToday ? 'date' : undefined}>
						{dateText}
					</time>
					{agenda && isToday && <span>· Today</span>}
				</Heading>
				{events.length > 0 && (
					<span className="text-tiny tabular-nums text-default-600">
						{events.length.toLocaleString()} {events.length === 1 ? 'release' : 'releases'}
					</span>
				)}
			</div>
			{events.length > 0 && (
				<ul
					aria-label={`Releases on ${dateText}`}
					className={agenda ? 'qwb-release-list divide-y divide-divider' : 'divide-y divide-divider'}
				>
					{events.map((event) => (
						<CalendarEvent key={calendarEventKey(event)} event={event} today={today} canSearch={canSearch} agenda={agenda} />
					))}
				</ul>
			)}
		</li>
	)
}

export function CalendarSchedule({
	view,
	rows,
	today,
	date,
	loading,
	canSearch,
	jumpRevision = 0,
}: {
	view: ScheduleView
	rows: readonly Event[]
	today: string
	date: string
	loading: boolean
	canSearch: boolean
	jumpRevision?: number
}) {
	const agenda = view === 'agenda'
	const groups = useMemo(() => groupCalendarEvents(rows), [rows])
	const days = agenda ? groups : daysOfWeek(date, groups)
	const list = useRef<HTMLOListElement>(null)
	const targetDate = agenda ? days.find((day) => day.date >= date)?.date : undefined
	const hasEvents = days.some((day) => day.events.length > 0)

	// biome-ignore lint/correctness/useExhaustiveDependencies: jumpRevision tracks repeated navigation to the same date.
	useLayoutEffect(() => {
		if (loading) {
			return
		}
		const viewport = list.current
		const day = targetDate && viewport?.querySelector(`[data-calendar-day="${targetDate}"]`)
		if (viewport && day) {
			viewport.scrollTop += day.getBoundingClientRect().top - viewport.getBoundingClientRect().top
		}
	}, [targetDate, loading, jumpRevision])

	return (
		<div aria-busy={loading} className="flex min-h-0 flex-1 flex-col gap-2">
			{loading && <Spinner size="sm" aria-label="Loading calendar releases" className="self-start" />}
			{!(loading || hasEvents) && (
				<p className="text-small text-default-600">
					{agenda ? 'No matching releases in this date range.' : 'No matching releases this week.'}
				</p>
			)}
			<ol
				ref={list}
				aria-label={agenda ? 'Agenda by day' : 'Days of the week'}
				className={`grid min-h-0 flex-1 auto-rows-max grid-cols-1 content-start items-start gap-2 overflow-auto overscroll-contain px-1 pb-2 ${agenda ? 'gap-y-3' : 'sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-7'}`}
			>
				{days.map((day) => (
					<ScheduleDay key={day.date} day={day} today={today} selectedDate={date} view={view} canSearch={canSearch} />
				))}
			</ol>
		</div>
	)
}
