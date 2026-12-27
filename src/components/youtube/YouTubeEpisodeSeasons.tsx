import { ContextualHeader } from '@/components/layout/ContextualHeader'
import { SearchInput } from '@/components/layout/SearchInput'
import { MediaDetailToolbar, usePhoneEpisodeSort } from '@/components/library/MediaDetailsHeader'
import { MediaFileTags } from '@/components/library/MediaFileTags'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { type MediaColumn, MediaTable, compileMediaSearch, filterMediaRows } from '@/components/library/MediaTable'
import { TableDisclosureButton } from '@/components/library/TableDisclosureButton'
import { formatAirDate } from '@/components/library/mediaDates'
import { CompactStatusIcon } from '@/components/library/mediaStatus'
import { durationToString } from '@/components/torrentDetails/durationToString'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { Button, Link, Progress } from '@heroui/react'
import { IconArchive, IconCircleMinus, IconDownload, IconFileCheck, IconTrash } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useId, useMemo, useState } from 'react'
import { YouTubeFileDeleteDialog } from './YouTubeFileDeleteDialog.tsx'
import { YouTubeThumbnail } from './YouTubeThumbnail.tsx'
import { type YouTubeMediaInfoScanJob, type YouTubeSource, type YouTubeVideo, youTubeSourceName } from './api.ts'
import { type DownloadState, downloadRunning, useYouTubeDownloads } from './useYouTubeDownloads.ts'
import { YouTubeMediaInfoScanButton, YouTubeMediaInfoScanProgress } from './youtube-media-info-scan.tsx'

const episodeColumns: MediaColumn<YouTubeVideo>[] = [
	{
		key: 'title',
		label: 'Episode',
		rowHeader: true,
		compact: { span: 'full' },
		sort: ({ title }) => title,
		cell: ({ url, title, thumbnailUrl }) => (
			<div className="flex min-w-0 items-center gap-3">
				<YouTubeThumbnail url={thumbnailUrl} kind="video" />
				<Link className="min-w-0 font-medium [overflow-wrap:anywhere]" href={url} isExternal={true} size="sm" title={title}>
					{title}
				</Link>
			</div>
		),
	},
	{
		key: 'date',
		label: 'Published',
		compact: { span: 'half', showLabel: true },
		sort: ({ airDate }) => airDate ?? null,
		cell: ({ airDate, dateApproximate }) =>
			airDate ? (
				<time className="whitespace-nowrap" dateTime={airDate} title={dateApproximate ? 'Approximate publication date' : undefined}>
					{dateApproximate ? '≈ ' : ''}
					{formatAirDate(airDate)}
				</time>
			) : (
				'—'
			),
	},
	{
		key: 'duration',
		label: 'Duration',
		compact: { span: 'half', showLabel: true },
		sort: ({ duration }) => duration ?? null,
		cell: ({ duration }) => (duration == null ? '—' : durationToString(duration)),
	},
	{
		key: 'archive',
		label: 'Archive',
		compact: { span: 'half', showLabel: true },
		sort: ({ archived }) => Number(archived),
		cell: ({ archived }) =>
			archived ? (
				<CompactStatusIcon icon={IconArchive} label="Archived" color="success" />
			) : (
				<CompactStatusIcon icon={IconCircleMinus} label="Not archived" />
			),
	},
]

function episodeYear({ airDate, seasonYear }: YouTubeVideo) {
	return (airDate ? Number(airDate.slice(0, 4)) : seasonYear) || 0
}

function episodeSearchFields(video: YouTubeVideo) {
	return [
		video.id,
		video.title,
		video.airDate ?? '',
		String(episodeYear(video) || ''),
		...(video.localFiles ?? []).map(({ path }) => path),
	]
}

function groupBySeason(episodes: YouTubeVideo[]) {
	const seasons = new Map<number, YouTubeVideo[]>()
	for (const episode of episodes) {
		const year = episodeYear(episode)
		const season = seasons.get(year)
		if (season) {
			season.push(episode)
		} else {
			seasons.set(year, [episode])
		}
	}
	return [...seasons].sort(([yearA], [yearB]) => yearB - yearA)
}

