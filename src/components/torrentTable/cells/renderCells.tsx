import type { ColumnOption } from '@/types/ColumnOption'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { torrentStatusLabel } from '../torrentStatus.ts'
import { TorrentBitrateCell } from './TorrentBitrateCell.tsx'
import { TorrentETACell } from './TorrentETACell.tsx'
import { TorrentNameCell, type TorrentNameGroup } from './TorrentNameCell.tsx'
import { TorrentNumberCell } from './TorrentNumberCell.tsx'
import { TorrentPriorityCell } from './TorrentPriorityCell.tsx'
import { TorrentProgressCell } from './TorrentProgressCell.tsx'
import { TorrentSizeCell } from './TorrentSizeCell.tsx'
import { TorrentStatusCell } from './TorrentStatusCell.tsx'
import { TorrentTimestampCell } from './TorrentTimestampCell.tsx'
import { TorrentTrackerNameCell } from './TorrentTrackerNameCell.tsx'

function StatusIndicator({ torrent }: { torrent: QBittorrentTorrent }) {
	return (
		<TorrentStatusCell
			hasOtherAnnounceError={torrent.has_other_announce_error}
			hasTrackerError={torrent.has_tracker_error}
			hasTrackerWarning={torrent.has_tracker_warning}
			state={torrent.state}
		/>
	)
}

export function renderCell(
	columnKey: ColumnOption['uid'],
	torrent: QBittorrentTorrent,
	group?: TorrentNameGroup,
	copy?: boolean,
	statusInName = false
) {
	switch (columnKey) {
		case 'normalized_priority':
			return <TorrentPriorityCell priority={torrent.normalized_priority} />
		case 'state':
			return (
				<div className="flex min-w-0 items-center gap-1">
					{!statusInName && <StatusIndicator torrent={torrent} />}
					<span className="truncate text-small text-default-600">{torrentStatusLabel(torrent.state)}</span>
				</div>
			)
		case 'name':
			return (
				<div className="flex min-w-0 items-center gap-2 font-semibold">
					{statusInName && (
						<span className="w-6 shrink-0">
							<StatusIndicator torrent={torrent} />
						</span>
					)}
					<TorrentNameCell name={torrent.name} group={group} copy={copy} />
				</div>
			)
		case 'dlspeed':
		case 'upspeed':
			return <TorrentBitrateCell bitrate={torrent[columnKey]} />
		case 'downloaded':
		case 'downloaded_session':
		case 'uploaded':
		case 'uploaded_session':
		case 'completed':
		case 'total_size':
			return <TorrentSizeCell size={torrent[columnKey]} />
		case 'num_seeds':
			return <span>{`${torrent.num_seeds} (${torrent.num_complete})`}</span>
		case 'num_leechs':
			return <span>{`${torrent.num_leechs} (${torrent.num_incomplete})`}</span>
		case 'availability':
		case 'popularity':
		case 'ratio':
		case 'ratio_limit':
		case 'max_ratio':
			return <TorrentNumberCell value={torrent[columnKey]} />
		case 'category':
		case 'tags':
			return <span>{torrent[columnKey]}</span>
		case 'eta':
			return <TorrentETACell value={torrent.eta} />
		case 'added_on':
			return <TorrentTimestampCell timestamp={torrent.added_on} compact={true} />
		case 'completion_on':
			return <TorrentTimestampCell timestamp={torrent[columnKey]} />
		case 'progress':
			return <TorrentProgressCell progress={torrent.progress} torrentState={torrent.state} />
		case 'tracker':
			return <TorrentTrackerNameCell trackerUrl={torrent.tracker} comment={torrent.comment} />
		case 'actions':
			return null
		default:
			return torrent[columnKey]
	}
}
