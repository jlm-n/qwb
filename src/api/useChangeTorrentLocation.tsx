import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useChangeTorrentLocation(): [(hashes: string[], location: string) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const changeTorentLocation = useCallback(async (hashes: string[], location: string) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/setLocation', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					location,
					hashes: hashes.join('|'),
				}),
			})
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [changeTorentLocation, isLoading, error]
}
