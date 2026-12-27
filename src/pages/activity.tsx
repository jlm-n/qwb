import { useLibraryActivity, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { TorrentETACell } from '@/components/torrentTable/cells/TorrentETACell'
import type { ActiveTransfer, TransferActivity } from '@/hooks/useTransferActivity'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryStatus } from '@/types/library-inventory'
import { Alert, Chip, Progress, Spinner } from '@heroui/react'
import {
	IconActivity,
	IconArrowDown,
	IconArrowRight,
	IconCheck,
	IconChevronRight,
	IconDownload,
	IconHistory,
	IconPlus,
	IconRefresh,
} from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { Link } from 'react-router-dom'

const speed = (value: number) => `${prettyBytes(value)}/s`
const recentDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
const recentTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
const noETA = 8_640_000
const refreshNames = {
	movies: 'Movie files refreshed',
	tvshows: 'TV show files refreshed',
	tmdb: 'TMDB metadata refreshed',
	tvdb: 'TVDB metadata refreshed',
	mediainfo: 'MediaInfo scan completed',
	torrents: 'Torrent inventory refreshed',
} as const

function DownloadCard({ download }: { download: ActiveTransfer }) {
	const { hash, name, progress, downloadSpeed, size, completed, eta } = download
	return (
		<Link
			to={torrentDetailsPath(hash)}
			className="qwb-content-card qwb-activity-download grid gap-3 p-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus sm:p-4"
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<IconDownload size={18} aria-hidden={true} />
					<Chip size="sm" radius="sm" color="primary" variant="flat">
						Downloading
					</Chip>
				</div>
				<IconChevronRight size={17} className="text-default-500" aria-hidden={true} />
			</div>
			<h3 className="min-w-0 text-lg font-bold leading-tight [overflow-wrap:anywhere]">{name}</h3>
			<div className="mt-1 flex items-baseline justify-between gap-2 text-small tabular-nums">
				<span className="text-2xl font-bold text-primary">{percentage.format(progress)}</span>
				{size && size > 0 ? (
					<span>
						{prettyBytes(completed ?? 0)} of {prettyBytes(size)}
					</span>
				) : null}
			</div>
			<Progress aria-label={`Progress for ${name}`} value={progress * 100} size="sm" color="primary" />
			<div className="flex items-center justify-between gap-2 text-small tabular-nums">
				<span className="flex items-center gap-1">
					<IconArrowDown size={16} aria-hidden={true} /> {speed(downloadSpeed)}
				</span>
				{eta && eta > 0 && eta < noETA ? (
					<span className="text-default-600">
						<TorrentETACell value={eta} /> remaining
					</span>
				) : null}
			</div>
		</Link>
	)
}

type RecentItem = { key: string; title: string; note: string; at: number; hash?: string; icon: typeof IconRefresh }

function refreshedLibrary(status: LibraryStatus | undefined) {
	const items: RecentItem[] = []
	for (const [source, title] of Object.entries(refreshNames)) {
		const refreshed = status?.refreshes?.[source as keyof typeof refreshNames]?.lastRefreshedAt
		const at = refreshed ? Date.parse(refreshed) / 1_000 : Number.NaN
		if (Number.isFinite(at) && at >= Date.now() / 1_000 - 7 * 86_400) {
			items.push({ key: source, title, note: 'Library updated', at, icon: IconRefresh })
		}
	}
	return items
}

function RecentActivity({ events, library }: { events: TransferActivity['recent']; library: RecentItem[] }) {
	const torrents = events.map(({ hash, name, kind, at }) => ({
		key: `${hash}:${kind}`,
		title: name,
		note: kind === 'completed' ? 'Download completed' : 'Added to qBittorrent',
		icon: kind === 'completed' ? IconCheck : IconPlus,
		hash,
		at,
	}))
	const today = new Date()
	const yesterday = new Date(today)
	yesterday.setDate(yesterday.getDate() - 1)
	const groups = new Map<string, RecentItem[]>()
	for (const event of [...torrents, ...library].sort((a, b) => b.at - a.at)) {
		const date = new Date(event.at * 1_000)
		const day = date.toDateString()
		const label = day === today.toDateString() ? 'Today' : day === yesterday.toDateString() ? 'Yesterday' : recentDate.format(date)
		const entries = groups.get(label)
		if (entries) {
			entries.push(event)
		} else {
			groups.set(label, [event])
		}
	}
	return groups.size === 0 ? (
		<p className="qwb-content-card p-4 text-small text-default-600">No recent activity.</p>
	) : (
		<div className="grid gap-3">
			{[...groups].map(([key, entries]) => (
				<section key={key} className="grid gap-1">
					<h3 className="px-1 text-small font-semibold text-default-600">{key}</h3>
					<ul className="qwb-content-card divide-y divide-divider">
						{entries.map(({ key, hash, title, note, at, icon: Icon }) => {
							const time = new Date(at * 1_000)
							const row = (
								<>
									<Icon size={18} className="shrink-0" aria-hidden={true} />
									<div className="min-w-0 flex-1">
										<p className="truncate font-semibold" title={title}>
											{title}
										</p>
										<p className="text-small text-default-600">
											<time dateTime={time.toISOString()}>{recentTime.format(time)}</time> · {note}
										</p>
									</div>
								</>
							)
							const classes = 'flex min-w-0 items-center gap-2 rounded-medium p-3'
							return (
								<li key={key}>
									{hash ? (
										<Link
											to={torrentDetailsPath(hash)}
											className={`${classes} hover:bg-default-100 focus-visible:outline focus-visible:outline-focus`}
										>
											{row}
										</Link>
									) : (
										<div className={classes}>{row}</div>
									)}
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
	const { status } = useLibraryRefreshes()
	return (
		<section className="qwb-page-gutter mx-auto grid w-full max-w-screen-2xl gap-6" aria-labelledby="activity-title">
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
			<div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
				<section className="grid min-w-0 gap-2" aria-labelledby="activity-downloads">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 id="activity-downloads" className="text-lg font-semibold">
							Active downloads{data?.connected ? ` (${data.downloadCount})` : ''}
						</h2>
						<Link
							to="/"
							aria-label="View all torrents"
							className="inline-flex items-center gap-1 text-small font-semibold text-primary"
						>
							<IconArrowRight size={16} aria-hidden={true} /> View all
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
						<Link to="/library/add-history" className="inline-flex items-center gap-1 text-small font-semibold text-primary">
							<IconHistory size={17} aria-hidden={true} /> Add history
						</Link>
					</div>
					{(data || status) && <RecentActivity events={data?.recent ?? []} library={refreshedLibrary(status)} />}
				</section>
			</div>
		</section>
	)
}
