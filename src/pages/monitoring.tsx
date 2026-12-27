import { qwbFetch } from '@/api/qwbFetch'
import { ACTIVE_TORRENT_STATES } from '@/components/torrentTable/torrentStatus'
import type {
	MonitoringBucket,
	MonitoringConnection,
	MonitoringMount,
	MonitoringPeriod,
	MonitoringReport,
	MonitoringSpeedStats,
	MonitoringTorrentCounts,
	MonitoringUnassociated,
} from '@/types/monitoring'
import {
	Accordion,
	AccordionItem,
	Alert,
	Button,
	ButtonGroup,
	Chip,
	Link,
	Progress,
	Select,
	SelectItem,
	Spinner,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	TableRow,
} from '@heroui/react'
import { IconArrowDown, IconArrowRight, IconArrowUp, IconRefresh } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'

const periods = { minute: 'Minute', hour: 'Hour', day: 'Day' } as const
const historyWindows = { minute: '24 hours', hour: '7 days', day: '60 days' } as const
const bucketDuration = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const
const pollInterval = 15_000
const card = 'qwb-content-card min-w-0 p-4 sm:p-5'
const muted = 'text-small text-default-600'
const torrentStatusPrefix = 'status:'
const chartWidth = 1000
const chartHeight = 160
const chartPad = 8
const localDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const historyLabels = {
	minute: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
	hour: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', timeZone: 'UTC' }),
	day: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
}

const torrentStatusLabels = new Map([
	['allocating', 'Allocating'],
	['checkingDL', 'Checking (download)'],
	['checkingResumeData', 'Checking resume data'],
	['checkingUP', 'Checking (upload)'],
	['downloading', 'Downloading'],
	['error', 'Error'],
	['forcedDL', 'Forced download'],
	['forcedUP', 'Forced upload'],
	['metaDL', 'Fetching metadata'],
	['forcedMetaDL', 'Forced metadata download'],
	['missingFiles', 'Missing files'],
	['moving', 'Moving'],
	['pausedDL', 'Paused (download)'],
	['pausedUP', 'Paused (upload)'],
	['queuedDL', 'Queued (download)'],
	['queuedUP', 'Queued (upload)'],
	['stalledDL', 'Stalled (download)'],
	['stalledUP', 'Stalled (upload)'],
	['stoppedDL', 'Stopped (download)'],
	['stoppedUP', 'Stopped (upload)'],
	['unknown', 'Unknown'],
	['uploading', 'Uploading'],
])

interface MonitoringRead {
	report?: MonitoringReport
	error?: { period: MonitoringPeriod; message: string }
}

async function fetchMonitoring(period: MonitoringPeriod, signal: AbortSignal): Promise<MonitoringRead> {
	try {
		const response = await qwbFetch(`/api/monitoring/v1?period=${period}`, { credentials: 'same-origin', cache: 'no-store', signal })
		if (!response.ok) {
			return { error: { period, message: `Monitoring is unavailable (HTTP ${response.status}).` } }
		}
		return { report: (await response.json()) as MonitoringReport }
	} catch {
		return { error: { period, message: 'Could not load monitoring data.' } }
	}
}

function useMonitoring(period: MonitoringPeriod) {
	const [read, setRead] = useState<MonitoringRead>({})
	const refreshNow = useRef<() => void>()

	useEffect(() => {
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		let reading = false

		async function refresh() {
			if (reading) {
				return
			}
			reading = true
			clearTimeout(timer)
			const next = await fetchMonitoring(period, controller.signal)
			reading = false
			if (controller.signal.aborted) {
				return
			}
			setRead((current) => (next.report ? next : { ...current, error: next.error }))
			if (document.visibilityState !== 'hidden') {
				timer = setTimeout(refresh, pollInterval)
			}
		}

		function onVisibilityChange() {
			clearTimeout(timer)
			if (document.visibilityState !== 'hidden') {
				refresh()
			}
		}

		refreshNow.current = refresh
		refresh()
		document.addEventListener('visibilitychange', onVisibilityChange)
		return () => {
			controller.abort()
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', onVisibilityChange)
		}
	}, [period])

	function retry() {
		setRead((current) => ({ report: current.report }))
		refreshNow.current?.()
	}

	return { report: read.report, error: read.error?.period === period ? read.error.message : undefined, retry }
}

