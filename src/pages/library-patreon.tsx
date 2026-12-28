import { type DownloadQueueJob, isActiveDownload, useDownloadQueue } from '@/api/downloadQueue'
import {
	type PatreonPost,
	type PatreonSource,
	type PatreonStatus,
	patreonSourceName,
	patreonSourcePath,
	requestPatreon,
	usePatreonAction,
	usePatreonResource,
} from '@/api/patreon'
import { LibraryTablePage } from '@/components/library/LibraryLayout'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { MediaError } from '@/components/library/mediaStatus'
import { PatreonSourceDialog } from '@/components/patreon/PatreonSourceDialog'
import { authClient } from '@/lib/authClient'
import { Alert, Button, Chip, Link, Progress, Spinner } from '@heroui/react'
import { IconDownload, IconEdit, IconPlus, IconRefresh } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom'

const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const sourceIdPattern = /^[1-9]\d*$/

function displayDate(value: string) {
	return dateOnly.test(value) ? new Date(`${value}T00:00:00`).toLocaleDateString() : new Date(value).toLocaleString()
}

function PatreonDate({ value }: { value?: string }) {
	return value ? <time dateTime={value}>{displayDate(value)}</time> : '—'
}

function PatreonAvailability({ status, error, retry }: { status?: PatreonStatus; error?: string; retry: () => void }) {
	if (error) {
		return (
			<div className="space-y-2">
				<MediaError message={error} />
				<Button size="sm" variant="flat" onPress={retry}>
					Retry connection
				</Button>
			</div>
		)
	}
	if (!status) {
		return <Spinner label="Connecting to Patreon" />
	}
	if (!status.available) {
		return (
			<Alert
				color="warning"
				variant="flat"
				description="Patreon is unavailable. An administrator can enable it in the server configuration."
			/>
		)
	}
	if (!(status.verificationAvailable && status.downloadAvailable)) {
		return (
			<Alert
				color="warning"
				variant="flat"
				description="Patreon needs yt-dlp and a Patreon cookie file on the server. Downloads also need a configured media directory."
			/>
		)
	}
}

function DownloadsLink() {
	return (
		<Link as={RouterLink} to="/downloads" size="sm" className="gap-1.5 rounded-medium bg-default/40 px-3 py-1.5 text-default-700">
			<IconDownload size={16} aria-hidden={true} />
			Downloads
		</Link>
	)
}

function scheduled(source: PatreonSource) {
	return !source.paused && source.intervalSeconds > 0 && Boolean(source.folder)
}

function refreshing(source: PatreonSource) {
	return Boolean(source.refreshing) || source.refreshStatus === 'queued' || source.refreshStatus === 'running'
}

function PatreonSourceOverview({ source }: { source: PatreonSource }) {
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-default-600">
			<Link href={source.url} size="sm" isExternal={true}>
				Open in Patreon
			</Link>
			{source.folder ? (
				<span>
					Folder <span className="font-medium text-foreground [overflow-wrap:anywhere]">{source.folder}</span>
				</span>
			) : (
				<span>No download folder configured</span>
			)}
			<span>
				Last checked <PatreonDate value={source.lastCheckedAt} />
			</span>
		</div>
	)
}

const sourceColumns: MediaColumn<PatreonSource>[] = [
	{
		key: 'name',
		label: 'Source',
		rowHeader: true,
		compact: { span: 'full' },
		sort: patreonSourceName,
		cell: (source) => (
			<Link as={RouterLink} size="sm" className="font-medium [overflow-wrap:anywhere]" to={patreonSourcePath(source.id)}>
				{patreonSourceName(source)}
			</Link>
		),
	},
	{
		key: 'folder',
		label: 'Download folder',
		compact: { span: 'full', showLabel: true },
		sort: ({ folder }) => folder,
		cell: ({ folder }) => folder || '—',
	},
	{
		key: 'sync',
		label: 'Automatic downloads',
		compact: { span: 'half', showLabel: true },
		sort: (source) => Number(scheduled(source)),
		cell: (source) => (
			<Chip size="sm" variant="flat" color={scheduled(source) ? 'success' : 'default'}>
				{scheduled(source) ? 'Enabled' : 'Off'}
			</Chip>
		),
	},
	{
		key: 'updated',
		label: 'Last checked',
		compact: { span: 'half', showLabel: true },
		sort: ({ lastCheckedAt }) => lastCheckedAt ?? null,
		cell: (source) => (refreshing(source) ? 'Refreshing…' : <PatreonDate value={source.lastCheckedAt} />),
	},
]

