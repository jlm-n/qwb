import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { useCallback, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'

export async function fetchTorrentFiles(
	hash: string,
	{ index, signal }: { index?: number; signal?: AbortSignal } = {}
): Promise<QBittorrentTorrentFile[]> {
	const body = new URLSearchParams({ hash })
	if (index !== undefined) {
		body.set('indexes', String(index))
	}
	const response = await qwbFetch('/api/v2/torrents/files', { method: 'POST', credentials: 'include', body, signal })
	if (!response.ok) {
		throw new Error(`Could not read the torrent files (HTTP ${response.status}).`)
	}
	const files: unknown = await response.json()
	if (!Array.isArray(files)) {
		throw new Error('qBittorrent did not return a file list.')
	}
	return files as QBittorrentTorrentFile[]
}

export function useGetTorrentFiles(): [
	(hash: string, signal?: AbortSignal) => Promise<QBittorrentTorrentFile[] | undefined>,
	boolean,
	Error | null,
] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const getTorrentFiles = useCallback(async (hash: string, signal?: AbortSignal) => {
		setIsLoading(true)
		try {
			return await fetchTorrentFiles(hash, { signal })
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [getTorrentFiles, isLoading, error]
}