function Timestamp({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{localDateTime.format(at)}</time>
}

function numberText(value: number | null | undefined) {
	return value == null ? '—' : value.toLocaleString()
}

function bytesText(value: number | null) {
	return value === null ? '—' : prettyBytes(value)
}

function speedText(value: number | null | undefined) {
	return value == null ? '—' : `${bytesText(value)}/s`
}

function activeCount({ states }: MonitoringTorrentCounts) {
	return [...ACTIVE_TORRENT_STATES].reduce((count, state) => count + (states[state] ?? 0), 0)
}

function statusLabel(status: string) {
	return torrentStatusLabels.get(status) ?? status.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

function statusSelection(status: string) {
	return status
		? { label: statusLabel(status), color: 'text-primary', value: ({ states }: MonitoringBucket) => states[status] ?? 0 }
		: { label: 'Active', color: 'text-primary-500', dashes: '5 3', value: activeCount }
}

function statusOptions(current: MonitoringTorrentCounts | null, buckets: MonitoringBucket[], selected: string) {
	const known = new Set(torrentStatusLabels.keys())
	for (const { states } of buckets) {
		for (const state of Object.keys(states)) {
			known.add(state)
		}
	}
	for (const state of Object.keys(current?.states ?? {})) {
		known.add(state)
	}
	if (selected) {
		known.add(selected)
	}
	return [...known].sort((a, b) => statusLabel(a).localeCompare(statusLabel(b)))
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
	return (
		<section className={`${card} flex flex-col gap-2`} aria-label={label}>
			<h2 className={`${muted} font-medium`}>{label}</h2>
			{children}
		</section>
	)
}

function UnassociatedMetric({ inventory }: { inventory: MonitoringUnassociated | null }) {
	const known = inventory !== null && inventory.asOf !== null
	return (
		<Metric label="Unassociated files">
			<p className="text-xl font-semibold tabular-nums">{known ? bytesText(inventory.bytes) : 'Unknown'}</p>
			{known ? (
				<p className={muted}>
					{inventory.fileCount.toLocaleString()} {inventory.fileCount === 1 ? 'file' : 'files'}
				</p>
			) : (
				<p className={muted}>Requires an indexed library and verified torrent links.</p>
			)}
			{known && inventory.stale && <p className="text-tiny text-warning-700">Some library data may be stale or missing.</p>}
			{inventory && (
				<Link as={RouterLink} underline="none" className="qwb-metric-link" to="/library/files">
					<IconArrowRight size={16} aria-hidden={true} /> View files
				</Link>
			)}
		</Metric>
	)
}

function ConnectionMetric({
	connection,
	current,
}: {
	connection: MonitoringConnection
	current: MonitoringReport['current']
}) {
	const connectionLabel = connection.connected ? 'Connected' : connection.error ? 'Disconnected' : 'Awaiting sample'
	return (
		<section className={`${card} col-span-2 grid gap-3`} aria-label="qBittorrent transfer speeds">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Chip
					size="sm"
					radius="sm"
					variant="flat"
					color={connection.connected ? 'success' : connection.error ? 'danger' : 'default'}
				>
					{connectionLabel}
				</Chip>
				{connection.lastSampleAt !== null && (
					<p className={muted}>
						{connection.connected ? 'Sampled ' : 'Last sample '}
						<Timestamp at={connection.lastSampleAt} />
					</p>
				)}
			</div>
			<dl className="grid grid-cols-2 gap-3">
				<div className="space-y-1">
					<dt className={`${muted} flex items-center gap-1`}>
						<IconArrowDown size={16} aria-hidden={true} /> Download
					</dt>
					<dd className="text-xl font-semibold tabular-nums">{speedText(current?.downloadSpeed)}</dd>
				</div>
				<div className="space-y-1">
					<dt className={`${muted} flex items-center gap-1`}>
						<IconArrowUp size={16} aria-hidden={true} /> Upload
					</dt>
					<dd className="text-xl font-semibold tabular-nums">{speedText(current?.uploadSpeed)}</dd>
				</div>
			</dl>
			{!connection.connected && current && <p className={muted}>Last known speeds</p>}
			{!current && <p className={muted}>Waiting for qBittorrent data.</p>}
			{connection.error && <p className="break-words text-small text-danger-700">{connection.error}</p>}
		</section>
	)
}

function Summary({ report }: { report: MonitoringReport }) {
	const { connection, current, unassociated } = report
	return (
		<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
			<ConnectionMetric connection={connection} current={current} />
			<Metric label="Torrents">
				<p className="text-xl font-semibold tabular-nums">{numberText(current?.totalTorrents)}</p>
				{current && (
					<p className={muted}>
						{numberText(activeCount(current))} active ·{' '}
						{current.errorTorrents > 0 ? (
							<span className="font-medium text-danger-700">{current.errorTorrents.toLocaleString()} with errors</span>
						) : (
							'No torrent errors'
						)}
						{!connection.connected && ' · Last known'}
					</p>
				)}
				<Link as={RouterLink} underline="none" className="qwb-metric-link" to="/">
					<IconArrowRight size={16} aria-hidden={true} /> View torrents
				</Link>
			</Metric>
			<UnassociatedMetric inventory={unassociated} />
		</div>
	)
}

function Storage({ mounts }: { mounts: MonitoringMount[] }) {
	return (
		<section className={card} aria-labelledby="monitoring-storage">
			<h2 id="monitoring-storage" className="text-base font-semibold">
				Storage
			</h2>
			{mounts.length === 0 ? (
				<p className={`mt-3 ${muted}`}>Waiting for configured storage mounts.</p>
			) : (
				<ul className="mt-1 divide-y divide-divider">
					{mounts.map((mount) => {
						const percent =
							mount.totalBytes && mount.usedBytes !== null
								? Math.min(100, Math.round((mount.usedBytes / mount.totalBytes) * 100))
								: null
						return (
							<li className="space-y-2 py-3 last:pb-0" key={`${mount.label}:${mount.path}`}>
								<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
									<div className="min-w-0">
										<p className="text-small font-medium">{mount.label}</p>
										<p className="break-all font-mono text-tiny text-default-500">{mount.path}</p>
									</div>
									{mount.availableBytes === null ? (
										<p className="text-small text-warning-700">Capacity unavailable</p>
									) : (
										<p className="text-small tabular-nums">
											<strong>{bytesText(mount.availableBytes)} available</strong>
											<span className="text-default-600"> / {bytesText(mount.totalBytes)}</span>
										</p>
									)}
								</div>
								{percent !== null && (
									<Progress
										aria-label={`${mount.label} storage used`}
										color={percent >= 90 ? 'warning' : 'primary'}
										size="sm"
										value={percent}
									/>
								)}
								{mount.usedBytes !== null && (
									<p className="flex flex-wrap justify-between gap-x-3 text-tiny tabular-nums text-default-600">
										<span>{bytesText(mount.usedBytes)} used</span>
										{mount.sampledAt !== null && <Timestamp at={mount.sampledAt} />}
									</p>
								)}
							</li>
						)
					})}
				</ul>
			)}
		</section>
	)
}

interface HistorySeries {
	label: string
	color: string
	dashes?: string
	value: (bucket: MonitoringBucket) => number | null
}

const traffic: HistorySeries[] = [
	{ label: 'Downloaded', color: 'text-primary', value: ({ downloadBytes }) => downloadBytes },
	{ label: 'Uploaded', color: 'text-success-700', dashes: '5 3', value: ({ uploadBytes }) => uploadBytes },
]
const totalTorrents: HistorySeries = { label: 'Total', color: 'text-primary', value: ({ totalTorrents }) => totalTorrents }
const torrentErrors: HistorySeries[] = [{ label: 'With errors', color: 'text-danger-700', value: ({ errorTorrents }) => errorTorrents }]
const speedStats = [
	{ key: 'minimum', label: 'Min', color: 'text-default-600', dashes: '3 3' },
	{ key: 'average', label: 'Average', color: 'text-primary' },
	{ key: 'maximum', label: 'Max', color: 'text-success-700', dashes: '7 3' },
] as const
const speedDirections = [
	{ key: 'downloadSpeed', title: 'Download speed' },
	{ key: 'uploadSpeed', title: 'Upload speed' },
] as const

function speedSeries(direction: (typeof speedDirections)[number]['key']): HistorySeries[] {
	return speedStats.map(({ key, ...appearance }) => ({
		...appearance,
		value: (bucket) => bucket[direction]?.[key] ?? null,
	}))
}

function findMount(bucket: MonitoringBucket, path: string) {
	return bucket.mounts?.find((mount) => mount.path === path)
}

function historicalMounts(buckets: MonitoringBucket[]) {
	const paths = new Map<string, string>()
	for (const { mounts } of buckets) {
		for (const mount of mounts ?? []) {
			if (mount.usedBytes !== null || mount.availableBytes !== null) {
				paths.set(mount.path, mount.label)
			}
		}
	}
	return paths
}

function lineSegments(
	buckets: MonitoringBucket[],
	readValue: HistorySeries['value'],
	first: number,
	last: number,
	period: MonitoringPeriod,
	max: number
) {
	const segments: { x: number; y: number }[][] = []
	let segment: { x: number; y: number }[] | undefined
	let previous: number | undefined
	for (const bucket of buckets) {
		const value = readValue(bucket)
		if (value === null) {
			segment = undefined
			continue
		}
		if (!segment || (previous !== undefined && bucket.start - previous > bucketDuration[period])) {
			segment = []
			segments.push(segment)
		}
		previous = bucket.start
		const x = first === last ? chartWidth / 2 : chartPad + ((bucket.start - first) / (last - first)) * (chartWidth - 2 * chartPad)
		const y = chartHeight - chartPad - (value / max) * (chartHeight - 2 * chartPad)
		segment.push({ x, y })
	}
	return segments
}

function HistoryChart({
	title,
	period,
	buckets,
	series,
	formatValue,
	empty,
	control,
}: {
	title: string
	period: MonitoringPeriod
	buckets: MonitoringBucket[]
	series: HistorySeries[]
	formatValue: (value: number | null) => string
	empty: string
	control?: ReactNode
}) {
	const titleId = useId()
	const maxValue = buckets.reduce((current, bucket) => series.reduce((max, line) => Math.max(max, line.value(bucket) ?? 0), current), 0)
	const hasValues = buckets.some((bucket) => series.some((line) => line.value(bucket) !== null))
	const max = Math.max(2, Math.ceil(maxValue / 2) * 2)
	const first = buckets[0]?.start ?? 0
	const last = buckets[buckets.length - 1]?.start ?? first
	const rows = [max, max / 2, 0]
	return (
		<figure className={card} aria-labelledby={titleId}>
			<figcaption id={titleId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<span className="font-semibold">{title}</span>
				<ul className="flex flex-wrap gap-x-3 text-tiny text-default-600">
					{series.map((line) => (
						<li className="inline-flex items-center gap-1.5" key={line.label}>
							<span
								aria-hidden="true"
								className={`w-4 border-t-2 border-current ${line.color} ${line.dashes ? 'border-dashed' : ''}`}
							/>
							{line.label}
						</li>
					))}
				</ul>
			</figcaption>
			{control && <div className="mt-2">{control}</div>}
			{hasValues ? (
				<div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] items-stretch gap-x-2 gap-y-1">
					<div
						aria-hidden="true"
						className="flex flex-col justify-between pb-1 text-right text-tiny tabular-nums text-default-600"
					>
						{rows.map((row) => (
							<span key={row}>{formatValue(row)}</span>
						))}
					</div>
					<svg
						role="img"
						aria-label={`${title} for ${series.map(({ label }) => label.toLowerCase()).join(' and ')}, ${period} buckets. Exact values are in View history data.`}
						viewBox={`0 0 ${chartWidth} ${chartHeight}`}
						preserveAspectRatio="none"
						className="h-36 w-full overflow-visible"
					>
						{rows.map((_, index) => {
							const y = chartPad + (index * (chartHeight - 2 * chartPad)) / 2
							return (
								<line
									key={y}
									x1="0"
									x2={chartWidth}
									y1={y}
									y2={y}
									stroke="currentColor"
									vectorEffect="non-scaling-stroke"
									className="text-divider"
								/>
							)
						})}
						{series.map((line) => (
							<g key={line.label} className={line.color}>
								{lineSegments(buckets, line.value, first, last, period, max).map((segment) => {
									const start = segment[0]
									return segment.length === 1 ? (
										<line
											key={start.x}
											x1={start.x}
											y1={start.y}
											x2={start.x}
											y2={start.y + 0.1}
											stroke="currentColor"
											strokeWidth="5"
											strokeLinecap="round"
											vectorEffect="non-scaling-stroke"
										/>
									) : (
										<polyline
											key={start.x}
											fill="none"
											points={segment.map(({ x, y }) => `${x},${y}`).join(' ')}
											stroke="currentColor"
											strokeWidth="2"
											strokeDasharray={line.dashes}
											strokeLinejoin="round"
											vectorEffect="non-scaling-stroke"
										/>
									)
								})}
							</g>
						))}
					</svg>
					<div className="col-start-2 flex justify-between gap-2 text-tiny tabular-nums text-default-600">
						<time dateTime={new Date(first).toISOString()}>{historyLabels[period].format(first)}</time>
						{first !== last && <time dateTime={new Date(last).toISOString()}>{historyLabels[period].format(last)}</time>}
					</div>
				</div>
			) : (
				<p className={`mt-4 ${muted}`}>{empty}</p>
			)}
		</figure>
	)
}

interface HistoryColumn {
	key: string
	label: string
	cell: (bucket: MonitoringBucket) => ReactNode
}

function overviewColumns(state: HistorySeries, mountPath?: string): HistoryColumn[] {
	const columns: HistoryColumn[] = [
		{ key: 'downloaded', label: 'Downloaded', cell: ({ downloadBytes }) => bytesText(downloadBytes) },
		{ key: 'uploaded', label: 'Uploaded', cell: ({ uploadBytes }) => bytesText(uploadBytes) },
		{ key: 'total', label: 'Total torrents', cell: ({ totalTorrents }) => numberText(totalTorrents) },
		{ key: 'state', label: state.label, cell: (bucket) => numberText(state.value(bucket)) },
		{ key: 'errors', label: 'With errors', cell: ({ errorTorrents }) => numberText(errorTorrents) },
		{ key: 'samples', label: 'Samples', cell: ({ samples }) => numberText(samples) },
	]
	if (mountPath) {
		columns.push(
			{ key: 'used', label: 'Storage used', cell: (bucket) => bytesText(findMount(bucket, mountPath)?.usedBytes ?? null) },
			{
				key: 'available',
				label: 'Storage available',
				cell: (bucket) => bytesText(findMount(bucket, mountPath)?.availableBytes ?? null),
			}
		)
	}
	return columns
}

function SpeedValues({ stats }: { stats: MonitoringSpeedStats | null | undefined }) {
	if (!stats) {
		return '—'
	}
	return (
		<dl className="grid w-fit grid-cols-[auto_auto] gap-x-2 gap-y-0.5">
			{speedStats.map(({ key, label }) => (
				<div className="contents" key={key}>
					<dt className="text-default-600">{label}</dt>
					<dd title={`${stats[key]} B/s`}>{speedText(stats[key])}</dd>
				</div>
			))}
		</dl>
	)
}

const speedColumns: HistoryColumn[] = speedDirections.map(({ key, title }) => ({
	key,
	label: title,
	cell: (bucket) => <SpeedValues stats={bucket[key]} />,
}))

interface ChartChoice {
	key: string
	label: string
}

function ChartSelect({
	label,
	value,
	choices,
	onChange,
}: { label: string; value: string; choices: ChartChoice[]; onChange: (choice: string) => void }) {
	return (
		<Select
			label={label}
			labelPlacement="outside-left"
			size="sm"
			variant="bordered"
			disableAnimation={true}
			className="w-full max-w-56"
			classNames={{ label: 'text-tiny text-default-600', value: 'truncate' }}
			selectedKeys={[value]}
			disallowEmptySelection={true}
			onSelectionChange={(keys) => {
				const key = keys === 'all' ? undefined : keys.values().next().value
				if (typeof key === 'string') {
					onChange(key)
				}
			}}
		>
			{choices.map(({ key, label }) => (
				<SelectItem key={key}>{label}</SelectItem>
			))}
		</Select>
	)
}

const windowColumn: HistoryColumn = {
	key: 'window',
	label: 'Window start (UTC)',
	cell: ({ start }) => {
		const instant = new Date(start).toISOString()
		return <time dateTime={instant}>{instant.slice(0, 16).replace('T', ' ')}</time>
	},
}

function HistoryData({ buckets, columns }: { buckets: MonitoringBucket[]; columns: HistoryColumn[] }) {
	const visibleColumns = [windowColumn, ...columns]
	return (
		<div className="max-h-80 overflow-auto">
			<Table
				// biome-ignore lint/a11y/useSemanticElements: HeroUI renders a table with an interactive grid role by default. This table is read-only.
				role="table"
				aria-label="Monitoring history data"
				isHeaderSticky={true}
				isKeyboardNavigationDisabled={true}
				removeWrapper={true}
				classNames={{
					table: 'whitespace-nowrap text-left text-small tabular-nums',
					th: 'rounded-none border-b border-divider bg-content1 px-4 py-2',
					tr: 'border-b border-divider last:border-0',
					td: 'px-4 py-2',
				}}
			>
				<TableHeader>
					{visibleColumns.map(({ key, label }) => (
						<TableColumn key={key} isRowHeader={key === windowColumn.key}>
							{label}
						</TableColumn>
					))}
				</TableHeader>
				<TableBody>
					{[...buckets].reverse().map((bucket) => (
						<TableRow key={bucket.start}>
							{visibleColumns.map(({ key, cell }) => {
								const isRowHeader = key === windowColumn.key
								return (
									<TableCell
										key={key}
										as={isRowHeader ? 'th' : 'td'}
										role={isRowHeader ? 'rowheader' : 'cell'}
										scope={isRowHeader ? 'row' : undefined}
										className={isRowHeader ? 'text-left font-normal' : undefined}
									>
										{cell(bucket)}
									</TableCell>
								)
							})}
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	)
}

function HistoryTable({ buckets, state, mountPath }: { buckets: MonitoringBucket[]; state: HistorySeries; mountPath?: string }) {
	const [view, setView] = useState('overview')
	const columns = view === 'speeds' ? speedColumns : overviewColumns(state, mountPath)
	return (
		<Accordion
			className="rounded-medium border border-divider bg-content1 px-0"
			isCompact={true}
			disableAnimation={true}
			itemClasses={{ trigger: 'px-4 py-2', title: 'text-small font-medium', content: 'p-0' }}
		>
			<AccordionItem key="history" title="View history data">
				<div className="border-t border-divider px-4 py-2">
					<ChartSelect
						label="Data"
						value={view}
						choices={[
							{ key: 'overview', label: 'Overview' },
							{ key: 'speeds', label: 'Transfer speeds' },
						]}
						onChange={setView}
					/>
				</div>
				<HistoryData buckets={buckets} columns={columns} />
			</AccordionItem>
		</Accordion>
	)
}

function MonitoringHistory({
	report,
	period,
	onPeriodChange,
	loading,
}: {
	report: MonitoringReport
	period: MonitoringPeriod
	onPeriodChange: (period: MonitoringPeriod) => void
	loading: boolean
}) {
	const [status, setStatus] = useState('')
	const [selectedMount, setMount] = useState<string>()
	const dataPeriod = report.period
	const buckets = report.buckets.slice().sort((a, b) => a.start - b.start)
	const statusSeries = statusSelection(status)
	const mounts = historicalMounts(buckets)
	const mountPath = selectedMount && mounts.has(selectedMount) ? selectedMount : mounts.keys().next().value
	return (
		<section aria-labelledby="monitoring-history" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
					<h2 id="monitoring-history" className="text-lg font-semibold">
						History
					</h2>
					<span className="text-tiny text-default-600">Last {historyWindows[dataPeriod]} · UTC</span>
				</div>
				<ButtonGroup
					aria-label="History period"
					size="sm"
					variant="flat"
					className="qwb-control-group max-sm:w-full max-sm:[&>button]:flex-1"
				>
					{(Object.keys(periods) as MonitoringPeriod[]).map((option) => (
						<Button
							key={option}
							aria-pressed={option === period}
							color={option === period ? 'primary' : 'default'}
							onPress={() => onPeriodChange(option)}
						>
							{periods[option]}
						</Button>
					))}
				</ButtonGroup>
			</div>
			{loading && <output className={muted}>Loading {period} history…</output>}
			<div className="grid gap-3 md:grid-cols-2" aria-busy={loading}>
				{speedDirections.map(({ key, title }) => (
					<HistoryChart
						key={key}
						title={title}
						period={dataPeriod}
						buckets={buckets}
						series={speedSeries(key)}
						formatValue={speedText}
						empty="Waiting for speed samples."
					/>
				))}
			</div>
			<div className={`grid gap-3 ${mountPath ? 'md:grid-cols-2 xl:grid-cols-4' : 'lg:grid-cols-3'}`} aria-busy={loading}>
				<HistoryChart
					title="Transfer volume"
					period={dataPeriod}
					buckets={buckets}
					series={traffic}
					formatValue={bytesText}
					empty="Transfer volume appears after consecutive samples."
				/>
				<HistoryChart
					title="Torrent counts"
					period={dataPeriod}
					buckets={buckets}
					series={status ? [statusSeries] : [totalTorrents, statusSeries]}
					formatValue={numberText}
					empty="Torrent counts appear after the first sample."
					control={
						<ChartSelect
							label="Torrent status"
							value={status ? `${torrentStatusPrefix}${status}` : 'summary'}
							choices={[
								{ key: 'summary', label: 'Total and active' },
								...statusOptions(report.current, buckets, status).map((option) => ({
									key: `${torrentStatusPrefix}${option}`,
									label: statusLabel(option),
								})),
							]}
							onChange={(key) => setStatus(key === 'summary' ? '' : key.slice(torrentStatusPrefix.length))}
						/>
					}
				/>
				<HistoryChart
					title="Torrent errors"
					period={dataPeriod}
					buckets={buckets}
					series={torrentErrors}
					formatValue={numberText}
					empty="Torrent errors appear after the first sample."
				/>
				{mountPath && (
					<HistoryChart
						title="Storage usage"
						period={dataPeriod}
						buckets={buckets}
						series={[
							{ label: 'Used', color: 'text-primary', value: (bucket) => findMount(bucket, mountPath)?.usedBytes ?? null },
							{
								label: 'Available',
								color: 'text-success-700',
								dashes: '5 3',
								value: (bucket) => findMount(bucket, mountPath)?.availableBytes ?? null,
							},
						]}
						formatValue={bytesText}
						empty="Waiting for storage samples."
						control={
							<ChartSelect
								label="Mount"
								value={mountPath}
								choices={[...mounts].map(([path, label]) => ({ key: path, label: `${label} (${path})` }))}
								onChange={setMount}
							/>
						}
					/>
				)}
			</div>
			{buckets.length > 0 && <HistoryTable buckets={buckets} state={statusSeries} mountPath={mountPath} />}
		</section>
	)
}

export function MonitoringPage() {
	const [period, setPeriod] = useState<MonitoringPeriod>('hour')
	const { report, error, retry } = useMonitoring(period)
	return (
		<section aria-labelledby="monitoring-title" className="qwb-page-gutter mx-auto w-full max-w-7xl space-y-5">
			<header className="flex flex-wrap items-center justify-between gap-3">
				<h1 id="monitoring-title" className="qwb-page-title text-2xl font-semibold">
					Monitoring
				</h1>
				<Button
					size="sm"
					variant="bordered"
					className="qwb-glass-control max-sm:min-h-11"
					onPress={retry}
					startContent={<IconRefresh size={16} aria-hidden="true" />}
				>
					Refresh
				</Button>
			</header>
			{error && (
				<Alert
					color="warning"
					variant="flat"
					hideIcon={true}
					description={report ? `${error} Showing the last loaded data.` : error}
				/>
			)}
			{!(report || error) && <Spinner label="Loading monitoring data" />}
			{report && (
				<>
					<Summary report={report} />
					<MonitoringHistory
						report={report}
						period={period}
						onPeriodChange={setPeriod}
						loading={report.period !== period && !error}
					/>
					<Storage mounts={report.mounts} />
				</>
			)}
		</section>
	)
}
