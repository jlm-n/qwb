import { fetchLibraryMedia, mediaErrorMessage, readLibraryMediaResponse, requestLibraryMedia } from '@/api/libraryMedia'
import type { TrackerSearchCriteria, TrackerSearchResponse, TrackerTargetRef } from '@/types/library-acquisition'
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'

const trackerSearchPath = 'tracker-search'
const ndjson = 'application/x-ndjson'
const endedEarly = 'The tracker search ended before every source responded.'

interface TrackerSearchInput {
	target: TrackerTargetRef
	query?: string
	trackers?: string[]
	criteria?: TrackerSearchCriteria
}

export interface TrackerSearchSourceStatus {
	tracker: string
	pending: boolean
	error?: string
}

interface SearchState {
	pending: boolean
	data?: TrackerSearchResponse
	error?: string
	sources: TrackerSearchSourceStatus[]
}

type TrackerResults = Pick<TrackerSearchResponse, 'releases' | 'errors' | 'more' | 'trackerCriteria'>
type SearchStart = Pick<TrackerSearchResponse, 'traceId' | 'targetLabel' | 'criteria' | 'trackers' | 'sourceTorrent'>
type StreamEvent =
	| ({ type: 'start'; selectedTrackers: string[] } & SearchStart)
	| ({ type: 'tracker'; tracker: string } & TrackerResults)
	| { type: 'done' }
	| { type: 'error'; message: string }

function replaceTrackerEntries<Entry extends { tracker: string }>(
	previous: Entry[] | undefined,
	updated: Entry[] | undefined,
	tracker: string
) {
	return [...(previous ?? []).filter((entry) => entry.tracker !== tracker), ...(updated ?? [])]
}

function replaceTrackerResults(data: TrackerSearchResponse, tracker: string, results: TrackerResults): TrackerSearchResponse {
	return {
		...data,
		releases: replaceTrackerEntries(data.releases, results.releases, tracker),
		more: replaceTrackerEntries(data.more, results.more, tracker),
		trackerCriteria: replaceTrackerEntries(data.trackerCriteria, results.trackerCriteria, tracker),
		errors: replaceTrackerEntries(data.errors, results.errors, tracker),
	}
}

function updateSource(state: SearchState, source: TrackerSearchSourceStatus): SearchState {
	const sources = state.sources.map((entry) => (entry.tracker === source.tracker ? source : entry))
	return { ...state, sources }
}

function trackerStatus(tracker: string, errors: TrackerResults['errors']): TrackerSearchSourceStatus {
	return { tracker, pending: false, error: errors.find((entry) => entry.tracker === tracker)?.message }
}

function selectedSources(data: TrackerSearchResponse, input: TrackerSearchInput): TrackerSearchSourceStatus[] {
	const selected = input.trackers ?? data.trackerCriteria?.map(({ tracker }) => tracker) ?? data.trackers ?? []
	const names = new Set([...selected, ...data.releases.map(({ tracker }) => tracker), ...data.errors.map(({ tracker }) => tracker)])
	return [...names].map((tracker) => trackerStatus(tracker, data.errors))
}

function receiveBatch(state: SearchState, tracker: string, results: TrackerResults, replace = true): SearchState {
	return {
		...updateSource(state, trackerStatus(tracker, results.errors)),
		data: replace && state.data ? replaceTrackerResults(state.data, tracker, results) : state.data,
	}
}

function receiveStreamEvent(state: SearchState, event: StreamEvent): SearchState {
	switch (event.type) {
		case 'start': {
			const { type, selectedTrackers, ...summary } = event
			return {
				pending: true,
				data: { ...summary, releases: [], errors: [], more: [] },
				sources: selectedTrackers.map((tracker) => ({ tracker, pending: true })),
			}
		}
		case 'tracker':
			return receiveBatch(state, event.tracker, event)
		case 'done':
			return { ...state, pending: false }
		default:
			return state
	}
}

function failedSearch(state: SearchState, message: string, retrying: ReadonlyMap<string, AbortController>): SearchState {
	const unfinished = (source: TrackerSearchSourceStatus) => source.pending && !retrying.has(source.tracker)
	return {
		...state,
		pending: false,
		error: state.sources.some(unfinished) ? undefined : message,
		sources: state.sources.map((source) => (unfinished(source) ? { tracker: source.tracker, pending: false, error: message } : source)),
	}
}

