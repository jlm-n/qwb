const CONSECUTIVE_PLUS_SIGNS = /\++/
const LEADING_DOT = /^\./

export function normalizeForSearch(value: string): string {
	return value
		.toLowerCase()
		.replace(/[\s[\]()+\-.*^$|{}]+/g, '+')
		.replace(CONSECUTIVE_PLUS_SIGNS, '+')
}

export function normalizeFileName(value: string): string {
	return value
		.replace(/[\s[\]()+.*^$|{}]+/g, '.')
		.replace(/\.+/g, '.')
		.replace(/\.-\./g, '-')
		.replace(LEADING_DOT, '')
}
