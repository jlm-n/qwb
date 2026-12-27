import { CollectionListRow } from '@/components/library/CollectionListRow'
import { LibraryTablePage } from '@/components/library/LibraryLayout'
import { LibraryPosterCard, LibraryPresentationSwitch, useLibraryPresentation } from '@/components/library/LibraryPresentation'
import { MediaPoster } from '@/components/library/MediaPoster'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { CompactStatusIcon, MediaError } from '@/components/library/mediaStatus'
import { YouTubeDownloadSettingsButton } from '@/components/youtube/YouTubeDownloadSettingsDialog'
import { YouTubeFolderMatchesDialog } from '@/components/youtube/YouTubeFolderMatchesDialog'
import { YouTubeImportDialog } from '@/components/youtube/YouTubeImportDialog'
import { RemoveYouTubeSourceDialog, YouTubeSourceDialog } from '@/components/youtube/YouTubeSourceDialog'
import { YouTubeTVDBMatchDialog } from '@/components/youtube/YouTubeTVDBMatchDialog'
import { YouTubeThumbnail } from '@/components/youtube/YouTubeThumbnail'
import {
	type YouTubeImportSummary,
	type YouTubeSource,
	type YouTubeStatus,
	formatYouTubeInterval,
	requestYouTube,
	useYouTubeAction,
	useYouTubeStatus,
	youTubeSourceName,
	youTubeSourcePath,
	youTubeTVDBUrl,
} from '@/components/youtube/api'
import { YouTubeRefreshProgress, useYouTubeRefresh } from '@/components/youtube/useYouTubeRefresh'
import { type YouTubeVerification, useYouTubeVerification, verificationRunning } from '@/components/youtube/useYouTubeVerification'
import { Alert, Button, Chip, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Link, Progress, Spinner } from '@heroui/react'
import {
	IconCircleCheck,
	IconCircleX,
	IconDots,
	IconEdit,
	IconFileImport,
	IconHelpCircle,
	IconLink,
	IconPlayerPause,
	IconPlayerPlay,
	IconPlus,
	IconRefresh,
	IconTrash,
} from '@tabler/icons-react'
import { type ReactNode, useEffect, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'

const sourceKinds = { channel: 'Channel', playlist: 'Playlist' }
const tableId = 'youtube-sources'
type SourceDialog = { kind: 'add' | 'import' } | { kind: 'edit' | 'remove' | 'match'; source: YouTubeSource }

function YouTubeSourceCheck({ source, job, readable }: { source: YouTubeSource; job?: YouTubeVerification; readable?: boolean }) {
	if (verificationRunning(job)) {
		const label = job?.status === 'queued' ? 'Queued' : 'Checking'
		return (
			<div className="flex items-center gap-2">
				<span className="text-tiny">{label}</span>
				<Progress className="w-16" size="sm" aria-label={`Verifying ${youTubeSourceName(source)}`} isIndeterminate={true} />
			</div>
		)
	}
	const error = job?.error || (job?.status !== 'succeeded' && source.lastError)
	if (job?.status === 'failed' || error) {
		return (
			<div className="flex min-w-0 items-center gap-1">
				<CompactStatusIcon icon={IconCircleX} color="danger" label="Verification failed" />
				{error && (
					<span
						className="max-w-full text-tiny text-danger-700 dark:text-danger [overflow-wrap:anywhere] lg:max-w-44 lg:truncate"
						title={error}
					>
						{error}
					</span>
				)}
			</div>
		)
	}
	if (job?.status === 'succeeded' || source.lastSuccessfulAt) {
		return readable ? (
			<Chip color="success" variant="flat" size="sm" radius="sm">
				Verified
			</Chip>
		) : (
			<CompactStatusIcon icon={IconCircleCheck} color="success" label="Verified" />
		)
	}
	return <CompactStatusIcon icon={IconHelpCircle} label="Not checked" />
}

function sourceSearchFields(source: YouTubeSource) {
	return [
		source.label,
		source.title ?? '',
		source.tvdbMatch?.title ?? '',
		String(source.tvdbMatch?.year ?? ''),
		source.url,
		sourceKinds[source.kind],
		source.paused ? 'Paused' : 'Enabled',
	]
}

function SourceStatus({ source, automaticAvailable }: { source: YouTubeSource; automaticAvailable: boolean }) {
	if (source.paused) {
		return <CompactStatusIcon icon={IconPlayerPause} label="Paused" color="warning" />
	}
	let schedule: string | undefined
	if (source.intervalSeconds > 0) {
		schedule = 'Needs folder'
		if (source.localFolder) {
			schedule = automaticAvailable ? `Every ${formatYouTubeInterval(source.intervalSeconds)}` : 'Auto-download unavailable'
		}
	}
	return (
		<div className="inline-flex items-center gap-1.5 whitespace-nowrap">
			<CompactStatusIcon icon={IconPlayerPlay} label="Enabled" color="success" />
			{schedule && <span className="text-tiny text-default-600">{schedule}</span>}
		</div>
	)
}

function YouTubeSourceTitle({ source }: { source: YouTubeSource }) {
	const name = youTubeSourceName(source)
	const poster = source.tvdbMatch?.posterUrl
	return (
		<div className="flex min-w-0 items-center gap-2 lg:w-0 lg:min-w-full">
			<span className="grid w-14 shrink-0 place-items-center sm:w-16">
				{poster ? <MediaPoster kind="show" url={poster} /> : <YouTubeThumbnail url={source.thumbnailUrl} kind={source.kind} />}
			</span>
			<div className="min-w-0 flex-1">
				<Link as={RouterLink} size="sm" className="block truncate font-medium" to={youTubeSourcePath(source.id)} title={name}>
					{name}
				</Link>
				{name !== source.url && (
					<span className="block truncate text-tiny text-default-600" title={source.url}>
						{source.url}
					</span>
				)}
			</div>
		</div>
	)
}

function YouTubeSourceCard({ source, automaticAvailable }: { source: YouTubeSource; automaticAvailable: boolean }) {
	const poster = source.tvdbMatch?.posterUrl
	return (
		<LibraryPosterCard
			kind="show"
			title={youTubeSourceName(source)}
			posterUrl={poster}
			artwork={
				poster ? undefined : (
					<div className="grid aspect-[2/3] min-w-0 place-items-center overflow-hidden bg-default-100 px-2">
						<YouTubeThumbnail url={source.thumbnailUrl} kind={source.kind} size="large" />
					</div>
				)
			}
			to={youTubeSourcePath(source.id)}
			subtitle={`${sourceKinds[source.kind]} · ${source.videoCount.toLocaleString()} ${source.videoCount === 1 ? 'episode' : 'episodes'}`}
		>
			<div className="flex items-center gap-2">
				<SourceStatus source={source} automaticAvailable={automaticAvailable} />
				{source.tvdbMatch && <CompactStatusIcon icon={IconLink} label="Matched to TVDB" color="success" />}
			</div>
		</LibraryPosterCard>
	)
}

function formatImportSummary({ sourcesAdded, archiveAdded }: YouTubeImportSummary) {
	return `${sourcesAdded.toLocaleString()} ${sourcesAdded === 1 ? 'source' : 'sources'} imported · ${archiveAdded.toLocaleString()} archive ${archiveAdded === 1 ? 'ID' : 'IDs'} imported`
}

function YouTubeLoadError({ message, onRetry }: { message?: string; onRetry: () => void }) {
	return (
		message && (
			<div className="shrink-0 space-y-2">
				<MediaError message={message} />
				<Button size="sm" variant="flat" onPress={onRetry}>
					Retry
				</Button>
			</div>
		)
	)
}

function YouTubeLibraryStatus({ status, error, onRetry }: { status?: YouTubeStatus; error?: string; onRetry: () => void }) {
	if (error) {
		return <YouTubeLoadError message={error} onRetry={onRetry} />
	}
	if (!status) {
		return <Spinner size="sm" label="Loading YouTube library" />
	}
	if (!status.available) {
		return (
			<Alert
				classNames={{ base: 'grow-0' }}
				hideIcon={true}
				variant="flat"
				description="The YouTube library is disabled on this server."
			/>
		)
	}
	if (!status.verificationAvailable) {
		return (
			<Alert
				classNames={{ base: 'grow-0' }}
				hideIcon={true}
				variant="flat"
				color="warning"
				description="Verification is unavailable. Check that yt-dlp is installed and configured on the server."
			/>
		)
	}
	return null
}

function useYouTubeSources(available: boolean, automaticAvailable: boolean) {
	const [sources, setSources] = useState<YouTubeSource[]>()
	const [sourcesError, setSourcesError] = useState<string>()
	const [revision, setRevision] = useState(0)
	const automaticallyRefreshing =
		automaticAvailable &&
		(sources?.some((source) => !source.paused && Boolean(source.localFolder) && source.intervalSeconds > 0) ?? false)
	useEffect(() => {
		if (automaticallyRefreshing) {
			const timer = setInterval(() => {
				if (document.visibilityState === 'visible') {
					setRevision((value) => value + 1)
				}
			}, 10_000)
			return () => clearInterval(timer)
		}
	}, [automaticallyRefreshing])
	// biome-ignore lint/correctness/useExhaustiveDependencies: Mutations and finished checks invalidate the sources list.
	useEffect(() => {
		if (!available) {
			return
		}
		const controller = new AbortController()
		setSourcesError(undefined)
		requestYouTube<{ sources: YouTubeSource[] }>('sources', 'GET', controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) {
					setSources(result.sources)
				}
			},
			(error: Error) => {
				if (!controller.signal.aborted) {
					setSourcesError(error.message)
				}
			}
		)
		return () => controller.abort()
	}, [available, revision])
	return { sources, setSources, sourcesError, reloadSources: () => setRevision((value) => value + 1) }
}

