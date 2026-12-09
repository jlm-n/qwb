import type { FileRename } from '@/lib/torrentFileRename'
import { useCallback, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'
import { fetchTorrentFiles } from './useGetTorrentFiles.tsx'

async function renameTorrentFile(hash: string, oldPath: string, newPath: string, signal?: AbortSignal) {
	const response = await qwbFetch('/api/v2/torrents/renameFile', {
		method: 'POST',
		credentials: 'include',
		body: new URLSearchParams({ hash, oldPath, newPath }),
		signal,
	})
	if (response.status === 409) {
		throw new Error('qBittorrent rejected the file paths or the new name is already in use.')
	}
	if (!response.ok) {
		throw new Error(`qBittorrent could not rename the file (HTTP ${response.status}).`)
	}
}

export async function renameAndConfirmTorrentFile(hash: string, { index, oldPath, newPath }: FileRename, signal: AbortSignal) {
	const deadline = AbortSignal.timeout(15_000)
	const requestSignal = AbortSignal.any([signal, deadline])
	try {
		await renameTorrentFile(hash, oldPath, newPath, requestSignal)
		// qBittorrent queues the disk rename. Wait for the new path before allowing subsequent changes.
		for (;;) {
			requestSignal.throwIfAborted()
			const files = await fetchTorrentFiles(hash, { index, signal: requestSignal })
			const file = files.find((entry) => entry.index === index)
			if (file?.name === newPath) {
				return
			}
			if (file?.name !== oldPath) {
				throw new Error('The file no longer has the expected path in qBittorrent.')
			}
			await new Promise<void>((resolve) => setTimeout(resolve, 200))
		}
	} catch (error) {
		if (deadline.aborted && !signal.aborted) {
			throw new Error('qBittorrent did not confirm the new path in time. Check the file list before retrying.')
		}
		throw error
	}
}

export function useRenameFile(): [(hash: string, oldPath: string, newPath: string) => Promise<void>, boolean, Error | null] {
	const [isLoading, setIsLoading] = useState(false)
	const [error, setError] = useState<Error | null>(null)

	const renameFile = useCallback(async (hash: string, oldPath: string, newPath: string) => {
		setIsLoading(true)
		try {
			await renameTorrentFile(hash, oldPath, newPath)
		} catch (e) {
			setError(e as Error)
		} finally {
			setIsLoading(false)
		}
	}, [])

	return [renameFile, isLoading, error]
}