export function LibraryPatreonPage() {
	const navigate = useNavigate()
	const { data: session } = authClient.useSession()
	const canManage = session?.user.role === 'admin'
	const status = usePatreonResource<PatreonStatus>('status')
	const sources = usePatreonResource<{ sources: PatreonSource[] }>(status.data?.available ? 'sources' : undefined)
	const [adding, setAdding] = useState(false)
	return (
		<LibraryTablePage title="Patreon" label="Patreon sources">
			<PatreonAvailability status={status.data} error={status.error} retry={status.reload} />
			{status.data?.available && (
				<>
					<MediaError message={sources.error} />
					<MediaTable
						tableId="patreon-sources"
						label="Patreon sources"
						rows={sources.data?.sources ?? []}
						rowKey={({ id }) => id}
						columns={sourceColumns}
						fillViewport={true}
						fillColumn="name"
						compactCards={true}
						initialSort={{ column: 'name', direction: 'ascending' }}
						searchLabel="Search Patreon sources"
						searchFields={(source) => [patreonSourceName(source), source.url, source.folder]}
						loading={!(sources.data || sources.error)}
						emptyContent="No Patreon sources yet."
						controls={
							<div className="flex flex-wrap gap-2">
								{sources.error && (
									<Button size="sm" variant="flat" onPress={sources.reload}>
										Retry sources
									</Button>
								)}
								<DownloadsLink />
								{canManage && (
									<Button
										size="sm"
										color="primary"
										startContent={<IconPlus size={16} aria-hidden={true} />}
										onPress={() => setAdding(true)}
									>
										Add source
									</Button>
								)}
							</div>
						}
					/>
				</>
			)}
			{canManage && adding && (
				<PatreonSourceDialog onSaved={(source) => navigate(patreonSourcePath(source.id))} onClose={() => setAdding(false)} />
			)}
		</LibraryTablePage>
	)
}

function PostStatus({ post, job }: { post: PatreonPost; job?: DownloadQueueJob }) {
	if (job?.status === 'running') {
		return (
			<Progress
				className="w-36 max-w-full"
				size="sm"
				aria-label={`Downloading ${post.title}`}
				value={job.progress ?? 0}
				isIndeterminate={job.progress === undefined}
				showValueLabel={job.progress !== undefined}
			/>
		)
	}
	if (job?.status === 'retrying') {
		return (
			<div className="space-y-1">
				<Chip size="sm" color="warning" variant="flat">
					Retry scheduled
				</Chip>
				<div className="text-tiny text-default-600">
					<PatreonDate value={job.retryAt} />
				</div>
			</div>
		)
	}
	if (job?.status === 'queued') {
		return (
			<Chip size="sm" variant="flat">
				Queued
			</Chip>
		)
	}
	if (postDownloaded(post, job)) {
		return (
			<Chip size="sm" color="success" variant="flat" title={post.files?.join('\n')}>
				Downloaded
			</Chip>
		)
	}
	if (job?.status === 'failed') {
		return (
			<span className="block max-w-52 whitespace-normal text-tiny text-danger [overflow-wrap:anywhere]">
				{job.error || 'Download failed'}
			</span>
		)
	}
	if (job?.status === 'cancelled') {
		return (
			<Chip size="sm" variant="flat">
				Cancelled
			</Chip>
		)
	}
	return '—'
}

