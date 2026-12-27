import { useLibraryMedia } from '@/api/libraryMedia'
import { SearchInput } from '@/components/layout/SearchInput'
import { CalendarSchedule } from '@/components/library/CalendarSchedule'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { compileMediaSearch, filterMediaRows } from '@/components/library/MediaTable'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { MediaError, ProviderFeedback, TrackerAvailability } from '@/components/library/mediaStatus'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import {
	type CalendarAvailability,
	type CalendarDateRange,
	calendarEvents,
	calendarSearchFields,
	calendarWeekStart,
	isCalendarAvailability,
	isCalendarDay,
	matchesCalendarAvailability,
	offsetCalendarDay,
} from '@/lib/libraryCalendar'
import type { MovieWatchlistResponse } from '@/types/library-acquisition'
import type { MediaCalendarResponse } from '@/types/library-media'
import { Button, ButtonGroup, Input, Select, SelectItem } from '@heroui/react'
import { IconCalendarEvent, IconChevronLeft, IconChevronRight } from '@tabler/icons-react'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

type CalendarSelection = ({ period: 'custom' } & CalendarDateRange) | null
const views = [
	{ key: 'agenda', label: 'Agenda' },
	{ key: 'week', label: 'Week' },
] as const
type CalendarView = (typeof views)[number]['key']
const availabilityOptions: Record<CalendarAvailability, string> = {
	all: 'All statuses',
	'to-acquire': 'To acquire',
	missing: 'Missing files',
	'not-queued': 'Missing and not queued',
}
const calendarMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const calendarDateField = { inputWrapper: 'qwb-glass-control min-h-11', input: 'max-sm:text-base' }

function isView(value: unknown): value is CalendarView {
	return views.some(({ key }) => key === value)
}

function isDateInput(value: unknown): value is string {
	return typeof value === 'string' && (value === '' || isCalendarDay(value))
}

function isCalendarSelection(value: unknown): value is CalendarSelection {
	return (
		value === null ||
		(typeof value === 'object' &&
			'period' in value &&
			value.period === 'custom' &&
			'from' in value &&
			'to' in value &&
			isDateInput(value.from) &&
			isDateInput(value.to))
	)
}

function isCalendarRange({ from, to }: CalendarDateRange) {
	return isCalendarDay(from) && isCalendarDay(to) && from <= to
}

function rangeIncludes({ from, to }: CalendarDateRange, date: string) {
	return from <= date && date <= to
}

function clampDate(date: string, { from, to }: CalendarDateRange) {
	return date < from ? from : date > to ? to : date
}

function rollingRange(date: string): CalendarDateRange {
	return { from: offsetCalendarDay(date, -30), to: offsetCalendarDay(date, 90) }
}

function displayedRange(selection: CalendarSelection, today: string, selectedDate: string | null) {
	const jumpOutside = selectedDate && selection && isCalendarRange(selection) && !rangeIncludes(selection, selectedDate)
	if (selection && !jumpOutside) {
		return selection
	}
	const defaultRange = rollingRange(today)
	return selectedDate && !rangeIncludes(defaultRange, selectedDate) ? rollingRange(selectedDate) : defaultRange
}

function CalendarWeekControls({ date, range, onChange }: { date: string; range: CalendarDateRange; onChange: (day: string) => void }) {
	const first = calendarWeekStart(date)
	const last = offsetCalendarDay(first, 6)
	return (
		<div className="flex items-center gap-2">
			<ButtonGroup size="sm" variant="light" className="qwb-glass-control" aria-label="Change week">
				<Button
					isIconOnly={true}
					className="max-sm:size-11"
					aria-label="Previous week"
					isDisabled={range.from >= first}
					onPress={() => onChange(clampDate(offsetCalendarDay(first, -7), range))}
				>
					<IconChevronLeft className="size-4" aria-hidden={true} />
				</Button>
				<Button
					isIconOnly={true}
					className="max-sm:size-11"
					aria-label="Next week"
					isDisabled={range.to <= last}
					onPress={() => onChange(offsetCalendarDay(first, 7))}
				>
					<IconChevronRight className="size-4" aria-hidden={true} />
				</Button>
			</ButtonGroup>
			<span className="text-small tabular-nums text-default-600" aria-live="polite">
				{formatAirDate(first)} – {formatAirDate(last)}
			</span>
		</div>
	)
}

function useCalendarNavigation() {
	const [params, setParams] = useSearchParams()
	const [savedView, setSavedView] = useLibraryTablePreference<CalendarView>('calendar', 'view', 'agenda', isView)
	const [selection, setSelection] = useLibraryTablePreference<CalendarSelection>('calendar', 'dateRange', null, isCalendarSelection)
	const [jumpRevision, setJumpRevision] = useState(0)
	const today = localDateKey()
	const viewParam = params.get('view')
	const dateParam = params.get('date')
	const view = viewParam === 'table' ? 'agenda' : isView(viewParam) ? viewParam : savedView
	const selectedDate = dateParam && isCalendarDay(dateParam) ? dateParam : null
	const visibleRange = displayedRange(selection, today, selectedDate)
	const customRange = selection === visibleRange
	const { from, to } = visibleRange
	const range = useMemo(() => ({ from, to }), [from, to])
	const hasRange = isCalendarRange(range)
	const date = hasRange ? clampDate(selectedDate ?? today, range) : today
	function setCalendarParam(key: 'view' | 'date', value: string) {
		if (params.get(key) === value) {
			return
		}
		setParams((current) => {
			const next = new URLSearchParams(current)
			next.set(key, value)
			return next
		})
	}

	function goToDate(value: string) {
		if (!isCalendarDay(value)) {
			return
		}
		setCalendarParam('date', value)
		setJumpRevision((current) => current + 1)
	}

	function setDateRange(bound: keyof CalendarDateRange, value: string) {
		const next = { ...range, period: 'custom' as const, [bound]: value }
		setSelection(next)
		if (selectedDate && isCalendarRange(next) && !rangeIncludes(next, selectedDate)) {
			setCalendarParam('date', clampDate(selectedDate, next))
		}
	}

	function resetDates() {
		setSelection(null)
		if (selectedDate && !rangeIncludes(rollingRange(today), selectedDate)) {
			goToDate(today)
		}
	}

	function setView(value: CalendarView) {
		setSavedView(value)
		setCalendarParam('view', value)
	}

	return { today, date, view, setView, range, hasRange, customRange, goToDate, setDateRange, resetDates, jumpRevision }
}

