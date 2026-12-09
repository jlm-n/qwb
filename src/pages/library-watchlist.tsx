import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { AddShowControl } from '@/components/library/AddShowControl'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaPoster } from '@/components/library/MediaPoster'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { episodeCode } from '@/components/library/mediaEvidence'
import {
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
import { Button, Chip, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { IconPlus } from '@tabler/icons-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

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
		>
			<ModalContent>
				<ModalHeader>Add movie to watchlist</ModalHeader>
				<ModalBody>
					<form
						className="flex items-end gap-2"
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
							isLoading={lookup.pending}
							isDisabled={save.pending || Boolean(regex) || !query.trim()}
						>
							Search TMDB
						</Button>
					</form>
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
									<a
										className="break-words text-small font-medium text-primary hover:underline"
										href={movieUrl(candidate.id)}
										target="_blank"
										rel="noreferrer"
									>
										{movieTitle(candidate)}
									</a>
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

function WatchlistRelease({ movie, today }: { movie: WatchlistMovie; today: string }) {
	const { releaseDate, releaseType, releaseRegion } = movie
	const upcoming = releaseDate !== null && releaseDate > today
	const releaseDetails = [releaseType, releaseRegion].filter(Boolean).join(' · ')

	return (
		<div className="flex flex-col items-start gap-1">
			<span className="whitespace-nowrap">{formatAirDate(releaseDate)}</span>
			<Chip size="sm" variant="flat" color={upcoming ? 'primary' : 'default'}>
				{releaseDate === null ? 'TBD' : upcoming ? 'Upcoming' : 'Released'}
			</Chip>
			{releaseDetails && <span className="text-tiny text-default-600">{releaseDetails}</span>}
		</div>
	)
}

function WatchlistTitle({ movie }: { movie: WatchlistMovie }) {
	const { metadata, libraryTitleKey } = movie
	return (
		<div className="flex items-center gap-3">
			<MediaPoster kind="movie" url={metadata.posterUrl} />
			<div className="flex flex-col items-start">
				{libraryTitleKey && (
					<Link
						className="font-medium text-primary hover:underline"
						to={`/library/movies/${encodeURIComponent(libraryTitleKey)}`}
					>
						{movieTitle(metadata)}
					</Link>
				)}
				<a
					className={`text-primary hover:underline ${libraryTitleKey ? 'text-tiny' : 'font-medium'}`}
					href={movieUrl(metadata.id)}
					target="_blank"
					rel="noreferrer"
				>
					{libraryTitleKey ? 'View on TMDB' : movieTitle(metadata)}
				</a>
			</div>
		</div>
	)
}

function MovieWatchlist() {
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
			cell: (movie) => <WatchlistRelease movie={movie} today={today} />,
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
				/>
			),
		},
		{
			key: 'torrent',
			label: 'Torrents',
			sort: (movie) => movie.torrentStatus,
			cell: (movie) => <MediaTorrentStatusChip status={movie.torrentStatus} stale={movie.torrentEvidenceStale} />,
		},
		{
			key: 'actions',
			label: 'Actions',
			cell: (movie) => {
				const { id } = movie.metadata
				const label = movieTitle(movie.metadata)
				return (
					<div className="flex items-center gap-2">
						{movie.localStatus !== 'present' && canSearch && (
							<TrackerSearchButton target={{ kind: 'movie', tmdbId: id }} label={label} />
						)}
						<Button
							size="sm"
							variant="light"
							aria-label={`Remove ${label} from watchlist`}
							isLoading={removal.pending && removingId === id}
							isDisabled={removal.pending}
							onPress={() => removeMovie(id)}
						>
							Remove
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
				tableId="watchlist"
				label="Movie watchlist"
				columns={columns}
				rows={(data?.movies ?? []).filter((movie) => matchesAvailability(movie, availability))}
				rowKey={(movie) => movie.metadata.id}
				pageSearch={true}
				searchLabel="Search watchlist"
				searchFields={(movie) => [
					movie.metadata.title,
					movieTitle(movie.metadata),
					...movie.metadata.aliases,
					movie.releaseDate ?? '',
				]}
				initialSort={{ column: 'release', direction: 'ascending' }}
				loading={loading}
				controls={
					<div className="flex flex-wrap items-center gap-2">
						<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
						<Button
							color="primary"
							size="sm"
							isDisabled={!tmdb}
							startContent={<IconPlus aria-hidden={true} size={16} />}
							onPress={() => setAddOpen(true)}
						>
							Add movie
						</Button>
					</div>
				}
				emptyContent={error ? 'Movie watchlist unavailable.' : 'No movies on your watchlist.'}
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
				<div className="flex items-center gap-3">
					<MediaPoster kind="show" url={show.metadata.posterUrl} />
					<Link className="font-medium text-primary hover:underline" to={`/library/tv/${encodeURIComponent(show.key)}`}>
						{show.title}
					</Link>
				</div>
			),
		},
		{
			key: 'next-episode',
			label: 'Next episode',
			sort: (show) => show.nextEpisode?.airDate ?? null,
			cell: ({ nextEpisode }) =>
				nextEpisode ? (
					<div className="flex flex-col gap-1">
						<span className="whitespace-nowrap">{formatAirDate(nextEpisode.airDate)}</span>
						<span className="text-tiny text-default-600">
							{episodeCode(nextEpisode)} · {nextEpisode.title}
						</span>
					</div>
				) : (
					'—'
				),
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
			cell: (show) => <MediaTorrentStatusChip status={show.torrentStatus} stale={show.torrentEvidenceStale} />,
		},
		{
			key: 'actions',
			label: 'Actions',
			cell: (show) => (
				<div className="flex items-center gap-2">
					{canSearch && <TrackerSearchButton target={{ kind: 'show', showKey: show.key }} label={show.title} />}
					<Button
						size="sm"
						variant="light"
						aria-label={`Remove ${show.title} from watchlist`}
						isLoading={removal.pending && removingId === show.metadata.id}
						isDisabled={removal.pending}
						onPress={() => removeShow(show.metadata.id)}
					>
						Remove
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
				tableId="watchlist-shows"
				label="TV show watchlist"
				columns={columns}
				rows={(data?.shows ?? []).filter((show) => matchesAvailability(show, availability))}
				rowKey={(show) => show.metadata.id}
				pageSearch={true}
				searchLabel="Search watchlist"
				searchFields={(show) => [
					show.title,
					...show.metadata.aliases,
					show.nextEpisode?.title ?? '',
					show.nextEpisode?.airDate ?? '',
				]}
				initialSort={{ column: 'title', direction: 'ascending' }}
				loading={loading}
				controls={
					<div className="flex flex-wrap items-center gap-2">
						<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
						<AddShowControl enabled={canAdd} onAdded={refresh} />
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
	return (
		<LibraryTablePage label="Watchlist">
			<fieldset className="flex shrink-0 gap-2">
				<legend className="sr-only">Watchlist type</legend>
				<Button
					size="sm"
					variant="flat"
					aria-pressed={kind === 'movies'}
					color={kind === 'movies' ? 'primary' : 'default'}
					onPress={() => setKind('movies')}
				>
					Movies
				</Button>
				<Button
					size="sm"
					variant="flat"
					aria-pressed={kind === 'shows'}
					color={kind === 'shows' ? 'primary' : 'default'}
					onPress={() => setKind('shows')}
				>
					TV shows
				</Button>
			</fieldset>
			{kind === 'shows' ? <ShowWatchlist /> : <MovieWatchlist />}
		</LibraryTablePage>
	)
}
