import { useLibraryMedia } from '@/api/libraryMedia'
import { useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaArtworkHeader } from '@/components/library/MediaArtworkHeader'
import { MediaPoster } from '@/components/library/MediaPoster'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { episodeCode } from '@/components/library/mediaEvidence'
import { LocalFileStatus, MediaError, MediaTorrentStatusChip } from '@/components/library/mediaStatus'
import {
	type CalendarEvent,
	calendarEventEvidence,
	calendarEventKey,
	calendarEvents,
	groupCalendarEvents,
	isCalendarCinemaRelease,
	matchesCalendarAvailability,
} from '@/lib/libraryCalendar'
import { episodeOverviewPath } from '@/lib/mediaLinks'
import type { MovieWatchlistResponse } from '@/types/library-acquisition'
import type { MediaCalendarResponse } from '@/types/library-media'
import { Chip, Spinner } from '@heroui/react'
import {
	IconArrowLeft,
	IconArrowRight,
	IconBrandYoutube,
	IconCalendar,
	IconChevronRight,
	IconDeviceTv,
	IconFolders,
	IconMovie,
} from '@tabler/icons-react'
import { useMemo } from 'react'
import { Link } from 'react-router-dom'

const collections = [
	{ title: 'TV Shows', path: '/library/tv', Icon: IconDeviceTv },
	{ title: 'Movies', path: '/library/movies', Icon: IconMovie },
	{ title: 'YouTube', path: '/library/youtube', Icon: IconBrandYoutube },
	{ title: 'Files', path: '/library/files', Icon: IconFolders },
]
const releasePollMs = 60_000
const previewLimit = 5

function hasPendingTorrent(event: CalendarEvent) {
	const evidence = calendarEventEvidence(event)
	return !evidence.torrentEvidenceStale && (evidence.torrentStatus === 'downloading' || evidence.torrentStatus === 'queued')
}

function useLibraryReleases() {
	const { revision } = useLibraryRefreshes()
	const today = localDateKey()
	const from = localDateKey(-30)
	const to = localDateKey(60)
	const path = `calendar?${new URLSearchParams({ from, to })}`
	const episodes = useLibraryMedia<MediaCalendarResponse>(path, revision, releasePollMs)
	const movies = useLibraryMedia<MovieWatchlistResponse>('watchlist', revision, releasePollMs)
	const { data: episodeData } = episodes
	const { data: movieData } = movies
	const groups = useMemo(() => {
		const events = groupCalendarEvents(calendarEvents(episodeData?.episodes ?? [], movieData?.movies ?? [], { from, to })).flatMap(
			({ events }) => events
		)
		const newestFirst = [...events].reverse()
		return {
			recentEpisodes: newestFirst.filter((event) => event.kind === 'episode' && event.date <= today).slice(0, previewLimit),
			missing: newestFirst.filter((event) => matchesCalendarAvailability(event, 'to-acquire', today)),
			pending: newestFirst.filter((event) => calendarEventEvidence(event).localStatus !== 'present' && hasPendingTorrent(event)),
			upcoming: events.filter(
				(event) => event.date > today && calendarEventEvidence(event).localStatus !== 'present' && !hasPendingTorrent(event)
			),
		}
	}, [episodeData, movieData, from, to, today])

	return {
		...groups,
		from,
		to,
		today,
		loading: episodes.loading || movies.loading,
		episodeError: episodes.error ?? episodeData?.errors?.tvdb,
		movieError: movies.error,
		hasData: Boolean(episodeData || movieData),
	}
}

function moviePath(event: Extract<CalendarEvent, { kind: 'movie' }>) {
	const { libraryTitleKey, metadata } = event.movie
	return libraryTitleKey
		? `/library/movies/${encodeURIComponent(libraryTitleKey)}`
		: `/library/watchlist?${new URLSearchParams({ movie: String(metadata.id) })}`
}

function releaseInfo(event: CalendarEvent) {
	if (event.kind === 'movie') {
		return {
			title: event.movie.metadata.title,
			description: [event.movie.releaseType, event.movie.releaseRegion].filter(Boolean).join(' · ') || 'Movie',
			poster: event.movie.metadata.posterUrl,
			path: moviePath(event),
		}
	}
	return {
		title: event.episode.title,
		description: `${event.episode.showTitle} · ${episodeCode(event.episode)}`,
		poster: event.episode.showPosterUrl,
		path: episodeOverviewPath(event.episode.showKey, event.episode.id),
	}
}

