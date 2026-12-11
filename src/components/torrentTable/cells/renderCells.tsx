import type { ColumnOption } from '@/types/ColumnOption'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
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

export function renderCell(columnKey: ColumnOption['uid'], torrent: QBittorrentTorrent, group?: TorrentNameGroup, copy?: boolean) {
	switch (columnKey) {
		case 'normalized_priority':
			return <TorrentPriorityCell priority={torrent.normalized_priority} />
		case 'state':
			return (
				<TorrentStatusCell
					hasOtherAnnounceError={torrent.has_other_announce_error}
					hasTrackerError={torrent.has_tracker_error}
					hasTrackerWarning={torrent.has_tracker_warning}
					state={torrent.state}
				/>
			)
		case 'name':
			return <TorrentNameCell name={torrent.name} group={group} copy={copy} />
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
		case 'completion_on':
		case 'added_on':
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
