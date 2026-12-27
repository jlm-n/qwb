import { useHasContextualHeader } from '@/components/layout/ContextualHeader'
import { MediaDetailHero, MediaDetailLayout } from '@/components/library/MediaDetailsHeader'
import { MediaPoster } from '@/components/library/MediaPoster'
import { MediaError } from '@/components/library/mediaStatus'
import { YouTubeDownloadSettingsDialog } from '@/components/youtube/YouTubeDownloadSettingsDialog'
import { YouTubeEpisodeSeasons } from '@/components/youtube/YouTubeEpisodeSeasons'
import { YouTubeFolderDialog } from '@/components/youtube/YouTubeFolderDialog'
import { RemoveYouTubeSourceDialog, YouTubeSourceDialog } from '@/components/youtube/YouTubeSourceDialog'
import { YouTubeTVDBMatchDialog } from '@/components/youtube/YouTubeTVDBMatchDialog'
import {
	type YouTubeSource,
	type YouTubeVideo,
	formatYouTubeInterval,
	requestYouTube,
	useYouTubeAction,
	useYouTubeStatus,
	youTubeSourceName,
	youTubeTVDBUrl,
} from '@/components/youtube/api'
import { YouTubeRefreshProgress, useYouTubeRefresh } from '@/components/youtube/useYouTubeRefresh'
import { type YouTubeVerification, useYouTubeVerification, verificationRunning } from '@/components/youtube/useYouTubeVerification'
import { YouTubeMediaInfoScanButton, useYouTubeMediaInfoScan } from '@/components/youtube/youtube-media-info-scan'
import { Button, Chip, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Link, Progress, Spinner } from '@heroui/react'
import {
	IconArrowLeft,
	IconBrandYoutube,
	IconChevronDown,
	IconDots,
	IconEdit,
	IconFolder,
	IconFolderSearch,
	IconLink,
	IconLinkOff,
	IconPlayerPause,
	IconPlayerPlay,
	IconRefresh,
	IconSettings,
	IconTrash,
} from '@tabler/icons-react'
import { type Key, type ReactNode, useCallback, useEffect, useState } from 'react'
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom'

const youTubeLibraryPath = '/library/youtube'
const numericSourceID = /^[1-9]\d*$/
const sourceDialogs = ['edit', 'match', 'remove', 'folder', 'downloadSettings'] as const
type SourceDialog = (typeof sourceDialogs)[number]

function BackToYouTube() {
	return (
		<RouterLink
			className="inline-flex items-center gap-1.5 text-small text-primary hover:underline"
			to={youTubeLibraryPath}
			aria-label="Back to YouTube"
		>
			<IconArrowLeft size={16} aria-hidden={true} />
			YouTube
		</RouterLink>
	)
}

