import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { TorrentAddOutcome } from '@/types/library-acquisition'
import { useCallback, useEffect, useRef, useState } from 'react'

interface DownloadState {
	requesting?: boolean
	outcome?: TorrentAddOutcome
	error?: string
}

export function useTrackerDownloads() {
	const requests = useRef(new Map<string, AbortController>())
	const [states, setStates] = useState<ReadonlyMap<string, DownloadState>>(() => new Map())

	useEffect(() => {
		const active = requests.current
		return () => {
			for (const controller of active.values()) {
				controller.abort()
			}
			active.clear()
		}
	}, [])

	const replace = useCallback((resultId: string, state: DownloadState) => {
		setStates((current) => new Map(current).set(resultId, state))
	}, [])

	const settle = useCallback((resultId: string, outcome: TorrentAddOutcome) => replace(resultId, { outcome }), [replace])

	async function start(resultId: string) {
		const active = requests.current
		if (active.has(resultId)) {
			return
		}
		const controller = new AbortController()
		active.set(resultId, controller)
		replace(resultId, { requesting: true })
		try {
			const outcome = await requestLibraryMedia<TorrentAddOutcome>('adds', controller.signal, 'POST', { resultId })
			if (!controller.signal.aborted) {
				settle(resultId, outcome)
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				replace(resultId, { error: mediaErrorMessage(error, 'Could not add the torrent.') })
			}
		} finally {
			if (active.get(resultId) === controller) {
				active.delete(resultId)
			}
		}
	}

	return { states, start, settle }
}
