import { MediaError } from '@/components/library/mediaStatus'
import { Progress } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'
import { type YouTubeRefreshJob, requestYouTube } from './api.ts'

function pending(job?: YouTubeRefreshJob) {
	return job?.status === 'queued' || job?.status === 'running'
}

function pollDelay(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(finish, 750)
		function finish() {
			clearTimeout(timer)
			signal.removeEventListener('abort', finish)
			resolve()
		}
		signal.addEventListener('abort', finish, { once: true })
	})
}

async function poll(initial: YouTubeRefreshJob, signal: AbortSignal, update: (job: YouTubeRefreshJob) => void) {
	let job = initial
	while (!signal.aborted) {
		update(job)
		if (!pending(job)) {
			return
		}
		await pollDelay(signal)
		signal.throwIfAborted()
		job = await requestYouTube<YouTubeRefreshJob>(`refresh-jobs/${job.id}`, 'GET', signal)
	}
}

export function useYouTubeRefresh(onFinished: () => void, resumePath?: string) {
	const [job, setJob] = useState<YouTubeRefreshJob>()
	const [starting, setStarting] = useState(false)
	const [error, setError] = useState<string>()
	const request = useRef<AbortController>()
	const submitting = useRef(false)
	const completed = useRef(onFinished)

	useEffect(() => {
		completed.current = onFinished
	}, [onFinished])

	async function observe(controller: AbortController, path: string, method: 'GET' | 'POST') {
		const { signal } = controller
		try {
			if (await watch(path, method, signal)) {
				completed.current()
			}
		} catch (cause) {
			if (!signal.aborted) {
				setError(cause instanceof Error ? cause.message : 'Could not refresh YouTube.')
				setJob((current) => (pending(current) ? undefined : current))
			}
		} finally {
			if (request.current === controller) {
				request.current = undefined
				submitting.current = false
				setStarting(false)
			}
		}
	}

	async function watch(path: string, method: 'GET' | 'POST', signal: AbortSignal) {
		const initial = await requestYouTube<YouTubeRefreshJob | undefined>(path, method, signal)
		if (signal.aborted || !initial) {
			return false
		}
		setStarting(false)
		await poll(initial, signal, setJob)
		return !signal.aborted && (method === 'POST' || pending(initial))
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: The observer uses stable refs and only the resume path restarts it.
	useEffect(() => {
		if (resumePath) {
			const controller = new AbortController()
			request.current = controller
			observe(controller, resumePath, 'GET')
		}
		return () => {
			const active = request.current
			request.current = undefined
			submitting.current = false
			active?.abort()
		}
	}, [resumePath])

	function start(path: string) {
		if (submitting.current || pending(job)) {
			return
		}
		request.current?.abort()
		const controller = new AbortController()
		request.current = controller
		submitting.current = true
		setError(undefined)
		setJob(undefined)
		setStarting(true)
		observe(controller, path, 'POST')
	}

	return { job, error, running: starting || pending(job), start }
}

export function YouTubeRefreshProgress({ job }: { job?: YouTubeRefreshJob }) {
	if (!job) {
		return null
	}
	const label = job.sourceId ? 'Scanning YouTube folder' : 'Refreshing YouTube'
	const count = `${job.completed.toLocaleString()} / ${job.total.toLocaleString()} ${job.total === 1 ? 'source' : 'sources'}`
	if (pending(job)) {
		return (
			<div className="min-w-0 shrink-0 space-y-1">
				<Progress
					label={label}
					valueLabel={job.total ? count : undefined}
					maxValue={job.total || 1}
					value={job.completed}
					showValueLabel={!job.sourceId && job.total > 0}
					isIndeterminate={Boolean(job.sourceId) || job.total === 0}
					size="sm"
				/>
				{job.current && (
					<p className="truncate text-tiny text-default-600" title={job.current}>
						{job.current}
					</p>
				)}
			</div>
		)
	}
	const subject = job.sourceId ? 'YouTube folder scan' : 'YouTube refresh'
	const summary = job.total === 0 ? 'No sources to refresh' : subject
	const counts = [job.total ? count : '', job.failed ? `${job.failed} failed` : '', job.skipped ? `${job.skipped} skipped` : ''].filter(
		Boolean
	)
	return (
		<div className="shrink-0 space-y-1">
			<output className="text-small text-default-600">{[summary, ...counts].join(' · ')}</output>
			<MediaError message={job.error} />
		</div>
	)
}
