import { useSyncExternalStore } from 'react'

const query = '(max-width: 639px)'

function subscribe(notify: () => void) {
	const media = window.matchMedia?.(query)
	media?.addEventListener('change', notify)
	return () => media?.removeEventListener('change', notify)
}

function mobile() {
	return window.matchMedia?.(query).matches ?? false
}

export function useMobileLayout() {
	return useSyncExternalStore(subscribe, mobile, () => false)
}