function ReleaseSearch({ event }: { event: CalendarEvent }) {
	if (event.kind === 'movie') {
		const { metadata, libraryTitleKey } = event.movie
		return <TrackerSearchButton label={metadata.title} target={{ kind: 'movie', tmdbId: metadata.id, movieKey: libraryTitleKey }} />
	}
	const { episode } = event
	return (
		<TrackerSearchButton
			label={`${episode.showTitle} ${episodeCode(episode)}`}
			target={{ kind: 'episode', showKey: episode.showKey, episodeId: episode.id }}
		/>
	)
}

function ReleaseRow({ event, today, canSearch }: { event: CalendarEvent; today: string; canSearch: boolean }) {
	const { title, description, poster, path } = releaseInfo(event)
	const evidence = calendarEventEvidence(event)
	const aired = event.date <= today && (event.kind !== 'movie' || !isCalendarCinemaRelease(event.movie.releaseType))
	const showTorrent = evidence.torrentStatus !== 'none' && (aired || hasPendingTorrent(event))
	return (
		<li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4">
			<Link
				to={path}
				className="flex min-w-0 flex-[1_1_11rem] items-center gap-3 rounded-medium focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-focus"
			>
				<MediaPoster kind={event.kind === 'episode' ? 'show' : 'movie'} url={poster} />
				<div className="min-w-0 flex-1">
					<p className="break-words font-medium leading-tight text-foreground hover:text-primary">{title}</p>
					<p className="mt-1 break-words text-small text-default-600">
						{description} · <time dateTime={event.date}>{formatAirDate(event.date)}</time>
					</p>
				</div>
				{!canSearch && <IconChevronRight size={17} className="shrink-0 text-default-500" aria-hidden={true} />}
			</Link>
			{(aired || showTorrent) && (
				<div className="flex flex-wrap gap-1">
					{aired && <LocalFileStatus status={evidence.localStatus} past={true} stale={evidence.localEvidenceStale} />}
					{showTorrent && <MediaTorrentStatusChip status={evidence.torrentStatus} stale={evidence.torrentEvidenceStale} />}
				</div>
			)}
			{canSearch && <ReleaseSearch event={event} />}
		</li>
	)
}

function ReleaseList({ events, today, canSearch = false }: { events: CalendarEvent[]; today: string; canSearch?: boolean }) {
	return events.length > 0 ? (
		<ul className="qwb-content-card divide-y divide-divider">
			{events.map((event) => (
				<ReleaseRow key={calendarEventKey(event)} event={event} today={today} canSearch={canSearch} />
			))}
		</ul>
	) : null
}

function ReleasesStatus({
	loading,
	episodeError,
	movieError,
}: Pick<ReturnType<typeof useLibraryReleases>, 'loading' | 'episodeError' | 'movieError'>) {
	return (
		<>
			{loading && <Spinner size="sm" label="Loading library releases" className="self-start" />}
			{episodeError && <MediaError message={`Episodes: ${episodeError}`} />}
			{movieError && <MediaError message={`Movie watchlist: ${movieError}`} />}
		</>
	)
}

function LibraryCollections() {
	return (
		<section className="space-y-2.5" aria-labelledby="library-collections-heading">
			<h2 id="library-collections-heading" className="text-lg font-semibold">
				Collections
			</h2>
			<ul className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
				{collections.map(({ title, path, Icon }) => (
					<li className="min-w-0" key={path}>
						<Link
							to={path}
							className="qwb-content-card flex min-h-16 min-w-0 items-center gap-2 p-2.5 text-small font-semibold hover:border-primary-300 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-focus sm:p-3"
						>
							<span className="grid size-9 shrink-0 place-items-center rounded-medium bg-primary-100 text-primary">
								<Icon size={20} aria-hidden={true} />
							</span>
							<span className="min-w-0 flex-1 break-words">{title}</span>
							<IconChevronRight size={15} className="hidden shrink-0 text-default-500 sm:block" aria-hidden={true} />
						</Link>
					</li>
				))}
			</ul>
		</section>
	)
}

function ReleaseTotals({ missing, pending, upcoming }: { missing: number; pending: number; upcoming: number }) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{missing > 0 && (
				<Chip color="warning" size="sm" variant="flat">
					{missing} missing
				</Chip>
			)}
			{pending > 0 && (
				<Chip color="primary" size="sm" variant="flat">
					{pending} in progress
				</Chip>
			)}
			{upcoming > 0 && (
				<Chip size="sm" variant="flat">
					{upcoming} upcoming
				</Chip>
			)}
		</div>
	)
}