async function readTrackerStream(body: ReadableStream<Uint8Array>, handle: (event: StreamEvent) => void) {
	const stream = body.getReader()
	const decoder = new TextDecoder()
	let pending = ''
	let finished = false
	function readLine(line: string) {
		if (line.trim() === '') {
			return
		}
		const event = JSON.parse(line) as StreamEvent
		if (event.type === 'error') {
			throw new Error(event.message)
		}
		if (event.type === 'done') {
			finished = true
		}
		handle(event)
	}
	try {
		while (!finished) {
			const chunk = await stream.read()
			if (chunk.done) {
				readLine(pending + decoder.decode())
				break
			}
			const lines = (pending + decoder.decode(chunk.value, { stream: true })).split('\n')
			pending = lines.pop() ?? ''
			for (const line of lines) {
				readLine(line)
			}
		}
	} finally {
		if (!finished) {
			await stream.cancel().catch(() => undefined)
		}
		stream.releaseLock()
	}
	if (!finished) {
		throw new Error(endedEarly)
	}
}

async function submitSearch(input: TrackerSearchInput, signal: AbortSignal, setState: Dispatch<SetStateAction<SearchState>>) {
	const response = await fetchLibraryMedia(trackerSearchPath, signal, 'POST', input, ndjson)
	if (signal.aborted) {
		return undefined
	}
	if (response.ok && response.body && response.headers.get('content-type')?.includes(ndjson)) {
		let summary: SearchStart | undefined
		await readTrackerStream(response.body, (event) => {
			if (signal.aborted) {
				return
			}
			if (event.type === 'start') {
				summary = event
			}
			setState((current) => receiveStreamEvent(current, event))
		})
		return signal.aborted ? undefined : summary
	}
	const data = await readLibraryMediaResponse<TrackerSearchResponse>(response)
	if (signal.aborted) {
		return undefined
	}
	setState({ pending: false, data, sources: selectedSources(data, input) })
	return data
}

function hasUsableRetryResults(data: TrackerSearchResponse, tracker: string) {
	return !data.errors.some((entry) => entry.tracker === tracker) || data.releases.length > 0 || (data.more?.length ?? 0) > 0
}

export function useProgressiveTrackerSearch() {
	const [state, setState] = useState<SearchState>({ sources: [], pending: false })
	const [lastTrackers, setLastTrackers] = useState<string[]>()
	const [detectedCriteria, setDetectedCriteria] = useState<TrackerSearchCriteria>()
	const initial = useRef<AbortController>()
	const retries = useRef(new Map<string, AbortController>())
	const submitted = useRef<TrackerSearchInput>()

	const cancel = useCallback(() => {
		initial.current?.abort()
		initial.current = undefined
		for (const controller of retries.current.values()) {
			controller.abort()
		}
		retries.current.clear()
	}, [])
	useEffect(() => cancel, [cancel])

	const run = useCallback(
		async (input: TrackerSearchInput) => {
			cancel()
			submitted.current = input
			const controller = new AbortController()
			initial.current = controller
			setState({ pending: true, sources: [] })
			try {
				const result = await submitSearch(input, controller.signal, setState)
				if (controller.signal.aborted) {
					return
				}
				if (result?.trackers) {
					setLastTrackers(result.trackers)
				}
				if (!input.criteria && result?.criteria) {
					setDetectedCriteria(result.criteria)
				}
			} catch (error) {
				if (!controller.signal.aborted) {
					const message = mediaErrorMessage(error, 'Could not search trackers.')
					setState((current) => failedSearch(current, message, retries.current))
				}
				return undefined
			} finally {
				if (initial.current === controller) {
					initial.current = undefined
				}
			}
		},
		[cancel]
	)

	async function retry(tracker: string, onReplace: () => void) {
		const input = submitted.current
		if (!input || retries.current.has(tracker)) {
			return
		}
		const controller = new AbortController()
		retries.current.set(tracker, controller)
		setState((current) => updateSource(current, { tracker, pending: true }))
		try {
			const data = await requestLibraryMedia<TrackerSearchResponse>(trackerSearchPath, controller.signal, 'POST', {
				...input,
				trackers: [tracker],
			})
			if (controller.signal.aborted) {
				return
			}
			const replace = hasUsableRetryResults(data, tracker)
			if (replace) {
				onReplace()
			}
			setState((current) => receiveBatch(current, tracker, data, replace))
		} catch (error) {
			if (!controller.signal.aborted) {
				const message = mediaErrorMessage(error, 'Could not search this tracker.')
				setState((current) => updateSource(current, { tracker, pending: false, error: message }))
			}
		} finally {
			if (retries.current.get(tracker) === controller) {
				retries.current.delete(tracker)
			}
		}
	}

	return {
		...state,
		hasSearched: Boolean(state.pending || state.data || state.error),
		availableTrackers: state.data?.trackers ?? lastTrackers,
		detectedCriteria,
		run,
		retry,
	}
}
