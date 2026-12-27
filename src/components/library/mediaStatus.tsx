import type { MediaCatalogState, MediaLocalStatus, MediaTitle, MediaTorrentStatus } from '@/types/library-media'
import { Alert, Chip, Select, SelectItem, Tooltip } from '@heroui/react'
import {
	IconAlertTriangle,
	IconCircleCheck,
	IconCircleMinus,
	IconClock,
	IconDownload,
	IconFileCheck,
	IconFileMinus,
	IconFileOff,
	IconHelpCircle,
	IconLink,
	IconLinkOff,
	IconPlayerSkipForward,
	type TablerIcon,
} from '@tabler/icons-react'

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

const localIcons = { present: IconFileCheck, partial: IconFileMinus, absent: IconFileOff, unknown: IconHelpCircle }
const torrentIcons = {
	complete: IconCircleCheck,
	downloading: IconDownload,
	queued: IconClock,
	skipped: IconPlayerSkipForward,
	none: IconCircleMinus,
	unknown: IconHelpCircle,
}
const matchIcons = { matched: IconLink, unmatched: IconLinkOff, 'needs-review': IconAlertTriangle }
const statusIconColors = {
	default: 'text-default-600',
	primary: 'text-primary',
	success: 'text-success-700 dark:text-success',
	warning: 'text-warning-700 dark:text-warning',
	danger: 'text-danger-700 dark:text-danger',
}

const compactAlertClasses = {
	base: 'grow-0 px-3 py-2',
	mainWrapper: 'min-h-0 ms-0',
	description: 'pl-0 [overflow-wrap:anywhere]',
}

export function CompactStatusIcon({
	icon: Icon,
	label,
	color = 'default',
	stale,
}: { icon: TablerIcon; label: string; color?: keyof typeof statusIconColors; stale?: boolean }) {
	const description = stale ? `${label} (last known)` : label
	return (
		<Tooltip content={description} delay={300}>
			<span className={`inline-flex align-middle ${statusIconColors[stale ? 'warning' : color]}`}>
				<Icon size={18} aria-hidden={true} />
				<span className="sr-only">{description}</span>
			</span>
		</Tooltip>
	)
}

export function LocalFileStatus({
	status,
	past,
	stale,
	compact,
}: { status: MediaLocalStatus; past?: boolean; stale?: boolean; compact?: boolean }) {
	const lastKnown = stale && status !== 'unknown'
	const color = status === 'present' ? 'success' : status === 'absent' && !past ? 'default' : 'warning'
	const label = past && status === 'absent' ? 'Missing' : localLabels[status]
	if (compact) {
		return (
			<CompactStatusIcon icon={localIcons[status]} label={label} color={status === 'unknown' ? 'default' : color} stale={lastKnown} />
		)
	}
	return (
		<Chip size="sm" variant="flat" color={lastKnown ? 'warning' : color}>
			{label}
			{lastKnown && ' (last known)'}
		</Chip>
	)
}

export function MediaTorrentStatusChip({ status, stale, compact }: { status: MediaTorrentStatus; stale?: boolean; compact?: boolean }) {
	const colors = {
		complete: 'success',
		downloading: 'primary',
		queued: 'primary',
		skipped: 'default',
		none: 'default',
		unknown: 'warning',
	} as const
	if (compact) {
		return (
			<CompactStatusIcon
				icon={torrentIcons[status]}
				label={torrentLabels[status]}
				color={status === 'unknown' ? 'default' : colors[status]}
				stale={stale && status !== 'unknown'}
			/>
		)
	}
	return (
		<Chip size="sm" variant="flat" color={stale ? 'warning' : colors[status]}>
			{torrentLabels[status]}
			{stale && ' (last known)'}
		</Chip>
	)
}

export type MediaAvailability = 'all' | 'missing' | 'not-queued'

const availabilityOptions: Record<MediaAvailability, string> = {
	all: 'All statuses',
	missing: 'Missing files',
	'not-queued': 'Missing and not queued',
}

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
		<Select
			label="Availability"
			labelPlacement="outside-left"
			size="sm"
			variant="bordered"
			className="min-w-0 w-60"
			classNames={{ trigger: 'qwb-glass-control max-sm:min-h-11', popoverContent: 'qwb-glass-menu' }}
			selectedKeys={[value]}
			disallowEmptySelection={true}
			onChange={({ target }) => {
				if (isMediaAvailability(target.value)) {
					onChange(target.value)
				}
			}}
		>
			{Object.entries(availabilityOptions).map(([key, label]) => (
				<SelectItem key={key}>{label}</SelectItem>
			))}
		</Select>
	)
}

export function TrackerAvailability({ available }: { available: boolean }) {
	return available ? null : <p className="text-small text-warning-700">Configure tracker credentials on the server to find torrents.</p>
}

export function MetadataMatchStatus({ status, compact }: { status: MediaTitle['matchStatus']; compact?: boolean }) {
	const color = status === 'matched' ? 'success' : 'warning'
	if (compact) {
		return <CompactStatusIcon icon={matchIcons[status]} label={matchLabels[status]} color={color} />
	}
	return (
		<Chip size="sm" variant="flat" color={color}>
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
	return message ? (
		<Alert
			role="status"
			aria-live="polite"
			color="warning"
			variant="flat"
			hideIcon={true}
			className="shrink-0"
			classNames={compactAlertClasses}
			description={message}
		/>
	) : null
}

export function MediaError({ message }: { message?: string }) {
	return message ? <Alert color="danger" variant="flat" hideIcon={true} classNames={compactAlertClasses} description={message} /> : null
}
