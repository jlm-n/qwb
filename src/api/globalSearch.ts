import type { GlobalSearchResponse } from '@/types/global-search'
import { qwbFetch } from './qwbFetch.ts'

export async function searchQwb(query: string, signal: AbortSignal): Promise<GlobalSearchResponse> {
	const response = await qwbFetch(`/api/search/v1?${new URLSearchParams({ q: query })}`, {
		signal,
		headers: { Accept: 'application/json' },
	})
	if (!response.ok) {
		if (response.status === 400 || response.status === 422) {
			const body = await response.json().catch(() => undefined)
			if (typeof body?.error === 'string') {
				throw new Error(body.error)
			}
		}
		throw new Error('Search is temporarily unavailable.')
	}
	return response.json()
}
