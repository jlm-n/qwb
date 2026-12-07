import { qwbFetch } from './qwbFetch.ts'
import type { QBittorrentPreferencesInput } from '@/types/QBittorrentPreferences'
import { useCallback, useState } from 'react'

export function useSetPreferences(): [(preferences: QBittorrentPreferencesInput) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const setPreferences = useCallback(async (preferences: QBittorrentPreferencesInput) => {
		setIsLoading(true)
		try {
			const response = await qwbFetch('/api/v2/app/setPreferences', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					json: JSON.stringify(preferences),
				}),
			})
			return await response.json()
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [setPreferences, isLoading, error]
}
