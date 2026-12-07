import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useForceStartTorrents(): [(hashes: string[]) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const forceStartTorrent = useCallback(async (hashes: string[]) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/setForceStart', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					value: 'true',
					hashes: hashes.join('|'),
				}),
			})
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [forceStartTorrent, isLoading, error]
}