const downloadPhases = { download: 'Downloading', postprocess: 'Processing', publish: 'Saving' }

function emptySeasonMessage(source: YouTubeSource, count: number) {
	if (count > 0) {
		return 'No episodes match this search.'
	}
	if (source.lastSuccessfulAt || source.lastScanAt) {
		return 'No episodes found.'
	}
	if (source.localFolder) {
		return 'Scan the folder to find local episodes or verify this source to discover episodes on YouTube.'
	}
	return 'Verify this source to discover episodes.'
}

function DownloadCell({
	title,
	job,
	onDownload,
	disabledReason,
	redownload,
}: {
	title: string
	job?: DownloadState
	onDownload: () => void
	disabledReason?: string
	redownload: boolean
}) {
	if (job && downloadRunning(job)) {
		const phase = job.status === 'running' ? downloadPhases[job.phase ?? 'download'] : 'Queued'
		return (
			<div className="min-w-24">
				<span className="text-tiny text-default-600">{job.automatic ? `Automatic · ${phase}` : phase}</span>
				<Progress
					aria-label={`Downloading ${title}`}
					size="sm"
					value={job.progress ?? 0}
					isIndeterminate={job.progress === undefined}
					showValueLabel={job.progress !== undefined}
				/>
			</div>
		)
	}
	const action = redownload ? 'Re-download' : 'Download'
	return (
		<div className="flex min-w-0 flex-col items-start gap-1" title={disabledReason}>
			<div className="flex items-center gap-1">
				{!redownload && job?.status === 'succeeded' && !job.skipped && (
					<CompactStatusIcon icon={IconFileCheck} label="Downloaded" color="success" />
				)}
				<Button
					size="sm"
					variant="flat"
					startContent={<IconDownload size={15} aria-hidden={true} />}
					aria-label={`${action} ${title}`}
					isDisabled={Boolean(disabledReason)}
					onPress={onDownload}
				>
					{job?.status === 'failed' ? 'Retry download' : action}
				</Button>
			</div>
			{job?.error && (
				<output className="max-w-full text-tiny text-danger [overflow-wrap:anywhere] lg:max-w-52" title={job.error}>
					{job.error}
				</output>
			)}
		</div>
	)
}

function LocalFileDetails({
	listId,
	files,
	sourceId,
	mediaInfoAvailable,
	onFilesChanged,
	onDelete,
	deleteDisabled,
}: {
	listId: string
	files: NonNullable<YouTubeVideo['localFiles']>
	sourceId: number
	mediaInfoAvailable: boolean
	onFilesChanged: () => void
	onDelete?: (path: string) => void
	deleteDisabled: boolean
}) {
	return (
		<ul id={listId} className="space-y-1 px-2 py-2 text-small sm:px-4" aria-label="Episode files">
			{files.map(({ path, size, mediaInfo }) => (
				<li key={path} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-default-600">
					<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
						<span>{path}</span>
						<MediaFileTags tags={mediaInfo} />
					</div>
					<div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
						<span className="tabular-nums">{prettyBytes(size)}</span>
						{mediaInfoAvailable && (
							<MediaInfoButton
								target={{ kind: 'youtube', sourceId, path }}
								fileName={path.slice(path.lastIndexOf('/') + 1)}
								onSaved={onFilesChanged}
							/>
						)}
						{onDelete && (
							<Button
								size="sm"
								variant="light"
								color="danger"
								isIconOnly={true}
								isDisabled={deleteDisabled}
								title="Delete file"
								aria-label={`Delete ${path}`}
								onPress={() => onDelete(path)}
							>
								<IconTrash size={16} aria-hidden={true} />
							</Button>
						)}
					</div>
				</li>
			))}
		</ul>
	)
}

