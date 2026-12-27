import { useLibraryMedia } from '@/api/libraryMedia'
import { useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaArtworkHeader } from '@/components/library/MediaArtworkHeader'
import { MediaPoster } from '@/components/library/MediaPoster'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { episodeCode } from '@/components/library/mediaEvidence'
import { LocalFileStatus, MediaError, MediaTorrentStatusChip } from '@/components/library/mediaStatus'
import { requestYouTube, youTubeSourcePath } from '@/components/youtube/api'
import {
	type CalendarEvent,
	calendarEventEvidence,
	calendarEventKey,
	calendarEvents,
	groupCalendarEvents,
	isCalendarDay,
	matchesCalendarAvailability,
	parseCalendarDay,
} from '@/lib/libraryCalendar'
import { episodeOverviewPath } from '@/lib/mediaLinks'
import type { MovieWatchlistResponse } from '@/types/library-acquisition'
import type { MediaCalendarResponse } from '@/types/library-media'
import '@/styles/library-collection.css'
import { Chip, Spinner } from '@heroui/react'
import {
	IconArrowLeft,
	IconArrowRight,
	IconBookmark,
	IconBrandYoutube,
	IconCalendar,
	IconChevronRight,
	IconDeviceTv,
	IconFolders,
	IconMovie,
} from '@tabler/icons-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

const collections = [
	{ key: 'shows', title: 'TV Shows', countLabel: 'series', path: '/library/tv', Icon: IconDeviceTv },
	{ key: 'movies', title: 'Movies', countLabel: 'titles', path: '/library/movies', Icon: IconMovie, blue: true },
	{ key: 'youtube', title: 'YouTube', countLabel: 'sources', path: '/library/youtube', Icon: IconBrandYoutube },
	{ key: 'folders', title: 'Files', countLabel: 'folders', path: '/library/files', Icon: IconFolders, blue: true },
] as const
const releasePollMs = 60_000
const previewLimit = 5
const compactDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

type LibraryOverview = { shows: number; movies: number; folders: number }
type RecentYouTubeVideo = {
	sourceId: number
	sourceName: string
	id: string
	title: string
	airDate: string
	thumbnailUrl?: string
	local: boolean
	downloadState?: 'queued' | 'running'
	progress?: number
}
type YouTubeOverview = { sources: number; recent: RecentYouTubeVideo[] }

function useYouTubeOverview(today: string) {
	const [overview, setOverview] = useState<YouTubeOverview>()
	useEffect(() => {
		const controller = new AbortController()
		let timer: number | undefined
		async function load() {
			try {
				const data = await requestYouTube<YouTubeOverview>(`overview?${new URLSearchParams({ today })}`, 'GET', controller.signal)
				if (!controller.signal.aborted) {
					setOverview(data)
				}
			} catch {
				// The Library overview also works on servers without a YouTube service.
			}
			if (!controller.signal.aborted) {
				timer = window.setTimeout(load, releasePollMs)
			}
		}
		load()
		return () => {
			controller.abort()
			window.clearTimeout(timer)
		}
	}, [today])
	return overview
}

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
			description: ['Movie watchlist', event.movie.releaseType, event.movie.releaseRegion].filter(Boolean).join(' · '),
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
	const searchProps = { buttonLabel: 'Find', className: 'qwb-release-find' }
	if (event.kind === 'movie') {
		const { metadata, libraryTitleKey } = event.movie
		return (
			<TrackerSearchButton
				{...searchProps}
				label={metadata.title}
				target={{ kind: 'movie', tmdbId: metadata.id, movieKey: libraryTitleKey }}
			/>
		)
	}
	const { episode } = event
	return (
		<TrackerSearchButton
			{...searchProps}
			label={`${episode.showTitle} ${episodeCode(episode)}`}
			target={{ kind: 'episode', showKey: episode.showKey, episodeId: episode.id }}
		/>
	)
}

function displayDate(date: string, today: string) {
	if (date === today) {
		return 'Today'
	}
	if (date === localDateKey(1)) {
		return 'Tomorrow'
	}
	return compactDate.format(parseCalendarDay(date))
}

type ReleaseVariant = 'missing' | 'pending' | 'upcoming' | 'recent'

function ReleaseStatus({ event, today, variant }: { event: CalendarEvent; today: string; variant: ReleaseVariant }) {
	const evidence = calendarEventEvidence(event)
	if (variant === 'missing') {
		return (
			<Chip color="warning" variant="flat" size="sm" radius="sm">
				Not queued
			</Chip>
		)
	}
	if (variant === 'upcoming') {
		return (
			<Chip color="primary" variant="flat" size="sm" radius="sm">
				{displayDate(event.date, today)}
			</Chip>
		)
	}
	if (hasPendingTorrent(event)) {
		const progress = event.kind === 'episode' ? Math.max(0, ...event.episode.torrents.map((torrent) => torrent.progress)) : 0
		if (evidence.torrentStatus === 'downloading' && progress > 0) {
			return (
				<Chip color="primary" variant="flat" size="sm" radius="sm">
					Downloading · {Math.round(progress * 100)}%
				</Chip>
			)
		}
		return <MediaTorrentStatusChip status={evidence.torrentStatus} />
	}
	if (evidence.localStatus === 'absent' && !evidence.localEvidenceStale) {
		return (
			<Chip color="warning" variant="flat" size="sm" radius="sm">
				Missing local file
			</Chip>
		)
	}
	return <LocalFileStatus status={evidence.localStatus} past={true} stale={evidence.localEvidenceStale} />
}

