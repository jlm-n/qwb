import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useGetNetworkInterfaces(): [() => Promise<Array<{ name: string; value: string }>>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const getNetworkInterfaces = useCallback(async () => {
		setIsLoading(true)
		try {
			const response = await qwbFetch('/api/v2/app/networkInterfaceList', {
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

	return [getNetworkInterfaces, isLoading, error]
}
