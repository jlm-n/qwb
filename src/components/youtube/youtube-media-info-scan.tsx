import { MediaError } from '@/components/library/mediaStatus'
import { Button, Progress } from '@heroui/react'
import { IconFileSearch } from '@tabler/icons-react'
import type { YouTubeMediaInfoScanJob } from './api.ts'
import { useYouTubeRefresh, youTubeJobPending } from './useYouTubeRefresh.tsx'

export function useYouTubeMediaInfoScan(sourceId: number, available: boolean, onFinished: () => void) {
	const path = `sources/${sourceId}/media-info/scan`
	const { job, running, error, start } = useYouTubeRefresh<YouTubeMediaInfoScanJob>(
		onFinished,
		available ? path : undefined,
		(_job, requestPath) => requestPath
	)
	return { job, running, error, start: (season?: number) => start(path, season === undefined ? {} : { season }) }
}

export function YouTubeMediaInfoScanButton({ scope, disabled, onScan }: { scope: string; disabled: boolean; onScan: () => void }) {
	return (
		<Button
			size="sm"
			variant="flat"
			className="max-sm:min-h-11"
			startContent={<IconFileSearch size={16} aria-hidden="true" />}
			aria-label={`Scan MediaInfo for ${scope}`}
			isDisabled={disabled}
			onPress={onScan}
		>
			Scan MediaInfo
		</Button>
	)
}

export function YouTubeMediaInfoScanProgress({ job }: { job?: YouTubeMediaInfoScanJob }) {
	if (!job) {
		return null
	}
	const scope = job.season === undefined ? 'Entire source' : job.season === 0 ? 'Undated' : `Season ${job.season}`
	const label = `YouTube MediaInfo · ${scope}`
	const count = `${job.completed.toLocaleString()} / ${job.total.toLocaleString()} ${job.total === 1 ? 'file' : 'files'}`
	const summary = [`${job.analyzed.toLocaleString()} analyzed`, `${job.skipped.toLocaleString()} already up to date`]
	if (job.failed) {
		summary.push(`${job.failed.toLocaleString()} failed`)
	}
	return (
		<div className="min-w-0 space-y-1">
			{youTubeJobPending(job) ? (
				<>
					<Progress
						label={label}
						valueLabel={job.total ? count : undefined}
						maxValue={job.total || 1}
						value={job.completed}
						showValueLabel={job.total > 0}
						isIndeterminate={job.total === 0}
						size="sm"
					/>
					{job.current && (
						<p className="truncate text-tiny text-default-600" title={job.current}>
							{job.current}
						</p>
					)}
					<p className="text-small text-default-600">{summary.join(' · ')}</p>
				</>
			) : (
				<output className="text-small text-default-600">
					{label} · {job.total || job.error ? summary.join(' · ') : 'No indexed files to analyze'}
				</output>
			)}
			<MediaError message={job.error} />
		</div>
	)
}