function LocalFolderOverview({ source }: { source: YouTubeSource }) {
	return (
		<div className="qwb-detail-storage">
			<IconFolder size={17} aria-hidden={true} />
			<dl>
				<dt className="sr-only">Local folder</dt>
				<dd>{source.localFolder || 'Unassigned'}</dd>
				{source.lastSuccessfulAt && (
					<>
						<dt className="sr-only">Last verified</dt>
						<dd className="qwb-detail-folder">
							Verified{' '}
							<time dateTime={source.lastSuccessfulAt} title={new Date(source.lastSuccessfulAt).toLocaleString()}>
								{new Date(source.lastSuccessfulAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
							</time>
						</dd>
					</>
				)}
				{source.localFolder && (
					<>
						<dt className="sr-only">Last folder scan</dt>
						<dd className="qwb-detail-folder">
							{source.lastScanAt ? (
								<>
									Scanned{' '}
									<time dateTime={source.lastScanAt} title={new Date(source.lastScanAt).toLocaleString()}>
										{new Date(source.lastScanAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
									</time>{' '}
									· {(source.localFileCount ?? 0).toLocaleString()} files
								</>
							) : (
								'Folder not scanned'
							)}
						</dd>
					</>
				)}
			</dl>
		</div>
	)
}

function automaticScheduleState(source: YouTubeSource, available: boolean) {
	if (source.intervalSeconds <= 0) {
		return 'Off'
	}
	if (source.paused) {
		return `Paused · Every ${formatYouTubeInterval(source.intervalSeconds)}`
	}
	if (!source.localFolder) {
		return 'Folder required'
	}
	return available ? `Every ${formatYouTubeInterval(source.intervalSeconds)}` : 'Unavailable'
}

function canDownloadAutomatically(source: YouTubeSource | undefined, available: boolean) {
	return Boolean(available && source?.localFolder && !source.paused && source.intervalSeconds > 0)
}

function AutomaticScheduleOverview({ source, available }: { source: YouTubeSource; available: boolean }) {
	const scheduled = canDownloadAutomatically(source, available)
	const check = source.nextAutomaticCheckAt ?? source.lastAutomaticCheckAt
	return scheduled && (check || source.automaticError) ? (
		<dl className="qwb-detail-facts">
			<dt className="sr-only">Automatic downloads</dt>
			{scheduled && check && (
				<dd className="text-tiny text-default-600">
					{source.nextAutomaticCheckAt ? 'Next check' : 'Last check'}{' '}
					<time dateTime={check}>{new Date(check).toLocaleString()}</time>
				</dd>
			)}
			{scheduled && source.automaticError && (
				<dd className="max-w-full text-tiny text-danger [overflow-wrap:anywhere]" title={source.automaticError}>
					{source.automaticError}
				</dd>
			)}
		</dl>
	) : null
}

function YouTubeSourceHeader({
	source,
	automaticAvailable,
	actions,
	contextual,
}: { source: YouTubeSource; automaticAvailable: boolean; actions: ReactNode; contextual: boolean }) {
	const title = youTubeSourceName(source)
	const match = source.tvdbMatch
	return (
		<MediaDetailHero
			artwork={match?.posterUrl || source.thumbnailUrl}
			poster={<MediaPoster kind="show" size="large" url={match?.posterUrl || source.thumbnailUrl} alt={`${title} poster`} />}
			breadcrumb={!contextual && <BackToYouTube />}
			title={title}
			summary={
				<>
					<span className="qwb-detail-caption">
						{source.kind === 'channel' ? 'Channel' : 'Playlist'} · {source.videoCount.toLocaleString()}{' '}
						{source.videoCount === 1 ? 'episode' : 'episodes'}
						{match?.year != null && ` · ${match.year}`}
					</span>
					<Chip size="sm" variant="flat" color={source.paused ? 'warning' : 'success'}>
						{source.paused ? 'Paused' : 'Enabled'}
					</Chip>
					<Chip
						size="sm"
						variant="flat"
						aria-label={`Automatic downloads: ${automaticScheduleState(source, automaticAvailable)}`}
					>
						{automaticScheduleState(source, automaticAvailable)}
					</Chip>
				</>
			}
			facts={
				<>
					<LocalFolderOverview source={source} />
					<AutomaticScheduleOverview source={source} available={automaticAvailable} />
				</>
			}
			relatedLinks={
				<>
					<Link href={source.url} isExternal={true} size="sm" className="gap-1">
						<IconBrandYoutube size={16} aria-hidden={true} />
						YouTube
					</Link>
					{match && (
						<Link href={youTubeTVDBUrl(match)} isExternal={true} size="sm" aria-label={`View ${match.title} on TVDB`}>
							TVDB
						</Link>
					)}
				</>
			}
			actions={actions}
			actionLabel="YouTube source actions"
		/>
	)
}

function YouTubeSourceMenu({
	source,
	canMatch,
	canStore,
	disabled,
	compact,
	onAction,
}: {
	source: YouTubeSource
	canMatch: boolean
	canStore: boolean
	disabled: boolean
	compact: boolean
	onAction: (key: Key) => void
}) {
	const ToggleIcon = source.paused ? IconPlayerPlay : IconPlayerPause
	const disabledActions = [...(canMatch ? [] : ['match']), ...(canStore ? [] : ['folder'])]
	return (
		<Dropdown placement={compact ? 'bottom-end' : 'bottom-start'} classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					size="sm"
					variant="flat"
					className={compact ? 'qwb-contextual-tool' : 'qwb-glass-control'}
					aria-label={compact ? 'Actions' : undefined}
					isIconOnly={compact}
					startContent={!compact && <IconDots size={16} aria-hidden={true} />}
					endContent={!compact && <IconChevronDown size={16} aria-hidden={true} />}
					isDisabled={disabled}
				>
					{compact ? <IconDots size={20} aria-hidden={true} /> : 'Actions'}
				</Button>
			</DropdownTrigger>
			<DropdownMenu aria-label="YouTube source actions" disabledKeys={disabledActions} onAction={onAction}>
				<DropdownItem key="edit" startContent={<IconEdit size={16} aria-hidden={true} />}>
					Edit source
				</DropdownItem>
				<DropdownItem key="downloadSettings" startContent={<IconSettings size={16} aria-hidden={true} />}>
					Download settings
				</DropdownItem>
				<DropdownItem key="toggle" startContent={<ToggleIcon size={16} aria-hidden={true} />}>
					{source.paused ? 'Enable' : 'Pause'}
				</DropdownItem>
				<DropdownItem
					key="folder"
					startContent={<IconFolder size={16} aria-hidden={true} />}
					description={canStore ? undefined : 'YouTube media root is not configured'}
				>
					{source.localFolder ? 'Change local folder' : 'Choose local folder'}
				</DropdownItem>
				<DropdownItem
					key="match"
					startContent={<IconLink size={16} aria-hidden={true} />}
					description={canMatch ? undefined : 'TVDB is not configured'}
				>
					{source.tvdbMatch ? 'Change TVDB match' : 'Match TVDB'}
				</DropdownItem>
				{source.tvdbMatch ? (
					<DropdownItem key="clearMatch" startContent={<IconLinkOff size={16} aria-hidden={true} />}>
						Remove TVDB match
					</DropdownItem>
				) : null}
				<DropdownItem key="remove" color="danger" startContent={<IconTrash size={16} aria-hidden={true} />}>
					Remove source
				</DropdownItem>
			</DropdownMenu>
		</Dropdown>
	)
}

function YouTubeSourceActions({
	source,
	job,
	canVerify,
	canMatch,
	canStore,
	scanning,
	busy,
	onVerify,
	onScan,
	mediaInfoScanButton,
	onAction,
	placement,
}: {
	source: YouTubeSource
	job?: YouTubeVerification
	canVerify: boolean
	canMatch: boolean
	canStore: boolean
	scanning: boolean
	busy: boolean
	onVerify: () => void
	onScan: () => void
	mediaInfoScanButton?: ReactNode
	onAction: (key: Key) => void
	placement: 'hero' | 'contextual' | 'all'
}) {
	const verifying = verificationRunning(job)
	const disabled = verifying || scanning || busy
	const compact = placement === 'contextual'
	return (
		<>
			{!compact && (
				<>
					<Button
						size="sm"
						variant="flat"
						className="qwb-detail-command"
						startContent={<IconRefresh size={16} aria-hidden={true} />}
						isDisabled={!canVerify || disabled}
						onPress={onVerify}
					>
						Verify
					</Button>
					{canStore && source.localFolder && (
						<Button
							size="sm"
							variant="flat"
							className="qwb-detail-command"
							startContent={<IconFolderSearch size={16} aria-hidden={true} />}
							isDisabled={disabled}
							onPress={onScan}
						>
							Scan folder
						</Button>
					)}
					{mediaInfoScanButton}
				</>
			)}
			{placement !== 'hero' && (
				<YouTubeSourceMenu
					source={source}
					canMatch={canMatch}
					canStore={canStore}
					disabled={disabled}
					compact={compact}
					onAction={onAction}
				/>
			)}
			{!compact && verifying && (
				<Progress
					label={job?.status === 'queued' ? 'Verification queued' : 'Verifying episodes'}
					className="basis-full sm:max-w-60"
					size="sm"
					isIndeterminate={true}
				/>
			)}
		</>
	)
}

function useYouTubeSourceData(path: string, available: boolean) {
	const [data, setData] = useState<{ source: YouTubeSource; videos: YouTubeVideo[] }>()
	const [error, setError] = useState<string>()
	const [revision, setRevision] = useState(0)
	const reload = useCallback(() => setRevision((value) => value + 1), [])
	// biome-ignore lint/correctness/useExhaustiveDependencies: Mutations and verification invalidate the cached source and episode list.
	useEffect(() => {
		if (!available) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		setError(undefined)
		Promise.all([
			requestYouTube<YouTubeSource>(path, 'GET', signal),
			requestYouTube<{ videos: YouTubeVideo[] }>(`${path}/videos`, 'GET', signal),
		]).then(
			([source, { videos }]) => {
				if (!signal.aborted) {
					setData({ source, videos })
				}
			},
			(error: Error) => {
				if (!signal.aborted) {
					setError(error.message)
				}
			}
		)
		return () => controller.abort()
	}, [available, path, revision])

	return {
		data,
		error,
		reload,
		setSource: (source: YouTubeSource) =>
			setData(
				(current) =>
					current && {
						source,
						videos:
							source.url === current.source.url && source.localFolder === current.source.localFolder ? current.videos : [],
					}
			),
	}
}

function useAutomaticCheckRefresh(watch: boolean, reload: () => void) {
	useEffect(() => {
		if (!watch) {
			return
		}
		function updateVisibleSource() {
			if (document.visibilityState === 'visible') {
				reload()
			}
		}
		const timer = setInterval(updateVisibleSource, 12_000)
		document.addEventListener('visibilitychange', updateVisibleSource)
		return () => {
			clearInterval(timer)
			document.removeEventListener('visibilitychange', updateVisibleSource)
		}
	}, [watch, reload])
}

function YouTubeSourceModal({
	dialog,
	source,
	onClose,
	onSaved,
	onRemoved,
}: {
	dialog?: SourceDialog
	source: YouTubeSource
	onClose: () => void
	onSaved: (source: YouTubeSource) => void
	onRemoved: () => void
}) {
	switch (dialog) {
		case 'edit':
			return <YouTubeSourceDialog source={source} onClose={onClose} onSaved={onSaved} />
		case 'downloadSettings':
			return <YouTubeDownloadSettingsDialog source={source} onClose={onClose} />
		case 'match':
			return <YouTubeTVDBMatchDialog source={source} onClose={onClose} onMatched={onSaved} />
		case 'folder':
			return <YouTubeFolderDialog source={source} onClose={onClose} onSaved={onSaved} />
		case 'remove':
			return <RemoveYouTubeSourceDialog source={source} onClose={onClose} onRemoved={onRemoved} />
		default:
			return null
	}
}

function SourceLoadState({ available, error, onRetry }: { available?: boolean; error?: string; onRetry: () => void }) {
	if (available === false) {
		return <MediaError message="The YouTube library is disabled on this server." />
	}
	if (!error) {
		return <Spinner size="sm" aria-label="Loading YouTube source" className="self-center py-4" />
	}
	return (
		<>
			<MediaError message={error} />
			<Button size="sm" variant="flat" className="self-start" onPress={onRetry}>
				Retry
			</Button>
		</>
	)
}

function SourceContent({ id }: { id: number }) {
	const contextual = useHasContextualHeader()
	const navigate = useNavigate()
	const path = `sources/${id}`
	const { status, statusError, retryStatus } = useYouTubeStatus()
	const available = status?.available === true
	const { data, error, reload, setSource } = useYouTubeSourceData(path, available)
	const [dialog, setDialog] = useState<SourceDialog>()
	const action = useYouTubeAction()
	const verification = useYouTubeVerification(reload)
	const scanPath = `${path}/scan`
	const scan = useYouTubeRefresh(reload, status?.storageAvailable && data?.source.localFolder ? scanPath : undefined)
	const mediaInfoAvailable = status?.mediaInfoAvailable === true
	const mediaInfoScan = useYouTubeMediaInfoScan(id, mediaInfoAvailable && Boolean(data?.source.localFolder), reload)
	const job = verification.jobs.get(id)
	const loadError = statusError ?? error
	const automaticAvailable = status?.automaticDownloadAvailable === true
	const watchAutomatic = canDownloadAutomatically(data?.source, automaticAvailable)
	useAutomaticCheckRefresh(watchAutomatic && !dialog && !action.pending && !scan.running && !verificationRunning(job), reload)

	if (!data) {
		return (
			<>
				<BackToYouTube />
				<SourceLoadState available={status?.available} error={loadError} onRetry={statusError ? retryStatus : reload} />
			</>
		)
	}

	const { source, videos } = data
	const hasLocalFiles = videos.some(({ localFiles }) => localFiles && localFiles.length > 0)

	function handleSaved(updated: YouTubeSource) {
		setSource(updated)
		reload()
		setDialog(undefined)
	}

	async function toggleSource() {
		const updated = await action.run((signal) => requestYouTube<YouTubeSource>(path, 'PATCH', signal, { paused: !source.paused }))
		if (updated) {
			handleSaved(updated)
		}
	}

	async function clearMatch() {
		const updated = await action.run((signal) => requestYouTube<YouTubeSource>(`${path}/tvdb-match`, 'PUT', signal, { id: null }))
		if (updated) {
			handleSaved(updated)
		}
	}

	function handleAction(key: Key) {
		const nextDialog = sourceDialogs.find((kind) => kind === key)
		if (nextDialog) {
			setDialog(nextDialog)
		} else if (key === 'toggle') {
			toggleSource()
		} else if (key === 'clearMatch') {
			clearMatch()
		}
	}
	const actionProps = {
		source,
		job,
		canVerify: status?.verificationAvailable === true,
		canMatch: status?.tvdbAvailable === true,
		canStore: status?.storageAvailable === true,
		scanning: scan.running,
		busy: action.pending,
		onVerify: () => verification.verify(id),
		onScan: () => scan.start(scanPath),
		onAction: handleAction,
	}

	return (
		<MediaDetailLayout
			inspector={
				<YouTubeSourceHeader
					source={source}
					automaticAvailable={automaticAvailable}
					contextual={contextual}
					actions={
						<YouTubeSourceActions
							{...actionProps}
							placement={contextual ? 'hero' : 'all'}
							mediaInfoScanButton={
								mediaInfoAvailable && source.localFolder && hasLocalFiles ? (
									<YouTubeMediaInfoScanButton
										scope={youTubeSourceName(source)}
										disabled={mediaInfoScan.running}
										onScan={() => mediaInfoScan.start()}
									/>
								) : undefined
							}
						/>
					}
				/>
			}
		>
			<MediaError
				message={
					loadError ??
					action.error ??
					job?.error ??
					(job?.status !== 'succeeded' ? source.lastError : undefined) ??
					scan.error ??
					source.scanError ??
					undefined
				}
			/>
			<YouTubeRefreshProgress job={scan.job} />
			<MediaError message={mediaInfoScan.error} />
			<YouTubeEpisodeSeasons
				key={source.localFolder ?? ''}
				source={source}
				videos={videos}
				storageAvailable={status?.storageAvailable === true}
				downloadAvailable={status?.downloadAvailable === true}
				mediaInfoAvailable={mediaInfoAvailable}
				mediaInfoScanRunning={mediaInfoScan.running}
				mediaInfoScanJob={mediaInfoScan.job}
				onScanSeasonMediaInfo={mediaInfoScan.start}
				watchAutomatic={watchAutomatic}
				onFilesChanged={reload}
				headerActions={contextual ? <YouTubeSourceActions {...actionProps} placement="contextual" /> : undefined}
			/>
			<YouTubeSourceModal
				dialog={dialog}
				source={source}
				onClose={() => setDialog(undefined)}
				onSaved={handleSaved}
				onRemoved={() => navigate(youTubeLibraryPath, { replace: true })}
			/>
		</MediaDetailLayout>
	)
}

export function LibraryYouTubeSourcePage() {
	const { id } = useParams()
	const sourceId = Number(id)
	return (
		<section className="qwb-detail-page" aria-label="YouTube source details">
			{id && numericSourceID.test(id) && Number.isSafeInteger(sourceId) ? (
				<SourceContent key={sourceId} id={sourceId} />
			) : (
				<>
					<BackToYouTube />
					<MediaError message="YouTube source not found." />
				</>
			)}
		</section>
	)
}
