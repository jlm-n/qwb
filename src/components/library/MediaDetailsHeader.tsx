import { useLibraryMedia } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { indexedFileSize } from '@/lib/libraryFileSize'
import type { MediaTitleDetail, MediaTrackerLink, TvShowHeader } from '@/types/library-media'
import { Chip, Link } from '@heroui/react'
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

export function MediaDetailsHeader({
	detail: { title, files },
	metadataRevision,
	folder,
	breadcrumb,
	actions,
}: { detail: MediaTitleDetail; metadataRevision: number; folder: string; breadcrumb: ReactNode; actions: ReactNode }) {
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
	const years = isShow ? showYears(title.year, data) : title.year?.toString()
	const trackerLinks = title.trackerLinks ?? discoveredTrackerLinks ?? []
	const showStatus = data?.status ?? title.showStatus ?? 'unknown'
	const airing = isShow ? airingLabels[showStatus] : null

	return (
		<MediaDetailHero
			artwork={poster}
			poster={<MediaPoster kind={title.kind} size="large" url={poster} alt={`${title.title} poster`} />}
			breadcrumb={breadcrumb}
			title={title.title}
			summary={
				<>
					{years && <span className="text-default-600">{years}</span>}
					{airing && (
						<Chip size="sm" variant="flat" color={showStatus === 'continuing' ? 'success' : 'default'}>
							{airing}
							{!data && title.showStatusStale ? ' (last known)' : ''}
						</Chip>
					)}
					<LocalFileStatus status={title.localStatus} stale={title.localEvidenceStale} />
					<MediaTorrentStatusChip status={title.torrentStatus} stale={title.torrentEvidenceStale} />
					<MediaTrackerLinks title={title.title} links={trackerLinks} />
				</>
			}
			facts={
				<>
					<div>
						<dt>Total file size</dt>
						<dd>{prettyBytes(indexedFileSize(files))}</dd>
					</div>
					<div className="qwb-detail-folder">
						<dt>Folder</dt>
						<dd>{folder}</dd>
					</div>
				</>
			}
			actionLabel={isShow ? 'TV show actions' : 'Movie actions'}
			actions={actions}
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
}: {
	artwork?: string | null
	poster: ReactNode
	breadcrumb: ReactNode
	title: string
	summary: ReactNode
	facts: ReactNode
	relatedLinks?: ReactNode
	actionLabel: string
	actions: ReactNode
}) {
	return (
		<MediaArtworkHeader poster={artwork} className="qwb-detail-hero">
			<div className="qwb-detail-breadcrumb">{breadcrumb}</div>
			<div className="qwb-detail-poster">{poster}</div>
			<div className="qwb-detail-heading">
				<h1>{title}</h1>
				<div className="qwb-detail-summary">{summary}</div>
			</div>
			<div className="qwb-detail-info">
				<dl className="qwb-detail-facts">{facts}</dl>
				{relatedLinks && <div className="qwb-detail-links">{relatedLinks}</div>}
			</div>
			<section className="qwb-detail-actions" aria-label={actionLabel}>
				{actions}
			</section>
		</MediaArtworkHeader>
	)
}
