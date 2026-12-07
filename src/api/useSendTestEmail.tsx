import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useSendTestEmail(): [() => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const sentTestEmail = useCallback(async () => {
		setIsLoading(true)
		try {
			await qwbFetch('/api/v2/app/sendTestEmail', {
				method: 'POST',
				credentials: 'include',
			})
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [sentTestEmail, isLoading, error]
}
