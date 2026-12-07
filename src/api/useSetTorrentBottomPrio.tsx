import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useSetTorrentBottomPrio(): [(hashes: string[]) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const setTorrentBottomPrio = useCallback(async (hashes: string[]) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/bottomPrio', {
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

	return [setTorrentBottomPrio, isLoading, error]
}
