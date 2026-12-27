import { useLibraryMediaAction } from '@/api/libraryMedia'
import { ContextualHeader } from '@/components/layout/ContextualHeader'
import { SearchInput } from '@/components/layout/SearchInput'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { indexedFileSize } from '@/lib/libraryFileSize'
import { episodeOverviewPath } from '@/lib/mediaLinks'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaEpisode, MediaTitleDetail } from '@/types/library-media'
import { Accordion, AccordionItem, Alert, Button, type Selection } from '@heroui/react'
import { IconCircleMinus, IconFileInfo, IconRefresh, IconTrash } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { EpisodeFilesDrawer } from './EpisodeFilesDrawer.tsx'
import { FolderDeleteDialog, folderLocation } from './FolderDeleteDialog.tsx'
import { MediaDetailToolbar, usePhoneEpisodeSort } from './MediaDetailsHeader.tsx'
import { MediaFileTags } from './MediaFileTags.tsx'
import { MediaInfoButton } from './MediaInfoButton.tsx'
import { type MediaColumn, MediaTable, compileMediaSearch } from './MediaTable.tsx'
import { RefreshProgress } from './RefreshStatus.tsx'
import { ScopedMediaInfoProgress, type ScopedMediaInfoRefresh } from './ScopedMediaInfoRefresh.tsx'
import { TableDisclosureButton } from './TableDisclosureButton.tsx'
import { TrackerSearchButton } from './TrackerSearchButton.tsx'
import { FileAssociationStatus } from './folderTreeCells.tsx'
import { formatAirDate, localDateKey } from './mediaDates.ts'
import { type EpisodeEvidenceTab, episodeCode, episodeColumns, episodeSearchFields, episodeTrackerColumn } from './mediaEvidence.tsx'
import {
	LocalFileStatus,
	type MediaAvailability,
	MediaAvailabilityFilter,
	isMediaAvailability,
	matchesAvailability,
} from './mediaStatus.tsx'

function episodeFileSize(episode: MediaEpisode) {
	return indexedFileSize(episode.files)
}

const episodeSizeColumn: MediaColumn<MediaEpisode> = {
	key: 'size',
	label: 'Size',
	compact: { span: 'half', showLabel: true },
	sort: episodeFileSize,
	cell: (episode) => <span className="tabular-nums">{prettyBytes(episodeFileSize(episode))}</span>,
}

function SeasonFileSize({ episodes }: { episodes: MediaEpisode[] }) {
	return (
		<span className="whitespace-nowrap text-small font-normal tabular-nums text-default-600">
			<span className="sr-only">Total file size </span>
			{prettyBytes(indexedFileSize(episodes.flatMap(({ files }) => files)))}
		</span>
	)
}

export type EpisodeLink = { id: string; navigationKey: string }

function EpisodeFileList({
	id,
	episode,
	onDelete,
	onSaved,
}: { id: string; episode: MediaEpisode; onDelete: (file: LibraryFile) => void; onSaved?: () => void }) {
	return (
		<ul
			id={id}
			aria-label={`Files for ${episodeCode(episode)}`}
			className="qwb-episode-files min-w-0 divide-y divide-divider px-3 text-small lg:ps-10"
		>
			{episode.files.map((file) => (
				<li key={folderLocation(file)} className="qwb-episode-file-row">
					<div className="min-w-0 flex-1">
						<p className="font-medium [overflow-wrap:anywhere]" title={folderLocation(file)}>
							{file.path.slice(file.path.lastIndexOf('/') + 1)}
						</p>
						<MediaFileTags tags={file.mediaInfo} />
					</div>
					<FileAssociationStatus
						association={file.association}
						stale={file.stale || episode.torrentEvidenceStale}
						incomplete={file.incompleteEvidence}
					/>
					<span className="shrink-0 whitespace-nowrap tabular-nums text-default-600">{prettyBytes(file.size)}</span>
					<div className="qwb-episode-file-actions">
						<MediaInfoButton
							target={{ kind: 'file', root: file.root, path: file.path }}
							fileName={file.path.slice(file.path.lastIndexOf('/') + 1)}
							onSaved={onSaved}
						/>
						<Button
							size="sm"
							variant="bordered"
							aria-label={`Delete indexed file ${folderLocation(file)}`}
							startContent={<IconTrash size={16} aria-hidden={true} />}
							onPress={() => onDelete(file)}
						>
							Delete file
						</Button>
					</div>
				</li>
			))}
		</ul>
	)
}

