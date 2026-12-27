import { MediaArtworkHeader } from '@/components/library/MediaArtworkHeader'
import { MediaPoster } from '@/components/library/MediaPoster'
import { MediaError } from '@/components/library/mediaStatus'
import { YouTubeDownloadSettingsDialog } from '@/components/youtube/YouTubeDownloadSettingsDialog'
import { YouTubeEpisodeSeasons } from '@/components/youtube/YouTubeEpisodeSeasons'
import { YouTubeFolderDialog } from '@/components/youtube/YouTubeFolderDialog'
import { RemoveYouTubeSourceDialog, YouTubeSourceDialog } from '@/components/youtube/YouTubeSourceDialog'
import { YouTubeTVDBMatchDialog } from '@/components/youtube/YouTubeTVDBMatchDialog'
import { YouTubeThumbnail } from '@/components/youtube/YouTubeThumbnail'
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
	IconBrandYoutube,
	IconChevronDown,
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
		<RouterLink className="text-small text-primary hover:underline" to={youTubeLibraryPath}>
			Back to YouTube
		</RouterLink>
	)
}

function LocalFolderOverview({ source }: { source: YouTubeSource }) {
	if (!source.localFolder) {
		return (
			<div>
				<dt className="text-default-600">Local folder</dt>
				<dd className="font-medium">Unassigned</dd>
			</div>
		)
	}
	const count = source.localFileCount ?? 0
	return (
		<>
			<div className="min-w-0">
				<dt className="text-default-600">Local folder</dt>
				<dd className="font-medium [overflow-wrap:anywhere]">{source.localFolder}</dd>
			</div>
			<div>
				<dt className="text-default-600">Last folder scan</dt>
				<dd className="font-medium">
					{source.lastScanAt ? (
						<>
							<time dateTime={source.lastScanAt}>{new Date(source.lastScanAt).toLocaleString()}</time>
							<span className="text-default-600">
								{' '}
								· {count.toLocaleString()} {count === 1 ? 'file' : 'files'}
							</span>
						</>
					) : (
						'Not scanned'
					)}
				</dd>
			</div>
		</>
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

function AutomaticScheduleOverview({ source, available }: { source: YouTubeSource; available: boolean }) {
	const scheduled = available && source.intervalSeconds > 0 && !source.paused && Boolean(source.localFolder)
	const check = source.nextAutomaticCheckAt ?? source.lastAutomaticCheckAt
	return (
		<div>
			<dt className="text-default-600">Automatic downloads</dt>
			<dd className="font-medium">{automaticScheduleState(source, available)}</dd>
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
		</div>
	)
}

function YouTubeSourceHeader({
	source,
	automaticAvailable,
	actions,
}: { source: YouTubeSource; automaticAvailable: boolean; actions: ReactNode }) {
	const title = youTubeSourceName(source)
	const match = source.tvdbMatch
	return (
		<MediaArtworkHeader
			poster={match?.posterUrl || source.thumbnailUrl}
			className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 p-3 sm:gap-x-5 sm:gap-y-2 sm:p-5"
		>
			<div className="sm:row-span-2">
				{match?.posterUrl ? (
					<MediaPoster
						kind="show"
						size="large"
						url={match.posterUrl}
						alt={`${match.title} poster`}
						className="max-sm:w-[4.5rem]"
					/>
				) : (
					<YouTubeThumbnail url={source.thumbnailUrl} kind={source.kind} size="large" />
				)}
			</div>
			<div className="min-w-0">
				<BackToYouTube />
				<h1 className="mt-1 text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere] sm:text-3xl">{title}</h1>
				<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-default-600">
					<span>{source.kind === 'channel' ? 'Channel' : 'Playlist'}</span>
					<Chip size="sm" variant="flat" color={source.paused ? 'warning' : 'success'}>
						{source.paused ? 'Paused' : 'Enabled'}
					</Chip>
					{match?.year != null && <span>{match.year}</span>}
				</div>
				<dl className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-small">
					<div>
						<dt className="text-default-600">Episodes</dt>
						<dd className="font-medium tabular-nums">{source.videoCount.toLocaleString()}</dd>
					</div>
					{source.lastSuccessfulAt && (
						<div>
							<dt className="text-default-600">Last verified</dt>
							<dd className="font-medium">
								<time dateTime={source.lastSuccessfulAt}>{new Date(source.lastSuccessfulAt).toLocaleString()}</time>
							</dd>
						</div>
					)}
					<LocalFolderOverview source={source} />
					<AutomaticScheduleOverview source={source} available={automaticAvailable} />
				</dl>
				<div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
					<Link href={source.url} isExternal={true} size="sm" className="gap-1">
						<IconBrandYoutube size={16} aria-hidden={true} />
						YouTube
					</Link>
					{match && (
						<Link href={youTubeTVDBUrl(match)} isExternal={true} size="sm" aria-label={`View ${match.title} on TVDB`}>
							TVDB
						</Link>
					)}
				</div>
			</div>
			<section className="col-span-full flex flex-wrap items-center gap-2 sm:col-start-2" aria-label="YouTube source actions">
				{actions}
			</section>
		</MediaArtworkHeader>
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
}) {
	const verifying = verificationRunning(job)
	const disabled = verifying || scanning || busy
	const ToggleIcon = source.paused ? IconPlayerPlay : IconPlayerPause
	const disabledActions = [...(canMatch ? [] : ['match']), ...(canStore ? [] : ['folder'])]
	return (
		<>
			<Button
				size="sm"
				variant="flat"
				className="qwb-media-accent max-sm:min-h-11"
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
					className="max-sm:min-h-11"
					startContent={<IconFolderSearch size={16} aria-hidden={true} />}
					isDisabled={disabled}
					onPress={onScan}
				>
					Scan folder
				</Button>
			)}
			{mediaInfoScanButton}
			<Dropdown placement="bottom-start" classNames={{ content: 'qwb-glass-menu' }}>
				<DropdownTrigger>
					<Button
						size="sm"
						variant="flat"
						className="qwb-glass-control max-sm:min-h-11"
						endContent={<IconChevronDown size={16} aria-hidden={true} />}
						isDisabled={disabled}
					>
						Actions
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
			{verifying && (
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
	const automaticSource = data?.source
	const watchAutomatic = Boolean(
		automaticAvailable && automaticSource?.localFolder && !automaticSource.paused && automaticSource.intervalSeconds > 0
	)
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

	return (
		<>
			<YouTubeSourceHeader
				source={source}
				automaticAvailable={automaticAvailable}
				actions={
					<YouTubeSourceActions
						source={source}
						job={job}
						canVerify={status?.verificationAvailable === true}
						canMatch={status?.tvdbAvailable === true}
						canStore={status?.storageAvailable === true}
						scanning={scan.running}
						busy={action.pending}
						onVerify={() => verification.verify(id)}
						onScan={() => scan.start(scanPath)}
						mediaInfoScanButton={
							mediaInfoAvailable && source.localFolder && hasLocalFiles ? (
								<YouTubeMediaInfoScanButton
									scope={youTubeSourceName(source)}
									disabled={mediaInfoScan.running}
									onScan={() => mediaInfoScan.start()}
								/>
							) : undefined
						}
						onAction={handleAction}
					/>
				}
			/>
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
			/>
			<YouTubeSourceModal
				dialog={dialog}
				source={source}
				onClose={() => setDialog(undefined)}
				onSaved={handleSaved}
				onRemoved={() => navigate(youTubeLibraryPath, { replace: true })}
			/>
		</>
	)
}

export function LibraryYouTubeSourcePage() {
	const { id } = useParams()
	const sourceId = Number(id)
	return (
		<section className="flex w-full min-w-0 flex-col gap-3 p-3 sm:p-5" aria-label="YouTube source details">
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
