import { TRACKER_PRIORITY_MAX, type TrackerReleasePriority } from '@/lib/trackerReleasePriority'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@heroui/react'
import { codecLabels, videoFormatLabels } from './trackerReleaseFilters.tsx'

const signedPoints = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' })
const groupProfileLabels = {
	movies: 'Radarr',
	shows: 'Sonarr',
	common: 'Radarr and Sonarr',
}
const customFormatLabels = {
	unwanted: 'Unwanted',
	'golden-rule': 'Golden Rule',
	repack: 'Repack/Proper',
}

function groupLabel(group: TrackerReleasePriority['group']) {
	const profile = group.profile && groupProfileLabels[group.profile]
	if (group.format) {
		return [group.name, group.format, profile].filter(Boolean).join(' · ')
	}
	if (group.tier === undefined) {
		return group.name ? `${group.name} · Unranked` : 'Unranked'
	}
	return [group.name, group.category, `Tier ${group.tier}`, profile].filter(Boolean).join(' · ')
}

function subtitleLabel(subtitles: TrackerReleasePriority['subtitles']) {
	if (!subtitles.known) {
		return 'Language data unavailable'
	}
	return [subtitles.french && 'French', subtitles.english && 'English'].filter(Boolean).join(', ') || '0 preferred languages reported'
}

function ScoreLine({ label, detail, points, adjusted = false }: { label: string; detail: string; points: number; adjusted?: boolean }) {
	return (
		<div className="contents">
			<dt className="text-small">
				{label}
				<span className="block text-tiny text-default-600">{detail}</span>
			</dt>
			<dd className={`text-right text-small tabular-nums${points < 0 ? ' text-danger' : ''}`}>
				{adjusted ? signedPoints.format(points) : points}
			</dd>
		</div>
	)
}

export function TrackerPriorityScore({ priority, releaseName }: { priority: TrackerReleasePriority; releaseName: string }) {
	const { total, rawTotal, group, source, video, crossSeed, subtitles, customFormats } = priority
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
					type="button"
					aria-label={`Priority score ${total} out of ${TRACKER_PRIORITY_MAX} for ${releaseName}`}
					size="sm"
					variant="flat"
					className="h-7 min-w-0 px-2 font-semibold tabular-nums max-md:min-h-8 max-md:min-w-8"
				>
					{total}
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Priority score breakdown" className="w-72 max-w-[calc(100vw-1.5rem)] items-stretch p-3">
				<p className="font-semibold tabular-nums">
					Priority {total}/{TRACKER_PRIORITY_MAX}
				</p>
				{rawTotal !== total && (
					<p className="text-tiny tabular-nums text-default-600">
						{rawTotal} before limiting to 0–{TRACKER_PRIORITY_MAX}
					</p>
				)}
				<div className="max-h-[min(60dvh,26rem)] overflow-y-auto overscroll-contain">
					<dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2">
						{breakdown.map((line) => (
							<ScoreLine key={line.label} {...line} />
						))}
					</dl>
					{customFormats.length > 0 && (
						<div className="mt-3 border-t border-divider pt-2">
							<p className="font-semibold text-small">TRaSH custom formats</p>
							<dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2">
								{customFormats.map(({ name, category, points, score }) => (
									<ScoreLine
										key={`${category}:${name}`}
										label={name}
										detail={`${customFormatLabels[category]}${score === points ? '' : ` · TRaSH score ${signedPoints.format(score)}`}`}
										points={points}
										adjusted={true}
									/>
								))}
							</dl>
						</div>
					)}
				</div>
			</PopoverContent>
		</Popover>
	)
}
