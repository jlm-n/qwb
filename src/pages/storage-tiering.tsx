import { qwbFetch } from '@/api/qwbFetch'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import type { StoragePreview, StoragePreviewItem, StoragePreviewReason, StoragePreviewVolume } from '@/types/storage-preview'
import { Button, Chip, Spinner, Tab, Tabs } from '@heroui/react'
import { IconRefresh } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useEffect, useMemo, useState } from 'react'

const endpoint = '/api/library/v1/storage/preview'
const surface = 'min-w-0 rounded-large border border-divider bg-content1 p-4'
const muted = 'text-small text-default-600'
const timestampFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const reasons: Record<StoragePreviewReason, string> = {
	'stale-torrents': 'Torrent inventory is stale.',
	'incomplete-inventory': 'Torrent inventory is incomplete.',
	'stale-files': 'File inventory is stale.',
	'unverified-files': 'Some files or their links could not be verified.',
	'unraid-location-unverified': 'The physical cache location could not be verified for some files.',
	'partial-torrent': 'A torrent in this payload is incomplete.',
	'source-unavailable': 'The source volume is unavailable.',
	'mixed-source': 'This payload spans more than one source volume.',
	'shared-payload': 'The payload has multiple torrent or file dependencies.',
	'target-unavailable': 'No destination volume has verified capacity.',
	'insufficient-space': 'No destination has enough space after its reserve.',
}

const unavailableText: Record<Exclude<StoragePreview['status'], 'ready'>, string> = {
	unconfigured: 'Configure source and target volumes with QWB_STORAGE_PREVIEW_VOLUMES on the server.',
	'configuration-error': 'The storage tier configuration could not be read. Check the server configuration.',
	'inventory-unavailable': 'No saved library inventory is available to estimate placement.',
}

interface PreviewRead {
	sequence: number
	report?: StoragePreview
	error?: string
}

async function fetchStoragePreview(signal: AbortSignal): Promise<StoragePreview> {
	const response = await qwbFetch(endpoint, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal })
	if (response.status === 404) {
		throw new Error('Enable the Library API to use the storage preview.')
	}
	if (!response.ok) {
		throw new Error(`The storage preview is unavailable (HTTP ${response.status}).`)
	}
	return response.json()
}

function useStoragePreview() {
	const [sequence, setSequence] = useState(0)
	const [read, setRead] = useState<PreviewRead>({ sequence: -1 })

	useEffect(() => {
		const controller = new AbortController()

		async function load() {
			try {
				const report = await fetchStoragePreview(controller.signal)
				if (!controller.signal.aborted) {
					setRead({ sequence, report })
				}
			} catch (error) {
				if (!controller.signal.aborted) {
					setRead((current) => ({
						...current,
						sequence,
						error: error instanceof Error ? error.message : 'Could not load the storage preview.',
					}))
				}
			}
		}

		load()
		return () => controller.abort()
	}, [sequence])

	const pending = read.sequence !== sequence
	return {
		report: read.report,
		error: pending ? undefined : read.error,
		pending,
		reload: () => setSequence((current) => current + 1),
	}
}

function bytes(value: number | null) {
	return value === null ? 'Unknown' : prettyBytes(value)
}

function inventoryTime(value: string | null) {
	return value && Number.isFinite(Date.parse(value)) ? <time dateTime={value}>{timestampFormat.format(new Date(value))}</time> : 'Unknown'
}

function Summary({ report }: { report: StoragePreview }) {
	const totals = [
		['Estimated reclaimable', report.totals.reclaimableBytes],
		['Known blocked bytes', report.totals.blockedBytes],
		['Unknown file bytes', report.totals.unknownBytes],
	] as const
	return (
		<>
			<dl className="grid gap-3 sm:grid-cols-3">
				{totals.map(([label, value]) => (
					<div key={label} className={surface}>
						<dt className={muted}>{label}</dt>
						<dd className="mt-1 text-xl font-semibold tabular-nums">{bytes(report.status === 'ready' ? value : null)}</dd>
					</div>
				))}
			</dl>
			<dl className="flex flex-wrap gap-x-6 gap-y-2 text-small">
				<div className="flex flex-wrap gap-x-2">
					<dt className="text-default-600">Torrent inventory</dt>
					<dd>{inventoryTime(report.inventory.torrentsAt)}</dd>
				</div>
				<div className="flex flex-wrap gap-x-2">
					<dt className="text-default-600">File inventory</dt>
					<dd>{inventoryTime(report.inventory.filesystemAt)}</dd>
				</div>
			</dl>
		</>
	)
}

