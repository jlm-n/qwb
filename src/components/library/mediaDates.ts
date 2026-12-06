const airDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })

export function localDateKey(offset = 0): string {
	const local = new Date()
	local.setDate(local.getDate() + offset)
	return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`
}

export function formatAirDate(value: string | null): string {
	if (!value) {
		return 'To be announced'
	}
	const date = new Date(`${value}T00:00:00Z`)
	return Number.isNaN(date.getTime()) ? 'To be announced' : airDateFormat.format(date)
}
