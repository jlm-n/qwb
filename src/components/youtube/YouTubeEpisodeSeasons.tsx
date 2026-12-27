import { SearchInput } from '@/components/layout/SearchInput'
import { type MediaColumn, MediaTable, compileMediaSearch, filterMediaRows } from '@/components/library/MediaTable'
import { TableDisclosureButton } from '@/components/library/TableDisclosureButton'
import { formatAirDate } from '@/components/library/mediaDates'
import { CompactStatusIcon } from '@/components/library/mediaStatus'
import { durationToString } from '@/components/torrentDetails/durationToString'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { Button, Link, Progress } from '@heroui/react'
import { IconArchive, IconCircleMinus, IconDownload, IconFileCheck } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useId, useMemo, useState } from 'react'
import { YouTubeThumbnail } from './YouTubeThumbnail.tsx'
import type { YouTubeSource, YouTubeVideo } from './api.ts'
import { type DownloadState, downloadRunning, useYouTubeDownloads } from './useYouTubeDownloads.ts'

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
}: {
	title: string
	job?: DownloadState
	onDownload: () => void
	disabledReason?: string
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
	if (job?.status === 'succeeded' && !job.skipped) {
		return <CompactStatusIcon icon={IconFileCheck} label="Downloaded" color="success" />
	}
	return (
		<div className="flex min-w-0 flex-col items-start gap-1" title={disabledReason}>
			<Button
				size="sm"
				variant="flat"
				startContent={<IconDownload size={15} aria-hidden={true} />}
				aria-label={`Download ${title}`}
				isDisabled={Boolean(disabledReason)}
				onPress={onDownload}
			>
				{job?.status === 'failed' ? 'Retry download' : 'Download'}
			</Button>
			{job?.error && (
				<output className="max-w-full text-tiny text-danger [overflow-wrap:anywhere] lg:max-w-52" title={job.error}>
					{job.error}
				</output>
			)}
		</div>
	)
}

function LocalFileDetails({ listId, files }: { listId: string; files: NonNullable<YouTubeVideo['localFiles']> }) {
	return (
		<ul id={listId} className="space-y-1 px-2 py-2 text-small sm:px-4" aria-label="Episode files">
			{files.map(({ path, size }) => (
				<li key={path} className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-default-600">
					<span className="min-w-0 [overflow-wrap:anywhere]">{path}</span>
					<span className="shrink-0 whitespace-nowrap tabular-nums">{prettyBytes(size)}</span>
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

export function YouTubeEpisodeSeasons({
	source,
	videos,
	downloadAvailable,
	watchAutomatic,
	onDownloaded,
}: {
	source: YouTubeSource
	videos: YouTubeVideo[]
	downloadAvailable: boolean
	watchAutomatic: boolean
	onDownloaded: () => void
}) {
	const [search, setSearch] = useLibraryTablePreference(
		`youtube-episodes-${source.id}`,
		'search',
		'',
		(value): value is string => typeof value === 'string'
	)
	const { matches, error } = useMemo(() => compileMediaSearch(search), [search])
	const seasons = useMemo(() => groupBySeason(filterMediaRows(videos, matches, episodeSearchFields)), [videos, matches])
	const { expanded, toggle, rowListId } = useLocalFileDisclosure()
	const { download, jobs } = useYouTubeDownloads(
		source.id,
		downloadAvailable && Boolean(source.localFolder),
		watchAutomatic,
		onDownloaded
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
				if (count > 0) {
					return (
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
					)
				}
				return (
					<DownloadCell title={video.title} job={job} disabledReason={downloadDisabled} onDownload={() => download(video.id)} />
				)
			},
		},
	]

	return (
		<section className="flex min-w-0 flex-col gap-3" aria-labelledby="youtube-episodes-heading">
			<h2 className="text-lg font-semibold" id="youtube-episodes-heading">
				Episodes
			</h2>
			<SearchInput label="Search YouTube episodes" placeholder="Filter episodes" value={search} onChange={setSearch} error={error} />
			{!error && seasons.length === 0 && <p className="text-small text-default-600">{emptySeasonMessage(source, videos.length)}</p>}
			{seasons.map(([year, episodes]) => {
				const season = year ? `Season ${year}` : 'Undated'
				return (
					<section className="min-w-0 space-y-2" key={year} aria-label={season}>
						<h3 className="font-semibold">{season}</h3>
						<MediaTable<YouTubeVideo>
							tableId={`youtube-episodes-${source.id}-${year}`}
							label={season}
							fillColumn="title"
							compactCards={true}
							paginate={false}
							rows={episodes}
							rowKey={({ id }) => id}
							columns={columns}
							initialSort={{ column: 'date', direction: 'descending' }}
							emptyContent="No episodes found."
							renderRowDetails={(video) =>
								expanded.has(video.id) && video.localFiles && video.localFiles.length > 0 ? (
									<LocalFileDetails listId={rowListId(video.id)} files={video.localFiles} />
								) : null
							}
						/>
					</section>
				)
			})}
		</section>
	)
}
