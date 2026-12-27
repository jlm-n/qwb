import { torrentStatusLabel } from '@/components/torrentTable/torrentStatus'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import prettyBytes from 'pretty-bytes'
import { memo } from 'react'
import { TorrentNameCell, type TorrentNameGroup } from './TorrentNameCell.tsx'
import { TorrentProgressCell } from './TorrentProgressCell.tsx'
import { TorrentStatusCell } from './TorrentStatusCell.tsx'
import { TorrentTimestampCell } from './TorrentTimestampCell.tsx'
import { TorrentTrackerNameCell } from './TorrentTrackerNameCell.tsx'

export const MobileTorrentCell = memo(function MobileTorrentCell({
	torrent,
	group,
	copy,
}: { torrent: QBittorrentTorrent; group?: TorrentNameGroup; copy: boolean }) {
	const status = torrentStatusLabel(torrent.state)
	const speed = torrent.dlspeed > 0 ? torrent.dlspeed : torrent.upspeed
	return (
		<div className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 py-1 ${copy ? 'ps-3' : ''}`}>
			<div className="row-span-2 grid size-8 place-items-center rounded-large bg-default-100">
				<TorrentStatusCell
					hasVisibleLabel={true}
					state={torrent.state}
					hasOtherAnnounceError={torrent.has_other_announce_error}
					hasTrackerError={torrent.has_tracker_error}
					hasTrackerWarning={torrent.has_tracker_warning}
				/>
			</div>
			<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5">
				<TorrentNameCell name={torrent.name} group={group} />
				{torrent.tracker && (
					<span className="max-w-24 overflow-hidden text-ellipsis [&_span]:max-w-full [&_span]:truncate">
						<TorrentTrackerNameCell trackerUrl={torrent.tracker} comment={torrent.comment} />
					</span>
				)}
			</div>
			<div className="flex min-w-0 items-center justify-between gap-1.5 text-tiny leading-4 text-default-600">
				<span className="truncate">
					{status}
					{torrent.total_size > 0 ? ` · ${prettyBytes(torrent.total_size)}` : ''}
				</span>
				{speed > 0 && <span className="shrink-0 whitespace-nowrap tabular-nums">{prettyBytes(speed)}/s</span>}
			</div>
			<div className="col-start-2 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 pt-1.5">
				<TorrentProgressCell progress={torrent.progress} torrentState={torrent.state} />
				<span className="whitespace-nowrap text-tiny tabular-nums text-default-600">
					Added <TorrentTimestampCell timestamp={torrent.added_on} compact={true} />
				</span>
			</div>
		</div>
	)
})
