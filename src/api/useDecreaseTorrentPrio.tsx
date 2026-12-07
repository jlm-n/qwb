import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useDecreaseTorrentPrio(): [(hashes: string[]) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const decreaseTorrentPrio = useCallback(async (hashes: string[]) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/decreasePrio', {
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

	return [decreaseTorrentPrio, isLoading, error]
}
