import { useEffect, useRef, useState } from 'react'
import { type YouTubeJob, requestYouTube } from './api.ts'

const jobPollInterval = 1_000

export interface YouTubeVerification {
	status: 'starting' | YouTubeJob['status']
	error?: string
}

export function verificationRunning(job?: YouTubeVerification) {
	return job?.status === 'starting' || job?.status === 'queued' || job?.status === 'running'
}

function waitForPoll(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(finish, jobPollInterval)
		function finish() {
			clearTimeout(timer)
			signal.removeEventListener('abort', finish)
			resolve()
		}
		signal.addEventListener('abort', finish, { once: true })
	})
}

export function useYouTubeVerification(onFinished: () => void) {
	const [jobs, setJobs] = useState<ReadonlyMap<number, YouTubeVerification>>(() => new Map())
	const requests = useRef(new Map<number, AbortController>())
	useEffect(() => {
		const active = requests.current
		return () => {
			for (const controller of active.values()) {
				controller.abort()
			}
			active.clear()
		}
	}, [])

	async function verify(sourceId: number) {
		const active = requests.current
		if (active.has(sourceId)) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		active.set(sourceId, controller)
		function update(next: YouTubeVerification) {
			if (!signal.aborted) {
				setJobs((current) => new Map(current).set(sourceId, next))
			}
		}
		update({ status: 'starting' })
		try {
			let job = await requestYouTube<YouTubeJob>(`sources/${sourceId}/verify`, 'POST', signal)
			update(job)
			while (!signal.aborted && verificationRunning(job)) {
				await waitForPoll(signal)
				signal.throwIfAborted()
				job = await requestYouTube<YouTubeJob>(`jobs/${job.id}`, 'GET', signal)
				update(job)
			}
		} catch (error) {
			update({ status: 'failed', error: error instanceof Error ? error.message : 'Could not verify the source.' })
		} finally {
			if (!signal.aborted) {
				active.delete(sourceId)
				onFinished()
			}
		}
	}

	function clear(sourceId: number) {
		setJobs((current) => {
			const next = new Map(current)
			next.delete(sourceId)
			return next
		})
	}

	return { jobs, verify, clear }
}
