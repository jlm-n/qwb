import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { TrackerSearchSourceStatus } from '@/hooks/useProgressiveTrackerSearch'
import type { TrackerRelease } from '@/types/library-acquisition'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { IconChevronDown } from '@tabler/icons-react'

export function TrackerSearchStatus({
	sources,
	releases,
	onRetry,
}: {
	sources: TrackerSearchSourceStatus[]
	releases: TrackerRelease[]
	onRetry: (tracker: string) => void
}) {
	if (sources.length === 0) {
		return null
	}
	const counts = new Map<string, number>()
	for (const { tracker } of releases) {
		counts.set(tracker, (counts.get(tracker) ?? 0) + 1)
	}
	const complete = sources.every(({ pending, error }) => !(pending || error))
	const status = (
		<ul
			aria-label="Tracker search status"
			className={complete ? 'flex w-full flex-col gap-1' : 'flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 py-0.5'}
		>
			{sources.map(({ tracker, pending, error }) => {
				const count = counts.get(tracker) ?? 0
				return (
					<li key={tracker} className="flex shrink-0 items-center gap-1.5 rounded-small bg-default-100 px-2 py-1 text-tiny">
						<TrackerChip tracker={tracker} />
						<output aria-label={`${tracker} status`} className="flex min-w-0 items-center gap-1 text-default-600">
							{pending ? 'Searching…' : `${count.toLocaleString()} ${count === 1 ? 'result' : 'results'}`}
							{error && (
								<span className="max-w-40 truncate text-danger" title={error}>
									{error}
								</span>
							)}
						</output>
						{error && (
							<Button
								type="button"
								size="sm"
								variant="light"
								aria-label={`Retry ${tracker}`}
								className="h-6 min-w-0 px-1"
								onPress={() => onRetry(tracker)}
							>
								Retry
							</Button>
						)}
					</li>
				)
			})}
		</ul>
	)
	return complete ? (
		<Popover placement="bottom-start" offset={6}>
			<PopoverTrigger>
				<Button
					type="button"
					size="sm"
					variant="light"
					className="col-start-1 row-start-1 min-w-0 justify-self-start gap-1 px-1 text-default-600"
					startContent={<span aria-hidden="true" className="size-1.5 rounded-full bg-success" />}
					endContent={<IconChevronDown size={12} aria-hidden="true" />}
				>
					{sources.length} {sources.length === 1 ? 'tracker' : 'trackers'} responded
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Tracker responses" className="min-w-40 items-stretch p-2">
				{status}
			</PopoverContent>
		</Popover>
	) : (
		status
	)
}
