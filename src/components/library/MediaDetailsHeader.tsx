import { useLibraryMedia } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { indexedFileSize } from '@/lib/libraryFileSize'
import type { MediaTitleDetail, MediaTrackerLink, TvShowHeader } from '@/types/library-media'
import { Link } from '@heroui/react'
import prettyBytes from 'pretty-bytes'
import type { ReactNode } from 'react'
import { MediaArtworkHeader } from './MediaArtworkHeader.tsx'
import { MediaPoster } from './MediaPoster.tsx'
import { LocalFileStatus, MediaTorrentStatusChip } from './mediaStatus.tsx'

const HEADER_POLL_MS = 15 * 60 * 1000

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

	return (
		<MediaArtworkHeader
			poster={poster}
			className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 p-3 sm:grid-cols-[auto_max-content_minmax(0,1fr)] sm:grid-rows-[auto_auto_auto_1fr] sm:gap-x-5 sm:gap-y-0 sm:p-5"
		>
			<div className="sm:col-start-1 sm:row-start-1 sm:row-span-4">
				<MediaPoster kind={title.kind} size="large" url={poster} alt={`${title.title} poster`} className="max-sm:w-[4.5rem]" />
			</div>
			<div className="min-w-0 self-center sm:contents">
				<div className="min-w-0 sm:col-span-2 sm:col-start-2 sm:row-start-1">
					{breadcrumb}
					<h1 className="mt-1 text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere] sm:text-3xl">
						{title.title}
					</h1>
				</div>
				<div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-small tabular-nums sm:contents">
					<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-2 sm:col-start-2 sm:row-start-2 sm:mt-1">
						{years && <p className="text-default-600">{years}</p>}
						<div className="flex min-w-0 flex-wrap gap-1">
							<LocalFileStatus status={title.localStatus} stale={title.localEvidenceStale} />
							<MediaTorrentStatusChip status={title.torrentStatus} stale={title.torrentEvidenceStale} />
						</div>
						{trackerLinks.length > 0 && (
							<nav aria-label="Tracker links" className="flex min-w-0 flex-wrap items-center gap-1">
								{trackerLinks.map(({ tracker, url }) => (
									<Link
										key={tracker}
										href={url}
										isExternal={true}
										aria-label={`View ${title.title} on ${tracker}`}
										className="rounded-full hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
									>
										<TrackerChip tracker={tracker} />
									</Link>
								))}
							</nav>
						)}
					</div>
					<dl className="sm:col-start-2 sm:row-start-3 sm:mt-3">
						<dt className="text-default-600 max-sm:sr-only">Total file size</dt>
						<dd className="font-medium">{prettyBytes(indexedFileSize(files))}</dd>
					</dl>
				</div>
			</div>
			<dl className="col-span-full min-w-0 text-small sm:col-span-1 sm:col-start-3 sm:row-start-3 sm:ml-1 sm:mt-3">
				<dt className="text-default-600">Folder</dt>
				<dd className="font-medium [overflow-wrap:anywhere]">{folder}</dd>
			</dl>
			<section
				className="col-span-full flex min-w-0 flex-wrap items-center gap-2 max-sm:border-t max-sm:border-divider max-sm:pt-3 sm:col-span-2 sm:col-start-2 sm:row-start-4 sm:mt-3"
				aria-label={isShow ? 'TV show actions' : 'Movie actions'}
			>
				{actions}
			</section>
		</MediaArtworkHeader>
	)
}