function useLocalFileDisclosure() {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
	const id = useId()
	function toggle(videoId: string) {
		setExpanded((current) => {
			const next = new Set(current)
			if (next.has(videoId)) {
				next.delete(videoId)
			} else {
				next.add(videoId)
			}
			return next
		})
	}
	return { expanded, toggle, rowListId: (videoId: string) => `${id}-files-${videoId}` }
}

function CompactYouTubeEpisode({ video, fileControls, archive }: { video: YouTubeVideo; fileControls: ReactNode; archive: ReactNode }) {
	return (
		<div className="qwb-episode-card-row qwb-youtube-episode-row">
			<div className="qwb-youtube-episode-preview">
				<YouTubeThumbnail url={video.thumbnailUrl} kind="video" />
				<div className="min-w-0">
					<Link className="qwb-youtube-episode-title" href={video.url} isExternal={true}>
						{video.title}
					</Link>
					<p className="qwb-youtube-episode-caption">
						{video.dateApproximate ? '≈ ' : ''}
						{formatAirDate(video.airDate ?? null)}
						{video.duration ? ` · ${durationToString(video.duration)}` : ''}
					</p>
					{video.archived && archive}
				</div>
			</div>
			<div className="qwb-youtube-download-controls">{fileControls}</div>
		</div>
	)
}

