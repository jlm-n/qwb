import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'

import { QBittorrentStateIcon } from '@/components/icons/QBittorrentStateIcon'
import { Badge } from '@heroui/react'
import { IconAlertCircle, IconArrowUp, IconDownload, IconRefresh, IconSquare } from '@tabler/icons-react'
import { memo } from 'react'

function TorrentStateGlyph({ state }: { state: QBittorrentTorrentState }) {
	switch (state) {
		case 'downloading':
		case 'forcedDL':
		case 'stalledDL':
		case 'metaDL':
			return <IconDownload size={18} className="text-primary" />
		case 'uploading':
		case 'forcedUP':
		case 'stalledUP':
			return <IconArrowUp size={18} className="text-success" />
		case 'checkingDL':
		case 'checkingUP':
		case 'checkingResumeData':
			return <IconRefresh size={18} className="text-warning" />
		case 'error':
		case 'missingFiles':
			return <IconAlertCircle size={18} className="text-danger" />
		case 'pausedDL':
		case 'pausedUP':
		case 'stoppedDL':
		case 'stoppedUP':
			return <IconSquare size={16} className="text-default-600" />
		default:
			return <QBittorrentStateIcon state={state} />
	}
}

interface TorrentStatusCellProps {
	state: QBittorrentTorrentState
	hasVisibleLabel?: boolean
	hasTrackerWarning?: boolean
	hasTrackerError?: boolean
	hasOtherAnnounceError?: boolean
}

export const TorrentStatusCell = memo(function TorrentStatusCell({
	state,
	hasVisibleLabel,
	hasTrackerWarning,
	hasTrackerError,
	hasOtherAnnounceError,
}: TorrentStatusCellProps) {
	const hasError = hasTrackerError || hasOtherAnnounceError
	const label = [
		!hasVisibleLabel && state,
		hasTrackerError && 'Tracker error',
		hasOtherAnnounceError && 'Announce error',
		hasTrackerWarning && 'Tracker warning',
	]
		.filter(Boolean)
		.join(' · ')

	return (
		<div className="flex justify-center" title={label || undefined}>
			{label && <span className="sr-only">{label}</span>}
			<div aria-hidden="true" className="relative flex">
				{hasError || hasTrackerWarning ? (
					<Badge color={hasError ? 'danger' : 'warning'} content="" size="sm">
						<TorrentStateGlyph state={state} />
					</Badge>
				) : (
					<TorrentStateGlyph state={state} />
				)}
			</div>
		</div>
	)
})
