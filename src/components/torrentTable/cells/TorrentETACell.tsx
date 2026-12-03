import { memo } from 'react'

function durationToString(duration: number): string {
	if (duration === 8640000) {
		return '∞'
	}
	const res: string[] = []
	let remaining = duration

	const weeks = Math.floor(remaining / 604_800)
	if (weeks) {
		res.push(`${weeks}w`)
	}
	remaining -= weeks * 604_800

	const days = Math.floor(remaining / 86_400)
	if (days) {
		res.push(`${days}d`)
	}
	remaining -= days * 86_400

	const hours = Math.floor(remaining / 3600)
	if (hours) {
		res.push(`${hours}h`)
	}
	remaining -= hours * 3600

	const minutes = Math.floor(remaining / 60)
	if (minutes) {
		res.push(`${minutes}m`)
	}
	remaining -= minutes * 60

	if (remaining) {
		res.push(`${remaining}s`)
	}
	return res.join(' ')
}

export const TorrentETACell = memo(({ value }: { value: number }) => durationToString(value))