export function YouTubeEpisodeSeasons({
	source,
	videos,
	storageAvailable,
	downloadAvailable,
	mediaInfoAvailable,
	mediaInfoScanRunning,
	mediaInfoScanJob,
	onScanSeasonMediaInfo,
	watchAutomatic,
	onFilesChanged,
	headerActions,
}: {
	source: YouTubeSource
	videos: YouTubeVideo[]
	storageAvailable: boolean
	downloadAvailable: boolean
	mediaInfoAvailable: boolean
	mediaInfoScanRunning: boolean
	mediaInfoScanJob?: YouTubeMediaInfoScanJob
	onScanSeasonMediaInfo: (season: number) => void
	watchAutomatic: boolean
	onFilesChanged: () => void
	headerActions?: ReactNode
}) {
	const [search, setSearch] = useLibraryTablePreference(
		`youtube-episodes-${source.id}`,
		'search',
		'',
		(value): value is string => typeof value === 'string'
	)
	const [phoneSort, setPhoneSort] = usePhoneEpisodeSort(`youtube-episodes-${source.id}`)
	const { matches, error } = useMemo(() => compileMediaSearch(search), [search])
	const seasons = useMemo(() => groupBySeason(filterMediaRows(videos, matches, episodeSearchFields)), [videos, matches])
	const seasonsWithFiles = useMemo(
		() => new Set(videos.filter(({ localFiles }) => localFiles && localFiles.length > 0).map(episodeYear)),
		[videos]
	)
	const scanSeasonVisible = seasons.some(([year]) => year === mediaInfoScanJob?.season)
	const { expanded, toggle, rowListId } = useLocalFileDisclosure()
	const [fileToDelete, setFileToDelete] = useState<{ path: string; videoId: string }>()
	const { clearFinishedDownload, download, jobs } = useYouTubeDownloads(
		source.id,
		downloadAvailable && Boolean(source.localFolder),
		watchAutomatic,
		onFilesChanged
	)
	const downloadDisabled = downloadAvailable
		? source.localFolder
			? undefined
			: 'Choose a local folder before downloading.'
		: 'YouTube downloads are unavailable on this server.'
	const columns: MediaColumn<YouTubeVideo>[] = [
		...episodeColumns,
		{
			key: 'download',
			label: 'Local file',
			compact: { span: 'half', showLabel: true },
			sort: ({ localFiles }) => localFiles?.length ?? 0,
			cell: (video) => {
				const job = jobs.get(video.id)
				const count = video.localFiles?.length ?? 0
				const redownload = count > 0
				return (
					<div className="flex flex-wrap items-start gap-1">
						{redownload && (
							<div className="flex items-center gap-1">
								<CompactStatusIcon icon={IconFileCheck} label="On disk" color="success" />
								<TableDisclosureButton
									expanded={expanded.has(video.id)}
									controls={expanded.has(video.id) ? rowListId(video.id) : undefined}
									label={`Local files for ${video.title}`}
									caption={count === 1 ? '1 file' : `${count} files`}
									onToggle={() => toggle(video.id)}
								/>
							</div>
						)}
						<DownloadCell
							title={video.title}
							job={job}
							disabledReason={downloadDisabled}
							redownload={redownload}
							onDownload={() => download(video.id, redownload)}
						/>
					</div>
				)
			},
		},
	]

	return (
		<section
			className="qwb-detail-section qwb-episode-seasons"
			aria-labelledby="youtube-episodes-heading"
			data-contextual={headerActions ? '' : undefined}
		>
			{headerActions && (
				<ContextualHeader
					title={youTubeSourceName(source)}
					backTo="/library/youtube"
					backLabel="Back to YouTube"
					actions={
						<MediaDetailToolbar
							filter={<SearchInput label="Filter YouTube episodes" value={search} onChange={setSearch} error={error} />}
							filterActive={Boolean(search)}
							sort={phoneSort}
							onSort={setPhoneSort}
							actions={headerActions}
						/>
					}
				/>
			)}
			<h2 className="sr-only" id="youtube-episodes-heading">
				Episodes
			</h2>
			<SearchInput label="Search YouTube episodes" placeholder="Filter episodes" value={search} onChange={setSearch} error={error} />
			{!scanSeasonVisible && <YouTubeMediaInfoScanProgress job={mediaInfoScanJob} />}
			{!error && seasons.length === 0 && <p className="text-small text-default-600">{emptySeasonMessage(source, videos.length)}</p>}
			{seasons.map(([year, episodes]) => {
				const season = year ? `Season ${year}` : 'Undated'
				return (
					<section className="min-w-0 space-y-2" key={year} aria-label={season}>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h3 className="font-semibold">{season}</h3>
							{mediaInfoAvailable && source.localFolder && seasonsWithFiles.has(year) && (
								<YouTubeMediaInfoScanButton
									scope={season}
									disabled={mediaInfoScanRunning}
									onScan={() => onScanSeasonMediaInfo(year)}
								/>
							)}
						</div>
						{mediaInfoScanJob?.season === year && <YouTubeMediaInfoScanProgress job={mediaInfoScanJob} />}
						<MediaTable<YouTubeVideo>
							tableId={`youtube-episodes-${source.id}-${year}`}
							label={season}
							fillColumn="title"
							compactCards={true}
							compactAtTablet={true}
							paginate={false}
							rows={episodes}
							rowKey={({ id }) => id}
							columns={columns}
							renderCompactRow={(video) => (
								<CompactYouTubeEpisode
									video={video}
									fileControls={columns[4].cell(video)}
									archive={columns[3].cell(video)}
								/>
							)}
							initialSort={{ column: 'date', direction: 'descending' }}
							sharedSort={headerActions ? { descriptor: phoneSort, onSortChange: setPhoneSort } : undefined}
							emptyContent="No episodes found."
							renderRowDetails={(video) =>
								expanded.has(video.id) && video.localFiles && video.localFiles.length > 0 ? (
									<LocalFileDetails
										listId={rowListId(video.id)}
										files={video.localFiles}
										sourceId={source.id}
										mediaInfoAvailable={mediaInfoAvailable}
										onFilesChanged={onFilesChanged}
										onDelete={
											storageAvailable && source.localFolder
												? (path) => setFileToDelete({ path, videoId: video.id })
												: undefined
										}
										deleteDisabled={downloadRunning(jobs.get(video.id))}
									/>
								) : null
							}
						/>
					</section>
				)
			})}
			{fileToDelete && (
				<YouTubeFileDeleteDialog
					sourceId={source.id}
					path={fileToDelete.path}
					onClose={() => setFileToDelete(undefined)}
					onDeleted={() => {
						clearFinishedDownload(fileToDelete.videoId)
						setFileToDelete(undefined)
						onFilesChanged()
					}}
				/>
			)}
		</section>
	)
}
