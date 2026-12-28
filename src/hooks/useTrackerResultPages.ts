import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { TrackerSearchResponse } from '@/types/library-acquisition'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type TrackerContinuation = NonNullable<TrackerSearchResponse['more']>[number]
type LoadedTrackerPage = { request: TrackerContinuation; data: TrackerSearchResponse }
type TrackerPageError = TrackerSearchResponse['errors'][number]
const idSearchInitialTarget = 100

function mergeTrackerPages(initial: TrackerSearchResponse | undefined, pages: LoadedTrackerPage[]) {
	const nextPages = new Map((initial?.more ?? []).map((page) => [page.id, page]))
	const releases = new Map((initial?.releases ?? []).map((release) => [release.id, release]))
	for (const { request, data } of pages) {
		nextPages.delete(request.id)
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
	const running = useRef<{ tracker: string; controller: AbortController }>()
	const { nextPages, releases } = useMemo(() => mergeTrackerPages(initial, pages), [initial, pages])
	const pendingPages = nextPages.filter(({ id }) => !errors.has(id))
	const idTrackers = new Set(
		initial?.trackerCriteria?.flatMap(({ tracker, criteria }) =>
			criteria.tmdbId || criteria.tvdbId || criteria.imdbId ? [tracker] : []
		)
	)
	const continued = new Set(pages.map(({ request }) => request.tracker))
	const initialCounts = new Map<string, number>()
	for (const { tracker } of initial?.releases ?? []) {
		initialCounts.set(tracker, (initialCounts.get(tracker) ?? 0) + 1)
	}
	const nextIdPage = pendingPages.find(
		({ tracker }) => idTrackers.has(tracker) && !continued.has(tracker) && (initialCounts.get(tracker) ?? 0) < idSearchInitialTarget
	)

	const cancel = useCallback(() => {
		running.current?.controller.abort()
		running.current = undefined
	}, [])
	useEffect(() => cancel, [cancel])

	const reset = useCallback(() => {
		cancel()
		setPages([])
		setErrors(new Map())
		setLoadingTracker(undefined)
	}, [cancel])

	const resetTracker = useCallback(
		(tracker: string) => {
			if (running.current?.tracker === tracker) {
				cancel()
				setLoadingTracker(undefined)
			}
			setPages((current) => current.filter(({ request }) => request.tracker !== tracker))
			setErrors((current) => new Map([...current].filter(([, error]) => error.tracker !== tracker)))
		},
		[cancel]
	)

	const loadMore = useCallback(async (request: TrackerContinuation) => {
		if (running.current) {
			return
		}
		const { tracker, id } = request
		const controller = new AbortController()
		running.current = { tracker, controller }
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
				setPages((current) => [...current, { request, data }])
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setErrors((current) =>
					new Map(current).set(id, { tracker, message: mediaErrorMessage(error, 'Could not load more releases.') })
				)
			}
		} finally {
			if (running.current?.controller === controller) {
				running.current = undefined
				setLoadingTracker(undefined)
			}
		}
	}, [])

	return {
		releases,
		nextPages,
		nextPage: pendingPages[0],
		nextIdPage,
		loadMore,
		loadingTracker,
		errors: [...errors.values(), ...pages.flatMap(({ data }) => data.errors)],
		reset,
		resetTracker,
	}
}
