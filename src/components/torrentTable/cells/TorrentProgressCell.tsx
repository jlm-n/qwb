import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'
import { memo } from 'react'

export const TorrentProgressCell = memo(function TorrentProgressCell({
	progress,
	torrentState,
}: {
	progress: number
	torrentState: QBittorrentTorrentState
}) {
	const value = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
	const percentage = value === 1 ? 100 : Math.min(Math.round(value * 100), 99)
	const fill =
		torrentState === 'error' || torrentState === 'missingFiles'
			? '[&::-webkit-progress-value]:bg-danger [&::-moz-progress-bar]:bg-danger'
			: value === 1
				? '[&::-webkit-progress-value]:bg-success [&::-moz-progress-bar]:bg-success'
				: '[&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary'

	return (
		<span
			className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-tiny tabular-nums sm:min-w-20"
			title={`${(value * 100).toFixed(2)}%`}
		>
			<progress
				className={`h-1.5 min-w-0 flex-1 appearance-none overflow-hidden rounded-full bg-default-300 [&::-webkit-progress-bar]:bg-default-300 ${fill}`}
				aria-label="Download progress"
				max={100}
				value={value * 100}
			/>
			<span aria-hidden="true">{percentage}%</span>
		</span>
	)
})