function LinkedEpisodeLabel({ children }: { children: ReactNode }) {
	const targetRef = useRef<HTMLSpanElement>(null)
	useLayoutEffect(() => {
		const target = targetRef.current
		if (!target) {
			return
		}
		target.focus({ preventScroll: true })
		target.closest('tr')?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
	}, [])
	return (
		<span
			ref={targetRef}
			tabIndex={-1}
			aria-current="true"
			data-linked-episode=""
			className="rounded-small text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
			// Keep the table's focus manager from redirecting the deep link to its first row.
			onFocus={(event) => event.stopPropagation()}
		>
			{children}
		</span>
	)
}

function showEpisodeColumns(
	show: MediaTitleDetail['title'],
	searchEnabled: boolean,
	onViewEvidence: (episode: MediaEpisode, tab: EpisodeEvidenceTab) => void,
	link: EpisodeLink | undefined,
	files: { expanded: ReadonlySet<number>; listId: (episode: MediaEpisode) => string; toggle: (episode: MediaEpisode) => void }
): MediaColumn<MediaEpisode>[] {
	const [nameColumn, ...evidenceColumns] = episodeColumns<MediaEpisode>(onViewEvidence)
	const columns: MediaColumn<MediaEpisode>[] = [
		{
			...nameColumn,
			compact: { span: 'full' },
			cell: (episode) => {
				const label = (
					<Link
						className="qwb-episode-link min-w-0"
						aria-label={`${episodeCode(episode)} ${episode.title}`}
						to={episodeOverviewPath(show.key, episode.id)}
					>
						{nameColumn.cell(episode)}
					</Link>
				)
				const expanded = files.expanded.has(episode.id)
				return (
					<div className="flex min-w-0 items-center gap-1">
						{episode.files.length > 0 ? (
							<TableDisclosureButton
								expanded={expanded}
								label={`${expanded ? 'Hide' : 'Show'} files for ${episodeCode(episode)}`}
								controls={expanded ? files.listId(episode) : undefined}
								onToggle={() => files.toggle(episode)}
							/>
						) : (
							<span className="qwb-episode-no-file w-6 shrink-0" aria-hidden={true}>
								<IconCircleMinus size={17} />
							</span>
						)}
						{link && String(episode.id) === link.id ? (
							<LinkedEpisodeLabel key={link.navigationKey}>{label}</LinkedEpisodeLabel>
						) : (
							label
						)}
					</div>
				)
			},
		},
		...evidenceColumns.map((column): MediaColumn<MediaEpisode> => ({ ...column, compact: { span: 'half', showLabel: true } })),
		episodeSizeColumn,
	]
	if (searchEnabled) {
		columns.push({ ...episodeTrackerColumn(() => show, { includePresent: true }), compact: { span: 'full' } })
	}
	return columns
}

function episodesBySeason(episodes: MediaEpisode[]) {
	const seasons = new Map<number, MediaEpisode[]>()
	for (const episode of episodes) {
		const entries = seasons.get(episode.season) ?? []
		entries.push(episode)
		seasons.set(episode.season, entries)
	}
	return seasons
}

function CompactSeasonEpisode({
	episode,
	show,
	columns,
	searchEnabled,
}: { episode: MediaEpisode; show: MediaTitleDetail['title']; columns: MediaColumn<MediaEpisode>[]; searchEnabled: boolean }) {
	const present = episode.files.length > 0
	return (
		<div className="qwb-episode-card-row">
			<div className="min-w-0">
				{columns[0].cell(episode)}
				<p className="qwb-episode-card-caption">
					{formatAirDate(episode.airDate)} · {present ? prettyBytes(episodeFileSize(episode)) : 'No local file'}
				</p>
				<div className="qwb-episode-card-tags">
					{present ? (
						columns[2].cell(episode)
					) : (
						<LocalFileStatus
							status={episode.localStatus}
							past={Boolean(episode.airDate && episode.airDate < localDateKey())}
							stale={episode.localEvidenceStale}
						/>
					)}
					{episode.torrents.length > 0 && columns[3].cell(episode)}
				</div>
			</div>
			{searchEnabled && (
				<TrackerSearchButton
					target={{ kind: 'episode', showKey: show.key, episodeId: episode.id }}
					label={`${show.title} ${episodeCode(episode)}`}
					buttonLabel="Find"
					className="qwb-season-find"
				/>
			)}
		</div>
	)
}

