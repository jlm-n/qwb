import { useServerBaseUrl } from '@/hooks/useServerBaseUrl'
import type { QBittorrentMaindata } from '@/types/QBittorrentMaindata'
import { useCallback, useRef, useState } from 'react'

export class QBittorrentSyncError extends Error {
	readonly status: number

	constructor(status: number) {
		super(`qBittorrent returned HTTP ${status}`)
		this.status = status
	}
}

export function useGetMaindata(): [(rid: number) => Promise<QBittorrentMaindata | undefined>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)
	const [serverBaseUrl] = useServerBaseUrl()

	const getMaindata = useCallback(
		async (rid: number) => {
			setIsLoading(true)
			try {
				const response = await fetch(`${serverBaseUrl}/api/v2/sync/maindata?rid=${rid}`, {
					method: 'GET',
					credentials: 'include',
				})
				if (!response.ok) {
					throw new QBittorrentSyncError(response.status)
				}
				const data = await response.json()
				if (typeof data?.rid !== 'number') {
					throw new Error('qBittorrent returned invalid sync data.')
				}
				setError(null)
				return data
			} catch (e) {
				setError(e as Error)
			} finally {
				setIsLoading(false)
			}
		},
		[serverBaseUrl]
	)

	return [getMaindata, isLoading, error]
}

export function useGetIncrementalMaindata(): [() => Promise<QBittorrentMaindata | undefined>, boolean, Error | null, number] {
	const [rid, setRid] = useState(0)
	const cursor = useRef(0)
	const [getMaindata, isGetMaindataLoading, getMaindataError] = useGetMaindata()

	const getIncrementalMaindata = useCallback(async () => {
		const maindata = await getMaindata(cursor.current)

		if (!maindata) {
			return undefined
		}

		cursor.current = maindata.rid
		setRid(maindata.rid)

		return maindata
	}, [getMaindata])

	return [getIncrementalMaindata, isGetMaindataLoading, getMaindataError, rid]
}
