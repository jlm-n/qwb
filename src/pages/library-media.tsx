import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { useMediaMatch } from '@/api/useMediaMatch'
import { DeleteMediaTitleDialog } from '@/components/library/DeleteMediaTitleDialog'
import { FolderDeleteDialog, folderLocation } from '@/components/library/FolderDeleteDialog'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaDetailsHeader } from '@/components/library/MediaDetailsHeader'
import { MediaFileTags } from '@/components/library/MediaFileTags'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { MediaMatchDialog, MediaMatchSaveNotice } from '@/components/library/MediaMatchDialog'
import { MediaPoster } from '@/components/library/MediaPoster'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { MediaTitleMenu } from '@/components/library/MediaTitleMenu'
import { PreferredMediaFolder } from '@/components/library/PreferredMediaFolder'
import {
	ScopedMediaInfoProgress,
	type ScopedMediaInfoRefresh,
	useScopedMediaInfoRefresh,
} from '@/components/library/ScopedMediaInfoRefresh'
import { SeasonEpisodeTables } from '@/components/library/SeasonEpisodeTables'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { FileAssociation } from '@/components/library/folderTreeCells'
import { localDateKey } from '@/components/library/mediaDates'
import {
	LocalFileStatus,
	type MediaAvailability,
	MediaAvailabilityFilter,
	MediaError,
	MediaTorrentStatusChip,
	MetadataMatchStatus,
	ProviderFeedback,
	TrackerAvailability,
	isMediaAvailability,
	matchesAvailability,
	movieMatchReviewReason,
} from '@/components/library/mediaStatus'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaKind, MediaTitle, MediaTitleDetail, MediaTitlesResponse, ShowFilesystemRefreshResult } from '@/types/library-media'
import { Button, ButtonGroup, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Spinner } from '@heroui/react'
import { IconChevronDown } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

const libraryPath: Record<MediaKind, string> = { movie: '/library/movies', show: '/library/tv' }
const libraryLabel: Record<MediaKind, string> = { movie: 'Movies', show: 'TV Shows' }
const libraryTableId: Record<MediaKind, string> = { movie: 'movies', show: 'tv-shows' }
const rootPath: Record<MediaKind, string> = { movie: '/movies', show: '/tvshows' }
const matchFilters = [
	{ status: 'unmatched', label: 'Unmatched' },
	{ status: 'needs-review', label: 'Needs review' },
] as const
type MatchFilter = (typeof matchFilters)[number]['status'] | null

function isMatchFilter(value: unknown): value is MatchFilter {
	return value === null || matchFilters.some(({ status }) => status === value)
}

function MetadataMatchFilters({
	kind,
	titles,
	value,
	onChange,
}: { kind: MediaKind; titles?: MediaTitle[]; value: MatchFilter; onChange: (value: MatchFilter) => void }) {
	const reviewCount = kind === 'movie' ? titles?.filter((title) => title.matchStatus === 'needs-review').length : undefined
	return (
		<ButtonGroup size="sm" variant="flat" aria-label="Metadata match filters">
			{matchFilters.map(({ status, label }) => {
				const count = status === 'needs-review' ? reviewCount?.toLocaleString() : undefined
				return (
					<Button
						key={status}
						aria-pressed={value === status}
						aria-description={count && `${count} in the movie review queue`}
						color={value === status ? 'primary' : 'default'}
						onPress={() => onChange(value === status ? null : status)}
					>
						{label}
						{count && (
							<span aria-hidden="true" className="text-tiny tabular-nums">
								{count}
							</span>
						)}
					</Button>
				)
			})}
		</ButtonGroup>
	)
}

function displayFolder(title: MediaTitle): string {
	if (title.kind === 'show' && title.fileCount === 0 && title.observedFolders?.length === 0) {
		return 'No local folder indexed'
	}
	if (title.observedFolders && title.observedFolders.length > 1) {
		return `${title.observedFolders.length} observed folders`
	}
	if (title.folder.startsWith('/')) {
		return title.folder
	}
	return title.folder && title.folder !== '.' ? `${rootPath[title.kind]}/${title.folder}` : rootPath[title.kind]
}