function SeasonMetadataRefresh({
	showKey,
	season,
	label,
	disabled,
	onRefreshed,
}: { showKey: string; season: number; label: string; disabled: boolean; onRefreshed: () => void }) {
	const refresh = useLibraryMediaAction<MediaTitleDetail>()
	async function run() {
		const path = `titles/${encodeURIComponent(showKey)}/refresh-metadata?${new URLSearchParams({ season: String(season) })}`
		if (await refresh.run(path, 'POST')) {
			onRefreshed()
		}
	}

	return (
		<>
			<Button
				size="sm"
				variant="flat"
				className="qwb-detail-command qwb-season-aux"
				aria-label={`Refresh metadata for ${label}`}
				aria-busy={refresh.pending}
				isDisabled={disabled}
				isLoading={refresh.pending}
				startContent={!refresh.pending && <IconRefresh size={16} aria-hidden={true} />}
				onPress={run}
			>
				<span>Refresh metadata</span>
			</Button>
			{refresh.pending && <RefreshProgress label={`Refreshing metadata for ${label}`} />}
			{refresh.error && <Alert color="danger" variant="flat" hideIcon={true} className="basis-full" description={refresh.error} />}
			{refresh.data && <output className="sr-only">Metadata refreshed for {label}.</output>}
		</>
	)
}

function useSpecialsDisclosure(targetSeason: number | undefined, link: EpisodeLink | undefined) {
	const [selection, select] = useState<Selection>(new Set())
	const specialsOpen = selection === 'all' || selection.has('specials')
	const linkedSpecial = targetSeason === 0 ? link?.navigationKey : undefined

	useLayoutEffect(() => {
		if (linkedSpecial !== undefined) {
			select(new Set(['specials']))
		}
	}, [linkedSpecial])

	return { selection, select, specialsOpen, visibleLink: linkedSpecial !== undefined && !specialsOpen ? undefined : link }
}

function SeasonContextualTools({
	title,
	actions,
	availability,
	setAvailability,
	ordering,
	hasEpisodes,
}: {
	title: string
	actions?: ReactNode
	availability: MediaAvailability
	setAvailability: (value: MediaAvailability) => void
	ordering: ReturnType<typeof usePhoneEpisodeSort>
	hasEpisodes: boolean
}) {
	if (!actions) {
		return null
	}
	const [sort, onSort] = ordering
	return (
		<ContextualHeader
			title={title}
			backTo="/library/tv"
			backLabel="Back to TV Shows"
			actions={
				hasEpisodes ? (
					<MediaDetailToolbar
						filter={<MediaAvailabilityFilter value={availability} onChange={setAvailability} />}
						filterActive={availability !== 'all'}
						sort={sort}
						onSort={onSort}
						actions={actions}
					/>
				) : (
					actions
				)
			}
		/>
	)
}

function EpisodeFileDeletion({ file, clear, onFilesDeleted }: { file?: LibraryFile; clear: () => void; onFilesDeleted?: () => void }) {
	return (
		file && (
			<FolderDeleteDialog
				target={{ kind: 'file', root: file.root, path: file.path }}
				onClose={clear}
				onDeleted={(deleted) => {
					if (deleted > 0) {
						onFilesDeleted?.()
					}
				}}
			/>
		)
	)
}

function unavailableEpisodeLink(link: EpisodeLink | undefined, targetId: number | undefined) {
	return link && targetId === undefined ? (
		<output className="text-small text-default-600">This episode is unavailable in the current TVDB match.</output>
	) : null
}

