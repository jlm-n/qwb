import { useSyncExternalStore } from 'react'

const storageKey = 'serverBaseUrl'
const subscribers = new Set<() => void>()

export function getServerBaseUrl(): string {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
		return typeof value === 'string' ? value : ''
	} catch {
		return ''
	}
}

function subscribe(onChange: () => void) {
	subscribers.add(onChange)
	function onStorage(event: StorageEvent) {
		if (event.key === storageKey || event.key === null) {
			onChange()
		}
	}
	window.addEventListener('storage', onStorage)
	return () => {
		subscribers.delete(onChange)
		window.removeEventListener('storage', onStorage)
	}
}

function setServerBaseUrl(value: string) {
	localStorage.setItem(storageKey, JSON.stringify(value))
	for (const onChange of subscribers) {
		onChange()
	}
}

export function useServerBaseUrl() {
	return [useSyncExternalStore(subscribe, getServerBaseUrl), setServerBaseUrl] as const
}