const titleColumns: MediaColumn<MediaTitle>[] = [
	{
		key: 'title',
		label: 'Title',
		rowHeader: true,
		sort: (row) => row.title,
		cell: (row) => (
			<div className="flex items-center gap-3">
				<MediaPoster kind={row.kind} url={row.matchStatus === 'matched' ? row.metadata?.posterUrl : undefined} />
				<div className="min-w-0">
					<Link
						className="font-medium text-primary hover:underline"
						to={`${libraryPath[row.kind]}/${encodeURIComponent(row.key)}`}
					>
						{row.title}
					</Link>
					<p className="max-w-sm break-all text-tiny text-default-600">{displayFolder(row)}</p>
				</div>
			</div>
		),
	},
	{ key: 'year', label: 'Year', sort: (row) => row.year, cell: (row) => row.year ?? '—' },
	{
		key: 'match',
		label: 'Metadata',
		sort: (row) => row.matchStatus,
		cell: (row) => {
			const reason = movieMatchReviewReason(row)
			return (
				<div className="space-y-1">
					<MetadataMatchStatus status={row.matchStatus} />
					{reason && <p className="max-w-56 whitespace-normal text-tiny text-default-600">{reason}</p>}
				</div>
			)
		},
	},
	{ key: 'files', label: 'Files', sort: (row) => row.fileCount, cell: (row) => row.fileCount.toLocaleString() },
	{
		key: 'total-size',
		label: 'Total size',
		sort: (row) => row.totalFileSize ?? null,
		cell: (row) => (
			<span className="whitespace-nowrap tabular-nums">{row.totalFileSize === undefined ? '—' : prettyBytes(row.totalFileSize)}</span>
		),
	},
	{
		key: 'local',
		label: 'Local file',
		sort: (row) => row.localStatus,
		cell: (row) => <LocalFileStatus status={row.localStatus} stale={row.localEvidenceStale} />,
	},
	{
		key: 'torrent',
		label: 'Torrent',
		sort: (row) => row.torrentStatus,
		cell: (row) => <MediaTorrentStatusChip status={row.torrentStatus} stale={row.torrentEvidenceStale} />,
	},
]

const showColumns: MediaColumn<MediaTitle>[] = [
	...titleColumns,
	{
		key: 'episodes',
		label: 'Episodes',
		sort: (row) => row.episodeCount ?? null,
		cell: (row) => row.episodeCount?.toLocaleString() ?? '—',
	},
	{
		key: 'missing',
		label: 'Missing',
		sort: (row) => row.missingEpisodeCount ?? null,
		cell: (row) => row.missingEpisodeCount?.toLocaleString() ?? '—',
	},
]

const fileColumns: MediaColumn<LibraryFile>[] = [
	{
		key: 'file',
		label: 'File',
		rowHeader: true,
		sort: (file) => file.path,
		cell: (file) => (
			<div>
				<span className="break-all font-medium">
					{folderLocation(file)}
					{file.stale ? ' (stale scan)' : ''}
				</span>
				<MediaFileTags tags={file.mediaInfo} />
			</div>
		),
	},
	{ key: 'size', label: 'Size', sort: (file) => file.size, cell: (file) => prettyBytes(file.size) },
	{
		key: 'torrent',
		label: 'Torrent association',
		sort: (file) => file.association,
		cell: (file) => <FileAssociation file={file} />,
	},
]

function MovieFiles({ detail, canSearch, onFilesChanged }: { detail: MediaTitleDetail; canSearch: boolean; onFilesChanged: () => void }) {
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const columns: MediaColumn<LibraryFile>[] = [
		...fileColumns,
		{
			key: 'actions',
			label: 'Actions',
			cell: (file) => (
				<div className="flex flex-wrap gap-2">
					{canSearch && (
						<TrackerSearchButton target={{ kind: 'file', root: file.root, path: file.path }} label={folderLocation(file)} />
					)}
					<MediaInfoButton
						target={{ kind: 'file', root: file.root, path: file.path }}
						fileName={file.path.slice(file.path.lastIndexOf('/') + 1)}
						onSaved={onFilesChanged}
					/>
					<Button
						size="sm"
						color="danger"
						variant="light"
						aria-label={`Delete indexed file ${folderLocation(file)}`}
						onPress={() => setFileToDelete(file)}
					>
						Delete
					</Button>
				</div>
			),
		},
	]
	return (
		<>
			<MediaTable
				tableId={`movie-${detail.title.key}-files`}
				label="Movie files"
				pageSearch={true}
				columns={columns}
				rows={detail.files}
				rowKey={(file) => `${file.root}/${file.path}`}
				searchLabel="Search movie files"
				searchFields={(file) => [file.path, file.association, ...file.torrents.map((torrent) => torrent.name)]}
				initialSort={{ column: 'file', direction: 'ascending' }}
				emptyContent="No local movie files found."
			/>
			{fileToDelete && (
				<FolderDeleteDialog
					target={{ kind: 'file', root: fileToDelete.root, path: fileToDelete.path }}
					onClose={() => setFileToDelete(undefined)}
					onDeleted={(deleted) => {
						if (deleted > 0) {
							onFilesChanged()
						}
					}}
				/>
			)}
		</>
	)
}