export function LibraryCalendarPage() {
	const { today, date, view, setView, range, hasRange, customRange, goToDate, setDateRange, resetDates, jumpRevision } =
		useCalendarNavigation()
	const [availability, setAvailability] = useLibraryTablePreference<CalendarAvailability>(
		'calendar',
		'availability',
		'all',
		isCalendarAvailability
	)
	const [search, setSearch] = useLibraryTablePreference('calendar', 'search', '', (value): value is string => typeof value === 'string')
	const { status, trackers } = useLibraryCapabilities()
	const { revision } = useLibraryRefreshes()
	const canSearch = !status || trackers
	const { from, to } = range
	const path = hasRange ? `calendar?${new URLSearchParams({ from, to })}` : null
	const episodes = useLibraryMedia<MediaCalendarResponse>(path, revision)
	const movies = useLibraryMedia<MovieWatchlistResponse>('watchlist', revision)
	const searchPattern = useMemo(() => compileMediaSearch(search), [search])
	const rows = useMemo(() => {
		if (!hasRange) {
			return []
		}
		const events = calendarEvents(episodes.data?.episodes ?? [], movies.data?.movies ?? [], range)
		return filterMediaRows(events, searchPattern.matches, calendarSearchFields).filter((event) =>
			matchesCalendarAvailability(event, availability, today)
		)
	}, [episodes.data, movies.data, range, hasRange, searchPattern.matches, availability, today])
	const loading = episodes.loading || movies.loading
	const todayInRange = rangeIncludes(range, today)
	const todayUnavailable = !hasRange || (customRange && !todayInRange)

	return (
		<LibraryTablePage
			label="Media calendar"
			title="Calendar"
			titleAction={
				<Button
					size="sm"
					className="qwb-collection-control"
					variant="flat"
					startContent={<IconCalendarEvent size={16} aria-hidden={true} />}
					isDisabled={todayUnavailable}
					onPress={() => goToDate(today)}
				>
					Today
				</Button>
			}
		>
			<ProviderFeedback state={episodes.data} provider="tvdb" />
			<TrackerAvailability available={canSearch} />
			<MediaError message={episodes.error ?? (hasRange ? undefined : 'Choose a start date and an end date on or after it.')} />
			{movies.error && <MediaError message={`Movie watchlist: ${movies.error}`} />}
			<div className="qwb-calendar-layout">
				<div className="qwb-calendar-controls">
					<Select
						aria-label="Availability"
						size="sm"
						className="w-48 min-w-0 max-w-full"
						classNames={{ trigger: 'qwb-glass-control max-sm:min-h-11', popoverContent: 'qwb-glass-menu' }}
						selectedKeys={[availability]}
						disallowEmptySelection={true}
						onChange={({ target }) => {
							if (isCalendarAvailability(target.value)) {
								setAvailability(target.value)
							}
						}}
					>
						{Object.entries(availabilityOptions).map(([key, label]) => (
							<SelectItem key={key}>{label}</SelectItem>
						))}
					</Select>
					<details className="qwb-source-tools">
						<summary>
							<IconCalendarEvent size={17} aria-hidden={true} /> {calendarMonth.format(new Date(`${date}T00:00:00Z`))}
						</summary>
						<div className="grid min-w-0 gap-2 px-2 pb-2">
							<Input
								type="date"
								label="Go to date"
								size="sm"
								classNames={calendarDateField}
								value={date}
								onValueChange={goToDate}
							/>
							<Input
								type="date"
								label="From"
								size="sm"
								classNames={calendarDateField}
								value={from}
								onValueChange={(value) => setDateRange('from', value)}
							/>
							<Input
								type="date"
								label="Through"
								size="sm"
								classNames={calendarDateField}
								value={to}
								onValueChange={(value) => setDateRange('to', value)}
							/>
							{customRange && (
								<Button size="sm" variant="light" onPress={resetDates}>
									Reset dates
								</Button>
							)}
						</div>
					</details>
					<SearchInput
						label="Search calendar"
						placeholder="Filter calendar"
						value={search}
						onChange={setSearch}
						error={searchPattern.error}
					/>
				</div>
				<div className="qwb-calendar-content">
					<ButtonGroup
						size="sm"
						variant="light"
						className="qwb-glass-control qwb-calendar-presentation"
						aria-label="Calendar view"
					>
						{views.map(({ key, label }) => (
							<Button
								key={key}
								className="max-sm:min-h-11"
								aria-pressed={key === view}
								variant={key === view ? 'flat' : 'light'}
								color={key === view ? 'primary' : 'default'}
								onPress={() => setView(key)}
							>
								{label}
							</Button>
						))}
					</ButtonGroup>
					{view === 'week' && hasRange && <CalendarWeekControls date={date} range={range} onChange={goToDate} />}
					{hasRange && (
						<CalendarSchedule
							view={view}
							rows={rows}
							today={today}
							date={date}
							loading={loading}
							canSearch={canSearch}
							jumpRevision={jumpRevision}
						/>
					)}
				</div>
			</div>
		</LibraryTablePage>
	)
}