function VolumePath({ volume }: { volume?: StoragePreviewVolume }) {
	if (!volume) {
		return 'Unknown'
	}
	return (
		<div className="min-w-0">
			<p className="font-medium">{volume.label}</p>
			{volume.torrentPath && <p className="break-all font-mono text-tiny text-default-600">{volume.torrentPath}</p>}
		</div>
	)
}

const volumeColumns: MediaColumn<StoragePreviewVolume>[] = [
	{ key: 'volume', label: 'Volume', rowHeader: true, sort: ({ label }) => label, cell: (volume) => <VolumePath volume={volume} /> },
	{
		key: 'role',
		label: 'Role',
		sort: ({ role }) => role,
		cell: ({ role }) => (role === 'source' ? 'Source' : 'Target'),
	},
	{
		key: 'available',
		label: 'Available',
		sort: ({ availableBytes }) => availableBytes,
		cell: ({ availableBytes }) => bytes(availableBytes),
	},
	{ key: 'reserve', label: 'Reserve', sort: ({ reserveBytes }) => reserveBytes, cell: ({ reserveBytes }) => bytes(reserveBytes) },
]

function itemStatus(item: StoragePreviewItem) {
	if (item.reasons.length > 0) {
		return 'Blocked'
	}
	return item.targetId ? 'Proposed' : 'Unknown'
}

function itemColumns(volumes: Map<string, StoragePreviewVolume>): MediaColumn<StoragePreviewItem>[] {
	return [
		{
			key: 'payload',
			label: 'Payload',
			rowHeader: true,
			sort: ({ name }) => name,
			cell: ({ name, torrentCount }) => (
				<div className="min-w-0 space-y-0.5">
					<p className="break-words font-medium">{name}</p>
					<p className="text-tiny text-default-600">
						{torrentCount.toLocaleString()} {torrentCount === 1 ? 'torrent' : 'torrents'}
					</p>
				</div>
			),
		},
		{
			key: 'source',
			label: 'Source volume',
			sort: ({ sourceId }) => volumes.get(sourceId)?.label ?? sourceId,
			cell: ({ sourceId }) => <VolumePath volume={volumes.get(sourceId)} />,
		},
		{
			key: 'target',
			label: 'Proposed target volume',
			sort: ({ targetId }) => (targetId ? (volumes.get(targetId)?.label ?? targetId) : null),
			cell: ({ targetId }) => (targetId ? <VolumePath volume={volumes.get(targetId)} /> : '—'),
		},
		{
			key: 'size',
			label: 'Estimated size',
			sort: ({ bytes }) => bytes,
			cell: (item) => (
				<div className="space-y-0.5 tabular-nums">
					<p>{bytes(item.bytes)}</p>
					{item.unknownBytes > 0 && <p className="text-tiny text-warning-700">{bytes(item.unknownBytes)} unverified</p>}
				</div>
			),
		},
		{
			key: 'status',
			label: 'Status',
			sort: itemStatus,
			cell: (item) => {
				const status = itemStatus(item)
				return (
					<div className="space-y-1">
						<Chip size="sm" variant="flat" color={status === 'Proposed' ? 'primary' : 'warning'}>
							{status}
						</Chip>
						{item.reasons.length > 0 && (
							<ul className="space-y-0.5 text-tiny text-default-600">
								{item.reasons.map((reason) => (
									<li key={reason}>{reasons[reason]}</li>
								))}
							</ul>
						)}
					</div>
				)
			},
		},
	]
}