function useLibraryMediaFilters(kind: MediaKind) {
	const tableId = libraryTableId[kind]
	const [matchFilter, setMatchFilter] = useLibraryTablePreference<MatchFilter>(tableId, 'matchFilter', null, isMatchFilter)
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		kind === 'movie' ? tableId : undefined,
		'availability',
		'all',
		isMediaAvailability
	)
	const [onlyMissingEpisodes, setOnlyMissingEpisodes] = useLibraryTablePreference<boolean>(
		kind === 'show' ? tableId : undefined,
		'onlyMissingEpisodes',
		false,
		(value): value is boolean => typeof value === 'boolean'
	)
	return { tableId, matchFilter, setMatchFilter, availability, setAvailability, onlyMissingEpisodes, setOnlyMissingEpisodes }
}

export function LibraryMediaPage({ kind }: { kind: MediaKind }) {
	const [revision, setRevision] = useState(0)
	const [menuKey, setMenuKey] = useState<string>()
	const [matchTitle, setMatchTitle] = useState<MediaTitle>()
	const { tableId, matchFilter, setMatchFilter, availability, setAvailability, onlyMissingEpisodes, setOnlyMissingEpisodes } =
		useLibraryMediaFilters(kind)
	const { saveState, save } = useMediaMatch((_detail, originalKey) => {
		setMatchTitle((current) => (current?.key === originalKey ? undefined : current))
		setRevision((value) => value + 1)
	})
	const capabilities = useLibraryCapabilities()
	const { revision: refreshRevision } = useLibraryRefreshes()
	const provider = kind === 'movie' ? 'tmdb' : 'tvdb'
	const path = kind === 'show' ? `titles?kind=show&today=${localDateKey()}` : 'titles?kind=movie'
	const { data, error, loading } = useLibraryMedia<MediaTitlesResponse>(path, revision + refreshRevision)
	const label = libraryLabel[kind]
	const canMatch = capabilities.status ? capabilities[provider] : data?.providers[provider] === true
	const filterMissingEpisodes = kind === 'show' && onlyMissingEpisodes
	const rows = (data?.titles ?? []).filter(
		(title) =>
			(matchFilter === null || title.matchStatus === matchFilter) &&
			(!filterMissingEpisodes || (title.missingEpisodeCount ?? 0) > 0) &&
			matchesAvailability(title, availability)
	)
	function openMatch(title: MediaTitle) {
		setMenuKey(undefined)
		setMatchTitle(title)
	}
	const baseColumns = kind === 'show' ? showColumns : titleColumns
	const columns: MediaColumn<MediaTitle>[] = canMatch
		? [
				...baseColumns,
				{
					key: 'actions',
					label: 'Actions',
					cell: (title) => (
						<div className="flex items-center gap-1">
							{title.kind === 'movie' && title.matchStatus === 'needs-review' && (
								<Button
									size="sm"
									color="primary"
									variant="flat"
									aria-label={`Review match for ${title.title}`}
									onPress={() => openMatch(title)}
								>
									Review match
								</Button>
							)}
							<MediaTitleMenu
								title={title}
								isOpen={menuKey === title.key}
								onOpenChange={(open) => {
									setMenuKey((current) => (open ? title.key : current === title.key ? undefined : current))
								}}
								onMatch={() => openMatch(title)}
							/>
						</div>
					),
				},
			]
		: baseColumns

	return (
		<LibraryTablePage label={`${label} library`}>
			<MediaError message={error} />
			{!matchTitle && <MediaMatchSaveNotice saveState={saveState} />}
			<ProviderFeedback state={data} provider={provider} />
			<MediaTable
				key={kind}
				fillViewport={true}
				tableId={tableId}
				label={label}
				columns={columns}
				rows={rows}
				rowKey={(row) => row.key}
				pageSearch={true}
				searchLabel={kind === 'movie' ? 'Search movies' : 'Search TV shows'}
				searchFields={(row) => [
					row.title,
					String(row.year ?? ''),
					row.folder,
					row.matchStatus,
					movieMatchReviewReason(row) ?? '',
					...(row.metadata?.aliases ?? []),
				]}
				initialSort={{ column: 'title', direction: 'ascending' }}
				loading={loading}
				emptyContent={error ? 'Media titles unavailable.' : 'No titles match the current filters.'}
				onRowContextMenu={
					canMatch
						? (title, event) => {
								event.preventDefault()
								setMenuKey(title.key)
							}
						: undefined
				}
				controls={
					<div className="flex flex-wrap items-center gap-2">
						<MetadataMatchFilters kind={kind} titles={data?.titles} value={matchFilter} onChange={setMatchFilter} />
						{kind === 'show' ? (
							<Button
								size="sm"
								variant="flat"
								aria-pressed={onlyMissingEpisodes}
								color={onlyMissingEpisodes ? 'primary' : 'default'}
								onPress={() => setOnlyMissingEpisodes(!onlyMissingEpisodes)}
							>
								Missing episodes
							</Button>
						) : (
							<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
						)}
					</div>
				}
			/>
			{matchTitle && (
				<MediaMatchDialog
					key={matchTitle.key}
					title={matchTitle}
					onClose={() => setMatchTitle(undefined)}
					onSave={(id) => save(matchTitle, id)}
					saveState={saveState}
				/>
			)}
		</LibraryTablePage>
	)
}

