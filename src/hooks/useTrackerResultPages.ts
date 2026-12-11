import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { TrackerSearchResponse } from '@/types/library-acquisition'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type TrackerContinuation = NonNullable<TrackerSearchResponse['more']>[number]
type LoadedTrackerPage = { requestedId: string; data: TrackerSearchResponse }
type TrackerPageError = TrackerSearchResponse['errors'][number]

function mergeTrackerPages(initial: TrackerSearchResponse | undefined, pages: LoadedTrackerPage[]) {
	const nextPages = new Map((initial?.more ?? []).map((page) => [page.id, page]))
	const releases = new Map((initial?.releases ?? []).map((release) => [release.id, release]))
	for (const { requestedId, data } of pages) {
		nextPages.delete(requestedId)
		for (const next of data.more ?? []) {
			nextPages.set(next.id, next)
		}
		for (const release of data.releases) {
			releases.set(release.id, release)
		}
	}
	return { releases: [...releases.values()], nextPages: [...nextPages.values()] }
}

export function useTrackerResultPages(initial?: TrackerSearchResponse) {
	const [pages, setPages] = useState<LoadedTrackerPage[]>([])
	const [errors, setErrors] = useState(() => new Map<string, TrackerPageError>())
	const [loadingTracker, setLoadingTracker] = useState<string>()
	const running = useRef<AbortController>()
	const { nextPages, releases } = useMemo(() => mergeTrackerPages(initial, pages), [initial, pages])
	const nextPage = nextPages.find(({ id }) => !errors.has(id))

	const cancel = useCallback(() => {
		running.current?.abort()
		running.current = undefined
	}, [])
	useEffect(() => cancel, [cancel])

	const reset = useCallback(() => {
		cancel()
		setPages([])
		setErrors(new Map())
		setLoadingTracker(undefined)
	}, [cancel])

	const loadMore = useCallback(async ({ tracker, id }: TrackerContinuation) => {
		if (running.current) {
			return
		}
		const controller = new AbortController()
		running.current = controller
		setLoadingTracker(tracker)
		setErrors((current) => {
			if (!current.has(id)) {
				return current
			}
			const remaining = new Map(current)
			remaining.delete(id)
			return remaining
		})
		try {
			const data = await requestLibraryMedia<TrackerSearchResponse>('tracker-search', controller.signal, 'POST', {
				continuationId: id,
			})
			if (!controller.signal.aborted) {
				setPages((current) => [...current, { requestedId: id, data }])
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setErrors((current) =>
					new Map(current).set(id, { tracker, message: mediaErrorMessage(error, 'Could not load more releases.') })
				)
			}
		} finally {
			if (running.current === controller) {
				running.current = undefined
				setLoadingTracker(undefined)
			}
		}
	}, [])

	const loadNext = useCallback(() => {
		if (nextPage) {
			return loadMore(nextPage)
		}
	}, [loadMore, nextPage])

	return {
		releases,
		nextPages,
		loadMore,
		loadNext,
		loadingTracker,
		errors: [...errors.values(), ...pages.flatMap(({ data }) => data.errors)],
		reset,
		hasMoreToLoad: nextPage !== undefined,
	}
}