function Candidates({ report }: { report: StoragePreview }) {
	const [filter, setFilter] = useState('All statuses')
	const volumes = useMemo(() => new Map(report.volumes.map((volume) => [volume.id, volume])), [report.volumes])
	const columns = useMemo(() => itemColumns(volumes), [volumes])
	const rows = report.items.filter((item) => filter === 'All statuses' || itemStatus(item) === filter)
	return (
		<MediaTable
			compactCards={true}
			tableId="storage-preview"
			label="Placement preview"
			columns={columns}
			rows={rows}
			rowKey={(item) => item.id}
			initialSort={{ column: 'size', direction: 'descending' }}
			pageSearch={true}
			searchLabel="Search payloads"
			searchFields={({ name, sourceId, targetId, reasons: itemReasons }) => [
				name,
				volumes.get(sourceId)?.label ?? '',
				volumes.get(targetId ?? '')?.label ?? '',
				...itemReasons.map((reason) => reasons[reason]),
			]}
			pageResetKey={filter}
			emptyContent={
				report.items.length > 0 ? 'No payloads match this status.' : 'No inventoried torrents use the configured source volumes.'
			}
			controls={
				<label className="inline-flex items-center gap-2 text-small text-default-600">
					Status
					<select
						className="rounded-small border border-divider bg-content1 px-2 py-1 text-foreground"
						value={filter}
						onChange={(event) => setFilter(event.target.value)}
					>
						{['All statuses', 'Proposed', 'Blocked', 'Unknown'].map((status) => (
							<option key={status}>{status}</option>
						))}
					</select>
				</label>
			}
		/>
	)
}

function PreviewContent({ report }: { report: StoragePreview }) {
	return (
		<>
			{report.status !== 'ready' && (
				<p className="rounded-medium bg-warning-50 px-4 py-3 text-small text-warning-700" role="alert">
					{unavailableText[report.status]}
				</p>
			)}
			{report.unraid && !report.unraid.complete && (
				<output className="block rounded-medium bg-warning-50 px-4 py-3 text-small text-warning-700">
					Physical cache checks covered {report.unraid.checkedPaths.toLocaleString()} of{' '}
					{report.unraid.totalPaths.toLocaleString()} inventoried paths. The preview may omit payloads.
				</output>
			)}
			<Summary report={report} />
			<Tabs aria-label="Storage tiering views" variant="underlined" color="primary">
				<Tab key="preview" title="Preview">
					<p className={`mb-3 ${muted}`}>Estimates cover linked files in the saved inventory on configured source volumes.</p>
					{report.status === 'ready' && <Candidates report={report} />}
				</Tab>
				<Tab key="volumes" title="Volumes">
					<MediaTable
						compactCards={true}
						tableId="storage-volumes"
						label="Storage volumes"
						columns={volumeColumns}
						rows={report.volumes}
						rowKey={(volume) => volume.id}
						initialSort={{ column: 'role', direction: 'ascending' }}
						emptyContent="No storage volumes are configured."
					/>
				</Tab>
			</Tabs>
		</>
	)
}

export function StorageTieringPage() {
	const { report, pending, error, reload } = useStoragePreview()
	return (
		<section aria-labelledby="storage-tiering-title" className="mx-auto w-full max-w-7xl space-y-4 px-4 py-5 sm:px-6 sm:py-7">
			<header className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<h1 id="storage-tiering-title" className="text-2xl font-semibold">
							Storage tiering
						</h1>
						<Chip variant="flat" size="sm">
							Read-only
						</Chip>
					</div>
					<p className={muted}>Preview placement for saved torrent payloads.</p>
				</div>
				<Button
					size="sm"
					variant="flat"
					isLoading={pending && Boolean(report)}
					isDisabled={pending}
					onPress={reload}
					startContent={<IconRefresh size={16} aria-hidden="true" />}
				>
					Reload preview
				</Button>
			</header>
			{error && (
				<p className="rounded-medium bg-warning-50 px-4 py-3 text-small text-warning-700" role="alert">
					{error} {report && 'Showing the last loaded preview.'}
				</p>
			)}
			{!report && pending && <Spinner label="Loading storage preview" />}
			{report && <PreviewContent report={report} />}
		</section>
	)
}
