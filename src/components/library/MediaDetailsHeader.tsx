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
		<header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 rounded-large border border-divider bg-content1 p-3 sm:grid-cols-[auto_max-content_minmax(0,1fr)] sm:grid-rows-[auto_auto_auto_1fr] sm:gap-x-5 sm:gap-y-0 sm:p-5">
			<div className="sm:col-start-1 sm:row-start-1 sm:row-span-4">
				<MediaPoster kind={title.kind} size="large" url={poster} alt={`${title.title} poster`} className="max-sm:w-[4.5rem]" />
			</div>
			<div className="min-w-0 self-center sm:contents">
				<h1 className="min-w-0 text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere] sm:col-span-2 sm:col-start-2 sm:row-start-1 sm:text-3xl">
					{title.title}
				</h1>
				<div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-small tabular-nums sm:contents">
					{years && <p className="text-default-600 sm:col-span-2 sm:col-start-2 sm:row-start-2 sm:mt-1">{years}</p>}
					<dl className="sm:col-start-2 sm:row-start-3 sm:mt-3">
						<dt className="text-default-600 max-sm:sr-only">Total file size</dt>
						<dd className="font-medium">{indexedFileSize(files)}</dd>
					</dl>
				</div>
			</div>
			<dl className="col-span-full min-w-0 text-small sm:col-span-1 sm:col-start-3 sm:row-start-3 sm:ml-1 sm:mt-3">
				<dt className="text-default-600">Folder</dt>
				<dd className="font-medium [overflow-wrap:anywhere]">{folder}</dd>
			</dl>
			<div className="col-span-full flex min-w-0 flex-col gap-3 max-sm:border-t max-sm:border-divider max-sm:pt-3 sm:col-span-2 sm:col-start-2 sm:row-start-4 sm:mt-3">
				<section className="flex flex-wrap items-center gap-2" aria-label={isShow ? 'TV show actions' : 'Movie actions'}>
					{actions}
				</section>
				<div className="contents max-sm:[&_form>button]:min-h-11 max-sm:[&_form>label]:basis-full max-sm:[&_select]:min-h-11 max-sm:[&_select]:w-full max-sm:[&_select]:text-base">
					{settings}
				</div>
			</div>
		</header>
	)
}