function YouTubeCollectionRow({
	source,
	automaticAvailable,
	job,
	actions,
}: {
	source: YouTubeSource
	automaticAvailable: boolean
	job?: YouTubeVerification
	actions: ReactNode
}) {
	return (
		<CollectionListRow
			title={youTubeSourceName(source)}
			to={youTubeSourcePath(source.id)}
			artwork={<MediaPoster kind="show" url={source.tvdbMatch?.posterUrl ?? source.thumbnailUrl} />}
			description={`${sourceKinds[source.kind]} · ${source.videoCount.toLocaleString()} ${source.videoCount === 1 ? 'episode' : 'episodes'}`}
			status={
				<>
					<Chip size="sm" variant="flat" color={source.paused ? 'warning' : 'success'}>
						{source.paused ? 'Paused' : 'Enabled'}
					</Chip>
					<YouTubeSourceCheck source={source} job={job} readable={true} />
					{!source.paused && source.intervalSeconds > 0 && (
						<span className="shrink-0 self-center">
							{source.localFolder
								? automaticAvailable
									? `Every ${formatYouTubeInterval(source.intervalSeconds)}`
									: 'Auto-download unavailable'
								: 'Needs folder'}
						</span>
					)}
				</>
			}
			actions={actions}
		/>
	)
}