function OverviewRow({
	title,
	description,
	path,
	poster,
	status,
	action,
}: {
	title: string
	description: ReactNode
	path: string
	poster: ReactNode
	status?: ReactNode
	action?: ReactNode
}) {
	return (
		<li className="qwb-release-row">
			<Link to={path} className="qwb-release-link">
				{poster}
				<div className="qwb-release-copy">
					<strong>{title}</strong>
					<p>{description}</p>
					{status && <div className="qwb-release-state">{status}</div>}
				</div>
				{!action && <IconChevronRight size={17} className="qwb-release-chevron" aria-hidden={true} />}
			</Link>
			{action}
		</li>
	)
}

function ReleaseRow({
	event,
	today,
	canSearch,
	variant,
}: { event: CalendarEvent; today: string; canSearch: boolean; variant: ReleaseVariant }) {
	const { title, description, poster, path } = releaseInfo(event)
	return (
		<OverviewRow
			title={title}
			description={
				<>
					{description} · <time dateTime={event.date}>{displayDate(event.date, today)}</time>
				</>
			}
			path={path}
			poster={<MediaPoster kind={event.kind === 'episode' ? 'show' : 'movie'} url={poster} />}
			status={<ReleaseStatus event={event} today={today} variant={variant} />}
			action={canSearch ? <ReleaseSearch event={event} /> : undefined}
		/>
	)
}

function ReleaseList({
	events,
	today,
	canSearch = false,
	variant,
}: { events: CalendarEvent[]; today: string; canSearch?: boolean; variant: ReleaseVariant }) {
	return events.length > 0 ? (
		<ul className="qwb-release-list">
			{events.map((event) => (
				<ReleaseRow key={calendarEventKey(event)} event={event} today={today} canSearch={canSearch} variant={variant} />
			))}
		</ul>
	) : null
}