export function SeasonEpisodeTables({
	detail,
	canSearch,
	episodeLink,
	mediaInfo,
	metadataRefresh,
	onFilesDeleted,
	onMediaInfoSaved,
	headerActions,
}: {
	detail: MediaTitleDetail
	canSearch: boolean
	episodeLink?: EpisodeLink
	mediaInfo?: ScopedMediaInfoRefresh
	metadataRefresh?: { disabled: boolean; onRefreshed: () => void }
	onFilesDeleted?: () => void
	onMediaInfoSaved?: () => void
	headerActions?: ReactNode
}) {
	const filterId = `show-${detail.title.key}-episodes`
	const [viewed, setViewed] = useState<{ episodeId: number; tab: EpisodeEvidenceTab }>()
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())
	const fileListPrefix = useId()
	const [search, setSearch] = useLibraryTablePreference(filterId, 'search', '', (value): value is string => typeof value === 'string')
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		filterId,
		'availability',
		'all',
		isMediaAvailability
	)
	const [phoneSort, setPhoneSort] = usePhoneEpisodeSort(filterId)
	const contextualTools = (
		<SeasonContextualTools
			title={detail.title.title}
			actions={headerActions}
			availability={availability}
			setAvailability={setAvailability}
			ordering={[phoneSort, setPhoneSort]}
			hasEpisodes={detail.episodes.length > 0}
		/>
	)
	const { matches, error } = useMemo(() => compileMediaSearch(search), [search])
	const targetEpisode = episodeLink && detail.episodes.find(({ id }) => String(id) === episodeLink.id)
	const targetId = targetEpisode?.id
	const { specialsOpen, selection, select, visibleLink } = useSpecialsDisclosure(targetEpisode?.season, episodeLink)
	const unavailableEpisode = unavailableEpisodeLink(episodeLink, targetId)
	if (detail.episodes.length === 0) {
		return (
			<>
				{contextualTools}
				{unavailableEpisode ?? (
					<p className="text-small text-default-600">
						{detail.title.metadata ? 'No episodes found.' : 'Match a TVDB series to list episodes.'}
					</p>
				)}
			</>
		)
	}

	const { key: showKey, title, metadata } = detail.title
	const searchEnabled = canSearch && Boolean(metadata)
	const listId = (episode: MediaEpisode) => `${fileListPrefix}-files-${episode.id}`
	const columns = showEpisodeColumns(
		detail.title,
		searchEnabled,
		(episode, tab) => setViewed({ episodeId: episode.id, tab }),
		visibleLink,
		{ expanded, listId, toggle: toggleEpisodeFiles }
	)
	const seasons = episodesBySeason(detail.episodes)
	const regularSeasons = [...seasons].filter(([number]) => number > 0).sort(([a], [b]) => a - b)
	const specials = seasons.get(0)
	const viewedEpisode = detail.episodes.find(({ id }) => id === viewed?.episodeId)
	const episodeJobId = mediaInfo?.job?.scope.episodeId
	const drawerHasJob = episodeJobId !== undefined && episodeJobId === viewedEpisode?.id
	const jobSeason = mediaInfo?.job?.scope.season ?? detail.episodes.find(({ id }) => id === episodeJobId)?.season

	function toggleEpisodeFiles(episode: MediaEpisode) {
		setExpanded((current) => {
			const next = new Set(current)
			if (next.has(episode.id)) {
				next.delete(episode.id)
			} else {
				next.add(episode.id)
			}
			return next
		})
	}

	function seasonActions(season: number, label: string) {
		return (
			<div className="qwb-season-actions">
				{mediaInfo && (
					<Button
						size="sm"
						variant="flat"
						className="qwb-detail-command qwb-season-aux"
						aria-label={`Scan MediaInfo for ${label}`}
						isDisabled={mediaInfo.pending}
						startContent={<IconFileInfo size={16} aria-hidden={true} />}
						onPress={() => mediaInfo.start({ showKey, season }, `${title} · ${label}`)}
					>
						<span>Scan MediaInfo</span>
					</Button>
				)}
				{searchEnabled && (
					<TrackerSearchButton
						target={{ kind: 'season', showKey, season }}
						label={`${title} ${label}`}
						className="qwb-season-find"
						buttonLabel="Find pack"
					/>
				)}
				{metadataRefresh && <SeasonMetadataRefresh showKey={showKey} season={season} label={label} {...metadataRefresh} />}
			</div>
		)
	}

	function seasonProgress(season: number) {
		return !drawerHasJob && jobSeason === season ? <ScopedMediaInfoProgress job={mediaInfo?.job} /> : null
	}

	function seasonTable(number: number, label: string, episodes: MediaEpisode[]) {
		const tableId = `show-${showKey}-season-${number}`
		const visible = episodes.filter(
			(episode) =>
				episode.id === targetId ||
				(matchesAvailability(episode, availability) && (!matches || matches(episodeSearchFields(episode))))
		)
		return (
			<MediaTable
				tableId={tableId}
				paginate={false}
				label={label}
				columns={columns}
				fillColumn="episode"
				compactCards={true}
				compactAtTablet={true}
				rows={visible}
				rowKey={(episode) => episode.id}
				renderCompactRow={(episode) => (
					<CompactSeasonEpisode episode={episode} show={detail.title} columns={columns} searchEnabled={searchEnabled} />
				)}
				renderRowDetails={(episode) =>
					episode.files.length > 0 && expanded.has(episode.id) ? (
						<EpisodeFileList id={listId(episode)} episode={episode} onDelete={setFileToDelete} onSaved={onMediaInfoSaved} />
					) : null
				}
				initialSort={{ column: 'episode', direction: 'ascending' }}
				sharedSort={headerActions ? { descriptor: phoneSort, onSortChange: setPhoneSort } : undefined}
				emptyContent={error ? null : 'No episodes match the current filters.'}
			/>
		)
	}

	return (
		<section
			aria-label="Episodes"
			data-contextual={headerActions ? '' : undefined}
			className="qwb-episode-seasons flex min-w-0 flex-col gap-5 [&_tr:has([data-linked-episode])]:bg-primary/10"
		>
			{contextualTools}
			<div className="qwb-episode-filterbar">
				<SearchInput label="Filter episodes" value={search} error={error} onChange={setSearch} />
				{!headerActions && <MediaAvailabilityFilter value={availability} onChange={setAvailability} />}
			</div>
			{unavailableEpisode}
			{regularSeasons.map(([number, episodes]) => {
				const label = `Season ${number}`
				return (
					<section className="qwb-detail-section" key={number}>
						<div className="qwb-season-heading">
							<div className="flex items-baseline gap-3">
								<h2 className="text-lg font-semibold">{label}</h2>
								<SeasonFileSize episodes={episodes} />
							</div>
							{seasonActions(number, label)}
						</div>
						{seasonProgress(number)}
						{seasonTable(number, label, episodes)}
					</section>
				)
			})}
			{specials && (
				<>
					{seasonProgress(0)}
					<Accordion
						className="min-w-0 rounded-medium border border-divider px-3"
						disableAnimation={true}
						keepContentMounted={true}
						isCompact={true}
						selectedKeys={selection}
						onSelectionChange={select}
					>
						<AccordionItem
							key="specials"
							title={
								<span className="flex items-baseline gap-3">
									<span>Specials</span>
									<SeasonFileSize episodes={specials} />
								</span>
							}
							classNames={{ title: 'text-lg font-semibold', content: '[&:not([data-open])]:hidden' }}
						>
							<div hidden={!specialsOpen}>
								<div className="flex flex-col gap-2">
									{(mediaInfo || searchEnabled || metadataRefresh) && (
										<div className="flex justify-end">{seasonActions(0, 'Specials')}</div>
									)}
									{seasonTable(0, 'Specials', specials)}
								</div>
							</div>
						</AccordionItem>
					</Accordion>
				</>
			)}
			{viewedEpisode && viewed && (
				<EpisodeFilesDrawer
					key={viewedEpisode.id}
					episode={viewedEpisode}
					showTitle={title}
					initialTab={viewed.tab}
					mediaInfo={mediaInfo}
					showKey={showKey}
					onClose={() => setViewed(undefined)}
					onFilesDeleted={onFilesDeleted}
					onMediaInfoSaved={onMediaInfoSaved}
				/>
			)}
			<EpisodeFileDeletion file={fileToDelete} clear={() => setFileToDelete(undefined)} onFilesDeleted={onFilesDeleted} />
		</section>
	)
}
