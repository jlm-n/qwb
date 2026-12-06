import { useLibraryMedia } from '@/api/libraryMedia'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { localDateKey } from '@/components/library/mediaDates'
import { episodeColumns, episodeSearchFields, episodeTrackerColumn } from '@/components/library/mediaEvidence'
import {
	type MediaAvailability,
	MediaAvailabilityFilter,
	MediaError,
	ProviderFeedback,
	TrackerAvailability,
	isMediaAvailability,
	matchesAvailability,
} from '@/components/library/mediaStatus'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import type { MediaCalendarEpisode, MediaCalendarResponse } from '@/types/library-media'
import { Button, Input } from '@heroui/react'
import { useMemo } from 'react'
import { Link } from 'react-router-dom'

type DateRange = { from: string; to: string }
type CalendarSelection = ({ period: 'custom' } & DateRange) | null
const datePattern = /^\d{4}-\d{2}-\d{2}$/

function dateInputValue(value: unknown): value is string {
	return typeof value === 'string' && (value === '' || datePattern.test(value))
}

function isCalendarSelection(value: unknown): value is CalendarSelection {
	return (
		value === null ||
		(typeof value === 'object' &&
			'period' in value &&
			value.period === 'custom' &&
			'from' in value &&
			'to' in value &&
			dateInputValue(value.from) &&
			dateInputValue(value.to))
	)
}

function makeCalendarColumns(today: string, canSearch: boolean): MediaColumn<MediaCalendarEpisode>[] {
	const [episode, date, local, torrent] = episodeColumns<MediaCalendarEpisode>(today)
	const columns: MediaColumn<MediaCalendarEpisode>[] = [
		date,
		{
			key: 'show',
			label: 'Show',
			rowHeader: true,
			sort: (row) => row.showTitle,
			cell: (row) => (
				<Link className="font-medium text-primary hover:underline" to={`/library/tv/${encodeURIComponent(row.showKey)}`}>
					{row.showTitle}
				</Link>
			),
		},
		episode,
		local,
		torrent,
	]
	if (canSearch) {
		columns.push(episodeTrackerColumn((row) => ({ key: row.showKey, title: row.showTitle })))
	}
	return columns
}

function firstUpcomingEpisode(rows: readonly MediaCalendarEpisode[], today: string) {
	let first: MediaCalendarEpisode | undefined
	for (const episode of rows) {
		if (episode.airDate && episode.airDate >= today && (!first?.airDate || episode.airDate < first.airDate)) {
			first = episode
		}
	}
	return first
}

export function LibraryCalendarPage() {
	const [selection, setSelection] = useLibraryTablePreference<CalendarSelection>('calendar', 'dateRange', null, isCalendarSelection)
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		'calendar',
		'availability',
		'all',
		isMediaAvailability
	)
	const capabilities = useLibraryCapabilities()
	const { revision } = useLibraryRefreshes()
	const canSearch = !capabilities.status || capabilities.trackers
	const today = localDateKey()
	const columns = useMemo(() => makeCalendarColumns(today, canSearch), [today, canSearch])
	const { from, to } = selection ?? { from: localDateKey(-30), to: localDateKey(90) }
	const hasRange = datePattern.test(from) && datePattern.test(to) && from <= to
	const path = hasRange ? `calendar?${new URLSearchParams({ from, to })}` : null
	const { data, error, loading } = useLibraryMedia<MediaCalendarResponse>(path, revision)

	function setDate(bound: keyof DateRange, value: string) {
		setSelection({ period: 'custom', from, to, [bound]: value })
	}

	return (
		<LibraryTablePage label="Episode calendar">
			<ProviderFeedback state={data} provider="tvdb" />
			<TrackerAvailability available={canSearch} />
			<MediaError message={error ?? (hasRange ? undefined : 'Choose a start date and an end date on or after it.')} />
			<MediaTable
				fillViewport={true}
				tableId="calendar"
				label="Calendar episodes"
				columns={columns}
				rowJump={{ label: 'Today', find: (rows) => firstUpcomingEpisode(rows, today) }}
				rows={(data?.episodes ?? []).filter((episode) => matchesAvailability(episode, availability))}
				rowKey={(episode) => `${episode.showKey}:${episode.id}`}
				pageSearch={true}
				searchLabel="Search calendar"
				searchFields={(episode) => [episode.showTitle, ...episodeSearchFields(episode)]}
				initialSort={{ column: 'date', direction: 'ascending' }}
				loading={loading}
				emptyContent={error ? 'Episode calendar unavailable.' : 'No episodes in this date range.'}
				controls={
					<div className="flex flex-wrap items-center gap-2">
						<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
						<div className="grid grid-cols-2 gap-2">
							<Input type="date" label="From" size="sm" value={from} onValueChange={(value) => setDate('from', value)} />
							<Input type="date" label="Through" size="sm" value={to} onValueChange={(value) => setDate('to', value)} />
						</div>
						{selection && (
							<Button size="sm" variant="light" onPress={() => setSelection(null)}>
								Reset dates
							</Button>
						)}
					</div>
				}
			/>
		</LibraryTablePage>
	)
}