const pageClass = 'mx-auto flex w-full max-w-6xl flex-col gap-5 p-3 sm:gap-6 sm:p-5'
const headingClass = 'qwb-page-title text-2xl font-semibold sm:text-3xl'
const quickLinkClass = 'qwb-glass-control qwb-toolbar-link'
const calendarLink = (
	<Link to="/library/calendar" className={quickLinkClass}>
		<IconCalendar size={16} aria-hidden={true} /> Calendar
	</Link>
)

export function LibraryHomePage() {
	const releases = useLibraryReleases()
	const featured = releases.missing[0] ?? releases.pending[0] ?? releases.upcoming[0]
	const info = featured ? releaseInfo(featured) : undefined
	return (
		<div className={pageClass}>
			<h1 className={headingClass}>Library</h1>
			<MediaArtworkHeader
				poster={info?.poster}
				className="flex min-w-0 items-center justify-between gap-4 p-4 sm:min-h-44 sm:px-6 sm:py-5"
			>
				<div className="min-w-0 space-y-3">
					<h2 className="text-xl font-semibold sm:text-2xl">To acquire</h2>
					{info ? (
						<>
							<ReleaseTotals
								missing={releases.missing.length}
								pending={releases.pending.length}
								upcoming={releases.upcoming.length}
							/>
							<div className="min-w-0 break-words">
								<p className="font-medium">{info.title}</p>
								<p className="text-small text-default-600">{info.description}</p>
							</div>
						</>
					) : (
						<p className="text-small text-default-600">
							{releases.loading
								? 'Checking recent and upcoming releases…'
								: releases.hasData
									? 'No releases to review in this date range.'
									: 'Release information is unavailable.'}
						</p>
					)}
					<Link
						to="/library/to-acquire"
						className="qwb-media-accent inline-flex min-h-11 items-center gap-2 px-4 text-small font-semibold focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-focus"
					>
						Review releases <IconArrowRight size={17} aria-hidden={true} />
					</Link>
				</div>
				{featured && info?.poster && (
					<MediaPoster kind={featured.kind === 'episode' ? 'show' : 'movie'} url={info.poster} size="large" />
				)}
			</MediaArtworkHeader>
			<LibraryCollections />
			<ReleasesStatus {...releases} />
			<div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
				<section aria-labelledby="library-recent-heading" className="min-w-0 space-y-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 id="library-recent-heading" className="text-lg font-semibold">
							Recent episodes
						</h2>
						{calendarLink}
					</div>
					<ReleaseList events={releases.recentEpisodes} today={releases.today} />
					{releases.recentEpisodes.length === 0 && !releases.loading && !releases.episodeError && (
						<p className="text-small text-default-600">No recent episodes in this date range.</p>
					)}
				</section>
				{releases.upcoming.length > 0 && (
					<section aria-labelledby="library-upcoming-heading" className="min-w-0 space-y-2">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h2 id="library-upcoming-heading" className="text-lg font-semibold">
								Upcoming releases
							</h2>
							<Link to="/library/watchlist" className={quickLinkClass}>
								Watchlist
							</Link>
						</div>
						<ReleaseList events={releases.upcoming.slice(0, previewLimit)} today={releases.today} />
					</section>
				)}
			</div>
		</div>
	)
}

export function LibraryAcquirePage() {
	const releases = useLibraryReleases()
	const { trackers } = useLibraryCapabilities()
	const groups = [
		{ key: 'missing', title: 'Missing files', events: releases.missing, canSearch: trackers },
		{ key: 'pending', title: 'In progress', events: releases.pending },
		{ key: 'upcoming', title: 'Upcoming releases', events: releases.upcoming },
	].filter(({ events }) => events.length > 0)
	return (
		<div className={pageClass}>
			<Link to="/library" className="inline-flex w-fit items-center gap-1 text-small text-primary hover:underline">
				<IconArrowLeft size={16} aria-hidden={true} /> Library
			</Link>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h1 className={headingClass}>To acquire</h1>
				{calendarLink}
			</div>
			<p className="text-small text-default-600">
				{formatAirDate(releases.from)} – {formatAirDate(releases.to)}
			</p>
			<ReleasesStatus {...releases} />
			{groups.map(({ key, title, events, canSearch }) => (
				<section key={key} aria-labelledby={`acquire-${key}`} className="space-y-2">
					<h2 id={`acquire-${key}`} className="text-lg font-semibold">
						{title}
					</h2>
					<ReleaseList events={events} today={releases.today} canSearch={canSearch} />
				</section>
			))}
			{groups.length === 0 && releases.hasData && !releases.loading && (
				<p className="text-small text-default-600">No releases to review in this date range.</p>
			)}
		</div>
	)
}
