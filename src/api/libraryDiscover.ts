import type { DiscoverKind, DiscoverMembership, DiscoverRegionsResponse, DiscoverResponse } from '@/types/library-discover'
import { qwbFetch } from './qwbFetch.ts'

async function requestDiscover<T>(path: string, fallback: string, init?: RequestInit): Promise<T> {
	const url = new URL(`api/discover/v1${path}`, document.baseURI)
	const response = await qwbFetch(url, { credentials: 'same-origin', cache: 'no-store', ...init })
	const body = await response.json().catch(() => undefined)
	if (!(response.ok && body)) {
		throw new Error(typeof body?.error === 'string' ? body.error : fallback)
	}
	return body
}

export function getLibraryDiscover(query: string, signal: AbortSignal) {
	return requestDiscover<DiscoverResponse>(`?${query}`, 'Could not load TMDB results.', { signal })
}

export function getDiscoverRegions(signal: AbortSignal) {
	return requestDiscover<DiscoverRegionsResponse>('/regions', 'Could not load TMDB regions.', { signal })
}

export function addDiscoverWatchlist(kind: DiscoverKind, id: number) {
	return requestDiscover<{ membership: DiscoverMembership }>(`/watchlist/${kind}/${id}`, 'Could not add this title to the watchlist.', {
		method: 'PUT',
	})
}
