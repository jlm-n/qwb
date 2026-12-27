import { getLibraryStatus, startLibraryRefresh } from '@/api/libraryInventory'
import type { MediaInfoFilesScope, MediaInfoRefreshStatus, MediaInfoShowScope } from '@/types/media-info'
import { Alert, Progress } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'

interface RefreshFeedback {
	label: string
	status?: MediaInfoRefreshStatus
	error?: string
}

const POLL_DELAY = 750

async function waitForMediaInfo(
	initial: MediaInfoRefreshStatus,
	signal: AbortSignal,
	onProgress: (status: MediaInfoRefreshStatus) => void
) {
	let status = initial
	while (status.running) {
		signal.throwIfAborted()
		onProgress(status)
		await new Promise((resolve) => setTimeout(resolve, POLL_DELAY))
		signal.throwIfAborted()
		const next = (await getLibraryStatus(signal)).mediainfo
		if (!next || next.startedAt !== initial.startedAt) {
			return undefined
		}
		status = next
	}
	return status
}

export function useScopedMediaInfoRefresh<Scope extends MediaInfoShowScope | MediaInfoFilesScope = MediaInfoShowScope>(
	onChanged: () => void
) {
	const [job, setJob] = useState<RefreshFeedback & { scope: Scope }>()
	const active = useRef<AbortController>()
	useEffect(() => () => active.current?.abort(), [])

	async function start(scope: Scope, label: string) {
		if (active.current) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		const { signal } = controller
		setJob({ label, scope })
		try {
			const first = (await startLibraryRefresh('mediainfo', signal, scope)).mediainfo
			if (!first) {
				throw new Error('The server did not return MediaInfo progress.')
			}
			const status = await waitForMediaInfo(first, signal, (status) => setJob({ label, scope, status }))
			signal.throwIfAborted()
			setJob(status && { label, scope, status })
			onChanged()
		} catch (error) {
			if (!signal.aborted) {
				setJob({ label, scope, error: error instanceof Error ? error.message : 'Could not refresh MediaInfo.' })
			}
		} finally {
			active.current = undefined
		}
	}

	return { job, start, pending: Boolean(job && !job.error && (job.status?.running ?? true)) }
}

export type ScopedMediaInfoRefresh = ReturnType<typeof useScopedMediaInfoRefresh<MediaInfoShowScope>>

export function ScopedMediaInfoProgress({ job }: { job: RefreshFeedback | undefined }) {
	if (!job) {
		return null
	}
	const { status, error, label } = job
	if (error || status?.error) {
		return <Alert color="danger" variant="flat" hideIcon={true} description={`${label} · ${error ?? status?.error}`} />
	}
	if (!status || status.running) {
		const total = status?.total ?? 0
		return (
			<Progress
				size="sm"
				label={`Refreshing MediaInfo · ${label}`}
				className="max-w-sm"
				isIndeterminate={total === 0}
				maxValue={Math.max(total, 1)}
				value={status?.processed ?? 0}
				showValueLabel={total > 0}
			/>
		)
	}
	const result =
		status.total === 0 ? 'No compatible indexed files.' : `${status.processed - status.skipped} analyzed · ${status.skipped} skipped`
	return (
		<output className="text-small text-default-600">
			MediaInfo · {label} · {result}
		</output>
	)
}
