import { TRACKER_PRIORITY_MAX, type TrackerReleasePriority } from '@/lib/trackerReleasePriority'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { codecLabels, videoFormatLabels } from './trackerReleaseFilters.tsx'

function groupLabel(group: TrackerReleasePriority['group']) {
	if (group.tier === undefined) {
		return group.name ? `${group.name} · Unranked` : 'Unranked'
	}
	return [group.name, group.category, `Tier ${group.tier}`].filter(Boolean).join(' · ')
}

function subtitleLabel(subtitles: TrackerReleasePriority['subtitles']) {
	if (!subtitles.known) {
		return 'Language data unavailable'
	}
	return [subtitles.french && 'French', subtitles.english && 'English'].filter(Boolean).join(', ') || '0 preferred languages reported'
}

export function TrackerPriorityScore({ priority, releaseName }: { priority: TrackerReleasePriority; releaseName: string }) {
	const { total, group, source, video, crossSeed, subtitles } = priority
	const breakdown = [
		{ label: 'Release group', detail: groupLabel(group), points: group.points },
		{ label: 'Source', detail: source.label, points: source.points },
		{
			label: 'Video',
			detail:
				[...video.codecs.map((codec) => codecLabels[codec]), ...video.formats.map((format) => videoFormatLabels[format])].join(
					' · '
				) || 'Format unknown',
			points: video.points,
		},
		{
			label: 'Cross-seed candidates',
			detail: `${crossSeed.count} other ${crossSeed.count === 1 ? 'tracker matches' : 'trackers match'} size and resolution`,
			points: crossSeed.points,
		},
		{ label: 'Subtitles', detail: subtitleLabel(subtitles), points: subtitles.points },
	]
	return (
		<Popover placement="top">
			<PopoverTrigger>
				<Button
					aria-label={`Priority score ${total} out of ${TRACKER_PRIORITY_MAX} for ${releaseName}`}
					size="sm"
					variant="flat"
					className="h-7 min-w-0 px-2 font-semibold tabular-nums max-md:min-h-11 max-md:min-w-11"
				>
					{total}
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Priority score breakdown" className="w-72 max-w-[calc(100vw-1.5rem)] items-stretch p-3">
				<p className="font-semibold tabular-nums">
					Priority {total}/{TRACKER_PRIORITY_MAX}
				</p>
				<dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2">
					{breakdown.map(({ label, detail, points }) => (
						<div key={label} className="contents">
							<dt className="text-small">
								{label}
								<span className="block text-tiny text-default-600">{detail}</span>
							</dt>
							<dd className="text-right text-small tabular-nums">{points}</dd>
						</div>
					))}
				</dl>
			</PopoverContent>
		</Popover>
	)
}
