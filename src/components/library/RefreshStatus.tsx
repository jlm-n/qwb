import type { LibraryRefreshStatus } from '@/types/library-inventory'
import { Progress } from '@heroui/react'

export function RefreshProgress({
	label,
	ariaLabel = label,
	progress,
}: {
	label: string
	ariaLabel?: string
	progress?: { current: number; total: number; detail: string }
}) {
	return (
		<div className="basis-full">
			<div className="flex max-w-56 flex-col gap-1">
				<output className="flex flex-wrap justify-between gap-x-2 text-tiny text-default-600">
					<span>{progress ? label : `${label}…`}</span>
					{progress && <span className="tabular-nums">{progress.detail}</span>}
				</output>
				<Progress
					size="sm"
					aria-label={ariaLabel}
					isIndeterminate={!progress}
					value={progress?.current}
					maxValue={progress?.total}
					valueLabel={progress?.detail}
				/>
			</div>
		</div>
	)
}

export function RefreshStatus({
	state: { lastRefreshedAt, stale },
	label,
	loading = false,
}: {
	state: Pick<LibraryRefreshStatus, 'lastRefreshedAt' | 'stale'>
	label: string
	loading?: boolean
}) {
	return (
		<output className="flex flex-wrap gap-x-2 text-tiny text-default-600" aria-label={`${label} status`}>
			<span>
				{lastRefreshedAt ? (
					<>
						Last refreshed <time dateTime={lastRefreshedAt}>{new Date(lastRefreshedAt).toLocaleString()}</time>
					</>
				) : (
					'No saved refresh'
				)}
			</span>
			{stale && <span className="font-medium text-warning-700">{lastRefreshedAt ? 'Stale data' : 'Refresh needed'}</span>}
			{loading && <span>Refreshing…</span>}
		</output>
	)
}
