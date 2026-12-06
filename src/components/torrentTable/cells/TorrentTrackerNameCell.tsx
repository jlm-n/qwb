import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { memo } from 'react'

export const TorrentTrackerNameCell = memo(({ trackerUrl }: { trackerUrl?: string }) => <TrackerChip tracker={trackerUrl} />)
