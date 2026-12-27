import { libraryScanCounts, libraryScanDetail, libraryScanPhaseLabels } from '@/lib/libraryRefresh'
import type { LibraryRefreshSource, LibraryRefreshStatus, LibraryStatus } from '@/types/library-inventory'
import { Alert, Button, Popover, PopoverContent, PopoverTrigger, Progress } from '@heroui/react'
import { IconChevronDown, IconRefresh } from '@tabler/icons-react'
import clsx from 'clsx'
import { RefreshProgress, RefreshStatus } from './RefreshStatus.tsx'
import { libraryRefreshSources } from './useLibraryConnection.ts'

const refreshAnimation = 'motion-safe:animate-[spin_1s_linear_infinite_reverse]'
const metadataProviders = ['tvdb', 'tmdb'] as const
type MetadataRefreshSource = (typeof metadataProviders)[number] | 'metadata'
type RefreshActions = Partial<Record<LibraryRefreshSource, { pending: boolean; error?: string }>>

const sourceLabels: Record<LibraryRefreshSource, string> = {
	filesystem: 'Refresh filesystem',
	movies: 'Refresh movie files',
	tvshows: 'Refresh TV show files',
	torrents: 'Refresh torrent state',
	mediainfo: 'Scan MediaInfo',
	tvdb: 'Refresh TVDB metadata',
	tmdb: 'Refresh TMDB metadata',
	metadata: 'Refresh metadata',
}

function disabledReason(source: LibraryRefreshSource, providers: LibraryStatus['providers']) {
	if ((source === 'tmdb' || source === 'tvdb') && !providers?.[source]) {
		return `Configure ${source.toUpperCase()} to refresh its metadata.`
	}
	if (source === 'metadata' && !(providers?.tvdb || providers?.tmdb)) {
		return 'Configure TMDB or TVDB to refresh metadata.'
	}
}

function RefreshControl({
	source,
	state,
	pending,
	actionError,
	disabledMessage,
	refresh,
	mediaInfo,
}: {
	source: LibraryRefreshSource
	state: LibraryRefreshStatus
	pending: boolean
	actionError?: string
	disabledMessage?: string
	refresh: () => void
	mediaInfo?: LibraryStatus['mediainfo']
}) {
	const loading = pending || state.running
	const error = actionError ?? state.error
	const disabled = Boolean(disabledMessage)
	return (
		<div className="flex min-w-0 flex-col items-start gap-1 px-3 py-2.5">
			<Button
				aria-label={sourceLabels[source]}
				aria-busy={loading}
				aria-disabled={disabled || loading}
				size="sm"
				variant="flat"
				isDisabled={disabled}
				startContent={<IconRefresh size={16} aria-hidden={true} className={loading ? refreshAnimation : undefined} />}
				onPress={() => {
					if (!loading) {
						refresh()
					}
				}}
			>
				{sourceLabels[source]}
			</Button>
			<RefreshStatus state={state} label={sourceLabels[source]} loading={loading} />
			{loading &&
				!mediaInfo?.running &&
				(source === 'tmdb' || source === 'tvdb' || source === 'metadata' ? (
					<MetadataRefreshProgress source={source} progress={state.metadataProgress} />
				) : (
					<SourceRefreshProgress source={source} progress={state.progress} />
				))}
			{mediaInfo && (mediaInfo.running || !loading) && <MediaInfoScanStatus job={mediaInfo} />}
			{error && <Alert color="danger" variant="flat" hideIcon={true} className="px-2 py-1" description={error} />}
			{disabledMessage && <p className="text-tiny text-default-600">{disabledMessage}</p>}
		</div>
	)
}

function MetadataRefreshProgress({
	source,
	progress,
}: { source: MetadataRefreshSource; progress: LibraryRefreshStatus['metadataProgress'] }) {
	const label = source === 'metadata' ? 'Metadata' : `${source.toUpperCase()} metadata`
	const counts = progress &&
		progress.total > 0 && {
			current: progress.processed,
			total: progress.total,
			detail: `${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} items${progress.failed ? ` · ${progress.failed.toLocaleString()} failed` : ''}`,
		}
	return <RefreshProgress label={`${label} refresh`} ariaLabel={`${sourceLabels[source]} progress`} progress={counts || undefined} />
}

function LibraryMetadataRefreshProgress({ status, actions }: { status: LibraryStatus; actions: RefreshActions }) {
	const sources = status.refreshes?.tvdb || status.refreshes?.tmdb ? metadataProviders : (['metadata'] as const)
	const running = sources.filter((source) => status.refreshes?.[source]?.running || actions[source]?.pending)
	if (running.length === 0) {
		return null
	}
	return (
		<section
			aria-label="Metadata refresh progress"
			className="grid shrink-0 grid-cols-2 gap-x-3 border-b border-divider bg-content1 px-3 py-2"
		>
			{running.map((source) => (
				<MetadataRefreshProgress key={source} source={source} progress={status.refreshes?.[source]?.metadataProgress} />
			))}
		</section>
	)
}