function providerUrl(title: MediaTitle) {
	const metadata = title.metadata
	if (!metadata) {
		return undefined
	}
	if (title.kind === 'show') {
		return metadata.slug
			? `https://www.thetvdb.com/series/${encodeURIComponent(metadata.slug)}`
			: `https://www.thetvdb.com/dereferrer/series/${metadata.id}`
	}
	return `https://www.themoviedb.org/movie/${metadata.id}`
}

type TitleAction = {
	key: string
	label: string
	href?: string
	onPress?: () => void
	pending?: boolean
	disabled?: boolean
	danger?: boolean
}

function TitleActionButtons({ actions, menuLabel }: { actions: TitleAction[]; menuLabel: string }) {
	const disabledKeys = actions.filter((action) => action.pending || action.disabled).map((action) => action.key)
	const pending = actions.some((action) => action.pending)

	return (
		<>
			<div className="hidden min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:flex">
				{actions.map((action) =>
					action.href ? (
						<a
							key={action.key}
							className="text-small text-primary underline"
							href={action.href}
							target="_blank"
							rel="noreferrer"
						>
							{action.label}
						</a>
					) : (
						<Button
							key={action.key}
							size="sm"
							color={action.danger ? 'danger' : 'default'}
							variant={action.danger ? 'light' : 'flat'}
							onPress={action.onPress}
							isLoading={action.pending}
							isDisabled={action.disabled}
						>
							{action.label}
						</Button>
					)
				)}
			</div>
			<Dropdown placement="bottom-start">
				<DropdownTrigger>
					<Button
						size="sm"
						variant="flat"
						className="min-h-11 sm:hidden"
						endContent={
							pending ? <Spinner size="sm" aria-label="Refreshing" /> : <IconChevronDown aria-hidden={true} size={16} />
						}
					>
						Actions
					</Button>
				</DropdownTrigger>
				<DropdownMenu aria-label={menuLabel} disabledKeys={disabledKeys}>
					{actions.map((action) => (
						<DropdownItem
							key={action.key}
							className="min-h-11"
							color={action.danger ? 'danger' : 'default'}
							href={action.href}
							target={action.href ? '_blank' : undefined}
							rel={action.href ? 'noreferrer' : undefined}
							onPress={action.onPress}
						>
							{action.label}
						</DropdownItem>
					))}
				</DropdownMenu>
			</Dropdown>
		</>
	)
}

