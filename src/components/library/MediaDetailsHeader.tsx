import { useLibraryMedia } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { indexedFileSize } from '@/lib/libraryFileSize'
import type { MediaTitle, MediaTitleDetail, MediaTrackerLink, TvShowHeader } from '@/types/library-media'
import {
	Button,
	Chip,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Link,
	Popover,
	PopoverContent,
	PopoverTrigger,
	type SortDescriptor,
} from '@heroui/react'
import { IconAdjustmentsHorizontal, IconArrowsSort, IconFolder } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import type { ReactNode } from 'react'
import { MediaArtworkHeader } from './MediaArtworkHeader.tsx'
import { MediaPoster } from './MediaPoster.tsx'
import { LocalFileStatus, MediaTorrentStatusChip } from './mediaStatus.tsx'

const HEADER_POLL_MS = 15 * 60 * 1000
const airingLabels = { continuing: 'Running', ended: 'Completed', upcoming: 'Upcoming', unknown: null } as const

function showYears(year: number | null, header: TvShowHeader | undefined) {
	const startYear = header?.startYear ?? year
	const endYear = header?.endYear
	if (startYear === null) {
		return endYear == null ? undefined : `Ended ${endYear}`
	}
	if (endYear != null && endYear !== startYear) {
		return `${startYear}–${endYear}`
	}
	return header?.status === 'continuing' ? `${startYear}–Present` : String(startYear)
}

function MediaTrackerLinks({ title, links }: { title: string; links: MediaTrackerLink[] }) {
	if (links.length === 0) {
		return null
	}
	return (
		<nav aria-label="Tracker links" className="flex min-w-0 flex-wrap items-center gap-1">
			{links.map(({ tracker, url }) => (
				<Link
					key={tracker}
					href={url}
					isExternal={true}
					aria-label={`View ${title} on ${tracker}`}
					className="rounded-full hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
				>
					<TrackerChip tracker={tracker} />
				</Link>
			))}
		</nav>
	)
}

function MediaTitleSummary({
	title,
	header,
	trackerLinks,
}: { title: MediaTitle; header?: TvShowHeader; trackerLinks: MediaTrackerLink[] }) {
	const isShow = title.kind === 'show'
	const years = isShow ? showYears(title.year, header) : title.year?.toString()
	const showStatus = header?.status ?? title.showStatus ?? 'unknown'
	const airing = isShow ? airingLabels[showStatus] : null
	const missing = title.missingEpisodeCount ?? 0
	const showLocalStatus = !isShow || missing === 0 || title.localEvidenceStale
	const showTorrentStatus = !isShow || trackerLinks.length === 0 || title.torrentEvidenceStale
	return (
		<>
			{years && <span className="qwb-detail-caption">{years}</span>}
			{airing && (
				<Chip size="sm" variant="flat" color={showStatus === 'continuing' ? 'success' : 'default'}>
					{airing}
					{!header && title.showStatusStale ? ' (last known)' : ''}
				</Chip>
			)}
			{isShow && missing > 0 && (
				<Chip size="sm" variant="flat" color="warning">
					{missing.toLocaleString()} missing
				</Chip>
			)}
			{showLocalStatus && <LocalFileStatus status={title.localStatus} stale={title.localEvidenceStale} />}
			{showTorrentStatus && <MediaTorrentStatusChip status={title.torrentStatus} stale={title.torrentEvidenceStale} />}
			<MediaTrackerLinks title={title.title} links={trackerLinks} />
		</>
	)
}

export function MediaDetailsHeader({
	detail: { title, files },
	metadataRevision,
	folder,
	breadcrumb,
	actions,
	settings,
}: {
	detail: MediaTitleDetail
	metadataRevision: number
	folder: string
	breadcrumb?: ReactNode
	actions: ReactNode
	settings?: ReactNode
}) {
	const isShow = title.kind === 'show'
	const titlePath = `titles/${encodeURIComponent(title.key)}`
	const path = isShow && title.metadata ? `${titlePath}/show-header` : null
	const { data } = useLibraryMedia<TvShowHeader>(path, metadataRevision, HEADER_POLL_MS)
	const { data: discoveredTrackerLinks } = useLibraryMedia<MediaTrackerLink[]>(
		title.metadata && title.trackerLinks === undefined ? `${titlePath}/tracker-links` : null,
		metadataRevision,
		HEADER_POLL_MS
	)
	const poster = title.metadata?.posterUrl ?? data?.posterUrl
	const trackerLinks = title.trackerLinks ?? discoveredTrackerLinks ?? []

	return (
		<MediaDetailHero
			artwork={poster}
			poster={<MediaPoster kind={title.kind} size="large" url={poster} alt={`${title.title} poster`} />}
			breadcrumb={breadcrumb}
			title={title.title}
			summary={<MediaTitleSummary title={title} header={data} trackerLinks={trackerLinks} />}
			facts={
				<div className="qwb-detail-storage">
					<IconFolder size={17} aria-hidden={true} />
					<div>
						<dl>
							<dt className="sr-only">Total file size</dt>
							<dd>{prettyBytes(indexedFileSize(files))}</dd>
							<dt className="sr-only">Folder</dt>
							<dd className="qwb-detail-folder">{folder}</dd>
						</dl>
					</div>
				</div>
			}
			actionLabel={isShow ? 'TV show actions' : 'Movie actions'}
			actions={actions}
			settings={settings}
		/>
	)
}

