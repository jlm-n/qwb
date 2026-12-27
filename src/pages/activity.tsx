import { useLibraryActivity } from '@/components/library/LibraryLayout'
import type { ActiveTransfer, TransferActivity } from '@/hooks/useTransferActivity'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import { Alert, Chip, Progress, Spinner } from '@heroui/react'
import { IconActivity, IconArrowDown, IconArrowUp, IconCheck, IconChevronRight, IconHistory, IconPlus } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { Link } from 'react-router-dom'

const speed = (value: number) => `${prettyBytes(value)}/s`
const recentDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
const recentTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function DownloadCard({ download }: { download: ActiveTransfer }) {
	const { hash, name, progress, downloadSpeed } = download
	return (
		<Link
			to={torrentDetailsPath(hash)}
			className="qwb-content-card qwb-activity-download grid gap-2 p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus sm:p-4"
		>
			<div className="flex items-center justify-between gap-2">
				<Chip size="sm" color="primary" variant="flat" startContent={<IconArrowDown size={15} aria-hidden={true} />}>
					Downloading
				</Chip>
				<IconChevronRight size={17} className="text-default-500" aria-hidden={true} />
			</div>
			<h3 className="min-w-0 overflow-hidden text-ellipsis text-sm font-semibold [overflow-wrap:anywhere]">{name}</h3>
			<Progress
				aria-label={`Progress for ${name}`}
				value={progress * 100}
				size="sm"
				color="primary"
				showValueLabel={true}
				formatOptions={{ style: 'percent', maximumFractionDigits: 1 }}
			/>
			<p className="text-tiny tabular-nums text-default-600">{speed(downloadSpeed)}</p>
		</Link>
	)
}

function RecentTransfers({ events }: { events: TransferActivity['recent'] }) {
	const groups = new Map<string, TransferActivity['recent']>()
	for (const event of events) {
		const key = recentDate.format(new Date(event.at * 1_000))
		let entries = groups.get(key)
		if (!entries) {
			entries = []
			groups.set(key, entries)
		}
		entries.push(event)
	}
	return groups.size === 0 ? (
		<p className="qwb-content-card p-4 text-small text-default-600">No recent torrent additions or completions.</p>
	) : (
		<div className="grid gap-3">
			{[...groups].map(([key, entries]) => (
				<section key={key} className="grid gap-1">
					<h3 className="px-1 text-small font-semibold text-default-600">{key}</h3>
					<ul className="qwb-content-card divide-y divide-divider">
						{entries.map(({ hash, name, kind, at }) => {
							const completed = kind === 'completed'
							const Icon = completed ? IconCheck : IconPlus
							const time = new Date(at * 1_000)
							return (
								<li key={`${hash}:${kind}`}>
									<Link
										to={torrentDetailsPath(hash)}
										className="flex min-w-0 items-center gap-2 rounded-medium p-3 hover:bg-default-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
									>
										<Icon size={17} className={completed ? 'text-success' : 'text-primary'} aria-hidden={true} />
										<div className="min-w-0 flex-1">
											<p className="truncate text-small font-medium" title={name}>
												{name}
											</p>
											<p className="text-tiny text-default-600">
												{completed ? 'Download completed' : 'Added to qBittorrent'}
											</p>
										</div>
										<time className="text-tiny text-default-600" dateTime={time.toISOString()}>
											{recentTime.format(time)}
										</time>
									</Link>
								</li>
							)
						})}
					</ul>
				</section>
			))}
		</div>
	)
}

export function ActivityPage() {
	const { data, unavailable } = useLibraryActivity()
	return (
		<section className="mx-auto grid w-full max-w-7xl gap-5 p-3 sm:p-5" aria-labelledby="activity-title">
			<header className="flex flex-wrap items-center justify-between gap-2">
				<h1 id="activity-title" className="qwb-page-title text-2xl font-semibold">
					Activity
				</h1>
				<Link to="/monitoring" className="qwb-glass-control qwb-toolbar-link">
					<IconActivity size={17} aria-hidden={true} /> Monitoring
				</Link>
			</header>
			{unavailable && <Alert color="warning" variant="flat" description={unavailable} />}
			{!(data || unavailable) && <Spinner label="Loading transfer activity" />}
			{data && !data.connected && (
				<Alert
					color="warning"
					variant="flat"
					description={
						data.sampledAt
							? 'qBittorrent is unavailable. Showing recent activity from the last sample.'
							: 'Waiting for the first qBittorrent sample.'
					}
				/>
			)}
			{data?.connected && (
				<div className="qwb-content-card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-small tabular-nums">
					<span className="inline-flex items-center gap-1.5">
						<IconArrowDown size={17} className="text-primary" aria-hidden={true} />{' '}
						<span className="sr-only">Download speed</span>
						{speed(data.downloadSpeed)}
					</span>
					<span className="inline-flex items-center gap-1.5">
						<IconArrowUp size={17} className="text-success" aria-hidden={true} /> <span className="sr-only">Upload speed</span>
						{speed(data.uploadSpeed)}
					</span>
					{data.sampledAt && (
						<time className="text-tiny text-default-600" dateTime={data.sampledAt}>
							Updated {recentTime.format(new Date(data.sampledAt))}
						</time>
					)}
				</div>
			)}
			<div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
				<section className="grid min-w-0 gap-2" aria-labelledby="activity-downloads">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 id="activity-downloads" className="text-lg font-semibold">
							Active downloads{data?.connected ? ` (${data.downloadCount})` : ''}
						</h2>
						<Link to="/" className="qwb-glass-control qwb-toolbar-link">
							Torrents <IconChevronRight size={16} aria-hidden={true} />
						</Link>
					</div>
					{data?.connected && data.downloads.length === 0 && (
						<p className="qwb-content-card p-4 text-small text-default-600">No active downloads.</p>
					)}
					{data?.downloads.map((download) => (
						<DownloadCard key={download.hash} download={download} />
					))}
				</section>
				<section className="grid min-w-0 gap-2" aria-labelledby="activity-recent">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 id="activity-recent" className="text-lg font-semibold">
							Recent activity
						</h2>
						<Link to="/library/add-history" className="qwb-glass-control qwb-toolbar-link">
							<IconHistory size={17} aria-hidden={true} /> Add history
						</Link>
					</div>
					{data && <RecentTransfers events={data.recent} />}
				</section>
			</div>
		</section>
	)
}
