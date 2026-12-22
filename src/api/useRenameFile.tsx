import type { FileRename } from '@/lib/torrentFileRename'
import { useCallback, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'
import { fetchTorrentFiles } from './useGetTorrentFiles.tsx'
import { withRequestTimeout } from './withRequestTimeout.ts'

async function renameTorrentFile(hash: string, oldPath: string, newPath: string, signal?: AbortSignal) {
	const response = await qwbFetch('/api/v2/torrents/renameFile', {
		method: 'POST',
		credentials: 'include',
		body: new URLSearchParams({ hash, oldPath, newPath }),
		signal,
	})
	if (response.status === 409) {
		const detail = (await response.text()).trim()
		throw new Error(detail || 'qBittorrent rejected the file paths or the new name is already in use.')
	}
	if (!response.ok) {
		throw new Error(`qBittorrent could not rename the file (HTTP ${response.status}).`)
	}
	return response
}

async function waitForRenamedPath(hash: string, { index, oldPath, newPath }: FileRename, signal: AbortSignal) {
	// qBittorrent queues the disk rename. Wait for the new path before allowing subsequent changes.
	for (;;) {
		signal.throwIfAborted()
		const files = await fetchTorrentFiles(hash, { index, signal })
		const file = files.find((entry) => entry.index === index)
		if (file?.name === newPath) {
			return
		}
		if (file?.name !== oldPath) {
			throw new Error('The file no longer has the expected path in qBittorrent.')
		}
		await new Promise<void>((resolve) => setTimeout(resolve, 200))
	}
}

async function renameFailureReason(torrentName: string, path: string, startedAt: number, signal: AbortSignal) {
	const response = await qwbFetch('/api/v2/log/main?normal=false&info=false&warning=true&critical=true', {
		signal,
		credentials: 'include',
	})
	if (!response.ok) {
		return
	}
	const entries: unknown = await response.json()
	if (!Array.isArray(entries)) {
		return
	}
	const prefix = `File rename failed. Torrent: "${torrentName}", file: "${path}", reason: "`
	for (const { message, timestamp } of entries.slice().reverse() as { message?: unknown; timestamp?: unknown }[]) {
		if (typeof timestamp !== 'number' || typeof message !== 'string' || !message.startsWith(prefix) || !message.endsWith('"')) {
			continue
		}
		const loggedAt = timestamp < 1e12 ? timestamp * 1000 : timestamp
		if (loggedAt >= startedAt) {
			return message.slice(prefix.length, -1)
		}
	}
}

export async function renameAndConfirmTorrentFile(hash: string, change: FileRename, signal: AbortSignal, torrentName?: string) {
	let acceptedAt: number | undefined
	try {
		await withRequestTimeout(signal, async (requestSignal) => {
			const requestedAt = Date.now()
			const response = await renameTorrentFile(hash, change.oldPath, change.newPath, requestSignal)
			const serverDate = Date.parse(response.headers.get('Date') ?? '')
			acceptedAt = Number.isFinite(serverDate) ? serverDate : Math.floor(requestedAt / 1000) * 1000
			await waitForRenamedPath(hash, change, requestSignal)
		})
	} catch (error) {
		if (signal.aborted || !(error instanceof DOMException && error.name === 'TimeoutError')) {
			throw error
		}
		const startedAt = acceptedAt
		const reason =
			torrentName && startedAt !== undefined
				? await withRequestTimeout(
						signal,
						(requestSignal) => renameFailureReason(torrentName, change.oldPath, startedAt, requestSignal),
						3000
					).catch(() => undefined)
				: undefined
		if (reason) {
			throw new Error(reason.toLowerCase() === 'file exists' ? `The destination ${change.newPath} already exists on disk.` : reason)
		}
		throw new Error('qBittorrent did not confirm the new path in time. Check the file list before retrying.')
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
