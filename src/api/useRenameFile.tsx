import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useRenameFile(): [(hash: string, oldPath: string, newPath: string) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const renameFile = useCallback(async (hash: string, oldPath: string, newPath: string) => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/torrents/renameFile', {
				method: 'POST',
				credentials: 'include',
				body: new URLSearchParams({
					hash,
					oldPath,
					newPath,
				}),
			})
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [renameFile, isLoading, error]
}
