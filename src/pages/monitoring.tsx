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
import { Button, ButtonGroup, Chip, Progress, Spinner } from '@heroui/react'
import { IconArrowDown, IconArrowUp, IconRefresh } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const periods = { minute: 'Minute', hour: 'Hour', day: 'Day' } as const
const historyWindows = { minute: '24 hours', hour: '7 days', day: '60 days' } as const
const bucketDuration = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const
const pollInterval = 15_000
const card = 'min-w-0 rounded-large border border-divider bg-content1 p-4 sm:p-5'
const muted = 'text-small text-default-600'
const chartSelect = 'max-w-full rounded-small border border-divider bg-content1 px-2 py-1 text-small'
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
				<Link className="self-start text-small text-primary hover:underline" to="/library/files">
					Open Files
				</Link>
			)}
		</Metric>
	)
}

function ConnectionMetric({ connection }: { connection: MonitoringConnection }) {
	const connectionLabel = connection.connected ? 'Connected' : connection.error ? 'Disconnected' : 'Awaiting sample'
	return (
		<Metric label="qBittorrent">
			<Chip size="sm" variant="flat" color={connection.connected ? 'success' : connection.error ? 'danger' : 'default'}>
				{connectionLabel}
			</Chip>
			{connection.lastSampleAt !== null && (
				<p className={muted}>
					{connection.connected ? 'Sampled ' : 'Last sample '}
					<Timestamp at={connection.lastSampleAt} />
				</p>
			)}
			{connection.error && <p className="break-words text-small text-danger-700">{connection.error}</p>}
		</Metric>
	)
}

function Summary({ report }: { report: MonitoringReport }) {
	const { connection, current, unassociated } = report
	return (
		<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
			<ConnectionMetric connection={connection} />
			<Metric label="Transfer speeds">
				<div className="flex flex-wrap gap-x-4 gap-y-1">
					<span className="inline-flex items-center gap-1">
						<IconArrowDown size={16} className="text-primary" aria-hidden="true" />
						<span className="sr-only">Download</span>
						<strong className="tabular-nums">{speedText(current?.downloadSpeed)}</strong>
					</span>
					<span className="inline-flex items-center gap-1">
						<IconArrowUp size={16} className="text-success-700" aria-hidden="true" />
						<span className="sr-only">Upload</span>
						<strong className="tabular-nums">{speedText(current?.uploadSpeed)}</strong>
					</span>
				</div>
				{!connection.connected && current && <p className={muted}>Last known speeds</p>}
				{!current && <p className={muted}>Waiting for qBittorrent data.</p>}
			</Metric>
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
				<Link className="self-start text-small text-primary hover:underline" to="/">
					Open Torrents
				</Link>
			</Metric>
			<UnassociatedMetric inventory={unassociated} />
		</div>
	)
}

