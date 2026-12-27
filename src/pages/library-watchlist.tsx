import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { AddShowControl } from '@/components/library/AddShowControl'
import { CollectionListRow } from '@/components/library/CollectionListRow'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { LibraryPosterCard, LibraryPresentationSwitch, useLibraryPresentation } from '@/components/library/LibraryPresentation'
import { MediaPoster } from '@/components/library/MediaPoster'
import { type MediaColumn, MediaTable, useCollectionListLayout } from '@/components/library/MediaTable'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { episodeCode } from '@/components/library/mediaEvidence'
import {
	CompactStatusIcon,
	LocalFileStatus,
	type MediaAvailability,
	MediaAvailabilityFilter,
	MediaError,
	MediaTorrentStatusChip,
	TrackerAvailability,
	isMediaAvailability,
	matchesAvailability,
} from '@/components/library/mediaStatus'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { compileSearchPattern } from '@/lib/search'
import type { MovieWatchlistResponse, ShowWatchlistResponse, WatchlistMovie, WatchlistShow } from '@/types/library-acquisition'
import type { MediaCandidate } from '@/types/library-media'
import { Button, ButtonGroup, Chip, Form, Input, Link, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import {
	IconBookmarkOff,
	IconCalendarEvent,
	IconCircleCheck,
	IconClock,
	IconExternalLink,
	IconHelpCircle,
	IconPlus,
} from '@tabler/icons-react'
import { useState } from 'react'
import { Link as RouterLink, useSearchParams } from 'react-router-dom'

const titleCell = 'flex w-0 min-w-full items-center gap-3 whitespace-nowrap'
const titleLink = 'min-w-0 flex-1 font-medium'
const actionButtons = 'flex min-w-0 flex-wrap items-center gap-2 [td_&]:flex-nowrap'

function movieTitle(movie: MediaCandidate): string {
	return movie.year === null ? movie.title : `${movie.title} (${movie.year})`
}

function movieUrl(id: number): string {
	return `https://www.themoviedb.org/movie/${id}`
}

function MovieLookupDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
	const [query, setQuery] = useState('')
	const [selected, setSelected] = useState<number>()
	const lookup = useLibraryMediaAction<{ candidates: MediaCandidate[] }>()
	const save = useLibraryMediaAction<{ movie: WatchlistMovie }>()
	const regex = compileSearchPattern(query)
	const candidates = lookup.data?.candidates
	const visible = regex ? candidates?.filter((candidate) => [candidate.title, ...candidate.aliases].some(regex.matches)) : candidates

	async function saveMovie(id: number) {
		setSelected(id)
		if (await save.run(`watchlist/${id}`, 'PUT')) {
			onSaved()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			scrollBehavior="inside"
			size="xl"
			isDismissable={!save.pending}
			isKeyboardDismissDisabled={save.pending}
			hideCloseButton={save.pending}
			classNames={{ base: 'qwb-sheet', header: 'qwb-sheet-header' }}
		>
			<ModalContent>
				<ModalHeader>Add movie to watchlist</ModalHeader>
				<ModalBody>
					<Form
						className="gap-2 sm:flex-row sm:items-end"
						validationBehavior="native"
						onSubmit={(event) => {
							event.preventDefault()
							if (query.trim() && !regex && !save.pending) {
								save.reset()
								lookup.run(`watchlist/movies?${new URLSearchParams({ q: query.trim() })}`)
							}
						}}
					>
						<Input
							label="Movie title"
							classNames={{ inputWrapper: 'qwb-glass-control', input: 'max-sm:text-base' }}
							value={query}
							onValueChange={setQuery}
							isClearable={true}
							description={regex && (candidates ? 'Filtering loaded movies' : 'Search by title first to load movies.')}
							isInvalid={Boolean(regex?.error)}
							errorMessage={regex?.error}
						/>
						<Button
							color="primary"
							type="submit"
							className="shrink-0 rounded-full max-sm:min-h-11"
							isLoading={lookup.pending}
							isDisabled={save.pending || Boolean(regex) || !query.trim()}
						>
							Search TMDB
						</Button>
					</Form>
					<MediaError message={lookup.error ?? save.error} />
					{visible?.length === 0 && !regex?.error && (
						<p className="text-small text-default-600">
							{regex ? 'No loaded movies fit this pattern.' : 'No matching movies.'}
						</p>
					)}
					{visible && visible.length > 0 && (
						<ul className="divide-y divide-divider">
							{visible.map((candidate) => (
								<li key={candidate.id} className="flex items-center justify-between gap-3 py-2">
									<Link
										className="break-words font-medium"
										size="sm"
										underline="hover"
										href={movieUrl(candidate.id)}
										target="_blank"
										rel="noreferrer"
									>
										{movieTitle(candidate)}
									</Link>
									<Button
										size="sm"
										variant="flat"
										aria-label={`Add ${movieTitle(candidate)} to watchlist`}
										isLoading={save.pending && selected === candidate.id}
										isDisabled={save.pending}
										onPress={() => saveMovie(candidate.id)}
									>
										Add
									</Button>
								</li>
							))}
						</ul>
					)}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={save.pending}>
						Close
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}

function WatchlistRelease({ movie, today, inline = false }: { movie: WatchlistMovie; today: string; inline?: boolean }) {
	const { releaseDate, releaseType, releaseRegion } = movie
	const upcoming = releaseDate !== null && releaseDate > today
	const releaseDetails = [releaseType, releaseRegion].filter(Boolean).join(' · ')
	const label = releaseDate === null ? 'TBD' : upcoming ? 'Upcoming' : 'Released'
	const icon = releaseDate === null ? IconHelpCircle : upcoming ? IconClock : IconCircleCheck
	const color = upcoming ? 'primary' : 'default'

	return (
		<div className={inline ? 'flex items-center gap-2 whitespace-nowrap' : 'flex flex-col items-start gap-1'}>
			<span className="whitespace-nowrap">{formatAirDate(releaseDate)}</span>
			{inline ? (
				<CompactStatusIcon icon={icon} label={label} color={color} />
			) : (
				<Chip size="sm" variant="flat" color={color}>
					{label}
				</Chip>
			)}
			{releaseDetails && <span className="text-tiny text-default-600">{releaseDetails}</span>}
		</div>
	)
}

function WatchlistTitle({ movie }: { movie: WatchlistMovie }) {
	const { metadata, libraryTitleKey } = movie
	const title = movieTitle(metadata)
	return (
		<div className={titleCell}>
			<MediaPoster kind="movie" url={metadata.posterUrl} />
			{libraryTitleKey && (
				<Link
					as={RouterLink}
					className={titleLink}
					size="sm"
					underline="hover"
					title={title}
					to={`/library/movies/${encodeURIComponent(libraryTitleKey)}`}
				>
					<span className="truncate">{title}</span>
				</Link>
			)}
			<Link
				className={libraryTitleKey ? 'shrink-0' : titleLink}
				size="sm"
				underline="hover"
				aria-label={libraryTitleKey ? 'View on TMDB' : undefined}
				title={libraryTitleKey ? 'View on TMDB' : title}
				href={movieUrl(metadata.id)}
				target="_blank"
				rel="noreferrer"
			>
				{libraryTitleKey ? <IconExternalLink aria-hidden={true} size={16} /> : <span className="truncate">{title}</span>}
			</Link>
		</div>
	)
}

function MovieWatchlist({ selectedMovie }: { selectedMovie: number | null }) {
	const compact = useCollectionListLayout()
	const [presentation, setPresentation] = useLibraryPresentation('watchlist')
	const [revision, setRevision] = useState(0)
	const [addOpen, setAddOpen] = useState(false)
	const [removingId, setRemovingId] = useState<number>()
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		'watchlist',
		'availability',
		'all',
		isMediaAvailability
	)
	const capabilities = useLibraryCapabilities()
	const { revision: refreshRevision } = useLibraryRefreshes()
	const { data, error, loading } = useLibraryMedia<MovieWatchlistResponse>('watchlist', revision + refreshRevision)
	const removal = useLibraryMediaAction<{ removed: boolean }>()
	const today = localDateKey()
	const trackers = data?.trackers ?? []
	const tmdb = capabilities.status ? capabilities.tmdb : data?.tmdb
	const canSearch = capabilities.status ? capabilities.trackers : trackers.length > 0

	async function removeMovie(id: number) {
		setRemovingId(id)
		if (await removal.run(`watchlist/${id}`, 'DELETE')) {
			setRevision((value) => value + 1)
		}
	}

	const columns: MediaColumn<WatchlistMovie>[] = [
		{
			key: 'title',
			label: 'Movie',
			rowHeader: true,
			sort: (movie) => movie.metadata.title,
			cell: (movie) => <WatchlistTitle movie={movie} />,
		},
		{
			key: 'release',
			label: 'Release date',
			sort: (movie) => movie.releaseDate,
			cell: (movie) => <WatchlistRelease movie={movie} today={today} inline={true} />,
		},
		{
			key: 'local',
			label: 'Local files',
			sort: (movie) => movie.localStatus,
			cell: (movie) => (
				<LocalFileStatus
					status={movie.localStatus}
					past={movie.releaseDate !== null && movie.releaseDate <= today}
					stale={movie.localEvidenceStale}
					compact={true}
				/>
			),
		},
		{
			key: 'torrent',
			label: 'Torrents',
			sort: (movie) => movie.torrentStatus,
			cell: (movie) => <MediaTorrentStatusChip status={movie.torrentStatus} stale={movie.torrentEvidenceStale} compact={true} />,
		},
		{
			key: 'actions',
			label: 'Actions',
			cell: (movie) => {
				const { id } = movie.metadata
				const label = movieTitle(movie.metadata)
				return (
					<div className={actionButtons}>
						{movie.localStatus !== 'present' && canSearch && (
							<TrackerSearchButton
								target={{ kind: 'movie', tmdbId: id }}
								label={label}
								buttonLabel={compact ? 'Find' : undefined}
							/>
						)}
						<Button
							size="sm"
							variant="light"
							isIconOnly={compact}
							aria-label={`Remove ${label} from watchlist`}
							isLoading={removal.pending && removingId === id}
							isDisabled={removal.pending}
							onPress={() => removeMovie(id)}
						>
							{compact ? <IconBookmarkOff aria-hidden={true} size={16} /> : 'Remove'}
						</Button>
					</div>
				)
			},
		},
	]

	return (
		<>
			<MediaError message={error ?? removal.error} />
			{data && !tmdb && <p className="text-small text-warning-700">Configure TMDB credentials on the server to add movies.</p>}
			{data && <TrackerAvailability available={canSearch} />}
			<MediaTable
				fillViewport={true}
				fillColumn="title"
				compactCards={true}
				renderCompactRow={(movie) => (
					<CollectionListRow
						title={movie.metadata.title}
						to={movie.libraryTitleKey ? `/library/movies/${encodeURIComponent(movie.libraryTitleKey)}` : undefined}
						href={movie.libraryTitleKey ? undefined : movieUrl(movie.metadata.id)}
						artwork={<MediaPoster kind="movie" url={movie.metadata.posterUrl} />}
						description={[
							movie.releaseDate ? formatAirDate(movie.releaseDate) : movie.metadata.year,
							movie.releaseType,
							movie.releaseRegion,
						]
							.filter(Boolean)
							.join(' · ')}
						status={
							<>
								<LocalFileStatus
									status={movie.localStatus}
									past={movie.releaseDate !== null && movie.releaseDate <= today}
									stale={movie.localEvidenceStale}
								/>
								{movie.releaseDate && movie.releaseDate > today && (
									<Chip color="primary" size="sm" variant="flat">
										Upcoming
									</Chip>
								)}
								{movie.torrentStatus !== 'none' && (
									<MediaTorrentStatusChip status={movie.torrentStatus} stale={movie.torrentEvidenceStale} />
								)}
							</>
						}
						actions={columns.find((column) => column.key === 'actions')?.cell(movie)}
					/>
				)}
				tableId="watchlist"
				label="Movie watchlist"
				columns={columns}
				rows={(data?.movies ?? []).filter((movie) =>
					selectedMovie === null ? matchesAvailability(movie, availability) : movie.metadata.id === selectedMovie
				)}
				rowKey={(movie) => movie.metadata.id}
				searchLabel={selectedMovie === null ? 'Search watchlist' : undefined}
				searchFields={
					selectedMovie === null
						? (movie) => [movie.metadata.title, movieTitle(movie.metadata), ...movie.metadata.aliases, movie.releaseDate ?? '']
						: undefined
				}
				initialSort={{ column: 'release', direction: 'ascending' }}
				loading={loading}
				renderCard={
					presentation === 'posters'
						? (movie) => (
								<LibraryPosterCard
									kind="movie"
									title={movieTitle(movie.metadata)}
									posterUrl={movie.metadata.posterUrl}
									to={movie.libraryTitleKey ? `/library/movies/${encodeURIComponent(movie.libraryTitleKey)}` : undefined}
									href={movie.libraryTitleKey ? undefined : movieUrl(movie.metadata.id)}
									actions={columns.find((column) => column.key === 'actions')?.cell(movie)}
								>
									<WatchlistRelease movie={movie} today={today} />
									<LocalFileStatus
										status={movie.localStatus}
										past={movie.releaseDate !== null && movie.releaseDate <= today}
										stale={movie.localEvidenceStale}
									/>
									<MediaTorrentStatusChip status={movie.torrentStatus} stale={movie.torrentEvidenceStale} />
								</LibraryPosterCard>
							)
						: undefined
				}
				controls={
					<div className="qwb-collection-filters flex flex-wrap items-center gap-2">
						{selectedMovie === null && <MediaAvailabilityFilter value={availability} onChange={setAvailability} />}
						<Button
							color="primary"
							size="sm"
							className="rounded-full max-sm:min-h-11"
							isDisabled={!tmdb}
							startContent={<IconPlus aria-hidden={true} size={16} />}
							onPress={() => setAddOpen(true)}
						>
							Add movie
						</Button>
						<LibraryPresentationSwitch value={presentation} onChange={setPresentation} />
					</div>
				}
				emptyContent={
					error
						? 'Movie watchlist unavailable.'
						: selectedMovie !== null
							? 'This movie is no longer on the watchlist.'
							: 'No movies on your watchlist.'
				}
			/>
			{addOpen && (
				<MovieLookupDialog
					onClose={() => setAddOpen(false)}
					onSaved={() => {
						setAddOpen(false)
						setRevision((value) => value + 1)
					}}
				/>
			)}
		</>
	)
}

function ShowWatchlist() {
	const compact = useCollectionListLayout()
	const [presentation, setPresentation] = useLibraryPresentation('watchlist-shows')
	const [revision, setRevision] = useState(0)
	const [removingId, setRemovingId] = useState<number>()
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		'watchlist-shows',
		'availability',
		'all',
		isMediaAvailability
	)
	const capabilities = useLibraryCapabilities()
	const { revision: refreshRevision } = useLibraryRefreshes()
	const path = `watchlist/shows?today=${localDateKey()}`
	const { data, error, loading } = useLibraryMedia<ShowWatchlistResponse>(path, revision + refreshRevision)
	const removal = useLibraryMediaAction<{ removed: boolean }>()
	const canAdd = capabilities.status ? capabilities.tvdb : data?.tvdb === true
	const canSearch = capabilities.status ? capabilities.trackers : (data?.trackers.length ?? 0) > 0
	const refresh = () => setRevision((value) => value + 1)

	async function removeShow(id: number) {
		setRemovingId(id)
		if (await removal.run(`watchlist/shows/${id}`, 'DELETE')) {
			refresh()
		}
	}

	const columns: MediaColumn<WatchlistShow>[] = [
		{
			key: 'title',
			label: 'TV show',
			rowHeader: true,
			sort: (show) => show.title,
			cell: (show) => (
				<div className={titleCell}>
					<MediaPoster kind="show" url={show.metadata.posterUrl} />
					<Link
						as={RouterLink}
						className={titleLink}
						size="sm"
						underline="hover"
						title={show.title}
						to={`/library/tv/${encodeURIComponent(show.key)}`}
					>
						<span className="truncate">{show.title}</span>
					</Link>
				</div>
			),
		},
		{
			key: 'next-episode',
			label: 'Next episode',
			sort: (show) => show.nextEpisode?.airDate ?? null,
			cell: ({ nextEpisode }) => {
				if (!nextEpisode) {
					return '—'
				}
				const episode = `${episodeCode(nextEpisode)} · ${nextEpisode.title}`
				return (
					<div className="flex items-center gap-2 whitespace-nowrap">
						<span>{formatAirDate(nextEpisode.airDate)}</span>
						<span className="max-w-32 truncate text-tiny text-default-600" title={episode}>
							{episode}
						</span>
					</div>
				)
			},
		},
		{
			key: 'missing',
			label: 'Missing episodes',
			sort: (show) => show.missingEpisodeCount ?? null,
			cell: (show) => show.missingEpisodeCount ?? '—',
		},
		{
			key: 'torrent',
			label: 'Torrents',
			sort: (show) => show.torrentStatus,
			cell: (show) => <MediaTorrentStatusChip status={show.torrentStatus} stale={show.torrentEvidenceStale} compact={true} />,
		},
		{
			key: 'actions',
			label: 'Actions',
			cell: (show) => (
				<div className={actionButtons}>
					{canSearch && (
						<TrackerSearchButton
							target={{ kind: 'show', showKey: show.key }}
							label={show.title}
							buttonLabel={compact ? 'Find' : undefined}
						/>
					)}
					<Button
						size="sm"
						variant="light"
						isIconOnly={compact}
						aria-label={`Remove ${show.title} from watchlist`}
						isLoading={removal.pending && removingId === show.metadata.id}
						isDisabled={removal.pending}
						onPress={() => removeShow(show.metadata.id)}
					>
						{compact ? <IconBookmarkOff aria-hidden={true} size={16} /> : 'Remove'}
					</Button>
				</div>
			),
		},
	]

	return (
		<>
			<MediaError message={error ?? removal.error} />
			{data && !canAdd && <p className="text-small text-warning-700">Configure TVDB credentials on the server to add TV shows.</p>}
			{data && <TrackerAvailability available={canSearch} />}
			<MediaTable
				fillViewport={true}
				fillColumn="title"
				tableId="watchlist-shows"
				compactCards={true}
				renderCompactRow={(show) => (
					<CollectionListRow
						title={show.title}
						to={`/library/tv/${encodeURIComponent(show.key)}`}
						artwork={<MediaPoster kind="show" url={show.metadata.posterUrl} />}
						description={
							show.nextEpisode
								? `Next: ${formatAirDate(show.nextEpisode.airDate)} · ${episodeCode(show.nextEpisode)}`
								: show.metadata.year?.toString()
						}
						status={
							<>
								{Boolean(show.missingEpisodeCount) && (
									<Chip color="warning" size="sm" variant="flat">
										{show.missingEpisodeCount?.toLocaleString()} missing
									</Chip>
								)}
								<MediaTorrentStatusChip status={show.torrentStatus} stale={show.torrentEvidenceStale} />
							</>
						}
						actions={columns.find((column) => column.key === 'actions')?.cell(show)}
					/>
				)}
				label="TV show watchlist"
				columns={columns}
				rows={(data?.shows ?? []).filter((show) => matchesAvailability(show, availability))}
				rowKey={(show) => show.metadata.id}
				searchLabel="Search watchlist"
				searchFields={(show) => [
					show.title,
					...show.metadata.aliases,
					show.nextEpisode?.title ?? '',
					show.nextEpisode?.airDate ?? '',
				]}
				initialSort={{ column: 'title', direction: 'ascending' }}
				loading={loading}
				renderCard={
					presentation === 'posters'
						? (show) => (
								<LibraryPosterCard
									kind="show"
									title={show.title}
									posterUrl={show.metadata.posterUrl}
									to={`/library/tv/${encodeURIComponent(show.key)}`}
									subtitle={
										show.nextEpisode
											? `${episodeCode(show.nextEpisode)} · ${formatAirDate(show.nextEpisode.airDate)}`
											: undefined
									}
									actions={columns.find((column) => column.key === 'actions')?.cell(show)}
								>
									{show.missingEpisodeCount != null && (
										<span className="text-tiny text-default-600">
											{show.missingEpisodeCount.toLocaleString()} missing
										</span>
									)}
									<MediaTorrentStatusChip status={show.torrentStatus} stale={show.torrentEvidenceStale} />
								</LibraryPosterCard>
							)
						: undefined
				}
				controls={
					<div className="qwb-collection-filters flex flex-wrap items-center gap-2">
						<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
						<AddShowControl enabled={canAdd} onAdded={refresh} />
						<LibraryPresentationSwitch value={presentation} onChange={setPresentation} />
					</div>
				}
				emptyContent={error ? 'TV show watchlist unavailable.' : 'No TV shows on your watchlist.'}
			/>
		</>
	)
}

