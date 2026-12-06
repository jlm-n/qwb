import { useLibraryMedia } from '@/api/libraryMedia'
import type { MediaTitleDetail, TvShowHeader } from '@/types/library-media'
import prettyBytes from 'pretty-bytes'
import type { ReactNode } from 'react'
import { MediaPoster } from './MediaPoster.tsx'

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

function indexedFileSize(files: MediaTitleDetail['files']) {
	const sizes = new Map<string, number>()
	for (const { root, path, size } of files) {
		sizes.set(`${root}/${path}`, size)
	}
	let total = 0
	for (const size of sizes.values()) {
		total += size
	}
	return prettyBytes(total)
}

export function MediaDetailsHeader({
	detail: { title, files },
	metadataRevision,
	folder,
	actions,
	settings,
}: { detail: MediaTitleDetail; metadataRevision: number; folder: string; actions: ReactNode; settings?: ReactNode }) {
	const isShow = title.kind === 'show'
	const path = isShow && title.metadata ? `titles/${encodeURIComponent(title.key)}/show-header` : null
	const { data } = useLibraryMedia<TvShowHeader>(path, metadataRevision, HEADER_POLL_MS)
	const poster = title.metadata?.posterUrl ?? data?.posterUrl
	const years = isShow ? showYears(title.year, data) : title.year?.toString()

	return (
		<header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-3 rounded-large border border-divider bg-content1 p-4 sm:grid-rows-[auto_1fr] sm:gap-x-5 sm:p-5">
			<div className="sm:row-span-2">
				<MediaPoster kind={title.kind} size="large" url={poster} alt={`${title.title} poster`} />
			</div>
			<div className="min-w-0">
				<h1 className="break-words text-2xl font-semibold leading-tight text-foreground sm:text-3xl">{title.title}</h1>
				{years && <p className="mt-1 text-small tabular-nums text-default-600">{years}</p>}
				<dl className="mt-3 grid gap-x-6 gap-y-2 text-small sm:grid-cols-[max-content_minmax(0,1fr)]">
					<div>
						<dt className="text-default-600">Total file size</dt>
						<dd className="font-medium tabular-nums">{indexedFileSize(files)}</dd>
					</div>
					<div>
						<dt className="text-default-600">Folder</dt>
						<dd className="font-medium [overflow-wrap:anywhere]">{folder}</dd>
					</div>
				</dl>
			</div>
			<div className="col-span-2 flex min-w-0 flex-col gap-3 sm:col-span-1">
				<section className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label={isShow ? 'TV show actions' : 'Movie actions'}>
					{actions}
				</section>
				{settings}
			</div>
		</header>
	)
}
