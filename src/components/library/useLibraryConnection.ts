import { getLibraryStatus, startLibraryRefresh } from '@/api/libraryInventory'
import type { LibraryRefreshSource, LibraryStatus } from '@/types/library-inventory'
import { useEffect, useRef, useState } from 'react'

const ACTIVE_POLL_MS = 750
const IDLE_POLL_MS = 15_000

type LibrarySnapshot = { status?: LibraryStatus; revision: number; readError?: string }

export const libraryRefreshSources = [
	'movies',
	'tvshows',
	'filesystem',
	'torrents',
	'mediainfo',
	'tvdb',
	'tmdb',
	'metadata',
] as const satisfies readonly LibraryRefreshSource[]

function libraryDataChanged(previous: LibraryStatus | undefined, current: LibraryStatus) {
	return (
		previous?.lastScanAt !== current.lastScanAt ||
		previous?.torrentInventory !== current.torrentInventory ||
		libraryRefreshSources.some((source) => {
			const before = previous?.refreshes?.[source]
			const next = current.refreshes?.[source]
			return (
				before?.lastRefreshedAt !== next?.lastRefreshedAt ||
				before?.error !== next?.error ||
				before?.stale !== next?.stale ||
				(before?.running === true && next?.running === false)
			)
		})
	)
}

function withStartedRefresh(snapshot: LibrarySnapshot, started: LibraryStatus, source: LibraryRefreshSource): LibrarySnapshot {
	const status = snapshot.status
	const job = started.refreshes?.[source]
	if (!(status?.refreshes && job?.running)) {
		return snapshot
	}
	const readingTorrents = source === 'torrents' && started.progress?.phase === 'reading-torrents'
	if (!readingTorrents && source !== 'tmdb' && source !== 'tvdb' && source !== 'metadata') {
		return snapshot
	}
	return {
		...snapshot,
		status: {
			...status,
			...(readingTorrents ? { scanning: true, progress: started.progress } : {}),
			refreshes: { ...status.refreshes, [source]: job },
		},
	}
}

export function useLibraryConnection(isLibraryPage: boolean) {
	const [snapshot, setSnapshot] = useState<LibrarySnapshot>({ revision: 0 })
	const [attempt, setAttempt] = useState(0)
	const readGeneration = useRef(0)
	const [actions, setActions] = useState<Partial<Record<LibraryRefreshSource, { pending: boolean; error?: string }>>>({})
	const activeActions = useRef(new Map<LibraryRefreshSource, AbortController>()).current

	useEffect(() => {
		return () => {
			for (const controller of activeActions.values()) {
				controller.abort()
			}
			activeActions.clear()
		}
	}, [activeActions])

	useEffect(() => {
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		let reading = false
		function schedule(delay: number) {
			clearTimeout(timer)
			if (isLibraryPage && document.visibilityState !== 'hidden') {
				timer = setTimeout(readStatus, delay)
			}
		}
		async function readStatus() {
			if (reading) {
				return
			}
			reading = true
			const status = await getLibraryStatus(controller.signal).catch(() => undefined)
			reading = false
			if (controller.signal.aborted || readGeneration.current !== attempt) {
				return
			}
			if (status) {
				setSnapshot((current) => ({ status, revision: current.revision + Number(libraryDataChanged(current.status, status)) }))
			} else {
				setSnapshot((current) => ({ ...current, readError: 'The library API is unavailable.' }))
			}
			const busy = status?.scanning || libraryRefreshSources.some((source) => status?.refreshes?.[source]?.running)
			schedule(busy ? ACTIVE_POLL_MS : IDLE_POLL_MS)
		}
		function onVisibilityChange() {
			schedule(0)
		}
		readStatus()
		document.addEventListener('visibilitychange', onVisibilityChange)
		return () => {
			controller.abort()
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', onVisibilityChange)
		}
	}, [isLibraryPage, attempt])

	function retry() {
		setSnapshot((current) => ({ ...current, readError: undefined }))
		readGeneration.current += 1
		setAttempt(readGeneration.current)
	}

	async function refresh(source: LibraryRefreshSource) {
		if (activeActions.has(source)) {
			return
		}
		const controller = new AbortController()
		activeActions.set(source, controller)
		setActions((current) => ({ ...current, [source]: { pending: true } }))
		let error: string | undefined
		try {
			const started = await startLibraryRefresh(source, controller.signal)
			if (!controller.signal.aborted) {
				setSnapshot((current) => withStartedRefresh(current, started, source))
			}
		} catch (reason) {
			error = reason instanceof Error ? reason.message : 'Could not start the refresh.'
		} finally {
			if (!controller.signal.aborted) {
				activeActions.delete(source)
				setActions((current) => ({ ...current, [source]: { pending: false, error } }))
				retry()
			}
		}
	}

	return { ...snapshot, actions, refresh, retry }
}