function Storage({ mounts }: { mounts: MonitoringMount[] }) {
	return (
		<section className={card} aria-labelledby="monitoring-storage">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 id="monitoring-storage" className="text-base font-semibold">
					Storage
				</h2>
				<Link className="text-small text-primary hover:underline" to="/storage-tiering">
					Storage tiering
				</Link>
			</div>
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
	label: string
	cell: (bucket: MonitoringBucket) => ReactNode
}

function overviewColumns(state: HistorySeries, mountPath?: string): HistoryColumn[] {
	const columns: HistoryColumn[] = [
		{ label: 'Downloaded', cell: ({ downloadBytes }) => bytesText(downloadBytes) },
		{ label: 'Uploaded', cell: ({ uploadBytes }) => bytesText(uploadBytes) },
		{ label: 'Total torrents', cell: ({ totalTorrents }) => numberText(totalTorrents) },
		{ label: state.label, cell: (bucket) => numberText(state.value(bucket)) },
		{ label: 'With errors', cell: ({ errorTorrents }) => numberText(errorTorrents) },
		{ label: 'Samples', cell: ({ samples }) => numberText(samples) },
	]
	if (mountPath) {
		columns.push(
			{ label: 'Storage used', cell: (bucket) => bytesText(findMount(bucket, mountPath)?.usedBytes ?? null) },
			{ label: 'Storage available', cell: (bucket) => bytesText(findMount(bucket, mountPath)?.availableBytes ?? null) }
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
	label: title,
	cell: (bucket) => <SpeedValues stats={bucket[key]} />,
}))

function HistoryTable({ buckets, state, mountPath }: { buckets: MonitoringBucket[]; state: HistorySeries; mountPath?: string }) {
	const [open, setOpen] = useState(false)
	const [view, setView] = useState('overview')
	const columns = view === 'speeds' ? speedColumns : overviewColumns(state, mountPath)
	return (
		<details className="rounded-medium border border-divider bg-content1" onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary className="cursor-pointer rounded-medium px-4 py-2 text-small font-medium focus-visible:outline focus-visible:outline-focus">
				View history data
			</summary>
			<div className="border-t border-divider px-4 py-2">
				<label className="inline-flex items-center gap-2 text-small text-default-600">
					Data
					<select className={chartSelect} value={view} onChange={(event) => setView(event.target.value)}>
						<option value="overview">Overview</option>
						<option value="speeds">Transfer speeds</option>
					</select>
				</label>
			</div>
			{open && (
				<div className="max-h-80 overflow-auto">
					<table aria-label="Monitoring history data" className="w-full whitespace-nowrap text-left text-small tabular-nums">
						<thead className="sticky top-0 bg-content1 text-default-600">
							<tr>
								<th scope="col" className="border-b border-divider px-4 py-2 font-medium">
									Window start (UTC)
								</th>
								{columns.map(({ label }) => (
									<th key={label} scope="col" className="border-b border-divider px-4 py-2 font-medium">
										{label}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{[...buckets].reverse().map((bucket) => (
								<tr key={bucket.start} className="border-b border-divider last:border-0">
									<th scope="row" className="px-4 py-2 font-normal">
										<time dateTime={new Date(bucket.start).toISOString()}>
											{new Date(bucket.start).toISOString().slice(0, 16).replace('T', ' ')}
										</time>
									</th>
									{columns.map(({ label, cell }) => (
										<td key={label} className="px-4 py-2">
											{cell(bucket)}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</details>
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
				<ButtonGroup aria-label="History period" size="sm" variant="flat">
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
						<label className="flex flex-wrap items-center gap-2 text-tiny text-default-600">
							Status
							<select
								aria-label="Torrent status"
								className={chartSelect}
								value={status}
								onChange={(event) => setStatus(event.target.value)}
							>
								<option value="">Total and active</option>
								{statusOptions(report.current, buckets, status).map((option) => (
									<option key={option} value={option}>
										{statusLabel(option)}
									</option>
								))}
							</select>
						</label>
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
							<label className="flex flex-wrap items-center gap-2 text-tiny text-default-600">
								Mount
								<select className={chartSelect} value={mountPath} onChange={(event) => setMount(event.target.value)}>
									{[...mounts].map(([path, label]) => (
										<option key={path} value={path}>
											{label} ({path})
										</option>
									))}
								</select>
							</label>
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
		<section aria-labelledby="monitoring-title" className="mx-auto w-full max-w-7xl space-y-5 px-4 py-5 sm:px-6 sm:py-7">
			<header className="flex flex-wrap items-center justify-between gap-3">
				<h1 id="monitoring-title" className="text-2xl font-semibold">
					Monitoring
				</h1>
				<Button size="sm" variant="flat" onPress={retry} startContent={<IconRefresh size={16} aria-hidden="true" />}>
					Refresh
				</Button>
			</header>
			{error && (
				<p className="rounded-medium bg-warning-50 px-4 py-3 text-small text-warning-700" role="alert">
					{error} {report && 'Showing the last loaded data.'}
				</p>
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
