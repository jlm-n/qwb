import { useCallback, useEffect, useRef, useState } from 'react'
import { type YouTubeDownloadJob, requestYouTube } from './api.ts'

export type DownloadState =
	| Pick<YouTubeDownloadJob, 'error' | 'phase' | 'progress' | 'status' | 'automatic' | 'skipped'>
	| { status: 'starting'; error?: never; phase?: never; progress?: never; automatic?: never; skipped?: never }

const automaticPollInterval = 5_000

export function downloadRunning(job?: DownloadState) {
	return job?.status === 'starting' || job?.status === 'queued' || job?.status === 'running'
}

function delayPoll(signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(finish, 1_000)
		function finish() {
			clearTimeout(timer)
			signal.removeEventListener('abort', finish)
			resolve()
		}
		signal.addEventListener('abort', finish, { once: true })
	})
}

async function pollDownload(
	initial: (signal: AbortSignal) => Promise<YouTubeDownloadJob>,
	signal: AbortSignal,
	update: (job: YouTubeDownloadJob) => void
) {
	let job = await initial(signal)
	while (!signal.aborted) {
		update(job)
		if (!downloadRunning(job)) {
			return
		}
		await delayPoll(signal)
		signal.throwIfAborted()
		const next = await requestYouTube<YouTubeDownloadJob>(`download-jobs/${job.id}`, 'GET', signal)
		if (next.sourceId !== job.sourceId || next.videoId !== job.videoId) {
			throw new Error('Download status is no longer available.')
		}
		job = next
	}
}

export function useYouTubeDownloads(sourceId: number, resumeEnabled: boolean, watchAutomatic: boolean, onFinished: () => void) {
	const [jobs, setJobs] = useState<ReadonlyMap<string, DownloadState>>(() => new Map())
	const controllers = useRef(new Map<string, AbortController>())
	const latestIds = useRef(new Map<string, number>())
	const completed = useRef(onFinished)
	useEffect(() => {
		completed.current = onFinished
	}, [onFinished])
	useEffect(() => {
		const active = controllers.current
		const ids = latestIds.current
		return () => {
			for (const controller of active.values()) {
				controller.abort()
			}
			active.clear()
			ids.clear()
		}
	}, [])

	const observe = useCallback(
		async (videoId: string, initial: (signal: AbortSignal) => Promise<YouTubeDownloadJob>, starting = false) => {
			const active = controllers.current
			if (active.has(videoId)) {
				return
			}
			const controller = new AbortController()
			const { signal } = controller
			active.set(videoId, controller)
			function update(next: DownloadState) {
				if (!signal.aborted) {
					setJobs((current) => new Map(current).set(videoId, next))
				}
			}
			if (starting) {
				update({ status: 'starting' })
			}
			try {
				await pollDownload(initial, signal, (job) => {
					latestIds.current.set(videoId, job.id)
					update(job)
				})
			} catch (error) {
				update({ status: 'failed', error: error instanceof Error ? error.message : 'Could not download the episode.' })
			} finally {
				if (!signal.aborted) {
					active.delete(videoId)
					completed.current()
				}
			}
		},
		[]
	)

	useEffect(() => {
		if (!resumeEnabled) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		let timer: ReturnType<typeof setTimeout> | undefined
		let initial = true
		function consume(jobs: YouTubeDownloadJob[]) {
			const unseen = jobs.filter((job) => !controllers.current.has(job.videoId) && job.id > (latestIds.current.get(job.videoId) ?? 0))
			const automatic = unseen.filter((job) => job.automatic && (!initial || downloadRunning(job)))
			for (const job of unseen) {
				latestIds.current.set(job.videoId, job.id)
				if (downloadRunning(job)) {
					observe(job.videoId, () => Promise.resolve(job))
				}
			}
			if (automatic.length > 0) {
				setJobs((current) => new Map([...current, ...automatic.map((job) => [job.videoId, job] as const)]))
				completed.current()
			}
			initial = false
		}
		async function readRecentJobs() {
			try {
				const result = await requestYouTube<{ jobs: YouTubeDownloadJob[] } | undefined>(
					`sources/${sourceId}/downloads`,
					'GET',
					signal
				)
				if (!signal.aborted) {
					consume(result?.jobs ?? [])
				}
			} catch {
				// Manual downloads remain available if an automatic status lookup fails.
			}
		}
		async function discover() {
			if (initial || document.visibilityState === 'visible') {
				await readRecentJobs()
			}
			if (watchAutomatic && !signal.aborted) {
				timer = setTimeout(discover, automaticPollInterval)
			}
		}
		discover()
		return () => {
			controller.abort()
			clearTimeout(timer)
		}
	}, [observe, resumeEnabled, sourceId, watchAutomatic])

	function download(videoId: string, redownload: boolean) {
		const path = `sources/${sourceId}/videos/${encodeURIComponent(videoId)}/download`
		return observe(
			videoId,
			(signal) => requestYouTube<YouTubeDownloadJob>(redownload ? `${path}?redownload=1` : path, 'POST', signal),
			true
		)
	}

	function clearFinishedDownload(videoId: string) {
		setJobs((current) => {
			const job = current.get(videoId)
			if (!job || downloadRunning(job)) {
				return current
			}
			const next = new Map(current)
			next.delete(videoId)
			return next
		})
	}

	return { clearFinishedDownload, download, jobs }
}
