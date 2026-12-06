import { useCallback, useState } from 'react'

function readPreference<T>(key: string | undefined, initialValue: T, isValid?: (value: unknown) => value is T): T {
	if (!key) {
		return initialValue
	}
	try {
		const stored = localStorage.getItem(key)
		if (stored === null) {
			return initialValue
		}
		const parsed: unknown = JSON.parse(stored)
		if (isValid) {
			return isValid(parsed) ? parsed : initialValue
		}
		return parsed as T
	} catch {
		return initialValue
	}
}

export function useLibraryTablePreference<T>(
	tableId: string | undefined,
	field: string,
	initialValue: T,
	isValid?: (value: unknown) => value is T
): [T, (value: T) => void] {
	const key = tableId ? `library.${field}.${tableId}` : undefined
	const [entry, setEntry] = useState(() => ({ key, value: readPreference(key, initialValue, isValid) }))
	const value = entry.key === key ? entry.value : readPreference(key, initialValue, isValid)

	const setValue = useCallback(
		(next: T) => {
			setEntry({ key, value: next })
			if (key) {
				try {
					localStorage.setItem(key, JSON.stringify(next))
				} catch {
					// The selection still applies until the table closes.
				}
			}
		},
		[key]
	)
	return [value, setValue]
}