function describeSourceCount(sources?: YouTubeSource[]) {
	return sources ? `${sources.length.toLocaleString()} ${sources.length === 1 ? 'source' : 'sources'}` : undefined
}

function AddSourceButton({ available, onPress }: { available: boolean; onPress: () => void }) {
	return available ? (
		<Button
			size="sm"
			color="primary"
			className="shrink-0 rounded-full max-sm:min-h-11"
			startContent={<IconPlus aria-hidden={true} size={16} />}
			onPress={onPress}
		>
			Add source
		</Button>
	) : null
}

export function LibraryYouTubePage() {
	const { status, statusError, retryStatus } = useYouTubeStatus()
	const available = status?.available === true
	const automaticAvailable = status?.automaticDownloadAvailable === true
	const { sources, setSources, sourcesError, reloadSources } = useYouTubeSources(available, automaticAvailable)
	const [dialog, setDialog] = useState<SourceDialog>()
	const [imported, setImported] = useState<YouTubeImportSummary>()
	const [changing, setChanging] = useState<number>()
	const [presentation, setPresentation] = useLibraryPresentation(tableId)
	const update = useYouTubeAction()
	const verification = useYouTubeVerification(reloadSources)
	const refresh = useYouTubeRefresh(reloadSources, available ? 'refresh' : undefined)

	function saveSource(saved: YouTubeSource) {
		setSources((current) => [...(current ?? []).filter(({ id }) => id !== saved.id), saved])
		reloadSources()
	}

	async function toggleSource({ id, paused }: YouTubeSource) {
		setChanging(id)
		const result = await update.run((signal) => requestYouTube<YouTubeSource>(`sources/${id}`, 'PATCH', signal, { paused: !paused }))
		if (result) {
			saveSource(result)
		}
		setChanging(undefined)
	}

	const columns: MediaColumn<YouTubeSource>[] = [
		{
			key: 'name',
			label: 'Title',
			rowHeader: true,
			compact: { span: 'full' },
			sort: youTubeSourceName,
			cell: (source) => <YouTubeSourceTitle source={source} />,
		},
		{
			key: 'kind',
			label: 'Type',
			compact: { span: 'half', showLabel: true },
			sort: ({ kind }) => sourceKinds[kind],
			cell: ({ kind }) => sourceKinds[kind],
		},
		{
			key: 'tvdb',
			label: 'TVDB',
			compact: { span: 'half', showLabel: true },
			sort: ({ tvdbMatch }) => tvdbMatch?.title ?? null,
			cell: ({ tvdbMatch }) =>
				tvdbMatch ? (
					<Link href={youTubeTVDBUrl(tvdbMatch)} isExternal={true} aria-label={`View ${tvdbMatch.title} on TVDB`}>
						<CompactStatusIcon icon={IconLink} label={`Matched to ${tvdbMatch.title}`} color="success" />
					</Link>
				) : (
					'—'
				),
		},
		{
			key: 'status',
			label: 'Status',
			compact: { span: 'half', showLabel: true },
			sort: ({ paused }) => (paused ? 'Paused' : 'Enabled'),
			cell: (source) => <SourceStatus source={source} automaticAvailable={automaticAvailable} />,
		},
		{
			key: 'videos',
			label: 'Episodes',
			compact: { span: 'half', showLabel: true },
			sort: ({ videoCount }) => videoCount,
			cell: (source) => (
				<Link
					as={RouterLink}
					size="sm"
					to={youTubeSourcePath(source.id)}
					aria-label={`View episodes for ${youTubeSourceName(source)}`}
				>
					{source.videoCount.toLocaleString()}
				</Link>
			),
		},
		{
			key: 'lastChecked',
			label: 'Last checked',
			compact: { span: 'full', showLabel: true },
			sort: ({ lastCheckedAt }) => lastCheckedAt ?? null,
			cell: ({ lastCheckedAt }) =>
				lastCheckedAt ? <time dateTime={lastCheckedAt}>{new Date(lastCheckedAt).toLocaleString()}</time> : '—',
		},
		{
			key: 'verification',
			label: 'Verification',
			compact: { span: 'full', showLabel: true },
			cell: (source) => <YouTubeSourceCheck source={source} job={verification.jobs.get(source.id)} />,
		},
		{
			key: 'actions',
			label: 'Actions',
			compact: { span: 'full' },
			cell: (source) => {
				const running = verificationRunning(verification.jobs.get(source.id))
				const name = youTubeSourceName(source)
				return (
					<div className="flex items-center gap-1">
						<Button
							size="sm"
							variant="flat"
							startContent={<IconRefresh aria-hidden={true} size={16} />}
							aria-label={`Verify ${name}`}
							isDisabled={!status?.verificationAvailable || running || changing === source.id}
							onPress={() => verification.verify(source.id)}
						>
							Verify
						</Button>
						<Dropdown placement="bottom-end" classNames={{ content: 'qwb-glass-menu' }}>
							<DropdownTrigger>
								<Button
									size="sm"
									variant="light"
									className="max-sm:size-11"
									aria-label={`Actions for ${name}`}
									isIconOnly={true}
									isDisabled={running || update.pending}
									isLoading={changing === source.id}
								>
									<IconDots size={18} aria-hidden={true} />
								</Button>
							</DropdownTrigger>
							<DropdownMenu
								aria-label={`Actions for ${name}`}
								onAction={(action) => {
									if (action === 'toggle') {
										toggleSource(source)
									} else if (action === 'edit' || action === 'remove' || action === 'match') {
										setDialog({ kind: action, source })
									}
								}}
							>
								<DropdownItem key="edit" startContent={<IconEdit aria-hidden={true} size={16} />}>
									Edit
								</DropdownItem>
								{status?.tvdbAvailable ? (
									<DropdownItem key="match" startContent={<IconLink aria-hidden={true} size={16} />}>
										{source.tvdbMatch ? 'Change TVDB match' : 'Match TVDB'}
									</DropdownItem>
								) : null}
								<DropdownItem
									key="toggle"
									startContent={
										source.paused ? (
											<IconPlayerPlay aria-hidden={true} size={16} />
										) : (
											<IconPlayerPause aria-hidden={true} size={16} />
										)
									}
								>
									{source.paused ? 'Enable' : 'Pause'}
								</DropdownItem>
								<DropdownItem key="remove" color="danger" startContent={<IconTrash aria-hidden={true} size={16} />}>
									Remove
								</DropdownItem>
							</DropdownMenu>
						</Dropdown>
					</div>
				)
			},
		},
	]

	return (
		<LibraryTablePage
			title="YouTube"
			label="YouTube library"
			description={describeSourceCount(sources)}
			titleAction={<AddSourceButton available={available} onPress={() => setDialog({ kind: 'add' })} />}
		>
			<YouTubeLibraryStatus status={status} error={statusError} onRetry={retryStatus} />
			{available && (
				<>
					<YouTubeLoadError message={sourcesError} onRetry={reloadSources} />
					<MediaError message={update.error} />
					<MediaError message={refresh.error} />
					<YouTubeRefreshProgress job={refresh.job} />
					{imported && <output className="text-small text-success-700 dark:text-success">{formatImportSummary(imported)}</output>}
					<MediaTable
						tableId={tableId}
						label="YouTube sources"
						fillViewport={true}
						fillColumn="name"
						compactCards={true}
						renderCompactRow={(source) => (
							<YouTubeCollectionRow
								source={source}
								automaticAvailable={automaticAvailable}
								job={verification.jobs.get(source.id)}
								actions={columns.find(({ key }) => key === 'actions')?.cell(source)}
							/>
						)}
						renderCard={
							presentation === 'posters'
								? (source) => <YouTubeSourceCard source={source} automaticAvailable={automaticAvailable} />
								: undefined
						}
						allowAllRows={true}
						searchLabel="Search YouTube sources"
						searchFields={sourceSearchFields}
						initialSort={{ column: 'name', direction: 'ascending' }}
						rows={sources ?? []}
						rowKey={({ id }) => id}
						columns={columns}
						onRowContextMenu={
							status.tvdbAvailable
								? (source, event) => {
										event.preventDefault()
										setDialog({ kind: 'match', source })
									}
								: undefined
						}
						loading={sources === undefined && !sourcesError}
						emptyContent="No YouTube sources."
						controls={
							<div className="qwb-collection-filters flex flex-wrap gap-2">
								<Button
									size="sm"
									variant="flat"
									className="qwb-glass-control max-sm:min-h-11"
									title="Verify all sources, including paused sources, without starting downloads."
									startContent={<IconRefresh aria-hidden={true} size={16} />}
									isDisabled={!(status.verificationAvailable || status.storageAvailable)}
									isLoading={refresh.running}
									onPress={() => refresh.start('refresh')}
								>
									Refresh YouTube
								</Button>
								<Button
									size="sm"
									variant="flat"
									className="qwb-glass-control max-sm:min-h-11"
									startContent={<IconFileImport aria-hidden={true} size={16} />}
									onPress={() => setDialog({ kind: 'import' })}
								>
									Import
								</Button>
								<details className="qwb-source-tools">
									<summary>
										<IconDots size={17} aria-hidden={true} /> Source tools
									</summary>
									<div className="flex flex-wrap gap-2 px-2 pb-2">
										<YouTubeFolderMatchesDialog enabled={status.storageAvailable} onApplied={reloadSources} />
										<YouTubeDownloadSettingsButton />
									</div>
								</details>
								<LibraryPresentationSwitch value={presentation} onChange={setPresentation} />
							</div>
						}
					/>
				</>
			)}
			{(dialog?.kind === 'add' || dialog?.kind === 'edit') && (
				<YouTubeSourceDialog
					source={dialog.kind === 'edit' ? dialog.source : undefined}
					onClose={() => setDialog(undefined)}
					onSaved={(saved) => {
						verification.clear(saved.id)
						saveSource(saved)
						setDialog(undefined)
					}}
				/>
			)}
			{dialog?.kind === 'remove' && (
				<RemoveYouTubeSourceDialog
					source={dialog.source}
					onClose={() => setDialog(undefined)}
					onRemoved={() => {
						verification.clear(dialog.source.id)
						setSources((current) => current?.filter(({ id }) => id !== dialog.source.id))
						reloadSources()
						setDialog(undefined)
					}}
				/>
			)}
			{dialog?.kind === 'import' && (
				<YouTubeImportDialog
					onClose={() => setDialog(undefined)}
					onImported={(summary) => {
						setImported(summary)
						reloadSources()
						setDialog(undefined)
					}}
				/>
			)}
			{dialog?.kind === 'match' && (
				<YouTubeTVDBMatchDialog
					source={dialog.source}
					onClose={() => setDialog(undefined)}
					onMatched={(source) => {
						saveSource(source)
						setDialog(undefined)
					}}
				/>
			)}
		</LibraryTablePage>
	)
}
