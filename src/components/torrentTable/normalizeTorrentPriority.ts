export function normalizeTorrentPriority(value: number | null | undefined): number {
	if (value === null || value === undefined) {
		return Number.POSITIVE_INFINITY
	}
	if (value <= 0) {
		return Number.POSITIVE_INFINITY
	}
	return value
}
