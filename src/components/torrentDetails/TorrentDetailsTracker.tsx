import { useGetTorrentTrackers } from '@/api/useGetTorrentTrackers'
import { CompactStatusIcon } from '@/components/library/mediaStatus'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { useInterval } from '@/hooks/useInterval'
import { useSettings } from '@/hooks/useSettings'
import type { QBittorrentTorrentTrackers } from '@/types/QBittorrentTorrentTrackers'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@heroui/react'
import { IconCircleCheck, IconCircleMinus, IconClock, IconExclamationCircle, IconHelpCircle, IconRefresh } from '@tabler/icons-react'
import { useCallback, useEffect, useState } from 'react'

const trackerStatuses = [
	{ label: 'Disabled', icon: IconCircleMinus, color: 'default' },
	{ label: 'Not contacted', icon: IconClock, color: 'default' },
	{ label: 'Working', icon: IconCircleCheck, color: 'success' },
	{ label: 'Updating', icon: IconRefresh, color: 'primary' },
	{ label: 'Not working', icon: IconExclamationCircle, color: 'danger' },
] as const

export function TorrentDetailsTracker({
	torrentHash,
	torrentComment,
}: {
	torrentHash?: string
	torrentComment?: string
}) {
	const [getTorrentTrackers] = useGetTorrentTrackers()
	const [trackers, setTrackers] = useState<QBittorrentTorrentTrackers>([])
	const { torrentTrackersRefreshRate } = useSettings()

	const refreshTrackers = useCallback(async () => {
		if (!torrentHash) {
			return
		}
		const trackers = await getTorrentTrackers(torrentHash)
		if (trackers) {
			setTrackers(trackers)
		}
	}, [torrentHash, getTorrentTrackers])

	useEffect(() => {
		refreshTrackers()
	}, [refreshTrackers])
	useInterval(refreshTrackers, torrentTrackersRefreshRate)

	return (
		<Table
			aria-label="Trackers information"
			isHeaderSticky={true}
			isStriped={true}
			className="px-4"
			classNames={{ th: 'w-px whitespace-nowrap px-2', td: 'w-px whitespace-nowrap px-2' }}
			removeWrapper={true}
		>
			<TableHeader>
				<TableColumn>TIER</TableColumn>
				<TableColumn className="w-auto min-w-40">URL</TableColumn>
				<TableColumn>STATUS</TableColumn>
				<TableColumn>PEERS</TableColumn>
				<TableColumn>SEEDS</TableColumn>
				<TableColumn>LEECHES</TableColumn>
				<TableColumn>TIMES DL</TableColumn>
				<TableColumn>MESSAGE</TableColumn>
			</TableHeader>
			<TableBody>
				{trackers.map((tracker) => (
					<TableRow key={tracker.url}>
						<TableCell>{tracker.tier}</TableCell>
						<TableCell className="w-auto">
							<div className="flex w-0 min-w-full items-center gap-2">
								<span className="shrink-0">
									<TrackerChip tracker={tracker.url} torrentComment={torrentComment} />
								</span>
								{tracker.url.includes('://') && (
									<span className="min-w-0 truncate" title={tracker.url}>
										{tracker.url}
									</span>
								)}
							</div>
						</TableCell>
						<TableCell>
							<CompactStatusIcon {...(trackerStatuses[tracker.status] ?? { label: 'Unknown', icon: IconHelpCircle })} />
						</TableCell>
						<TableCell>{tracker.num_peers}</TableCell>
						<TableCell>{tracker.num_seeds}</TableCell>
						<TableCell>{tracker.num_leeches}</TableCell>
						<TableCell>{tracker.num_downloaded}</TableCell>
						<TableCell>
							<span className="block max-w-48 truncate" title={tracker.msg}>
								{tracker.msg}
							</span>
						</TableCell>
					</TableRow>
				))}
			</TableBody>
		</Table>
	)
}
