import type { MediaCatalogState, MediaLocalStatus, MediaTitle, MediaTorrentStatus } from '@/types/library-media'
import { Chip } from '@heroui/react'

const localLabels: Record<MediaLocalStatus, string> = {
	present: 'On disk',
	partial: 'Partial',
	absent: 'No file',
	unknown: 'Unknown',
}

const torrentLabels: Record<MediaTorrentStatus, string> = {
	complete: 'Complete',
	downloading: 'In progress',
	queued: 'Queued',
	skipped: 'Skipped',
	none: 'None',
	unknown: 'Unknown',
}

const matchLabels: Record<MediaTitle['matchStatus'], string> = {
	matched: 'Matched',
	unmatched: 'Unmatched',
	'needs-review': 'Needs review',
}

export function LocalFileStatus({ status, past, stale }: { status: MediaLocalStatus; past?: boolean; stale?: boolean }) {
	const lastKnown = stale && status !== 'unknown'
	const color = lastKnown ? 'warning' : status === 'present' ? 'success' : status === 'absent' && !past ? 'default' : 'warning'
	return (
		<Chip size="sm" variant="flat" color={color}>
			{past && status === 'absent' ? 'Missing' : localLabels[status]}
			{lastKnown && ' (last known)'}
		</Chip>
	)
}

export function MediaTorrentStatusChip({ status, stale }: { status: MediaTorrentStatus; stale?: boolean }) {
	const colors = {
		complete: 'success',
		downloading: 'primary',
		queued: 'primary',
		skipped: 'default',
		none: 'default',
		unknown: 'warning',
	} as const
	return (
		<Chip size="sm" variant="flat" color={stale ? 'warning' : colors[status]}>
			{torrentLabels[status]}
			{stale && ' (last known)'}
		</Chip>
	)
}

export type MediaAvailability = 'all' | 'missing' | 'not-queued'

export function isMediaAvailability(value: unknown): value is MediaAvailability {
	return value === 'all' || value === 'missing' || value === 'not-queued'
}

export function matchesAvailability(
	{
		localStatus,
		torrentStatus,
		torrentEvidenceStale,
	}: { localStatus: MediaLocalStatus; torrentStatus: MediaTorrentStatus; torrentEvidenceStale?: boolean },
	filter: MediaAvailability
) {
	if (filter === 'all') {
		return true
	}
	const missing = localStatus === 'absent' || localStatus === 'partial'
	return missing && (filter === 'missing' || (!torrentEvidenceStale && (torrentStatus === 'none' || torrentStatus === 'skipped')))
}

export function MediaAvailabilityFilter({ value, onChange }: { value: MediaAvailability; onChange: (value: MediaAvailability) => void }) {
	return (
		<label className="flex items-center gap-2 text-small">
			Availability
			<select
				className="rounded-small border border-divider bg-content1 px-2 py-1.5"
				value={value}
				onChange={(event) => onChange(event.target.value as MediaAvailability)}
			>
				<option value="all">All statuses</option>
				<option value="missing">Missing files</option>
				<option value="not-queued">Missing and not queued</option>
			</select>
		</label>
	)
}

export function TrackerAvailability({ available }: { available: boolean }) {
	return available ? null : <p className="text-small text-warning-700">Configure tracker credentials on the server to find torrents.</p>
}

export function MetadataMatchStatus({ status }: { status: MediaTitle['matchStatus'] }) {
	return (
		<Chip size="sm" variant="flat" color={status === 'matched' ? 'success' : 'warning'}>
			{matchLabels[status]}
		</Chip>
	)
}

export function movieMatchReviewReason(title: MediaTitle) {
	if (title.kind !== 'movie' || title.matchStatus !== 'needs-review') {
		return
	}
	const review = title.matchReview
	const year = title.year === null ? 'the release year' : `the ${title.year} release year`
	switch (review?.reason) {
		case 'missing-year':
			return 'Could not determine the release year.'
		case 'multiple-same-year':
			return `${review.sameYearCount ?? 'Multiple'} TMDB candidates share ${year}.`
		case 'no-same-year':
			return `No TMDB candidates match ${year}.`
		case 'no-candidates':
			return 'TMDB returned no candidates.'
		case 'title-conflict':
			return 'The same-year TMDB candidate has a different title.'
		case 'language-conflict':
			return 'The release language tag differs from the TMDB candidate’s original language.'
		case 'tracker-id-conflict':
			return 'Linked torrents point to different TMDB entries.'
		default:
			return 'Automatic matching needs confirmation.'
	}
}

export function ProviderFeedback({ state, provider }: { state?: MediaCatalogState; provider: 'tmdb' | 'tvdb' }) {
	if (!state) {
		return null
	}
	const name = provider === 'tmdb' ? 'TMDB' : 'TVDB'
	const message = state.providers[provider] ? state.errors?.[provider] : `Configure ${name} credentials on the server to match titles.`
	return message ? <output className="rounded-medium bg-warning-50 px-3 py-2 text-small text-warning-700">{message}</output> : null
}

export function MediaError({ message }: { message?: string }) {
	return message ? (
		<p className="rounded-medium bg-danger-50 px-3 py-2 text-small text-danger-700" role="alert">
			{message}
		</p>
	) : null
}