function LibraryTorrentInventoryProgress({ status }: { status: LibraryStatus }) {
	const progress = status.scanning ? status.progress : undefined
	if (!progress || progress.phase === 'discovering' || (progress.phase !== 'reading-torrents' && !status.refreshes?.torrents?.running)) {
		return null
	}
	const counts = libraryScanCounts(progress)
	const detail = libraryScanDetail(progress, counts)
	return (
		<section aria-label="qBittorrent inventory progress" className="shrink-0 border-b border-divider bg-content1 px-3 py-2">
			<RefreshProgress
				label={libraryScanPhaseLabels[progress.phase]}
				ariaLabel="qBittorrent inventory progress"
				progress={counts && detail ? { ...counts, detail } : undefined}
			/>
		</section>
	)
}

export function LibraryRefreshIndicators({
	status,
	actions,
	showTorrentInventory,
}: { status: LibraryStatus; actions: RefreshActions; showTorrentInventory: boolean }) {
	return (
		<>
			<LibraryMetadataRefreshProgress status={status} actions={actions} />
			{showTorrentInventory && <LibraryTorrentInventoryProgress status={status} />}
		</>
	)
}

function SourceRefreshProgress({ source, progress }: { source: LibraryRefreshSource; progress: LibraryRefreshStatus['progress'] }) {
	const counts = libraryScanCounts(progress)
	const detail = libraryScanDetail(progress, counts)
	return (
		<div className="w-full space-y-1">
			<Progress
				size="sm"
				aria-label={source === 'mediainfo' ? 'MediaInfo scan progress' : `${sourceLabels[source]} progress`}
				isIndeterminate={!counts}
				value={counts?.current}
				maxValue={counts?.total}
				valueLabel={counts ? detail : undefined}
			/>
			{detail && <p className="text-tiny text-default-600">{detail}</p>}
		</div>
	)
}

function MediaInfoScanStatus({ job }: { job: NonNullable<LibraryStatus['mediainfo']> }) {
	const summary = [
		`${job.processed.toLocaleString()} of ${job.total.toLocaleString()} files`,
		job.skipped > 0 && `${job.skipped.toLocaleString()} skipped`,
		job.failed > 0 && `${job.failed.toLocaleString()} failed`,
	]
		.filter(Boolean)
		.join(' · ')

	if (job.running) {
		return (
			<div className="w-full space-y-1">
				<Progress
					size="sm"
					aria-label="MediaInfo scan progress"
					isIndeterminate={job.total === 0}
					maxValue={Math.max(1, job.total)}
					value={job.processed}
				/>
				<p className="text-tiny text-default-600">{summary}</p>
			</div>
		)
	}
	return job.lastRefreshedAt && <p className="text-tiny text-default-600">{summary}</p>
}

export function LibraryRefreshControls({
	status,
	actions,
	onRefresh,
}: {
	status: LibraryStatus
	actions: RefreshActions
	onRefresh: (source: LibraryRefreshSource) => void
}) {
	const refreshes = status.refreshes
	if (!refreshes) {
		return null
	}
	const sources = libraryRefreshSources.filter((source) => {
		if (source === 'filesystem') {
			return !(refreshes.movies && refreshes.tvshows)
		}
		return source !== 'metadata' || !(refreshes.tvdb || refreshes.tmdb)
	})
	const refreshing = sources.some((source) => refreshes[source]?.running || actions[source]?.pending)
	return (
		<Popover placement="bottom-end" offset={6}>
			<PopoverTrigger>
				<Button
					aria-label="Library refresh"
					aria-busy={refreshing}
					className="qwb-glass-control min-w-0 shrink-0 gap-1.5 px-2.5 sm:px-3"
					variant="bordered"
					startContent={<IconRefresh className={clsx('size-4 shrink-0', refreshing && refreshAnimation)} aria-hidden={true} />}
					endContent={<IconChevronDown className="size-3.5 shrink-0 text-default-600" aria-hidden={true} />}
				>
					<span className="hidden sm:inline">Refresh</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Library refresh" className="qwb-glass-menu max-w-[calc(100vw-1.5rem)] p-0">
				<section
					aria-label="Library refresh actions"
					className="w-72 max-w-full max-h-[calc(100dvh-4rem)] divide-y divide-divider overflow-y-auto"
				>
					{sources.map((source) => {
						const state = refreshes[source]
						if (!state) {
							return null
						}
						return (
							<RefreshControl
								key={source}
								source={source}
								state={state}
								pending={actions[source]?.pending ?? false}
								actionError={actions[source]?.error}
								disabledMessage={disabledReason(source, status.providers)}
								mediaInfo={source === 'mediainfo' ? status.mediainfo : undefined}
								refresh={() => onRefresh(source)}
							/>
						)
					})}
				</section>
			</PopoverContent>
		</Popover>
	)
}
