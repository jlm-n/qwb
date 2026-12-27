import { memo } from 'react'

const shortDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
const dateTime = new Intl.DateTimeFormat(undefined, {
	year: 'numeric',
	month: 'numeric',
	day: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
})

export const TorrentTimestampCell = memo(function TorrentTimestampCell({
	timestamp,
	compact = false,
}: { timestamp: number; compact?: boolean }) {
	const date = new Date(timestamp * 1000)
	if (timestamp <= 0 || !Number.isFinite(date.getTime())) {
		return <span aria-label="Unknown date">—</span>
	}

	return (
		<time dateTime={date.toISOString()} title={compact ? dateTime.format(date) : undefined}>
			{(compact ? shortDate : dateTime).format(date)}
		</time>
	)
})
