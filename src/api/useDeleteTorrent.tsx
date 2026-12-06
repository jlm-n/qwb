import { useServerBaseUrl } from '@/hooks/useServerBaseUrl'
import { useCallback, useState } from 'react'

export function useDeleteTorrents(): [(hashes: string[], deleteFiles?: boolean) => Promise<boolean>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)
	const [serverBaseUrl] = useServerBaseUrl()

	const deleteTorrent = useCallback(
		async (hashes: string[], deleteFiles?: boolean) => {
			setIsLoading(true)
			setError(null)
			try {
				const response = await fetch(`${serverBaseUrl}/api/v2/torrents/delete`, {
					method: 'POST',
					credentials: 'include',
					body: new URLSearchParams({
						deleteFiles: deleteFiles ? 'true' : 'false',
						hashes: hashes.join('|'),
					}),
				})
				if (!response.ok) {
					throw new Error(`qBittorrent returned HTTP ${response.status}.`)
				}
				return true
			} catch (e) {
				setError(e as Error)
				return false
			} finally {
				setIsLoading(false)
			}
		},
		[serverBaseUrl]
	)

	return [deleteTorrent, isLoading, error]
}
