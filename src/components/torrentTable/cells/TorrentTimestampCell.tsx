import { memo } from 'react'

export const TorrentTimestampCell = memo(({ timestamp }: { timestamp: number }) => {
	const date = new Date(timestamp * 1000)
	if (timestamp <= 0 || !Number.isFinite(date.getTime())) {
		return (
			<span>
				<span aria-hidden={true}>—</span>
				<span className="sr-only">Unknown date</span>
			</span>
		)
	}

	const formatted = date.toLocaleDateString(navigator.language, {
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
	})

	return (
		<div className="flex flex-col">
			<time className="text-bold text-small" dateTime={date.toISOString()}>
				{formatted}
			</time>
		</div>
	)
})
