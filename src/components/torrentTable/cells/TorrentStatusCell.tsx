import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'

import { QBittorrentStateIcon } from '@/components/icons/QBittorrentStateIcon'
import { Badge } from '@heroui/react'
import { memo } from 'react'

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
						<QBittorrentStateIcon state={state} />
					</Badge>
				) : (
					<QBittorrentStateIcon state={state} />
				)}
			</div>
		</div>
	)
})
