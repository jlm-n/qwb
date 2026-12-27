import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { useMediaMatch } from '@/api/useMediaMatch'
import { useHasContextualHeader } from '@/components/layout/ContextualHeader'
import { CollectionListRow } from '@/components/library/CollectionListRow'
import { DeleteMediaTitleDialog } from '@/components/library/DeleteMediaTitleDialog'
import { FolderDeleteDialog, folderLocation } from '@/components/library/FolderDeleteDialog'
import { LibraryTablePage, useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { LibraryPosterCard, LibraryPresentationSwitch, useLibraryPresentation } from '@/components/library/LibraryPresentation'
import { MediaBatchActions } from '@/components/library/MediaBatchActions'
import { MediaDetailLayout, MediaDetailsHeader } from '@/components/library/MediaDetailsHeader'
import { MediaFileTags } from '@/components/library/MediaFileTags'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { MediaMatchDialog, MediaMatchSaveNotice } from '@/components/library/MediaMatchDialog'
import { MediaPoster } from '@/components/library/MediaPoster'
import { type MediaColumn, MediaTable, useCollectionListLayout } from '@/components/library/MediaTable'
import { MediaTitleMenu } from '@/components/library/MediaTitleMenu'
import { PreferredMediaFolder } from '@/components/library/PreferredMediaFolder'
import { RefreshProgress } from '@/components/library/RefreshStatus'
import {
	ScopedMediaInfoProgress,
	type ScopedMediaInfoRefresh,
	useScopedMediaInfoRefresh,
} from '@/components/library/ScopedMediaInfoRefresh'
import { type EpisodeLink, SeasonEpisodeTables } from '@/components/library/SeasonEpisodeTables'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { TvdbLanguageFeedback, TvdbLanguageSelect, useTvdbLanguageSettings } from '@/components/library/TvdbLanguageSelect'
import { FileAssociation } from '@/components/library/folderTreeCells'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { EpisodeTorrentEvidence } from '@/components/library/mediaEvidence'
import {
	CompactStatusIcon,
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
import { indexedFileSize } from '@/lib/libraryFileSize'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaKind, MediaTitle, MediaTitleDetail, MediaTitlesResponse, ShowFilesystemRefreshResult } from '@/types/library-media'
import {
	Button,
	Chip,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownSection,
	DropdownTrigger,
	type Selection,
	Spinner,
} from '@heroui/react'
import {
	IconArrowLeft,
	IconBroadcast,
	IconCalendarTime,
	IconChevronDown,
	IconDots,
	IconExternalLink,
	IconFileInfo,
	IconFlag,
	IconFolderOpen,
	IconFolderSymlink,
	IconHelpCircle,
	IconLink,
	IconMovie,
	IconRefresh,
	IconTrash,
	type TablerIcon,
} from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'

const libraryPath: Record<MediaKind, string> = { movie: '/library/movies', show: '/library/tv' }
const libraryLabel: Record<MediaKind, string> = { movie: 'Movies', show: 'TV Shows' }
const libraryFilterLabel: Record<MediaKind, string> = { movie: 'Filter movies', show: 'Filter TV shows' }
const libraryTableId: Record<MediaKind, string> = { movie: 'movies', show: 'tv-shows' }
const rootPath: Record<MediaKind, string> = { movie: '/movies', show: '/tvshows' }
const matchFilters = [
	{ status: 'unmatched', label: 'Unmatched' },
	{ status: 'needs-review', label: 'Needs review' },
] as const
type MatchFilter = (typeof matchFilters)[number]['status'] | null
const showStatuses = {
	continuing: { label: 'Running', color: 'success', icon: IconBroadcast },
	ended: { label: 'Completed', color: 'default', icon: IconFlag },
	upcoming: { label: 'Upcoming', color: 'primary', icon: IconCalendarTime },
} as const
const showStatusFilterItems = { all: { label: 'All statuses' }, ...showStatuses }
type ShowStatusFilter = keyof typeof showStatusFilterItems
type ShowStatusCounts = Record<ShowStatusFilter, number>
type ShowFilterCounts = Record<NonNullable<MatchFilter> | 'missing', number> & { statuses: ShowStatusCounts }

function isMatchFilter(value: unknown): value is MatchFilter {
	return value === null || matchFilters.some(({ status }) => status === value)
}

function hasMissingEpisodes(title: MediaTitle) {
	return (title.missingEpisodeCount ?? 0) > 0
}

function isShowStatusFilter(value: unknown): value is ShowStatusFilter {
	return typeof value === 'string' && Object.prototype.hasOwnProperty.call(showStatusFilterItems, value)
}

function matchesShowStatus(title: MediaTitle, selectedStatus: ShowStatusFilter) {
	return selectedStatus === 'all' || title.showStatus === selectedStatus
}

function showFilterCounts(
	titles: MediaTitle[],
	selectedMatch: MatchFilter,
	onlyMissingEpisodes: boolean,
	selectedStatus: ShowStatusFilter
): ShowFilterCounts {
	const counts = { unmatched: 0, 'needs-review': 0, missing: 0, statuses: { all: 0, continuing: 0, ended: 0, upcoming: 0 } }
	for (const title of titles) {
		const missing = hasMissingEpisodes(title)
		const { matchStatus, showStatus } = title
		const matchesMetadata = selectedMatch === null || matchStatus === selectedMatch
		const matchesMissing = !onlyMissingEpisodes || missing
		const matchesStatus = matchesShowStatus(title, selectedStatus)
		const statusScope = Number(matchesMetadata && matchesMissing)
		counts.statuses.all += statusScope
		if (showStatus && showStatus !== 'unknown') {
			counts.statuses[showStatus] += statusScope
		}
		counts.missing += Number(matchesStatus && matchesMetadata && missing)
		if (matchStatus !== 'matched') {
			counts[matchStatus] += Number(matchesStatus && matchesMissing)
		}
	}
	return counts
}

function FilterCount({ count }: { count?: string }) {
	return count === undefined ? null : (
		<span aria-hidden="true" className="text-tiny tabular-nums">
			{count}
		</span>
	)
}

function ShowStatusDropdown({
	value,
	counts,
	onChange,
}: { value: ShowStatusFilter; counts?: ShowStatusCounts; onChange: (value: ShowStatusFilter) => void }) {
	const selected = value !== 'all'
	return (
		<Dropdown classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					size="sm"
					variant="flat"
					color={selected ? 'primary' : 'default'}
					aria-label="Filter by series status"
					className="qwb-collection-control"
					aria-description={selected ? `${showStatusFilterItems[value].label} selected` : undefined}
					endContent={<IconChevronDown size={14} aria-hidden={true} />}
				>
					{selected ? showStatusFilterItems[value].label : 'Status'}
					{selected && <FilterCount count={counts?.[value].toLocaleString()} />}
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label="Series status filters"
				selectionMode="single"
				disallowEmptySelection={true}
				selectedKeys={[value]}
				onSelectionChange={(keys) => {
					const next = keys === 'all' ? undefined : keys.values().next().value
					if (isShowStatusFilter(next)) {
						onChange(next)
					}
				}}
			>
				{(Object.keys(showStatusFilterItems) as ShowStatusFilter[]).map((status) => {
					const count = counts?.[status].toLocaleString()
					return (
						<DropdownItem
							key={status}
							aria-description={count && `${count} matching TV shows`}
							endContent={<FilterCount count={count} />}
						>
							{showStatusFilterItems[status].label}
						</DropdownItem>
					)
				})}
			</DropdownMenu>
		</Dropdown>
	)
}

function MetadataMatchFilters({
	kind,
	titles,
	showCounts,
	value,
	onChange,
}: {
	kind: MediaKind
	titles?: MediaTitle[]
	showCounts?: ShowFilterCounts
	value: MatchFilter
	onChange: (value: MatchFilter) => void
}) {
	const reviewCount = kind === 'movie' ? titles?.filter((title) => title.matchStatus === 'needs-review').length : undefined
	const countLabel = kind === 'show' ? 'matching TV shows' : 'in the movie review queue'
	return (
		<fieldset className="flex min-w-0 flex-wrap gap-2">
			<legend className="sr-only">Metadata match filters</legend>
			{matchFilters.map(({ status, label }) => {
				const count = (showCounts?.[status] ?? (status === 'needs-review' ? reviewCount : undefined))?.toLocaleString()
				return (
					<Button
						key={status}
						size="sm"
						variant="flat"
						className="qwb-collection-control"
						aria-pressed={value === status}
						aria-description={count && `${count} ${countLabel}`}
						color={value === status ? 'primary' : 'default'}
						onPress={() => onChange(value === status ? null : status)}
					>
						{label}
						<FilterCount count={count} />
					</Button>
				)
			})}
		</fieldset>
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
		compact: { span: 'full' },
		sort: (row) => row.title,
		cell: (row) => {
			const folder = displayFolder(row)
			return (
				<div className="flex w-0 min-w-full items-center gap-3">
					<MediaPoster kind={row.kind} url={row.matchStatus === 'matched' ? row.metadata?.posterUrl : undefined} />
					<div className="min-w-0 flex-1">
						<Link
							className="font-medium text-primary hover:underline"
							to={`${libraryPath[row.kind]}/${encodeURIComponent(row.key)}`}
						>
							{row.title}
						</Link>
						<p className="truncate text-tiny text-default-600" title={folder}>
							{folder}
						</p>
					</div>
				</div>
			)
		},
	},
	{ key: 'year', label: 'Year', virtualWidth: 52, compact: { showLabel: true }, sort: (row) => row.year, cell: (row) => row.year ?? '—' },
	{
		key: 'match',
		label: 'Metadata',
		virtualWidth: 80,
		compact: { span: 'three-quarters', showLabel: true },
		sort: (row) => row.matchStatus,
		cell: (row) => <MetadataMatchStatus status={row.matchStatus} compact={true} />,
	},
	{
		key: 'files',
		label: 'Files',
		virtualWidth: 54,
		compact: { showLabel: true },
		sort: (row) => row.fileCount,
		cell: (row) => row.fileCount.toLocaleString(),
	},
	{
		key: 'total-size',
		label: 'Total size',
		virtualWidth: 82,
		compact: { span: 'three-quarters', showLabel: true },
		sort: (row) => row.totalFileSize ?? null,
		cell: (row) => (
			<span className="whitespace-nowrap tabular-nums">{row.totalFileSize === undefined ? '—' : prettyBytes(row.totalFileSize)}</span>
		),
	},
	{
		key: 'local',
		label: 'Local file',
		virtualWidth: 81,
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.localStatus,
		cell: (row) => <LocalFileStatus status={row.localStatus} stale={row.localEvidenceStale} compact={true} />,
	},
	{
		key: 'torrent',
		label: 'Torrent',
		virtualWidth: 72,
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.torrentStatus,
		cell: (row) => <MediaTorrentStatusChip status={row.torrentStatus} stale={row.torrentEvidenceStale} compact={true} />,
	},
]

function showStatusPresentation(status: MediaTitle['showStatus']) {
	return status && status !== 'unknown' ? showStatuses[status] : undefined
}

const showColumns: MediaColumn<MediaTitle>[] = [
	...titleColumns,
	{
		key: 'episodes',
		label: 'Episodes',
		virtualWidth: 82,
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.episodeCount ?? null,
		cell: (row) => row.episodeCount?.toLocaleString() ?? '—',
	},
	{
		key: 'missing',
		label: 'Missing',
		virtualWidth: 74,
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.missingEpisodeCount ?? null,
		cell: (row) => row.missingEpisodeCount?.toLocaleString() ?? '—',
	},
	{
		key: 'show-status',
		label: 'Status',
		virtualWidth: 66,
		compact: { span: 'half', showLabel: true },
		sort: ({ showStatus }) => showStatusPresentation(showStatus)?.label ?? null,
		cell: ({ showStatus, showStatusStale }) => {
			const status = showStatusPresentation(showStatus)
			return status ? (
				<CompactStatusIcon icon={status.icon} label={status.label} color={status.color} stale={showStatusStale} />
			) : (
				<CompactStatusIcon icon={IconHelpCircle} label="TVDB status unavailable in cached metadata" />
			)
		},
	},
	{
		key: 'next-air-date',
		label: 'Next air date',
		virtualWidth: 112,
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.nextAirDate ?? null,
		cell: ({ nextAirDate }) =>
			nextAirDate ? (
				<time className="whitespace-nowrap" dateTime={nextAirDate}>
					{formatAirDate(nextAirDate)}
				</time>
			) : (
				'—'
			),
	},
]

function libraryTitleColumns(kind: MediaKind, reviewButton: (title: MediaTitle) => ReactNode): MediaColumn<MediaTitle>[] {
	if (kind === 'show') {
		return showColumns
	}
	return titleColumns.map((column) =>
		column.key === 'match'
			? {
					...column,
					virtualWidth: 116,
					cell: (title) => (title.matchStatus === 'needs-review' ? reviewButton(title) : column.cell(title)),
				}
			: column
	)
}

const fileColumns: MediaColumn<LibraryFile>[] = [
	{
		key: 'file',
		label: 'File',
		rowHeader: true,
		compact: { span: 'full' },
		sort: (file) => file.path,
		cell: (file) => (
			<div className="qwb-film-file-identity">
				<IconMovie size={19} aria-hidden={true} />
				<div className="min-w-0">
					<span className="sr-only">{folderLocation(file)}</span>
					<span aria-hidden={true} className="qwb-film-file-name" title={folderLocation(file)}>
						{file.path.slice(file.path.lastIndexOf('/') + 1)}
					</span>
					<p className="qwb-film-file-meta">
						{prettyBytes(file.size)} · {formatAirDate(file.modifiedAt.slice(0, 10))}
						{file.stale ? ' · Last known file' : ''}
					</p>
					<MediaFileTags tags={file.mediaInfo} />
				</div>
			</div>
		),
	},
	{
		key: 'size',
		label: 'Size',
		compact: { span: 'half', showLabel: true },
		sort: (file) => file.size,
		cell: (file) => <span className="qwb-film-file-size">{prettyBytes(file.size)}</span>,
	},
	{
		key: 'torrent',
		label: 'Torrent association',
		compact: { span: 'half', showLabel: true },
		sort: (file) => file.association,
		cell: (file) => (
			<div className="qwb-film-file-association">
				<FileAssociation file={file} />
			</div>
		),
	},
]

function MovieFiles({ detail, canSearch, onFilesChanged }: { detail: MediaTitleDetail; canSearch: boolean; onFilesChanged: () => void }) {
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const torrents = detail.files.flatMap(({ torrents }) => torrents)
	const columns: MediaColumn<LibraryFile>[] = [
		...fileColumns,
		{
			key: 'actions',
			label: 'Actions',
			compact: { span: 'full' },
			cell: (file) => (
				<div className="qwb-film-file-actions">
					<MediaInfoButton
						target={{ kind: 'file', root: file.root, path: file.path }}
						fileName={file.path.slice(file.path.lastIndexOf('/') + 1)}
						onSaved={onFilesChanged}
					/>
					{canSearch && (
						<TrackerSearchButton
							target={{ kind: 'file', root: file.root, path: file.path }}
							label={folderLocation(file)}
							className="qwb-film-search"
							buttonLabel="Search file"
						/>
					)}
					<Button
						size="sm"
						color="danger"
						variant="bordered"
						startContent={<IconTrash size={16} aria-hidden={true} />}
						aria-label={`Delete indexed file ${folderLocation(file)}`}
						onPress={() => setFileToDelete(file)}
					>
						Delete file
					</Button>
				</div>
			),
		},
	]
	return (
		<>
			<section className="qwb-detail-section qwb-film-files" aria-labelledby="movie-files">
				<h2 id="movie-files">Files · {prettyBytes(indexedFileSize(detail.files))}</h2>
				<MediaTable
					tableId={`movie-${detail.title.key}-files`}
					label="Movie files"
					fillColumn="file"
					compactCards={true}
					paginate={false}
					columns={columns}
					rows={detail.files}
					rowKey={(file) => `${file.root}/${file.path}`}
					searchLabel="Filter movie files"
					searchFields={(file) => [file.path, file.association, ...file.torrents.map((torrent) => torrent.name)]}
					initialSort={{ column: 'file', direction: 'ascending' }}
					emptyContent="No local movie files found."
				/>
			</section>
			{torrents.length > 0 && (
				<section className="qwb-detail-section" aria-labelledby="movie-torrents">
					<h2 id="movie-torrents">Linked torrents</h2>
					<div className="qwb-episode-evidence">
						<EpisodeTorrentEvidence
							torrents={torrents}
							stale={detail.title.torrentEvidenceStale}
							showProgress={true}
							label="Movie torrents"
						/>
					</div>
				</section>
			)}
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
	const [showStatus, setShowStatus] = useLibraryTablePreference<ShowStatusFilter>(
		kind === 'show' ? tableId : undefined,
		'showStatus',
		'all',
		isShowStatusFilter
	)
	const filterMissingEpisodes = kind === 'show' && onlyMissingEpisodes
	function matchesFilters(title: MediaTitle) {
		return (
			(matchFilter === null || title.matchStatus === matchFilter) &&
			(!filterMissingEpisodes || hasMissingEpisodes(title)) &&
			matchesShowStatus(title, showStatus) &&
			matchesAvailability(title, availability)
		)
	}
	return {
		tableId,
		matchFilter,
		setMatchFilter,
		availability,
		setAvailability,
		onlyMissingEpisodes,
		setOnlyMissingEpisodes,
		showStatus,
		setShowStatus,
		matchesFilters,
	}
}

function TitlePosterCard({ title, actions }: { title: MediaTitle; actions?: ReactNode }) {
	const provider = title.metadata ? (title.kind === 'movie' ? 'TMDB' : 'TVDB') : null
	const reason = movieMatchReviewReason(title)
	return (
		<LibraryPosterCard
			kind={title.kind}
			title={title.title}
			posterUrl={title.matchStatus === 'matched' ? title.metadata?.posterUrl : undefined}
			to={`${libraryPath[title.kind]}/${encodeURIComponent(title.key)}`}
			subtitle={[title.year, provider].filter(Boolean).join(' · ')}
			actions={actions}
		>
			<div className="flex flex-wrap gap-1">
				<LocalFileStatus status={title.localStatus} stale={title.localEvidenceStale} />
				<MediaTorrentStatusChip status={title.torrentStatus} stale={title.torrentEvidenceStale} />
				{title.matchStatus !== 'matched' && <MetadataMatchStatus status={title.matchStatus} />}
			</div>
			{title.totalFileSize !== undefined && <p className="text-tiny tabular-nums">{prettyBytes(title.totalFileSize)}</p>}
			{title.kind === 'show' && title.missingEpisodeCount !== undefined && (
				<p className="text-tiny text-default-600">{title.missingEpisodeCount.toLocaleString()} missing episodes</p>
			)}
			{reason && <p className="text-tiny text-default-600">{reason}</p>}
		</LibraryPosterCard>
	)
}

const nextEpisodeFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

function TitleCollectionRow({ title, action }: { title: MediaTitle; action?: ReactNode }) {
	const airing = showStatusPresentation(title.showStatus)
	const missing = title.missingEpisodeCount ?? 0
	return (
		<CollectionListRow
			title={title.title}
			to={`${libraryPath[title.kind]}/${encodeURIComponent(title.key)}`}
			artwork={<MediaPoster kind={title.kind} url={title.metadata?.posterUrl} />}
			description={
				[
					title.year,
					title.episodeCount === undefined ? undefined : `${title.episodeCount.toLocaleString()} episodes`,
					title.totalFileSize === undefined ? undefined : prettyBytes(title.totalFileSize),
				]
					.filter(Boolean)
					.join(' · ') || displayFolder(title)
			}
			status={
				<>
					{airing && (
						<Chip size="sm" variant="flat" color={title.showStatusStale ? 'warning' : airing.color}>
							{airing.label}
						</Chip>
					)}
					{missing > 0 ? (
						<Chip size="sm" variant="flat" color="warning">
							{missing.toLocaleString()} missing
						</Chip>
					) : (
						<LocalFileStatus status={title.localStatus} stale={title.localEvidenceStale} />
					)}
					{title.nextAirDate && (
						<Chip size="sm" variant="flat">
							<time dateTime={title.nextAirDate}>{nextEpisodeFormat.format(new Date(`${title.nextAirDate}T00:00:00Z`))}</time>
						</Chip>
					)}
					{title.matchStatus !== 'matched' && !action && <MetadataMatchStatus status={title.matchStatus} />}
					{(title.torrentStatus === 'queued' || title.torrentStatus === 'downloading') && (
						<MediaTorrentStatusChip status={title.torrentStatus} stale={title.torrentEvidenceStale} />
					)}
				</>
			}
			actions={action}
		/>
	)
}

function useMediaTableSelection(titles: MediaTitle[] = []) {
	const [keys, setKeys] = useState<Set<string>>(() => new Set())
	function onChange(selection: Selection, pageKeys: (string | number)[]) {
		setKeys((previous) => {
			const next = new Set(previous)
			for (const key of pageKeys) {
				next.delete(String(key))
			}
			for (const key of selection === 'all' ? pageKeys : selection) {
				next.add(String(key))
			}
			return next
		})
	}
	function update(updatedKeys: ReadonlyMap<string, string | null>) {
		setKeys((previous) => {
			const next = new Set<string>()
			for (const key of previous) {
				const updatedKey = updatedKeys.has(key) ? updatedKeys.get(key) : key
				if (updatedKey) {
					next.add(updatedKey)
				}
			}
			return next
		})
	}
	return {
		selected: titles.filter(({ key }) => keys.has(key)),
		rowSelection: { keys, onChange, isSelectable: () => true },
		update,
		clear: () => setKeys(new Set()),
	}
}

function LibrarySelectionMode({
	compact,
	visible,
	active,
	onChange,
}: { compact: boolean; visible: boolean; active: boolean; onChange: (value: boolean) => void }) {
	if (!(compact && visible)) {
		return null
	}
	return (
		<Button
			size="sm"
			variant="flat"
			className="qwb-collection-control self-stretch justify-start"
			aria-pressed={active}
			startContent={<IconDots size={17} aria-hidden={true} />}
			onPress={() => onChange(!active)}
		>
			{active ? 'Done selecting' : 'Select & manage'}
		</Button>
	)
}

export function LibraryMediaPage({ kind }: { kind: MediaKind }) {
	const compact = useCollectionListLayout()
	const [managing, setManaging] = useState(false)
	const [revision, setRevision] = useState(0)
	const [menuKey, setMenuKey] = useState<string>()
	const [matchTitle, setMatchTitle] = useState<MediaTitle>()
	const {
		tableId,
		matchFilter,
		setMatchFilter,
		availability,
		setAvailability,
		onlyMissingEpisodes,
		setOnlyMissingEpisodes,
		showStatus,
		setShowStatus,
		matchesFilters,
	} = useLibraryMediaFilters(kind)
	const [presentation, setPresentation] = useLibraryPresentation(tableId)
	const { saveState, save } = useMediaMatch((_detail, originalKey) => {
		setMatchTitle((current) => (current?.key === originalKey ? undefined : current))
		setRevision((value) => value + 1)
	})
	const capabilities = useLibraryCapabilities()
	const { revision: refreshRevision } = useLibraryRefreshes()
	const provider = kind === 'movie' ? 'tmdb' : 'tvdb'
	const path = kind === 'show' ? `titles?kind=show&today=${localDateKey()}` : 'titles?kind=movie'
	const { data, error, loading } = useLibraryMedia<MediaTitlesResponse>(path, revision + refreshRevision)
	const selection = useMediaTableSelection(data?.titles)
	const label = libraryLabel[kind]
	const canMatch = capabilities.status ? capabilities[provider] : data?.providers[provider] === true
	const rows = (data?.titles ?? []).filter(matchesFilters)
	function refreshTitles(updatedKeys: ReadonlyMap<string, string | null>) {
		selection.update(updatedKeys)
		setRevision((value) => value + 1)
	}
	function openMatch(title: MediaTitle) {
		setMenuKey(undefined)
		setMatchTitle(title)
	}
	function reviewMatchButton(title: MediaTitle, short = false) {
		return (title.kind === 'movie' || short) && title.matchStatus === 'needs-review' ? (
			<Button
				size="sm"
				color="primary"
				variant="flat"
				isDisabled={!canMatch}
				aria-label={`Review match for ${title.title}`}
				className={short ? 'qwb-release-find' : undefined}
				startContent={short && <IconLink size={16} aria-hidden={true} />}
				onPress={() => openMatch(title)}
			>
				{short ? 'Review' : 'Review match'}
			</Button>
		) : null
	}
	function matchActions(title: MediaTitle) {
		return canMatch ? (
			<div className="flex flex-wrap items-center gap-1">
				{reviewMatchButton(title)}
				<MediaTitleMenu
					title={title}
					isOpen={menuKey === title.key}
					onOpenChange={(open) => {
						setMenuKey((current) => (open ? title.key : current === title.key ? undefined : current))
					}}
					onMatch={() => openMatch(title)}
				/>
			</div>
		) : null
	}
	function openRowMatch(title: MediaTitle, event: MouseEvent<HTMLElement>) {
		event.preventDefault()
		openMatch(title)
	}
	const columns = libraryTitleColumns(kind, reviewMatchButton)

	return (
		<LibraryTablePage
			label={`${label} library`}
			title={label}
			description={data ? `${data.titles.length.toLocaleString()} ${kind === 'show' ? 'series' : 'titles'}` : undefined}
		>
			<MediaError message={error} />
			{!matchTitle && <MediaMatchSaveNotice saveState={saveState} />}
			<ProviderFeedback state={data} provider={provider} />
			<MediaTable
				key={kind}
				fillViewport={true}
				allowAllRows={true}
				fillColumn="title"
				compactCards={true}
				renderCompactRow={(title) => <TitleCollectionRow title={title} action={reviewMatchButton(title, true)} />}
				renderCard={
					presentation === 'posters' ? (title) => <TitlePosterCard title={title} actions={matchActions(title)} /> : undefined
				}
				tableId={tableId}
				label={label}
				columns={columns}
				rows={rows}
				rowKey={(row) => row.key}
				rowSelection={!compact || managing ? selection.rowSelection : undefined}
				searchLabel={libraryFilterLabel[kind]}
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
				pageResetKey={showStatus}
				emptyContent={error ? 'Media titles unavailable.' : 'No titles match the current filters.'}
				onRowContextMenu={canMatch ? openRowMatch : undefined}
				belowRows={
					<LibrarySelectionMode compact={compact} visible={presentation === 'table'} active={managing} onChange={setManaging} />
				}
				controls={(filterRowsBySearch) => {
					const counts =
						kind === 'show' && data
							? showFilterCounts(filterRowsBySearch(data.titles), matchFilter, onlyMissingEpisodes, showStatus)
							: undefined
					const missing = counts?.missing.toLocaleString()
					return (
						<div className="qwb-collection-filters flex flex-wrap items-center gap-2">
							<MetadataMatchFilters
								kind={kind}
								titles={data?.titles}
								showCounts={counts}
								value={matchFilter}
								onChange={setMatchFilter}
							/>
							{kind === 'show' ? (
								<Button
									size="sm"
									variant="flat"
									aria-pressed={onlyMissingEpisodes}
									className="qwb-collection-control"
									aria-description={missing && `${missing} matching TV shows`}
									color={onlyMissingEpisodes ? 'primary' : 'default'}
									onPress={() => setOnlyMissingEpisodes(!onlyMissingEpisodes)}
								>
									Missing episodes
									<FilterCount count={missing} />
								</Button>
							) : (
								<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
							)}
							{kind === 'show' && (
								<ShowStatusDropdown value={showStatus} counts={counts?.statuses} onChange={setShowStatus} />
							)}
							<LibraryPresentationSwitch value={presentation} onChange={setPresentation} />
							<MediaBatchActions
								kind={kind}
								titles={selection.selected}
								visible={presentation === 'table'}
								canMatch={canMatch}
								onClear={selection.clear}
								onSettled={refreshTitles}
							/>
						</div>
					)
				}}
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
	icon: TablerIcon
	href?: string
	onPress?: () => void
	pending?: boolean
	disabled?: boolean
	danger?: boolean
}

function TitleActionsMenu({ actions, menuLabel, compact = false }: { actions: TitleAction[]; menuLabel: string; compact?: boolean }) {
	const disabledKeys = actions.filter((action) => action.pending || action.disabled).map((action) => action.key)
	const pending = actions.some((action) => action.pending)
	const regular = actions.filter((action) => !action.danger)
	const destructive = actions.filter((action) => action.danger)
	const sections = [
		{ key: 'regular', actions: regular, showDivider: destructive.length > 0 },
		{ key: 'destructive', actions: destructive, showDivider: false },
	].filter((section) => section.actions.length > 0)

	function menuItem({ icon: Icon, ...action }: TitleAction) {
		return (
			<DropdownItem
				key={action.key}
				className="min-h-11"
				color={action.danger ? 'danger' : 'default'}
				description={action.pending ? 'In progress' : undefined}
				startContent={<Icon aria-hidden={true} stroke={1.75} className="size-4 shrink-0 opacity-80" />}
				href={action.href}
				target={action.href ? '_blank' : undefined}
				rel={action.href ? 'noreferrer' : undefined}
				onPress={action.onPress}
			>
				{action.label}
			</DropdownItem>
		)
	}

	return (
		<Dropdown placement="bottom-start" classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					size="sm"
					variant="flat"
					className={compact ? 'qwb-contextual-tool' : 'qwb-glass-control'}
					isIconOnly={compact}
					aria-label={compact ? 'Actions' : undefined}
					aria-busy={pending}
					startContent={!compact && <IconDots aria-hidden={true} size={16} />}
					endContent={
						pending ? <Spinner size="sm" aria-hidden={true} /> : !compact && <IconChevronDown aria-hidden={true} size={16} />
					}
				>
					{compact ? !pending && <IconDots size={20} aria-hidden={true} /> : 'Actions'}
				</Button>
			</DropdownTrigger>
			<DropdownMenu aria-label={menuLabel} disabledKeys={disabledKeys}>
				{sections.map(({ key, actions, showDivider }) => (
					<DropdownSection key={key} showDivider={showDivider}>
						{actions.map(menuItem)}
					</DropdownSection>
				))}
			</DropdownMenu>
		</Dropdown>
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

function TitleRefreshFeedback({
	refresh,
	activity,
	message,
}: { refresh: ReturnType<typeof useTitleRefresh>; activity: string; message: string }) {
	return (
		<>
			{refresh.pending && <RefreshProgress label={activity} />}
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
	tvdbLanguage?: ReturnType<typeof useTvdbLanguageSettings>
	onChanged: () => void
	onSetFolder?: () => void
	onMetadataRefreshed: () => void
	onMatch: () => void
	onDelete: () => void
}

function useTitleActions(
	{ title, canMatch, mediaInfo, onChanged, onSetFolder, onMetadataRefreshed, onMatch, onDelete }: MediaTitleActionProps,
	scanPending: boolean,
	contextual: boolean
) {
	const files = useTitleRefresh(title.key, 'filesystem', onChanged)
	const metadata = useTitleRefresh(title.key, 'metadata', onMetadataRefreshed)
	const href = providerUrl(title)

	const actions: TitleAction[] = []
	if (href) {
		actions.push({ key: 'provider', href, icon: IconExternalLink, label: title.kind === 'movie' ? 'View on TMDB' : 'View on TVDB' })
	}
	if (title.folder || title.preferredFolder || title.observedFolders?.some(Boolean)) {
		actions.push({
			key: 'files',
			icon: IconFolderOpen,
			label: `Refresh ${title.kind} files`,
			onPress: files.run,
			pending: files.pending,
		})
	}
	if (mediaInfo) {
		actions.push({
			key: 'mediainfo',
			icon: IconFileInfo,
			label: 'Scan MediaInfo',
			onPress: () => mediaInfo.start({ showKey: title.key }, title.title),
			pending: scanPending,
			disabled: mediaInfo.pending,
		})
	}
	if (onSetFolder) {
		actions.push({ key: 'download-folder', icon: IconFolderSymlink, label: 'Set download folder', onPress: onSetFolder })
	}
	if ((title.kind === 'movie' || contextual) && canMatch && title.metadata) {
		actions.push({ key: 'metadata', icon: IconRefresh, label: 'Refresh metadata', onPress: metadata.run, pending: metadata.pending })
	}
	if (canMatch) {
		actions.push({ key: 'match', icon: IconLink, label: title.metadata ? 'Change match' : 'Match title', onPress: onMatch })
	}
	actions.push({ key: 'delete', icon: IconTrash, label: `Delete ${title.kind}`, onPress: onDelete, danger: true })
	return { actions, files, href, metadata }
}

function TitleLanguageControls({
	language,
	metadata,
	contextual,
}: {
	language: NonNullable<MediaTitleActionProps['tvdbLanguage']>
	metadata: ReturnType<typeof useTitleRefresh>
	contextual: boolean
}) {
	return (
		<>
			<div className="qwb-detail-secondary-actions">
				<TvdbLanguageSelect {...language} disabled={metadata.pending} />
				{!contextual && (
					<Button
						size="sm"
						variant="flat"
						className="qwb-glass-control"
						aria-busy={metadata.pending}
						isDisabled={language.saving}
						isLoading={metadata.pending}
						startContent={!metadata.pending && <IconRefresh size={16} aria-hidden={true} />}
						onPress={metadata.run}
					>
						Refresh metadata
					</Button>
				)}
			</div>
			<TvdbLanguageFeedback {...language} />
		</>
	)
}

function MediaTitleDetails({
	detail,
	metadataRevision,
	episodeLink,
	seasonMetadata,
	...props
}: MediaTitleActionProps & {
	detail: MediaTitleDetail
	metadataRevision: number
	episodeLink?: EpisodeLink
	seasonMetadata?: { disabled: boolean; onRefreshed: () => void }
}) {
	const { title, canSearch, mediaInfo, tvdbLanguage } = props
	const phoneTools = useHasContextualHeader()
	const show = title.kind === 'show'
	const contextual = show && phoneTools
	const job = mediaInfo?.job
	const showJob = job?.scope.season === undefined && job?.scope.episodeId === undefined ? job : undefined
	const { actions, files, href, metadata } = useTitleActions(props, Boolean(showJob && mediaInfo?.pending), contextual)
	const kindLabel = { show: 'TV show', movie: 'Movie' }[title.kind]
	const menu = <TitleActionsMenu actions={actions} menuLabel={`${kindLabel} actions`} compact={contextual} />
	const primary = (
		<>
			{!href && <MetadataMatchStatus status={title.matchStatus} />}
			{canSearch && title.metadata && (
				<TrackerSearchButton
					target={show ? { kind: 'show', showKey: title.key } : { kind: 'movie', tmdbId: title.metadata.id, movieKey: title.key }}
					label={title.title}
					className="qwb-media-accent max-sm:min-h-11"
				/>
			)}
			{!contextual && menu}
			{showJob && (
				<div className="basis-full">
					<ScopedMediaInfoProgress job={showJob} />
				</div>
			)}
			<TitleRefreshFeedback
				refresh={files}
				activity={`Refreshing ${show ? 'TV show' : 'movie'} files`}
				message={`${kindLabel} files refreshed.`}
			/>
			<TitleRefreshFeedback refresh={metadata} activity="Refreshing metadata" message="Metadata refreshed." />
		</>
	)
	const settings = tvdbLanguage && <TitleLanguageControls language={tvdbLanguage} metadata={metadata} contextual={contextual} />
	return (
		<MediaDetailLayout
			inspector={
				<MediaDetailsHeader
					detail={detail}
					metadataRevision={metadataRevision}
					folder={displayFolder(title)}
					breadcrumb={
						!contextual && (
							<Link to={libraryPath[title.kind]} aria-label={`Back to ${libraryLabel[title.kind]}`}>
								<IconArrowLeft size={16} aria-hidden={true} />
								{libraryLabel[title.kind]}
							</Link>
						)
					}
					actions={primary}
					settings={settings}
				/>
			}
		>
			<TrackerAvailability available={canSearch} />
			{show ? (
				<SeasonEpisodeTables
					detail={detail}
					canSearch={canSearch}
					episodeLink={episodeLink}
					mediaInfo={mediaInfo}
					metadataRefresh={seasonMetadata}
					onFilesDeleted={props.onChanged}
					onMediaInfoSaved={props.onChanged}
					headerActions={contextual ? menu : undefined}
				/>
			) : (
				<MovieFiles detail={detail} canSearch={canSearch} onFilesChanged={props.onChanged} />
			)}
		</MediaDetailLayout>
	)
}

function TitleContent({
	detail,
	episodeLink,
	onMatched,
	onChanged,
	onDeleted,
}: {
	detail: MediaTitleDetail
	episodeLink?: EpisodeLink
	onMatched: (detail: MediaTitleDetail) => void
	onChanged: () => void
	onDeleted: () => void
}) {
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
	function metadataRefreshed() {
		setMetadataRevision((value) => value + 1)
		onChanged()
	}
	const tvdbLanguage = useTvdbLanguageSettings(title, canMatch, metadataRefreshed)
	function manualMetadataRefreshed() {
		tvdbLanguage?.clearRefreshError()
		metadataRefreshed()
	}
	const seasonMetadata = tvdbLanguage && { onRefreshed: metadataRefreshed, disabled: tvdbLanguage.saving }

	return (
		<>
			<MediaTitleDetails
				detail={detail}
				metadataRevision={metadataRevision}
				episodeLink={episodeLink}
				seasonMetadata={seasonMetadata}
				title={title}
				canMatch={canMatch}
				canSearch={canSearch}
				mediaInfo={title.kind === 'show' ? mediaInfo : undefined}
				tvdbLanguage={tvdbLanguage}
				onChanged={onChanged}
				onSetFolder={title.kind === 'show' && title.metadata ? () => setFolderOpen(true) : undefined}
				onMetadataRefreshed={manualMetadataRefreshed}
				onMatch={() => setMatchOpen(true)}
				onDelete={() => setDeleteOpen(true)}
			/>
			{!matchOpen && <MediaMatchSaveNotice saveState={saveState} />}
			{!canMatch && (
				<ProviderFeedback
					state={{ refreshing: false, providers: { tmdb: capabilities.tmdb, tvdb: capabilities.tvdb } }}
					provider={provider}
				/>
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
	const location = useLocation()
	const navigate = useNavigate()
	const [revision, setRevision] = useState(0)
	const { revision: refreshRevision } = useLibraryRefreshes()
	const { data, error, loading } = useLibraryMedia<MediaTitleDetail>(
		key ? `titles/${encodeURIComponent(key)}` : null,
		revision + refreshRevision
	)
	const episodeId = new URLSearchParams(location.search).get('episode')
	return (
		<section className="qwb-detail-page" aria-label="Media title details">
			<MediaError message={error} />
			{loading && <Spinner aria-label="Loading title" className="self-center py-4" />}
			{data && (
				<TitleContent
					key={data.title.key}
					detail={data}
					episodeLink={episodeId ? { id: episodeId, navigationKey: location.key } : undefined}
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