function RecentEpisodes({ episodes, videos, today }: { episodes: CalendarEvent[]; videos: RecentYouTubeVideo[]; today: string }) {
	const entries = [
		...episodes.map((event) => ({ kind: 'tv' as const, date: event.date, event })),
		...videos
			.filter(({ airDate }) => isCalendarDay(airDate))
			.map((video) => ({ kind: 'youtube' as const, date: video.airDate, video })),
	]
		.sort((a, b) => b.date.localeCompare(a.date))
		.slice(0, previewLimit)
	if (entries.length === 0) {
		return null
	}
	return (
		<ul className="qwb-release-list">
			{entries.map((entry) => {
				if (entry.kind === 'tv') {
					return (
						<ReleaseRow
							key={calendarEventKey(entry.event)}
							event={entry.event}
							today={today}
							variant="recent"
							canSearch={false}
						/>
					)
				}
				const { video } = entry
				return (
					<OverviewRow
						key={`youtube:${video.id}`}
						title={video.title}
						description={
							<>
								{video.sourceName} · YouTube · <time dateTime={video.airDate}>{displayDate(video.airDate, today)}</time>
							</>
						}
						path={youTubeSourcePath(video.sourceId)}
						poster={<MediaPoster kind="show" url={video.thumbnailUrl} />}
						status={
							video.downloadState === 'running'
								? `Downloading${video.progress === undefined ? '' : ` · ${Math.round(video.progress)}%`}`
								: video.downloadState === 'queued'
									? 'Queued'
									: video.local
										? 'On disk'
										: undefined
						}
					/>
				)
			})}
		</ul>
	)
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

function LibraryCollections({ counts }: { counts: Partial<LibraryOverview & { youtube: number }> }) {
	return (
		<section className="qwb-library-section" aria-labelledby="library-collections-heading">
			<h2 id="library-collections-heading">Collections</h2>
			<ul className="qwb-library-collections">
				{collections.map(({ title, path, Icon, key, countLabel, ...appearance }) => (
					<li className="min-w-0" key={path}>
						<Link to={path} className="qwb-library-shortcut">
							<span className="qwb-library-shortcut-icon" data-blue={'blue' in appearance || undefined}>
								<Icon size={21} aria-hidden={true} />
							</span>
							<span className="qwb-library-shortcut-copy">
								<strong>{title}</strong>
								{counts[key] !== undefined && (
									<span>
										{counts[key].toLocaleString()} {countLabel}
									</span>
								)}
							</span>
							<IconChevronRight size={14} className="qwb-release-chevron" aria-hidden={true} />
						</Link>
					</li>
				))}
			</ul>
		</section>
	)
}

function releaseTotals({ missing, pending, upcoming }: ReturnType<typeof useLibraryReleases>, includeUpcoming: boolean) {
	return [
		missing.length > 0 && `${missing.length.toLocaleString()} missing`,
		pending.length > 0 && `${pending.length.toLocaleString()} in progress`,
		includeUpcoming && upcoming.length > 0 && `${upcoming.length.toLocaleString()} upcoming`,
	]
		.filter(Boolean)
		.join(' · ')
}

const calendarLink = (
	<Link to="/library/calendar" className="qwb-library-link">
		<IconCalendar size={16} aria-hidden={true} /> Calendar
	</Link>
)
const watchlistLink = (
	<Link to="/library/watchlist" className="qwb-library-link">
		<IconBookmark size={16} aria-hidden={true} /> Watchlist
	</Link>
)

export function LibraryHomePage() {
	const releases = useLibraryReleases()
	const { revision } = useLibraryRefreshes()
	const { data: overview } = useLibraryMedia<LibraryOverview>('overview', revision, releasePollMs)
	const youtube = useYouTubeOverview(releases.today)
	const featured = releases.missing[0] ?? releases.pending[0] ?? releases.upcoming[0]
	const info = featured ? releaseInfo(featured) : undefined
	const totals = releaseTotals(releases, releases.missing.length + releases.pending.length === 0)
	return (
		<div className="qwb-library-overview">
			<h1 className="qwb-library-large-title">Library</h1>
			<MediaArtworkHeader poster={info?.poster} className="qwb-library-feature">
				<div className="qwb-library-feature-copy">
					{totals && (
						<Chip color="warning" variant="flat" radius="sm" size="sm" className="qwb-feature-count">
							{totals}
						</Chip>
					)}
					<h2>To acquire</h2>
					{info ? (
						<div className="qwb-library-feature-description">
							<p>{info.description}</p>
							<p>{info.title}</p>
						</div>
					) : (
						<p className="qwb-library-feature-description">
							{releases.loading
								? 'Checking recent and upcoming releases…'
								: releases.hasData
									? 'No releases to review in this date range.'
									: 'Release information is unavailable.'}
						</p>
					)}
					<Link to="/library/to-acquire" className="qwb-media-accent qwb-library-feature-link">
						<IconArrowRight size={18} aria-hidden={true} /> Review releases
					</Link>
				</div>
			</MediaArtworkHeader>
			<LibraryCollections counts={{ ...overview, youtube: youtube?.sources }} />
			<ReleasesStatus {...releases} />
			<section aria-labelledby="library-recent-heading" className="qwb-library-section">
				<div className="qwb-library-section-heading">
					<h2 id="library-recent-heading">Recent episodes</h2>
					{calendarLink}
				</div>
				<RecentEpisodes episodes={releases.recentEpisodes} videos={youtube?.recent ?? []} today={releases.today} />
				{releases.recentEpisodes.length === 0 &&
					(youtube?.recent.length ?? 0) === 0 &&
					!releases.loading &&
					!releases.episodeError && <p className="text-small text-default-600">No recent episodes in this date range.</p>}
			</section>
			{releases.upcoming.length > 0 && (
				<section aria-labelledby="library-upcoming-heading" className="qwb-library-section">
					<div className="qwb-library-section-heading">
						<h2 id="library-upcoming-heading">Upcoming releases</h2>
						{watchlistLink}
					</div>
					<ReleaseList events={releases.upcoming.slice(0, previewLimit)} today={releases.today} variant="upcoming" />
				</section>
			)}
		</div>
	)
}

export function LibraryAcquirePage() {
	const releases = useLibraryReleases()
	const { trackers } = useLibraryCapabilities()
	const totals = releaseTotals(releases, true)
	const groups = [
		{ key: 'missing', title: 'Missing files', events: releases.missing },
		{ key: 'pending', title: 'In progress', events: releases.pending },
		{ key: 'upcoming', title: 'Upcoming releases', events: releases.upcoming },
	] as const
	const visible = groups.filter(({ events }) => events.length > 0)
	return (
		<div className="qwb-library-overview qwb-library-acquire">
			<Link to="/library" className="qwb-library-back">
				<IconArrowLeft size={17} aria-hidden={true} /> Library
			</Link>
			<header className="qwb-acquire-heading">
				<h1 className="qwb-library-large-title">To acquire</h1>
				<p>{totals || `${formatAirDate(releases.from)} – ${formatAirDate(releases.to)}`}</p>
			</header>
			<ReleasesStatus {...releases} />
			{visible.map(({ key, title, events }) => (
				<section key={key} aria-labelledby={`acquire-${key}`} className="qwb-library-section">
					<div className="qwb-library-section-heading">
						<h2 id={`acquire-${key}`}>{title}</h2>
						{key === 'upcoming' && watchlistLink}
					</div>
					<ReleaseList events={events} today={releases.today} variant={key} canSearch={trackers} />
				</section>
			))}
			{visible.length === 0 && releases.hasData && !releases.loading && (
				<p className="text-small text-default-600">No releases to review in this date range.</p>
			)}
			{calendarLink}
		</div>
	)
}
