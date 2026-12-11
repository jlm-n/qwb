import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { memo } from 'react'

export const TorrentTrackerNameCell = memo(({ trackerUrl, comment }: { trackerUrl?: string; comment?: string }) => (
	<TrackerChip tracker={trackerUrl} torrentComment={comment} />
))
