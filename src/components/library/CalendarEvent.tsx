import { type CalendarEvent as Event, calendarEventEvidence, isCalendarCinemaRelease } from '@/lib/libraryCalendar'
import { episodeDetailsPath } from '@/lib/mediaLinks'
import { Link } from '@heroui/react'
import { Link as RouterLink } from 'react-router-dom'
import { MediaPoster } from './MediaPoster.tsx'
import { TrackerSearchButton } from './TrackerSearchButton.tsx'
import { episodeCode } from './mediaEvidence.tsx'
import { LocalFileStatus, MediaTorrentStatusChip } from './mediaStatus.tsx'

function CalendarEventTitle({ event }: { event: Event }) {
	const titleClass = 'inline font-semibold text-foreground [overflow-wrap:anywhere]'
	if (event.kind === 'movie') {
		const { libraryTitleKey, metadata } = event.movie
		const path = libraryTitleKey
			? `/library/movies/${encodeURIComponent(libraryTitleKey)}`
			: `/library/watchlist?${new URLSearchParams({ movie: String(metadata.id) })}`
		return (
			<Link as={RouterLink} className={titleClass} size="sm" underline="hover" to={path}>
				{metadata.title}
			</Link>
		)
	}

	const { episode } = event
	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<Link
				as={RouterLink}
				className={titleClass}
				size="sm"
				underline="hover"
				to={`/library/tv/${encodeURIComponent(episode.showKey)}`}
			>
				{episode.showTitle}
			</Link>
			<Link
				as={RouterLink}
				className="inline text-default-600 [overflow-wrap:anywhere]"
				size="sm"
				underline="hover"
				to={episodeDetailsPath(episode.showKey, episode.id)}
			>
				<span className="mr-2 whitespace-nowrap text-default-600">{episodeCode(episode)}</span>
				{episode.title}
			</Link>
		</div>
	)
}

function CalendarEventRelease({ event }: { event: Event }) {
	const details = event.kind === 'movie' ? [event.movie.releaseType, event.movie.releaseRegion].filter(Boolean).join(' · ') : ''
	return <span className="block text-tiny text-default-600">{details || (event.kind === 'movie' ? 'Movie' : 'Episode')}</span>
}

function CalendarEventFileStatus({ event, today }: { event: Event; today: string }) {
	const { localStatus, localEvidenceStale } = calendarEventEvidence(event)
	const cinema = event.kind === 'movie' && isCalendarCinemaRelease(event.movie.releaseType)
	return <LocalFileStatus status={localStatus} past={event.date <= today && !cinema} stale={localEvidenceStale} />
}

function CalendarEventStatus({ event, today, detailed = true }: { event: Event; today: string; detailed?: boolean }) {
	const { torrentStatus, torrentEvidenceStale } = calendarEventEvidence(event)
	return (
		<div className="flex min-w-0 flex-wrap gap-1">
			<CalendarEventFileStatus event={event} today={today} />
			{(detailed || torrentStatus !== 'none' || torrentEvidenceStale) && (
				<MediaTorrentStatusChip status={torrentStatus} stale={torrentEvidenceStale} />
			)}
		</div>
	)
}

function CalendarEventSearch({ event, className }: { event: Event; className?: string }) {
	if (calendarEventEvidence(event).localStatus === 'present') {
		return null
	}
	if (event.kind === 'movie') {
		const { metadata, libraryTitleKey } = event.movie
		return (
			<TrackerSearchButton
				target={{ kind: 'movie', tmdbId: metadata.id, movieKey: libraryTitleKey }}
				label={metadata.title}
				className={className}
			/>
		)
	}
	const { episode } = event
	return (
		<TrackerSearchButton
			target={{ kind: 'episode', showKey: episode.showKey, episodeId: episode.id }}
			label={`${episode.showTitle} ${episodeCode(episode)}`}
			className={className}
		/>
	)
}

export function CalendarEvent({ event, today, canSearch, agenda }: { event: Event; today: string; canSearch: boolean; agenda: boolean }) {
	const poster = event.kind === 'movie' ? event.movie.metadata.posterUrl : event.episode.showPosterUrl
	return (
		<li className={agenda ? 'qwb-calendar-agenda-item' : 'min-w-0 space-y-2 px-3 py-2.5'}>
			<div className={agenda ? 'flex min-w-0 items-center gap-2 text-small' : 'flex min-w-0 items-start gap-2 text-small'}>
				<MediaPoster kind={event.kind === 'movie' ? 'movie' : 'show'} url={poster} className={agenda ? '' : '!h-10 !w-7'} />
				<div className="min-w-0">
					<CalendarEventTitle event={event} />
					{event.kind === 'movie' && <CalendarEventRelease event={event} />}
					{agenda && <CalendarEventStatus event={event} today={today} detailed={false} />}
				</div>
			</div>
			{!agenda && <CalendarEventStatus event={event} today={today} />}
			{canSearch && <CalendarEventSearch event={event} className={agenda ? 'qwb-calendar-find' : 'max-w-full'} />}
		</li>
	)
}