function postDownloaded(post: PatreonPost, job?: DownloadQueueJob) {
	return post.downloaded || (job?.status === 'succeeded' && !job.skipped)
}

function PostAction({
	post,
	job,
	available,
	working,
	download,
}: {
	post: PatreonPost
	job?: DownloadQueueJob
	available: boolean
	working?: string
	download: (post: PatreonPost) => void
}) {
	if (postDownloaded(post, job) || (job && isActiveDownload(job))) {
		return null
	}
	const label = job?.status === 'failed' ? 'Retry download' : 'Download'
	return (
		<Button
			size="sm"
			variant="flat"
			aria-label={`${label} ${post.title}`}
			isLoading={working === post.id}
			isDisabled={!available || Boolean(working)}
			onPress={() => download(post)}
		>
			{label}
		</Button>
	)
}

function usePatreonPosts(id: string, source: PatreonSource | undefined) {
	const sourcePath = `sources/${id}`
	const posts = usePatreonResource<{ posts: PatreonPost[] }>(source ? `${sourcePath}/posts` : undefined)
	const { reload: reloadPosts } = posts
	const { data: queue, refreshQueue } = useDownloadQueue(Boolean(source))
	const downloadAction = usePatreonAction()
	const [submittedJobs, setSubmittedJobs] = useState<DownloadQueueJob[]>([])
	const latestJobs = new Map<string, DownloadQueueJob>()
	for (const job of [...submittedJobs, ...(queue?.jobs ?? [])]) {
		if (job.provider === 'patreon' && job.sourceKey === id && job.id >= (latestJobs.get(job.itemId)?.id ?? 0)) {
			latestJobs.set(job.itemId, job)
		}
	}
	const downloads = [...latestJobs.values()]
		.filter((job) => job.status === 'succeeded' && !job.skipped)
		.map(({ id }) => id)
		.sort()
		.join(',')
	const previous = useRef<{ source: PatreonSource; downloads: string }>()
	useEffect(() => {
		if (source) {
			if (
				previous.current &&
				(previous.current.downloads !== downloads ||
					previous.current.source.lastCheckedAt !== source.lastCheckedAt ||
					(refreshing(previous.current.source) && !refreshing(source)))
			) {
				reloadPosts()
			}
			previous.current = { source, downloads }
		}
	}, [downloads, reloadPosts, source])

	async function download(post: PatreonPost) {
		const job = await downloadAction.run(post.id, (signal) =>
			requestPatreon<DownloadQueueJob>(`${sourcePath}/posts/${encodeURIComponent(post.id)}/download`, 'POST', signal)
		)
		if (job) {
			setSubmittedJobs((jobs) => [...jobs.filter((previous) => previous.itemId !== post.id), job])
			refreshQueue()
		}
	}
	return { posts, latestJobs, download, downloadAction }
}