export function LibraryWatchlistPage() {
	const [kind, setKind] = useLibraryTablePreference<'movies' | 'shows'>(
		'watchlist',
		'kind',
		'movies',
		(value): value is 'movies' | 'shows' => value === 'movies' || value === 'shows'
	)
	const [params, setParams] = useSearchParams()
	const movieId = Number(params.get('movie'))
	const selectedMovie = Number.isSafeInteger(movieId) && movieId > 0 ? movieId : null
	const activeKind = selectedMovie === null ? kind : 'movies'

	function selectKind(nextKind: 'movies' | 'shows') {
		setKind(nextKind)
		if (params.has('movie')) {
			const nextParams = new URLSearchParams(params)
			nextParams.delete('movie')
			setParams(nextParams)
		}
	}

	return (
		<LibraryTablePage label="Watchlist" title="Watchlist">
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
				<ButtonGroup className="qwb-glass-control" size="sm" variant="light" aria-label="Watchlist type">
					<Button
						className="max-sm:min-h-11"
						variant={activeKind === 'movies' ? 'flat' : 'light'}
						aria-pressed={activeKind === 'movies'}
						color={activeKind === 'movies' ? 'primary' : 'default'}
						onPress={() => selectKind('movies')}
					>
						Movies
					</Button>
					<Button
						className="max-sm:min-h-11"
						variant={activeKind === 'shows' ? 'flat' : 'light'}
						aria-pressed={activeKind === 'shows'}
						color={activeKind === 'shows' ? 'primary' : 'default'}
						onPress={() => selectKind('shows')}
					>
						TV shows
					</Button>
				</ButtonGroup>
				<RouterLink to="/library/calendar" className="qwb-glass-control qwb-toolbar-link">
					<IconCalendarEvent size={16} aria-hidden={true} />
					Calendar
				</RouterLink>
			</div>
			{selectedMovie !== null && (
				<Button
					size="sm"
					className="qwb-glass-control self-start max-sm:min-h-11"
					variant="light"
					onPress={() => selectKind('movies')}
				>
					Show full movie watchlist
				</Button>
			)}
			{activeKind === 'shows' ? <ShowWatchlist /> : <MovieWatchlist selectedMovie={selectedMovie} />}
		</LibraryTablePage>
	)
}