function useTitleRefresh(key: string, source: 'filesystem' | 'metadata', onRefreshed: () => void) {
	const refresh = useLibraryMediaAction<ShowFilesystemRefreshResult | MediaTitleDetail>()
	async function run() {
		if (await refresh.run(`titles/${encodeURIComponent(key)}/refresh-${source}`, 'POST')) {
			onRefreshed()
		}
	}
	return { pending: refresh.pending, completed: Boolean(refresh.data), error: refresh.error, run }
}

function TitleRefreshFeedback({ refresh, message }: { refresh: ReturnType<typeof useTitleRefresh>; message: string }) {
	return (
		<>
			<MediaError message={refresh.error} />
			{refresh.completed && <output className="sr-only">{message}</output>}
		</>
	)
}

interface MediaTitleActionProps {
	title: MediaTitle
	canMatch: boolean
	canSearch: boolean
	mediaInfo?: ScopedMediaInfoRefresh
	onChanged: () => void
	onSetFolder?: () => void
	onMetadataRefreshed: () => void
	onMatch: () => void
	onDelete: () => void
}

function useTitleActions(
	{ title, canMatch, mediaInfo, onChanged, onSetFolder, onMetadataRefreshed, onMatch, onDelete }: MediaTitleActionProps,
	scanPending: boolean
) {
	const files = useTitleRefresh(title.key, 'filesystem', onChanged)
	const metadata = useTitleRefresh(title.key, 'metadata', onMetadataRefreshed)
	const href = providerUrl(title)

	const actions: TitleAction[] = []
	if (href) {
		actions.push({ key: 'provider', href, label: title.kind === 'movie' ? 'View on TMDB' : 'View on TVDB' })
	}
	if (title.folder || title.preferredFolder || title.observedFolders?.some(Boolean)) {
		actions.push({ key: 'files', label: `Refresh ${title.kind} files`, onPress: files.run, pending: files.pending })
	}
	if (mediaInfo) {
		actions.push({
			key: 'mediainfo',
			label: 'Scan MediaInfo',
			onPress: () => mediaInfo.start({ showKey: title.key }, title.title),
			pending: scanPending,
			disabled: mediaInfo.pending,
		})
	}
	if (onSetFolder) {
		actions.push({ key: 'download-folder', label: 'Set download folder', onPress: onSetFolder })
	}
	if (canMatch && title.metadata) {
		actions.push({ key: 'metadata', label: 'Refresh metadata', onPress: metadata.run, pending: metadata.pending })
	}
	if (canMatch) {
		actions.push({ key: 'match', label: title.metadata ? 'Change match' : 'Match title', onPress: onMatch })
	}
	actions.push({ key: 'delete', label: `Delete ${title.kind}`, onPress: onDelete, danger: true })
	return { actions, files, href, metadata }
}

function MediaTitleActions(props: MediaTitleActionProps) {
	const { title, canSearch, mediaInfo } = props
	const job = mediaInfo?.job
	const showJob = job?.scope.season === undefined && job?.scope.episodeId === undefined ? job : undefined
	const { actions, files, href, metadata } = useTitleActions(props, Boolean(showJob && mediaInfo?.pending))
	const kindLabel = title.kind === 'movie' ? 'Movie' : 'TV show'
	return (
		<>
			{!href && <MetadataMatchStatus status={title.matchStatus} />}
			{canSearch && title.metadata && (
				<TrackerSearchButton
					target={
						title.kind === 'show'
							? { kind: 'show', showKey: title.key }
							: { kind: 'movie', tmdbId: title.metadata.id, movieKey: title.key }
					}
					label={title.title}
					className="max-sm:min-h-11"
				/>
			)}
			<TitleActionButtons actions={actions} menuLabel={`${kindLabel} actions`} />
			{showJob && (
				<div className="basis-full">
					<ScopedMediaInfoProgress job={showJob} />
				</div>
			)}
			<TitleRefreshFeedback refresh={files} message={`${kindLabel} files refreshed.`} />
			<TitleRefreshFeedback refresh={metadata} message="Metadata refreshed." />
		</>
	)
}

function TitleOverview({
	detail,
	children,
	metadataRevision,
}: { detail: MediaTitleDetail; children: ReactNode; metadataRevision: number }) {
	const { title } = detail
	return (
		<>
			<Link className="text-small text-primary hover:underline" to={libraryPath[title.kind]}>
				Back to {libraryLabel[title.kind]}
			</Link>
			<MediaDetailsHeader detail={detail} metadataRevision={metadataRevision} folder={displayFolder(title)} actions={children} />
		</>
	)
}