export function MediaDetailHero({
	artwork,
	poster,
	breadcrumb,
	title,
	summary,
	facts,
	relatedLinks,
	actionLabel,
	actions,
	settings,
}: {
	artwork?: string | null
	poster: ReactNode
	breadcrumb?: ReactNode
	title: string
	summary: ReactNode
	facts: ReactNode
	relatedLinks?: ReactNode
	actionLabel: string
	actions: ReactNode
	settings?: ReactNode
}) {
	return (
		<header className="qwb-detail-inspector">
			{breadcrumb && <div className="qwb-detail-breadcrumb">{breadcrumb}</div>}
			<MediaArtworkHeader poster={artwork} className="qwb-detail-hero" as="div" themePage={true}>
				<div className="qwb-detail-poster">{poster}</div>
				<div className="qwb-detail-heading">
					<h1>{title}</h1>
					<div className="qwb-detail-summary">{summary}</div>
				</div>
				<div className="qwb-detail-info">
					{facts}
					{relatedLinks && <div className="qwb-detail-links">{relatedLinks}</div>}
				</div>
				<section className="qwb-detail-actions" aria-label={actionLabel}>
					{actions}
				</section>
			</MediaArtworkHeader>
			{settings && <div className="qwb-detail-settings">{settings}</div>}
		</header>
	)
}

export function MediaDetailLayout({ inspector, children }: { inspector: ReactNode; children: ReactNode }) {
	return (
		<div className="qwb-detail-layout">
			{inspector}
			<div className="qwb-detail-content">{children}</div>
		</div>
	)
}

const episodeSortOptions = [
	{ key: 'date-descending', column: 'date', direction: 'descending', label: 'Newest to oldest' },
	{ key: 'date-ascending', column: 'date', direction: 'ascending', label: 'Oldest to newest' },
] as const

export function usePhoneEpisodeSort(tableId: string) {
	return useLibraryTablePreference<SortDescriptor>(
		tableId,
		'phoneSort',
		{ column: 'date', direction: 'descending' },
		(value): value is SortDescriptor =>
			episodeSortOptions.some(
				({ column, direction }) =>
					typeof value === 'object' &&
					value !== null &&
					'column' in value &&
					value.column === column &&
					'direction' in value &&
					value.direction === direction
			)
	)
}

export function MediaDetailToolbar({
	filter,
	filterActive,
	sort,
	onSort,
	actions,
}: { filter: ReactNode; filterActive: boolean; sort: SortDescriptor; onSort: (sort: SortDescriptor) => void; actions: ReactNode }) {
	return (
		<div className="qwb-detail-toolbar">
			<Popover placement="bottom-end" classNames={{ content: 'qwb-glass-menu' }}>
				<PopoverTrigger>
					<Button
						isIconOnly={true}
						variant="light"
						aria-label="Episode filters"
						className="qwb-contextual-tool"
						data-active={filterActive || undefined}
					>
						<IconAdjustmentsHorizontal size={20} aria-hidden={true} />
					</Button>
				</PopoverTrigger>
				<PopoverContent className="max-w-[calc(100vw-2rem)] px-4 py-3">{filter}</PopoverContent>
			</Popover>
			<Dropdown placement="bottom-end" classNames={{ content: 'qwb-glass-menu' }}>
				<DropdownTrigger>
					<Button isIconOnly={true} variant="light" aria-label="Sort episodes" className="qwb-contextual-tool">
						<IconArrowsSort size={20} aria-hidden={true} />
					</Button>
				</DropdownTrigger>
				<DropdownMenu
					aria-label="Sort episodes"
					selectionMode="single"
					selectedKeys={[`${sort.column}-${sort.direction}`]}
					items={episodeSortOptions}
					onAction={(key) => {
						const option = episodeSortOptions.find((entry) => entry.key === key)
						if (option) {
							onSort({ column: option.column, direction: option.direction })
						}
					}}
				>
					{(option) => <DropdownItem key={option.key}>{option.label}</DropdownItem>}
				</DropdownMenu>
			</Dropdown>
			{actions}
		</div>
	)
}
