import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'
import { memo } from 'react'

function progressFill(state: QBittorrentTorrentState, value: number) {
	switch (state) {
		case 'error':
		case 'missingFiles':
			return '[&::-webkit-progress-value]:bg-danger [&::-moz-progress-bar]:bg-danger'
		case 'checkingDL':
		case 'checkingUP':
		case 'checkingResumeData':
			return '[&::-webkit-progress-value]:bg-warning [&::-moz-progress-bar]:bg-warning'
		case 'pausedDL':
		case 'pausedUP':
		case 'stoppedDL':
		case 'stoppedUP':
			return '[&::-webkit-progress-value]:bg-default-500 [&::-moz-progress-bar]:bg-default-500'
		default:
			return value === 1
				? '[&::-webkit-progress-value]:bg-success [&::-moz-progress-bar]:bg-success'
				: '[&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary'
	}
}

export const TorrentProgressCell = memo(function TorrentProgressCell({
	progress,
	torrentState,
	fluid = false,
}: {
	progress: number
	torrentState: QBittorrentTorrentState
	fluid?: boolean
}) {
	const value = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0
	const percentage = value === 1 ? 100 : Math.min(Math.round(value * 100), 99)
	const fill = progressFill(torrentState, value)

	return (
		<span
			className={`flex min-w-0 items-center gap-1.5 whitespace-nowrap text-tiny tabular-nums ${fluid ? '' : 'sm:w-[5.5rem]'}`}
			title={`${(value * 100).toFixed(2)}%`}
		>
			<progress
				className={`h-1.5 min-w-0 flex-1 appearance-none overflow-hidden rounded-full bg-default-300 [&::-webkit-progress-bar]:bg-default-300 [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:rounded-full ${fill}`}
				aria-label="Download progress"
				max={100}
				value={value * 100}
			/>
			<span aria-hidden="true">{percentage}%</span>
		</span>
	)
})
