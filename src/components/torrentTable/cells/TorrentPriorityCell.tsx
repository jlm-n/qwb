import { memo } from 'react'

export const TorrentPriorityCell = memo(({ priority }: { priority: number }) => (
	<p className={priority === Number.POSITIVE_INFINITY ? 'opacity-30' : ''}>{priority === Number.POSITIVE_INFINITY ? '∞' : priority}</p>
))
