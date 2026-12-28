import { useCallback, useEffect, useRef, useState } from 'react'
import { qwbFetch } from './qwbFetch.ts'

export type DownloadStatus = 'queued' | 'running' | 'retrying' | 'succeeded' | 'failed' | 'cancelled'

export interface DownloadQueueJob {
	id: number
	provider: string
	sourceKey: string
	itemId: string
	title: string
	sourceTitle: string
	status: DownloadStatus
	phase?: string
	progress?: number
	attempt: number
	maxAttempts: number
	automatic?: boolean
	skipped?: boolean
	retryAt?: string
	error?: string
	createdAt: string
	updatedAt: string
}

export interface DownloadQueueSnapshot {
	available: boolean
	paused: boolean
	jobs: DownloadQueueJob[]
}

export function isActiveDownload(job: DownloadQueueJob) {
	return job.status === 'queued' || job.status === 'running' || job.status === 'retrying'
}

type QueueAction = { paused: boolean } | { id: number; operation: 'cancel' | 'retry' }
const queueUnavailable = 'The download queue is unavailable.'

function requestQueue(path: string, signal: AbortSignal, method: 'GET' | 'POST' | 'PATCH', body?: object) {
	return qwbFetch(new URL(`api/downloads/v1/${path}`, document.baseURI), {
		method,
		signal,
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body ? { 'Content-Type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	})
}

async function readQueue(signal: AbortSignal): Promise<DownloadQueueSnapshot> {
	const response = await requestQueue('queue', signal, 'GET')
	if (response.status === 404) {
		return { available: false, paused: false, jobs: [] }
	}
	return responseBody<DownloadQueueSnapshot>(response)
}

async function responseBody<Result>(response: Response) {
	const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
	if (!(response.ok && data)) {
		throw new Error(typeof data?.error === 'string' ? data.error : queueUnavailable)
	}
	return data as Result
}

function downloadError(error: unknown) {
	return error instanceof Error ? error.message : queueUnavailable
}

function pollDelay(data?: DownloadQueueSnapshot) {
	const downloading = data?.jobs.some((job) => job.status === 'running' || (!data.paused && isActiveDownload(job)))
	return downloading ? 2_000 : 10_000
}

export function useDownloadQueue(enabled = true) {
	const [snapshot, setSnapshot] = useState<DownloadQueueSnapshot>()
	const [readError, setReadError] = useState<string>()
	const [actionError, setActionError] = useState<string>()
	const [revision, setRevision] = useState(0)
	const [working, setWorking] = useState<QueueAction>()
	const actionRequest = useRef<AbortController>()
	const refreshQueue = useCallback(() => setRevision((value) => value + 1), [])

	// biome-ignore lint/correctness/useExhaustiveDependencies: Management actions invalidate the current polling request.
	useEffect(() => {
		if (!enabled) {
			return
		}
		const controller = new AbortController()
		let timer: ReturnType<typeof setTimeout> | undefined
		let reading = false
		async function refresh() {
			if (controller.signal.aborted || reading) {
				return
			}
			reading = true
			const { data, error } = await readQueue(controller.signal).then(
				(data) => ({ data, error: undefined }),
				(error: unknown) => ({ data: undefined, error: downloadError(error) })
			)
			reading = false
			if (controller.signal.aborted) {
				return
			}
			if (data) {
				setSnapshot(data)
			}
			setReadError(error)
			if (document.visibilityState !== 'hidden') {
				timer = setTimeout(refresh, pollDelay(data))
			}
		}
		function visibilityChanged() {
			clearTimeout(timer)
			if (document.visibilityState !== 'hidden') {
				refresh()
			}
		}
		refresh()
		document.addEventListener('visibilitychange', visibilityChanged)
		return () => {
			controller.abort()
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', visibilityChanged)
		}
	}, [enabled, revision])

	useEffect(() => () => actionRequest.current?.abort(), [])

	async function run(action: QueueAction) {
		if (actionRequest.current) {
			return
		}
		const controller = new AbortController()
		actionRequest.current = controller
		setWorking(action)
		setActionError(undefined)
		try {
			const { signal } = controller
			const response =
				'paused' in action
					? await requestQueue('queue', signal, 'PATCH', action)
					: await requestQueue(`jobs/${action.id}/${action.operation}`, signal, 'POST')
			if (!response.ok) {
				await responseBody(response)
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setActionError(downloadError(error))
			}
		} finally {
			actionRequest.current = undefined
			if (!controller.signal.aborted) {
				setWorking(undefined)
				refreshQueue()
			}
		}
	}

	return { data: snapshot, readError, actionError, working, run, refreshQueue }
}
