import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useSetTorrentTopPrio(): [(hashes: string[]) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const setTorrentTopPrio = useCallback(async (hashes: string[]) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/topPrio', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					hashes: hashes.join('|'),
				}),
			})
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [setTorrentTopPrio, isLoading, error]
}
