import type { MediaTitle, MediaTitleDetail } from '@/types/library-media'
import { useLayoutEffect, useRef, useState } from 'react'
import { mediaErrorMessage, requestLibraryMedia } from './libraryMedia.ts'

export type MediaMatchSave = { title: MediaTitle } & ({ candidateId: number; error?: never } | { candidateId?: never; error: string })

export function useMediaMatch(onMatched: (detail: MediaTitleDetail, originalKey: string) => void) {
	const [saveState, setSaveState] = useState<MediaMatchSave>()
	const pending = useRef(false)
	const onComplete = useRef<typeof onMatched>()

	useLayoutEffect(() => {
		onComplete.current = onMatched
		return () => {
			onComplete.current = undefined
		}
	}, [onMatched])

	async function save(title: MediaTitle, candidateId: number) {
		if (pending.current) {
			return
		}
		pending.current = true
		setSaveState({ title, candidateId })
		try {
			const detail = await requestLibraryMedia<MediaTitleDetail>(
				`titles/${encodeURIComponent(title.key)}/match`,
				new AbortController().signal,
				'PUT',
				{ id: candidateId }
			)
			if (onComplete.current) {
				setSaveState(undefined)
				onComplete.current(detail, title.key)
			}
		} catch (error) {
			if (onComplete.current) {
				setSaveState({ title, error: mediaErrorMessage(error, 'Could not save this match.') })
			}
		} finally {
			pending.current = false
		}
	}

	return { saveState, save }
}