function TitleContent({
	detail,
	onMatched,
	onChanged,
	onDeleted,
}: { detail: MediaTitleDetail; onMatched: (detail: MediaTitleDetail) => void; onChanged: () => void; onDeleted: () => void }) {
	const [matchOpen, setMatchOpen] = useState(false)
	const [deleteOpen, setDeleteOpen] = useState(false)
	const [folderOpen, setFolderOpen] = useState<boolean>()
	const [metadataRevision, setMetadataRevision] = useState(0)
	const { title } = detail
	const mediaInfo = useScopedMediaInfoRefresh(onChanged)
	const { saveState, save } = useMediaMatch((next) => {
		setMatchOpen(false)
		onMatched(next)
	})
	const capabilities = useLibraryCapabilities()
	const provider = title.kind === 'movie' ? 'tmdb' : 'tvdb'
	const canMatch = (capabilities.status ? capabilities[provider] : detail.providers?.[provider]) ?? true
	const canSearch = !capabilities.status || capabilities.trackers
	return (
		<>
			<TitleOverview detail={detail} metadataRevision={metadataRevision}>
				<MediaTitleActions
					title={title}
					canMatch={canMatch}
					canSearch={canSearch}
					mediaInfo={title.kind === 'show' ? mediaInfo : undefined}
					onChanged={onChanged}
					onSetFolder={title.kind === 'show' && title.metadata ? () => setFolderOpen(true) : undefined}
					onMetadataRefreshed={() => {
						setMetadataRevision((value) => value + 1)
						onChanged()
					}}
					onMatch={() => setMatchOpen(true)}
					onDelete={() => setDeleteOpen(true)}
				/>
			</TitleOverview>
			{!matchOpen && <MediaMatchSaveNotice saveState={saveState} />}
			{!canMatch && (
				<ProviderFeedback
					state={{ refreshing: false, providers: { tmdb: capabilities.tmdb, tvdb: capabilities.tvdb } }}
					provider={provider}
				/>
			)}
			<TrackerAvailability available={canSearch} />
			{title.kind === 'show' ? (
				<SeasonEpisodeTables
					detail={detail}
					canSearch={canSearch}
					mediaInfo={mediaInfo}
					onFilesDeleted={onChanged}
					onMediaInfoSaved={onChanged}
				/>
			) : (
				<MovieFiles detail={detail} canSearch={canSearch} onFilesChanged={onChanged} />
			)}
			{matchOpen && (
				<MediaMatchDialog
					title={title}
					onClose={() => setMatchOpen(false)}
					onSave={(id) => save(title, id)}
					saveState={saveState}
				/>
			)}
			{deleteOpen && (
				<DeleteMediaTitleDialog
					title={title}
					onClose={() => setDeleteOpen(false)}
					onDeleted={onDeleted}
					onFilesChanged={onChanged}
				/>
			)}
			{folderOpen !== undefined && (
				<PreferredMediaFolder title={title} isOpen={folderOpen} onSaved={onChanged} onClose={() => setFolderOpen(false)} />
			)}
		</>
	)
}

export function LibraryMediaTitlePage() {
	const { key } = useParams()
	const navigate = useNavigate()
	const [revision, setRevision] = useState(0)
	const { revision: refreshRevision } = useLibraryRefreshes()
	const { data, error, loading } = useLibraryMedia<MediaTitleDetail>(
		key ? `titles/${encodeURIComponent(key)}` : null,
		revision + refreshRevision
	)
	return (
		<section className="flex w-full flex-col gap-3 p-3 sm:p-5" aria-label="Media title details">
			<MediaError message={error} />
			{loading && <Spinner aria-label="Loading title" className="self-center py-4" />}
			{data && (
				<TitleContent
					key={data.title.key}
					detail={data}
					onChanged={() => setRevision((value) => value + 1)}
					onDeleted={() => navigate(libraryPath[data.title.kind], { replace: true })}
					onMatched={(next) => {
						if (next.title.key === key || data.title.key !== key) {
							setRevision((value) => value + 1)
						} else {
							navigate(`${libraryPath[next.title.kind]}/${encodeURIComponent(next.title.key)}`, { replace: true })
						}
					}}
				/>
			)}
		</section>
	)
}
