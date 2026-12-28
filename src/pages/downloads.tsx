import { type DownloadQueueJob, type DownloadStatus, isActiveDownload, useDownloadQueue } from '@/api/downloadQueue'
import { LibraryTablePage } from '@/components/library/LibraryLayout'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { MediaError } from '@/components/library/mediaStatus'
import { authClient } from '@/lib/authClient'
import { Button, ButtonGroup, Chip, Link, Progress } from '@heroui/react'
import { IconPlayerPause, IconPlayerPlay } from '@tabler/icons-react'
import { type ComponentProps, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'

const statusDetails = {
	queued: { label: 'Queued', color: 'default', order: 1 },
	running: { label: 'Downloading', color: 'primary', order: 0 },
	retrying: { label: 'Retry scheduled', color: 'warning', order: 2 },
	succeeded: { label: 'Completed', color: 'success', order: 5 },
	failed: { label: 'Failed', color: 'danger', order: 3 },
	cancelled: { label: 'Cancelled', color: 'default', order: 4 },
} satisfies Record<DownloadStatus, { label: string; color: ComponentProps<typeof Chip>['color']; order: number }>

const filters = [
	{ key: 'active', label: 'Active' },
	{ key: 'all', label: 'All' },
	{ key: 'history', label: 'History' },
] as const
const sourceKey = /^\d+$/
const libraryProviders = new Map([
	['youtube', { name: 'YouTube', path: '/library/youtube' }],
	['patreon', { name: 'Patreon', path: '/library/patreon' }],
])

function statusLabel(job: DownloadQueueJob) {
	return job.skipped && job.status === 'succeeded' ? 'Skipped' : statusDetails[job.status].label
}

function providerLabel(job: DownloadQueueJob) {
	return libraryProviders.get(job.provider)?.name ?? job.provider
}

function jobTitle(job: DownloadQueueJob) {
	return job.title || job.itemId
}

function jobAction(job: DownloadQueueJob) {
	if (job.status === 'queued' || job.status === 'retrying') {
		return { operation: 'cancel', label: 'Cancel' } as const
	}
	if (job.status === 'failed' || job.status === 'cancelled') {
		return { operation: 'retry', label: 'Retry' } as const
	}
}

function QueueOrigin({ job }: { job: DownloadQueueJob }) {
	const provider = providerLabel(job)
	const providerPath = libraryProviders.get(job.provider)?.path
	const sourcePath = providerPath && sourceKey.test(job.sourceKey) ? `${providerPath}/${job.sourceKey}` : undefined
	return (
		<div className="space-y-0.5">
			<span className="block text-tiny text-default-600">{job.automatic ? `${provider} · Automatic` : provider}</span>
			{sourcePath ? (
				<Link as={RouterLink} to={sourcePath} size="sm" className="block max-w-48 truncate" title={job.sourceTitle}>
					{job.sourceTitle || `${provider} source`}
				</Link>
			) : (
				job.sourceTitle && (
					<span className="block max-w-48 truncate" title={job.sourceTitle}>
						{job.sourceTitle}
					</span>
				)
			)}
		</div>
	)
}

function QueueStatus({ job }: { job: DownloadQueueJob }) {
	const label = statusLabel(job)
	const color = job.skipped ? 'default' : statusDetails[job.status].color
	const phase = job.phase === 'postprocess' ? 'Processing' : job.phase === 'publish' ? 'Saving' : undefined
	return (
		<div className="flex min-w-0 flex-col items-start gap-1">
			<Chip size="sm" color={color} variant="flat">
				{label}
			</Chip>
			{job.status === 'running' && (
				<Progress
					className="w-36 max-w-full"
					aria-label={`Downloading ${jobTitle(job)}`}
					size="sm"
					label={phase}
					value={job.progress ?? 0}
					isIndeterminate={job.progress === undefined}
					showValueLabel={job.progress !== undefined}
				/>
			)}
			{job.status === 'retrying' && job.retryAt && (
				<time className="text-tiny text-default-600" dateTime={job.retryAt}>
					{new Date(job.retryAt).toLocaleString()}
				</time>
			)}
			{job.error && (
				<span className="max-w-72 whitespace-normal text-tiny text-danger [overflow-wrap:anywhere]" title={job.error}>
					{job.error}
				</span>
			)}
		</div>
	)
}

const queueColumns: MediaColumn<DownloadQueueJob>[] = [
	{
		key: 'name',
		label: 'Download',
		rowHeader: true,
		compact: { span: 'full' },
		sort: jobTitle,
		cell: (job) => <span className="font-medium [overflow-wrap:anywhere]">{jobTitle(job)}</span>,
	},
	{
		key: 'source',
		label: 'Source',
		compact: { span: 'half', showLabel: true },
		sort: (job) => job.sourceTitle || providerLabel(job),
		cell: (job) => <QueueOrigin job={job} />,
	},
	{
		key: 'status',
		label: 'Status',
		compact: { span: 'half' },
		sort: (job) => statusDetails[job.status].order,
		cell: (job) => <QueueStatus job={job} />,
	},
	{
		key: 'attempt',
		label: 'Attempt',
		compact: { span: 'half', showLabel: true },
		sort: (job) => job.attempt,
		cell: (job) => (job.attempt > 0 ? `${job.attempt} of ${job.maxAttempts}` : '—'),
	},
	{
		key: 'updated',
		label: 'Updated',
		compact: { span: 'half', showLabel: true },
		sort: (job) => job.updatedAt,
		cell: (job) => <time dateTime={job.updatedAt}>{new Date(job.updatedAt).toLocaleString()}</time>,
	},
]

function searchFields(job: DownloadQueueJob) {
	return [jobTitle(job), job.sourceTitle, providerLabel(job), statusLabel(job), job.error ?? '']
}

export function DownloadsPage() {
	const { data: session } = authClient.useSession()
	const canManage = session?.user.role === 'admin'
	const { data, readError, actionError, working, run } = useDownloadQueue()
	const [filter, setFilter] = useState<(typeof filters)[number]['key']>('active')
	const jobs = data?.jobs ?? []
	const active = jobs.filter(isActiveDownload)
	const history = jobs.filter((job) => !isActiveDownload(job))
	const counts = { active: active.length, all: jobs.length, history: history.length }
	const rows = filter === 'active' ? active : filter === 'history' ? history : jobs
	const columns: MediaColumn<DownloadQueueJob>[] = canManage
		? [
				...queueColumns,
				{
					key: 'actions',
					label: 'Actions',
					compact: { span: 'full' },
					cell: (job) => {
						const action = jobAction(job)
						return (
							action && (
								<Button
									aria-label={`${action.label} ${jobTitle(job)}`}
									size="sm"
									variant="flat"
									isDisabled={Boolean(working) || (action.operation === 'retry' && !data?.available)}
									isLoading={working && 'id' in working && working.id === job.id}
									onPress={() => run({ id: job.id, operation: action.operation })}
								>
									{action.label}
								</Button>
							)
						)
					},
				},
			]
		: queueColumns
	const PauseIcon = data?.paused ? IconPlayerPlay : IconPlayerPause
	const emptyContent = {
		active: 'No active downloads.',
		all: 'No downloads yet.',
		history: 'No download history yet.',
	}
	return (
		<LibraryTablePage title="Downloads" label="Download queue">
			<MediaError message={readError ?? actionError} />
			{data?.paused && <output className="text-small text-default-600">Queue paused. Downloads already running can finish.</output>}
			<MediaTable
				tableId="download-queue"
				label="Download jobs"
				rows={rows}
				rowKey={({ id }) => id}
				columns={columns}
				fillViewport={true}
				fillColumn="name"
				compactCards={true}
				searchLabel="Search downloads"
				searchFields={searchFields}
				initialSort={{ column: 'status', direction: 'ascending' }}
				pageResetKey={filter}
				loading={!(data || readError)}
				emptyContent={data?.available ? emptyContent[filter] : 'The download queue is unavailable.'}
				controls={
					<div className="flex flex-wrap items-center gap-2">
						<ButtonGroup size="sm" variant="flat">
							{filters.map(({ key, label }) => (
								<Button
									key={key}
									aria-pressed={filter === key}
									color={filter === key ? 'primary' : 'default'}
									onPress={() => setFilter(key)}
								>
									{label} {counts[key]}
								</Button>
							))}
						</ButtonGroup>
						{canManage && data?.available && (
							<Button
								size="sm"
								variant="flat"
								startContent={<PauseIcon size={16} aria-hidden={true} />}
								isDisabled={Boolean(working)}
								isLoading={working && 'paused' in working}
								onPress={() => run({ paused: !data.paused })}
							>
								{data.paused ? 'Resume queue' : 'Pause queue'}
							</Button>
						)}
					</div>
				}
			/>
		</LibraryTablePage>
	)
}
