import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { TrackerReleaseMediaInfo } from '@/types/library-acquisition'
import { useEffect, useRef, useState } from 'react'

type MediaInfoState = { status: 'loading' } | { status: 'ready'; data: TrackerReleaseMediaInfo } | { status: 'error'; error: string }

export function useTrackerReleaseMediaInfo() {
	const requests = useRef(new Map<string, AbortController>())
	const [states, setStates] = useState<ReadonlyMap<string, MediaInfoState>>(() => new Map())

	useEffect(() => {
		const active = requests.current
		return () => {
			for (const controller of active.values()) {
				controller.abort()
			}
			active.clear()
		}
	}, [])

	async function load(resultId: string) {
		const active = requests.current
		if (active.has(resultId) || states.get(resultId)?.status === 'ready') {
			return
		}
		const controller = new AbortController()
		active.set(resultId, controller)
		setStates((current) => new Map(current).set(resultId, { status: 'loading' }))
		try {
			const data = await requestLibraryMedia<TrackerReleaseMediaInfo>('tracker-release-mediainfo', controller.signal, 'POST', {
				resultId,
			})
			if (!controller.signal.aborted) {
				setStates((current) => new Map(current).set(resultId, { status: 'ready', data }))
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				const message = mediaErrorMessage(error, 'Could not load MediaInfo.')
				setStates((current) => new Map(current).set(resultId, { status: 'error', error: message }))
			}
		} finally {
			if (active.get(resultId) === controller) {
				active.delete(resultId)
			}
		}
	}

	return { states, load }
}
