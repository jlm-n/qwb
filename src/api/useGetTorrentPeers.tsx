import { qwbFetch } from './qwbFetch.ts'
import type { QBittorrentTorrentPeers } from '@/types/QBittorrentTorrentPeer'
import { useCallback, useState } from 'react'

export function useGetTorrentPeers(): [(hash: string) => Promise<QBittorrentTorrentPeers | undefined>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const getTorrentPieceStates = useCallback(async (hash: string) => {
		setIsLoading(true)
		try {
			const response = await qwbFetch('/api/v2/sync/torrentPeers', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					hash,
				}),
			})
			return (await response.json()) as QBittorrentTorrentPeers
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [getTorrentPieceStates, isLoading, error]
}
