import { qwbFetch } from './qwbFetch.ts'
import { useCallback, useState } from 'react'

export function useGetNetworkAddresses(): [(iface: string) => Promise<string[]>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const getNetworkAddresses = useCallback(async (iface: string) => {
		setIsLoading(true)
		try {
			const response = await qwbFetch(`/api/v2/app/networkInterfaceAddressList?iface=${iface}`, {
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

	return [getNetworkAddresses, isLoading, error]
}
