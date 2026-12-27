import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { LibraryTablePage } from '@/components/library/LibraryLayout'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { CompactStatusIcon, MediaError } from '@/components/library/mediaStatus'
import type { TorrentAddJob, TorrentAddJobAction, TorrentAddJobState, TorrentAddJobsResponse } from '@/types/library-acquisition'
import { Button, Chip } from '@heroui/react'
import {
	IconAlertTriangle,
	IconBan,
	IconChevronRight,
	IconCircleCheck,
	IconCircleX,
	IconClock,
	IconCopy,
	IconPlayerStop,
} from '@tabler/icons-react'
import { type ComponentProps, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

const status = {
	added: { icon: IconCircleCheck, label: 'Added', color: 'success' },
	existing: { icon: IconCopy, label: 'Already in qBittorrent', color: 'default' },
	pending: { icon: IconClock, label: 'Pending', color: 'primary' },
	stopped: { icon: IconPlayerStop, label: 'Stopped', color: 'warning' },
	'needs-review': { icon: IconAlertTriangle, label: 'Needs review', color: 'warning' },
	failed: { icon: IconCircleX, label: 'Failed', color: 'danger' },
	cancelled: { icon: IconBan, label: 'Cancelled', color: 'default' },
} satisfies Record<TorrentAddJobState, ComponentProps<typeof CompactStatusIcon>>

const actionLabel: Record<TorrentAddJobAction, string> = {
	check: 'Check status',
	retry: 'Retry verification',
	cancel: 'Cancel confirmation',
}

const kindLabel: Record<TorrentAddJob['kind'], string> = {
	media: 'Library',
	'cross-seed': 'Cross-seed',
	manual: 'Manual upload',
}

const columns: MediaColumn<TorrentAddJob>[] = [
	{
		key: 'name',
		label: 'Torrent',
		rowHeader: true,
		compact: { span: 'full' },
		sort: (row) => row.name,
		cell: ({ name }) => (
			<span className="block font-medium [overflow-wrap:anywhere] lg:w-0 lg:min-w-full lg:truncate" title={name}>
				{name}
			</span>
		),
	},
	{
		key: 'kind',
		label: 'Source',
		compact: { span: 'half', showLabel: true },
		sort: (row) => kindLabel[row.kind],
		cell: (row) => kindLabel[row.kind],
	},
	{
		key: 'status',
		label: 'Status',
		compact: { span: 'full' },
		sort: (row) => status[row.state].label,
		cell: (row) => (
			<div className="flex min-w-0 items-start gap-2">
				<CompactStatusIcon {...status[row.state]} />
				<span
					className="max-w-full text-small text-default-600 [overflow-wrap:anywhere] lg:max-w-40 lg:truncate xl:max-w-56"
					title={row.message}
				>
					{row.message}
				</span>
			</div>
		),
	},
	{
		key: 'path',
		label: 'Save path',
		compact: { span: 'full', showLabel: true },
		sort: (row) => row.savePath,
		cell: ({ savePath }) => (
			<span className="block font-mono text-tiny [overflow-wrap:anywhere] lg:max-w-44 lg:truncate xl:max-w-60" title={savePath}>
				{savePath}
			</span>
		),
	},
	{
		key: 'date',
		label: 'Updated',
		compact: { span: 'half', showLabel: true },
		sort: (row) => row.updatedAt,
		cell: (row) => (row.updatedAt ? <time dateTime={row.updatedAt}>{new Date(row.updatedAt).toLocaleString()}</time> : '—'),
	},
]

function historySearchFields(row: TorrentAddJob) {
	return [row.name, row.savePath, status[row.state].label, kindLabel[row.kind]]
}

export function LibraryAddHistoryPage() {
	const [revision, setRevision] = useState(0)
	const [searchParams, setSearchParams] = useSearchParams()
	const selectedJob = searchParams.get('job')
	const list = useLibraryMedia<TorrentAddJobsResponse>('add-jobs', revision)
	const action = useLibraryMediaAction<TorrentAddJob>()
	const [working, setWorking] = useState<string>()
	const rows = selectedJob ? list.data?.jobs.filter(({ id }) => id === selectedJob) : list.data?.jobs

	async function recover(row: TorrentAddJob, operation: TorrentAddJobAction) {
		setWorking(row.id)
		const result = await action.run(`add-jobs/${row.id}/${operation}`, 'POST')
		setWorking(undefined)
		if (result) {
			setRevision((value) => value + 1)
		}
	}

	const actionsColumn: MediaColumn<TorrentAddJob> = {
		key: 'actions',
		label: 'Actions',
		cell: (row) => (
			<div className="flex flex-wrap gap-1 lg:flex-nowrap">
				{row.actions.map((operation) => (
					<Button
						key={operation}
						size="sm"
						variant="flat"
						isDisabled={action.pending}
						isLoading={working === row.id && action.pending}
						aria-label={`${actionLabel[operation]} for ${row.name}`}
						onPress={() => recover(row, operation)}
					>
						{actionLabel[operation]}
					</Button>
				))}
			</div>
		),
	}
	const historyColumns = [...columns, actionsColumn]

	function filterJob(id?: string) {
		setSearchParams((current) => {
			const next = new URLSearchParams(current)
			if (id) {
				next.set('job', id)
			} else {
				next.delete('job')
			}
			return next
		})
	}

	return (
		<LibraryTablePage label="Add history" title="Add history">
			<MediaError message={list.error ?? action.error} />
			<MediaTable
				fillViewport={true}
				fillColumn="name"
				compactCards={true}
				tableId="add-history"
				label="Torrent add history"
				columns={historyColumns}
				renderCompactRow={(row) => (
					<div className="min-w-0">
						<button
							type="button"
							className="flex min-h-12 w-full min-w-0 items-center gap-2 rounded-medium p-2 text-start focus-visible:outline focus-visible:outline-focus"
							aria-label={`Open add details for ${row.name}`}
							onClick={() => filterJob(row.id)}
						>
							<span className="min-w-0 flex-1">
								<strong className="block [overflow-wrap:anywhere]">{row.name}</strong>
								<span className="block text-tiny text-default-600">
									{kindLabel[row.kind]}
									{row.updatedAt && (
										<>
											{' '}
											·{' '}
											<time dateTime={row.updatedAt}>
												{new Date(row.updatedAt).toLocaleTimeString(undefined, {
													hour: 'numeric',
													minute: '2-digit',
												})}
											</time>
										</>
									)}
								</span>
							</span>
							<Chip size="sm" radius="sm" variant="flat" color={status[row.state].color}>
								{status[row.state].label}
							</Chip>
							<IconChevronRight size={16} className="shrink-0 text-default-600" aria-hidden={true} />
						</button>
						{selectedJob && (
							<div className="space-y-2 border-t border-divider px-2 py-2 text-small">
								<p>{row.message}</p>
								{row.savePath && <p className="break-all font-mono text-tiny text-default-600">{row.savePath}</p>}
								{actionsColumn.cell(row)}
							</div>
						)}
					</div>
				)}
				rows={rows ?? []}
				rowKey={(row) => row.id}
				searchLabel={selectedJob ? undefined : 'Search add history'}
				searchFields={selectedJob ? undefined : historySearchFields}
				initialSort={{ column: 'date', direction: 'descending' }}
				loading={list.loading}
				controls={
					selectedJob && (
						<Button size="sm" variant="flat" onPress={() => filterJob()}>
							Show all adds
						</Button>
					)
				}
				emptyContent={
					list.error
						? 'Add history unavailable.'
						: selectedJob
							? 'This confirmation is not in the add history.'
							: 'No confirmed adds yet.'
				}
			/>
		</LibraryTablePage>
	)
}