function PatreonSourceDetails({ id }: { id: string }) {
	const { data: session } = authClient.useSession()
	const canManage = session?.user.role === 'admin'
	const status = usePatreonResource<PatreonStatus>('status')
	const sourcePath = `sources/${id}`
	const source = usePatreonResource<PatreonSource>(status.data?.available ? sourcePath : undefined, refreshing)
	const { posts, latestJobs, download, downloadAction } = usePatreonPosts(id, source.data)
	const refreshAction = usePatreonAction()
	const [editing, setEditing] = useState(false)

	async function refreshPosts() {
		const result = await refreshAction.run('refresh', (signal) =>
			requestPatreon<PatreonSource>(`${sourcePath}/refresh`, 'POST', signal)
		)
		if (result) {
			source.update(result)
			source.reload()
		}
	}

	const columns: MediaColumn<PatreonPost>[] = [
		{
			key: 'title',
			label: 'Post',
			rowHeader: true,
			compact: { span: 'full' },
			sort: ({ title }) => title,
			cell: ({ title, url }) => (
				<Link href={url} isExternal={true} size="sm" className="font-medium [overflow-wrap:anywhere]">
					{title}
				</Link>
			),
		},
		{
			key: 'date',
			label: 'Published',
			compact: { span: 'half', showLabel: true },
			sort: ({ airDate }) => airDate ?? null,
			cell: ({ airDate }) => <PatreonDate value={airDate} />,
		},
		{
			key: 'state',
			label: 'Download',
			compact: { span: 'half', showLabel: true },
			cell: (post) => <PostStatus post={post} job={latestJobs.get(post.id)} />,
		},
	]
	if (canManage) {
		columns.push({
			key: 'actions',
			label: 'Actions',
			compact: { span: 'full' },
			cell: (post) => (
				<PostAction
					post={post}
					job={latestJobs.get(post.id)}
					available={Boolean(status.data?.downloadAvailable && source.data?.folder)}
					working={downloadAction.working}
					download={download}
				/>
			),
		})
	}
	const isRefreshing = Boolean(refreshAction.working) || Boolean(source.data && refreshing(source.data))
	return (
		<LibraryTablePage title={source.data ? patreonSourceName(source.data) : 'Patreon'} label="Patreon source">
			<Link as={RouterLink} to="/library/patreon" size="sm" className="self-start">
				Back to Patreon
			</Link>
			<PatreonAvailability status={status.data} error={status.error} retry={status.reload} />
			<MediaError message={source.error ?? posts.error ?? refreshAction.error ?? downloadAction.error ?? source.data?.lastError} />
			{(source.error || posts.error) && (
				<Button
					size="sm"
					variant="flat"
					className="self-start"
					onPress={() => {
						source.reload()
						posts.reload()
					}}
				>
					Retry source
				</Button>
			)}
			{source.data && (
				<>
					<PatreonSourceOverview source={source.data} />
					{isRefreshing && <Progress aria-label="Refreshing Patreon posts" size="sm" isIndeterminate={true} />}
					<MediaTable
						tableId="patreon-posts"
						label="Patreon posts"
						rows={posts.data?.posts ?? []}
						rowKey={({ id }) => id}
						columns={columns}
						fillColumn="title"
						compactCards={true}
						initialSort={{ column: 'date', direction: 'descending' }}
						searchLabel="Search Patreon posts"
						searchFields={(post) => [post.title]}
						loading={!(posts.data || posts.error)}
						emptyContent={source.data.lastCheckedAt ? 'No Patreon posts found.' : 'Refresh the source to discover posts.'}
						controls={
							<div className="flex flex-wrap gap-2">
								<DownloadsLink />
								{canManage && (
									<>
										<Button
											size="sm"
											variant="flat"
											startContent={<IconEdit size={16} aria-hidden={true} />}
											onPress={() => setEditing(true)}
										>
											Edit source
										</Button>
										<Button
											size="sm"
											color="primary"
											startContent={<IconRefresh size={16} aria-hidden={true} />}
											isDisabled={!status.data?.verificationAvailable}
											isLoading={isRefreshing}
											onPress={refreshPosts}
										>
											Refresh posts
										</Button>
									</>
								)}
							</div>
						}
					/>
					{canManage && editing && (
						<PatreonSourceDialog
							source={source.data}
							onSaved={(result) => {
								source.update(result)
								setEditing(false)
							}}
							onClose={() => setEditing(false)}
						/>
					)}
				</>
			)}
		</LibraryTablePage>
	)
}

export function LibraryPatreonSourcePage() {
	const { id } = useParams()
	if (!(id && sourceIdPattern.test(id))) {
		return (
			<LibraryTablePage title="Patreon" label="Patreon source">
				<MediaError message="Invalid Patreon source." />
			</LibraryTablePage>
		)
	}
	return <PatreonSourceDetails key={id} id={id} />
}
