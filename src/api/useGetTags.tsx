import { qwbFetch } from './qwbFetch.ts'
import type { QBittorrentTags } from '@/types/QBittorrentTags'
import { useCallback, useState } from 'react'

export function useGetTags(): [() => Promise<QBittorrentTags>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const getTags = useCallback(async () => {
		setIsLoading(true)
		try {
			const response = await qwbFetch('/api/v2/torrents/tags', {
				method: 'GET',
				credentials: 'include',
			})
			return await response.json()
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [getTags, isLoading, error]
}
