import { requestLibraryMedia, useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useProgressiveTrackerSearch } from '@/hooks/useProgressiveTrackerSearch'
import { useTrackerDownloads } from '@/hooks/useTrackerDownloads'
import { useTrackerReleaseMediaInfo } from '@/hooks/useTrackerReleaseMediaInfo'
import { useTrackerResultPages } from '@/hooks/useTrackerResultPages'
import { compileSearchPattern, normalizeTorrentSearchPrefill } from '@/lib/search'
import { type TrackerReleasePriority, calculateTrackerReleasePriorities } from '@/lib/trackerReleasePriority'
import {
	type TrackerReleaseType,
	crossSeedOpportunityIds,
	trackerReleaseCodecs,
	trackerReleaseExactResolution,
	trackerReleaseGroup,
	trackerReleaseMedium,
	trackerReleaseResolution,
	trackerReleaseType,
	trackerReleaseVideoFormats,
} from '@/lib/trackerReleaseTags'
import {
	TRACKER_QUERY_MAX_LENGTH,
	type TorrentAddJob,
	type TorrentAddOutcome,
	type TorrentAddPreview,
	type TrackerRelease,
	type TrackerReleaseTracks,
	type TrackerSearchCriteria,
	type TrackerSearchOptions,
	type TrackerSearchResponse,
	type TrackerSearchSourceTorrent,
	type TrackerTargetRef,
} from '@/types/library-acquisition'
import {
	Accordion,
	AccordionItem,
	Button,
	Chip,
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Form,
	Link as HeroLink,
	Input,
	type Selection,
	Spinner,
} from '@heroui/react'
import { IconCaretDownFilled, IconFileInfo, IconHeadphones, IconSearch, IconSubtitles } from '@tabler/icons-react'
import clsx from 'clsx'
import prettyBytes from 'pretty-bytes'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ReleaseSubtitleLanguages } from './MediaFileTags.tsx'
import { type MediaColumn, MediaTable } from './MediaTable.tsx'
import { type ReleaseTag, ReleaseTagChip } from './ReleaseTagChip.tsx'
import { TrackerPriorityScore } from './TrackerPriorityScore.tsx'
import { TrackerReleaseColumnsMenu } from './TrackerReleaseColumnsMenu.tsx'
import {
	type TrackerCriteriaDraft,
	TrackerSearchCriteriaControls,
	initialTrackerCriteria,
	readTrackerCriteria,
} from './TrackerSearchCriteriaControls.tsx'
import { TrackerSearchStatus } from './TrackerSearchStatus.tsx'
import { MediaError } from './mediaStatus.tsx'
import {
	TrackerReleaseFiltersPopover,
	codecLabels,
	releaseTypeLabels,
	useTrackerReleaseFilters,
	videoFormatLabels,
} from './trackerReleaseFilters.tsx'

function trackerLink(url: string | null): URL | undefined {
	try {
		const destination = url ? new URL(url) : undefined
		if (destination?.protocol === 'https:' && !destination.username && !destination.password) {
			return destination
		}
	} catch {
		// Trackers may not supply a valid details link.
	}
}

type ReleaseTagSelection = Pick<ReturnType<typeof useTrackerReleaseFilters>, 'selected' | 'toggle'>

function releaseTags(release: Pick<TrackerRelease, 'name' | 'releaseType' | 'resolution'>): ReleaseTag[] {
	const resolution = trackerReleaseResolution(release)
	const type = trackerReleaseType(release)
	const tags: ReleaseTag[] = [{ filter: 'resolution', key: resolution, label: trackerReleaseExactResolution(release) ?? 'Other' }]
	for (const codec of trackerReleaseCodecs(release.name)) {
		tags.push({ filter: 'codec', key: codec, label: codecLabels[codec] })
	}
	if (type) {
		tags.push({ filter: 'type', key: type, label: releaseTypeLabels[type] })
	}
	for (const format of trackerReleaseVideoFormats(release.name)) {
		tags.push({ filter: 'format', key: format, label: videoFormatLabels[format] })
	}
	return tags
}

function ReleaseTagButton({ tag, filters }: { tag: ReleaseTag; filters: ReleaseTagSelection }) {
	return (
		<ReleaseTagChip
			tag={tag}
			selected={filters.selected[tag.filter].includes(tag.key)}
			onToggle={() => filters.toggle(tag.filter, tag.key)}
		/>
	)
}

function ReleaseTags({ release, filters }: { release: TrackerRelease; filters: ReleaseTagSelection }) {
	const medium = trackerReleaseMedium(release)
	return (
		<div className="flex flex-nowrap gap-1 whitespace-nowrap max-xl:-m-1 max-xl:overflow-x-auto max-xl:p-1 lg:w-max lg:max-xl:max-w-36">
			{releaseTags(release).map((tag) => (
				<ReleaseTagButton key={`${tag.filter}:${tag.key}`} tag={tag} filters={filters} />
			))}
			{(medium === 'Blu-ray' || medium === 'DVD') && (
				<Chip size="sm" variant="bordered" className="shrink-0">
					{medium}
				</Chip>
			)}
		</div>
	)
}

function releaseSearchFields(release: TrackerRelease) {
	return [
		release.name,
		release.tracker,
		release.releaseType ?? '',
		release.resolution ?? '',
		release.tmdbId === undefined ? '' : String(release.tmdbId),
		trackerReleaseGroup(release.name) ?? '',
		trackerReleaseMedium(release) ?? '',
		...releaseTags(release).flatMap(({ filter, key, label }) => {
			if (key === 'dolby-vision') {
				return [label, 'Dolby Vision']
			}
			return filter === 'resolution' ? [key, label] : label
		}),
	]
}

const releaseTypeFacets = [
	'remux',
	'web-dl',
	'encode',
	'full-disc',
	'webrip',
	'hdtv',
	'other',
] as const satisfies readonly TrackerReleaseType[]

function ReleaseTypeFilter({ label, count, selected, onPress }: { label: string; count: number; selected: boolean; onPress: () => void }) {
	const formattedCount = count.toLocaleString()
	return (
		<Button
			aria-label={`${label} ${formattedCount}`}
			aria-pressed={selected}
			color={selected ? 'primary' : 'default'}
			variant="flat"
			size="sm"
			radius="full"
			className="min-w-0 shrink-0 gap-1.5 px-2.5 font-medium max-md:min-h-9"
			onPress={onPress}
		>
			{label}
			<span className="rounded-full bg-content1/65 px-1.5 text-tiny tabular-nums dark:bg-white/10">{formattedCount}</span>
		</Button>
	)
}

function ReleaseTypeFilters({ releases, filters }: { releases: TrackerRelease[]; filters: ReturnType<typeof useTrackerReleaseFilters> }) {
	const counts = new Map<TrackerReleaseType, number>()
	for (const release of releases) {
		const type = trackerReleaseType(release) ?? 'other'
		counts.set(type, (counts.get(type) ?? 0) + 1)
	}
	const selectedTypes = filters.selected.type
	return (
		<fieldset
			aria-label="Release type"
			className="flex min-w-0 basis-full items-center gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:thin] xl:flex-1 xl:basis-0"
		>
			<ReleaseTypeFilter label="All" count={releases.length} selected={selectedTypes.length === 0} onPress={filters.clearTypes} />
			{releaseTypeFacets.map((type) => {
				const count = counts.get(type) ?? 0
				const selected = selectedTypes.includes(type)
				return count > 0 || selected ? (
					<ReleaseTypeFilter
						key={type}
						label={releaseTypeLabels[type]}
						count={count}
						selected={selected}
						onPress={() => filters.toggle('type', type)}
					/>
				) : null
			})}
		</fieldset>
	)
}

function ReleaseTracks({ tracks }: { tracks: TrackerReleaseTracks }) {
	const { audioTrackCount, subtitleLanguages } = tracks
	if (audioTrackCount === undefined && subtitleLanguages === undefined) {
		return null
	}
	return (
		<div className="mt-1 flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 text-tiny text-default-600">
			{audioTrackCount !== undefined && (
				<span className="inline-flex h-6 items-center gap-1" title="Audio tracks reported by the tracker">
					<IconHeadphones size={16} aria-hidden="true" />
					{audioTrackCount} audio {audioTrackCount === 1 ? 'track' : 'tracks'}
				</span>
			)}
			{subtitleLanguages?.length === 0 && (
				<span className="inline-flex h-6 items-center gap-1">
					<IconSubtitles size={16} aria-hidden="true" />
					No subtitles
				</span>
			)}
			{subtitleLanguages && <ReleaseSubtitleLanguages codes={subtitleLanguages} />}
		</div>
	)
}

type TrackerMediaInfoRequests = ReturnType<typeof useTrackerReleaseMediaInfo>

function ReleaseMediaInfo({ release, mediaInfo }: { release: TrackerRelease; mediaInfo: TrackerMediaInfoRequests }) {
	const state = mediaInfo.states.get(release.id)
	const [expanded, setExpanded] = useState(state !== undefined)
	const panelId = useId()
	const retry = state?.status === 'error'
	const label = retry ? 'Retry MediaInfo' : 'MediaInfo'

	function toggle() {
		const open = !expanded || retry
		setExpanded(open)
		if (open) {
			mediaInfo.load(release.id)
		}
	}

	return (
		<div className="mt-1">
			<Button
				aria-label={`${label} for ${release.name}`}
				aria-controls={panelId}
				aria-expanded={expanded}
				size="sm"
				variant="light"
				className="min-w-0 gap-1 px-1 text-default-600 max-md:min-h-9"
				startContent={<IconFileInfo size={15} aria-hidden="true" />}
				isLoading={state?.status === 'loading'}
				onPress={toggle}
			>
				{label}
			</Button>
			<div id={panelId} hidden={!expanded} aria-live="polite">
				{state?.status === 'loading' && <span className="sr-only">Loading MediaInfo</span>}
				{state?.status === 'ready' &&
					(state.data.available ? (
						<ReleaseTracks tracks={state.data} />
					) : (
						<p className="mt-1 text-tiny text-default-600">No track information available.</p>
					))}
				{state?.status === 'error' && <p className="mt-1 text-tiny text-danger">{state.error}</p>}
			</div>
		</div>
	)
}

function releaseColumns(
	filters: ReleaseTagSelection,
	mediaInfo: TrackerMediaInfoRequests,
	priorities: ReadonlyMap<string, TrackerReleasePriority>,
	hiddenColumns: ReadonlySet<string>
): MediaColumn<TrackerRelease>[] {
	const trackerVisible = !hiddenColumns.has('tracker')
	return [
		{
			key: 'name',
			label: 'Release',
			rowHeader: true,
			compact: { span: 'full' },
			sort: (release) => release.name,
			cell: (release) => (
				<div
					className={clsx(
						'whitespace-normal [overflow-wrap:anywhere] lg:w-0 lg:min-w-full',
						!hiddenColumns.has('priority') && 'max-lg:pr-10'
					)}
				>
					<span className="block font-medium leading-snug" title={release.name}>
						{release.name}
					</span>
					{release.mediaInfoAvailable ? (
						<ReleaseMediaInfo release={release} mediaInfo={mediaInfo} />
					) : (
						<ReleaseTracks tracks={release} />
					)}
				</div>
			),
		},
		{
			key: 'tags',
			label: 'Tags',
			compact: { span: 'three-quarters' },
			sort: (release) =>
				releaseTags(release)
					.map(({ label }) => label)
					.join(' '),
			cell: (release) => <ReleaseTags release={release} filters={filters} />,
		},
		{
			key: 'group',
			label: 'Release group',
			sort: (release) => trackerReleaseGroup(release.name) ?? null,
			cell: ({ name }) => {
				const group = trackerReleaseGroup(name)
				return group ? (
					<div className="max-w-full lg:max-w-24 xl:max-w-32">
						<ReleaseTagButton tag={{ filter: 'group', key: group.toLowerCase(), label: group }} filters={filters} />
					</div>
				) : (
					<span className="max-lg:hidden">—</span>
				)
			},
		},
		{
			key: 'priority',
			label: 'Priority',
			compact: { cellClassName: 'max-lg:absolute max-lg:right-1.5 max-lg:top-1.5' },
			sort: (release) => priorities.get(release.id)?.total ?? null,
			cell: (release) => {
				const priority = priorities.get(release.id)
				return priority && <TrackerPriorityScore priority={priority} releaseName={release.name} />
			},
		},
		...releaseMetricColumns.map((column) => (trackerVisible ? column : { ...column, compact: { showLabel: true } })),
	]
}

const releaseMetricColumns: MediaColumn<TrackerRelease>[] = [
	{
		key: 'size',
		label: 'Size',
		compact: { cellClassName: 'max-lg:hidden' },
		sort: (release) => release.size,
		cell: (release) => <span className="tabular-nums">{release.size === null ? '—' : prettyBytes(release.size)}</span>,
	},
	{
		key: 'seeders',
		label: 'Seeders',
		compact: { cellClassName: 'max-lg:hidden' },
		sort: (release) => release.seeders,
		cell: (release) => <span className="tabular-nums">{release.seeders?.toLocaleString() ?? '—'}</span>,
	},
	{
		key: 'completed',
		label: 'Completed',
		compact: { cellClassName: 'max-lg:hidden' },
		sort: (release) => release.completed,
		cell: (release) => <span className="tabular-nums">{release.completed?.toLocaleString() ?? '—'}</span>,
	},
]

const sizeDifferenceColumn: MediaColumn<TrackerRelease> = {
	key: 'size-difference',
	label: 'Size difference',
	compact: { span: 'full', showLabel: true },
	sort: (row) => (row.sizeDifference === undefined ? null : Math.abs(row.sizeDifference)),
	cell: (row) => {
		const delta = row.sizeDifference
		if (delta === undefined) {
			return 'Unknown'
		}
		return <span title={`${delta.toLocaleString()} bytes`}>{delta === 0 ? 'Exact size' : prettyBytes(delta, { signed: true })}</span>
	},
}

function tmdbColumn(filter: ReturnType<typeof useTrackerReleaseFilters>['tmdb']): MediaColumn<TrackerRelease> {
	return {
		key: 'tmdb',
		label: 'TMDB',
		compact: { span: 'full', cellClassName: 'max-lg:has-[[data-missing-tmdb]]:hidden' },
		sort: (release) => release.tmdbId ?? null,
		cell: ({ tmdbId }) => {
			if (tmdbId === undefined) {
				return <span data-missing-tmdb="">—</span>
			}
			const selected = filter.id === tmdbId
			return (
				<Button
					aria-label={`Filter by TMDB ID ${tmdbId}`}
					aria-pressed={selected}
					color={selected ? 'primary' : 'default'}
					variant="flat"
					size="sm"
					className="min-w-0 gap-1 px-2 tabular-nums max-md:min-h-9 lg:h-6"
					onPress={() => filter.setQuery(selected ? '' : String(tmdbId))}
				>
					<span className="text-default-600 lg:hidden">TMDB</span>
					{tmdbId}
				</Button>
			)
		},
	}
}

function trackerColumn(hiddenColumns: ReadonlySet<string>): MediaColumn<TrackerRelease> {
	return {
		key: 'tracker',
		label: 'Tracker',
		compact: { span: 'half', cellClassName: 'max-lg:self-center' },
		sort: (release) => release.tracker,
		cell: (release) => {
			const link = trackerLink(release.detailsUrl)
			const chip = <TrackerChip tracker={release.tracker} />
			const tracker = link ? (
				<HeroLink
					href={link.href}
					isExternal={true}
					aria-label={`View ${release.name} on ${release.tracker}`}
					className="whitespace-nowrap text-primary hover:underline"
				>
					{chip}
				</HeroLink>
			) : (
				chip
			)
			const stats = [
				!hiddenColumns.has('size') && typeof release.size === 'number' && prettyBytes(release.size),
				!hiddenColumns.has('seeders') &&
					typeof release.seeders === 'number' &&
					`${release.seeders.toLocaleString()} ${release.seeders === 1 ? 'seeder' : 'seeders'}`,
				!hiddenColumns.has('completed') &&
					typeof release.completed === 'number' &&
					`${release.completed.toLocaleString()} completed`,
			].filter(Boolean)
			return (
				<div className="flex items-center gap-x-1.5 gap-y-0.5 max-lg:flex-wrap lg:block">
					{tracker}
					{stats.length > 0 && <span className="text-tiny tabular-nums text-default-600 lg:hidden">{stats.join(' · ')}</span>}
				</div>
			)
		},
	}
}

interface SearchProps {
	target: TrackerTargetRef
	label: string
}

interface ReleaseActions {
	onPreviewCrossSeed?: (release: TrackerRelease) => void
	downloads: ReturnType<typeof useTrackerDownloads>
}

const addStoppedLabels: Record<TorrentAddOutcome['status'], string> = {
	added: 'Added stopped',
	existing: 'Already in qBittorrent',
	pending: 'Adding stopped',
	stopped: 'Stopped',
	'needs-review': 'Needs review',
	failed: 'Add failed',
	cancelled: 'Cancelled',
}
const addFailureStatuses = new Set<TorrentAddOutcome['status']>(['stopped', 'needs-review', 'failed'])

function AddStoppedButton({
	release,
	downloads: { states, start, settle },
}: { release: TrackerRelease; downloads: ReturnType<typeof useTrackerDownloads> }) {
	const state = states.get(release.id)
	const outcome = state?.outcome
	const pendingId = outcome?.status === 'pending' ? outcome.id : undefined
	const { data: job, error } = useLibraryMedia<TorrentAddJob>(pendingId ? `add-jobs/${encodeURIComponent(pendingId)}` : null, 0, 2_000)
	const isLoading = Boolean(state?.requesting || pendingId)
	const status = outcome?.status ?? (release.alreadyInQbittorrent ? 'existing' : undefined)
	const alreadyPresent = status === 'existing'
	const isDisabled = Boolean(status)
	const actionLabel = state?.error ? 'Retry add' : 'Add stopped'
	const label = status ? addStoppedLabels[status] : actionLabel
	const outcomeError = outcome && addFailureStatuses.has(outcome.status) ? outcome.message : undefined

	useEffect(() => {
		if (job && job.state !== 'pending') {
			settle(release.id, { id: job.id, status: job.state, hash: job.hash, savePath: job.savePath, message: job.message })
		}
	}, [job, release.id, settle])

	return (
		<div className="flex min-w-32 flex-col items-start gap-1 max-lg:min-w-0 max-lg:items-end">
			<Button
				aria-label={isDisabled ? `${label} for ${release.name}` : `${label}: ${release.name}`}
				aria-busy={isLoading}
				size="sm"
				className={clsx('max-md:min-h-11 max-md:whitespace-normal', alreadyPresent && 'data-[disabled=true]:opacity-100')}
				color={alreadyPresent ? 'success' : 'primary'}
				variant="flat"
				isLoading={isLoading}
				isDisabled={isDisabled}
				onPress={() => start(release.id)}
			>
				{label}
			</Button>
			<MediaError message={state?.error ?? error ?? outcomeError} />
		</div>
	)
}

function releaseActionColumn({ onPreviewCrossSeed, downloads }: ReleaseActions): MediaColumn<TrackerRelease> {
	return {
		key: 'action',
		label: onPreviewCrossSeed ? 'Cross-seed' : 'Add stopped',
		compact: { span: 'half' },
		cell: (release) =>
			onPreviewCrossSeed ? (
				<Button
					aria-label={`Preview cross-seed for ${release.name}`}
					size="sm"
					variant="flat"
					className="max-md:min-h-11"
					onPress={() => onPreviewCrossSeed(release)}
				>
					Preview
				</Button>
			) : (
				<AddStoppedButton release={release} downloads={downloads} />
			),
	}
}

function emptyReleaseMessage({
	waitingForSearch,
	searchError,
	tagsFiltered,
	opportunitiesOnly,
}: {
	waitingForSearch: boolean
	searchError?: string
	tagsFiltered: boolean
	opportunitiesOnly: boolean
}) {
	if (waitingForSearch) {
		return 'Press Search to find releases.'
	}
	if (searchError) {
		return 'Tracker search unavailable.'
	}
	if (tagsFiltered) {
		return 'No releases match these filters.'
	}
	return opportunitiesOnly ? 'No cross-seed opportunities in the loaded releases.' : 'No releases found.'
}

function loadedReleaseCount(matched: number, loaded: number) {
	const total = loaded.toLocaleString()
	return matched === loaded ? `${total} loaded` : `${matched.toLocaleString()} of ${total} loaded`
}

function SourceTorrentSummary({ torrent }: { torrent?: TrackerSearchSourceTorrent }) {
	if (!torrent) {
		return null
	}
	return (
		<section aria-label="Source torrent" className="flex shrink-0 flex-wrap items-center gap-1.5 text-small">
			<span className="text-default-600" title={torrent.name}>
				Source
			</span>
			{torrent.size !== null && <span className="tabular-nums">{prettyBytes(torrent.size)}</span>}
			{releaseTags(torrent)
				.filter((tag) => tag.key !== 'other')
				.map((tag) => (
					<ReleaseTagChip key={`${tag.filter}:${tag.key}`} tag={tag} selected={false} />
				))}
		</section>
	)
}

function TrackerReleaseTable({
	kind,
	tableId,
	waitingForSearch,
	checkingPages,
	paginationActions,
	moreAvailable,
	search,
	releases,
	filters,
	regex,
	regexQuery,
	onPreviewCrossSeed,
	downloads,
}: {
	kind: TrackerTargetRef['kind']
	tableId: string
	waitingForSearch: boolean
	checkingPages: boolean
	paginationActions: ReactNode
	moreAvailable: boolean
	search: { data?: TrackerSearchResponse; pending: boolean; error?: string }
	releases: TrackerRelease[]
	filters: ReturnType<typeof useTrackerReleaseFilters>
	regex: ReturnType<typeof compileSearchPattern>
	regexQuery?: string
} & ReleaseActions) {
	const crossSeed = kind === 'cross-seed'
	const showSizeDifference = crossSeed || kind === 'torrent'
	const mediaInfo = useTrackerReleaseMediaInfo()
	const priorities = useMemo(
		() =>
			calculateTrackerReleasePriorities(releases, {
				kind,
				subtitleLanguages: (release) => {
					const report = mediaInfo.states.get(release.id)
					return report?.status === 'ready' ? report.data.subtitleLanguages : undefined
				},
			}),
		[kind, releases, mediaInfo.states]
	)
	const [opportunitiesOnly, setOpportunitiesOnly] = useLibraryTablePreference<boolean>(
		tableId,
		'crossSeedOpportunities',
		false,
		(value): value is boolean => typeof value === 'boolean'
	)
	const [hideAlreadyAdded, setHideAlreadyAdded] = useLibraryTablePreference<boolean>(
		tableId,
		'hideAlreadyAdded',
		false,
		(value): value is boolean => typeof value === 'boolean'
	)
	const [hiddenColumns, setHiddenColumns] = useLibraryTablePreference<string[]>(
		tableId,
		'hiddenColumns',
		[],
		(value): value is string[] => Array.isArray(value) && value.every((key) => typeof key === 'string')
	)
	const hiddenKeys = new Set(hiddenColumns)
	function alreadyInQbittorrent(release: TrackerRelease) {
		const status = downloads.states.get(release.id)?.outcome?.status
		return Boolean(release.alreadyInQbittorrent || status === 'added' || status === 'existing')
	}
	// Find counterparts across all loaded pages before applying the display filters.
	const opportunities = opportunitiesOnly
		? crossSeedOpportunityIds(releases, crossSeed ? search.data?.targetLabel : undefined)
		: undefined
	const facetRows = releases.filter(
		(release) =>
			!(hideAlreadyAdded && alreadyInQbittorrent(release)) &&
			(!opportunities || opportunities.has(release.id)) &&
			filters.matchesTechnical(release) &&
			(!regex || releaseSearchFields(release).some(regex.matches))
	)
	const rows = facetRows.filter(filters.matchesType)
	const allColumns = [
		...releaseColumns(filters, mediaInfo, priorities, hiddenKeys),
		tmdbColumn(filters.tmdb),
		...(showSizeDifference ? [sizeDifferenceColumn] : []),
		trackerColumn(hiddenKeys),
		releaseActionColumn({ onPreviewCrossSeed, downloads }),
	]
	const columns = allColumns.filter(({ key }) => key === 'name' || !hiddenKeys.has(key))
	const defaultSort = crossSeed ? 'size-difference' : 'completed'
	const initialSort = hiddenKeys.has(defaultSort)
		? { column: 'name', direction: 'ascending' as const }
		: { column: defaultSort, direction: crossSeed ? ('ascending' as const) : ('descending' as const) }

	return (
		<>
			<MediaError message={search.error} />
			<MediaTable
				key={tableId}
				tableId={tableId}
				compactCards={true}
				compactRowClassName="max-lg:relative max-lg:!gap-y-1"
				fillViewport={true}
				fillColumn="name"
				label="Tracker releases"
				columns={columns}
				rows={rows}
				rowKey={(row) => row.id}
				pageResetKey={JSON.stringify([
					filters.selected,
					filters.tmdb.query,
					opportunitiesOnly,
					hideAlreadyAdded,
					regexQuery,
					search.data?.traceId,
				])}
				searchLabel="Filter releases"
				searchFields={releaseSearchFields}
				searchClassName="min-w-0 flex-1 max-[360px]:basis-full xl:ml-auto xl:max-w-56"
				leadingControls={(filterRowsBySearch) => <ReleaseTypeFilters releases={filterRowsBySearch(facetRows)} filters={filters} />}
				controls={
					<div className="flex shrink-0 items-center gap-1.5">
						<TrackerReleaseFiltersPopover
							filters={filters}
							opportunitiesOnly={opportunitiesOnly}
							setOpportunitiesOnly={setOpportunitiesOnly}
							hideAlreadyAdded={hideAlreadyAdded}
							setHideAlreadyAdded={setHideAlreadyAdded}
						/>
						<TrackerReleaseColumnsMenu
							columns={allColumns}
							hiddenColumns={hiddenColumns}
							onHiddenColumnsChange={setHiddenColumns}
						/>
					</div>
				}
				initialSort={initialSort}
				loading={(search.pending || checkingPages) && rows.length === 0}
				paginationActions={paginationActions}
				summary={moreAvailable ? (count) => <output>{loadedReleaseCount(count, releases.length)}</output> : undefined}
				emptyContent={emptyReleaseMessage({
					waitingForSearch,
					searchError: search.error,
					tagsFiltered: filters.active || filters.tmdb.invalid || hideAlreadyAdded,
					opportunitiesOnly,
				})}
			/>
		</>
	)
}

function isTrackerPattern(value: unknown): value is string {
	return typeof value === 'string' && (value === '' || value.startsWith('/'))
}

function isTrackerSelection(value: unknown): value is string[] | null {
	return value === null || (Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === 'string' && name.trim()))
}

function TrackerPicker({
	trackers,
	selected,
	onChange,
}: {
	trackers: string[]
	selected: string[]
	onChange: (selection: Selection) => void
}) {
	const label = selected.length === trackers.length ? 'All trackers' : `Trackers (${selected.length} selected)`
	return (
		<Dropdown>
			<DropdownTrigger>
				<Button
					type="button"
					variant="flat"
					className="max-md:min-h-11 max-md:min-w-0 max-md:justify-between"
					endContent={<IconCaretDownFilled width={16} aria-hidden="true" />}
				>
					{label}
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label="Trackers to search"
				selectionMode="multiple"
				closeOnSelect={false}
				disallowEmptySelection={true}
				selectedKeys={selected}
				onSelectionChange={onChange}
			>
				{trackers.map((tracker) => (
					<DropdownItem key={tracker} textValue={tracker} aria-label={tracker} startContent={<TrackerChip tracker={tracker} />}>
						{tracker}
					</DropdownItem>
				))}
			</DropdownMenu>
		</Dropdown>
	)
}

const releaseTableId: Record<TrackerTargetRef['kind'], string> = {
	movie: 'tracker-releases',
	show: 'show-tracker-releases',
	episode: 'tracker-releases',
	season: 'season-tracker-releases',
	'cross-seed': 'cross-seed-releases',
	folder: 'folder-tracker-releases',
	file: 'file-tracker-releases',
	torrent: 'torrent-tracker-releases',
}

function releaseResultKind(target: TrackerTargetRef): TrackerTargetRef['kind'] {
	if (target.kind === 'file' || target.kind === 'folder') {
		return target.root === 'movies' ? 'movie' : 'show'
	}
	return target.kind
}

const compactDrawerStyles = {
	base: 'max-md:h-full max-md:max-h-full max-md:rounded-none',
	closeButton: 'max-md:right-1 max-md:top-[max(0.25rem,env(safe-area-inset-top))] max-md:grid max-md:size-11 max-md:place-items-center',
	header: 'max-md:px-3 max-md:pb-2 max-md:pr-14 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]',
	label: 'max-md:line-clamp-2 [overflow-wrap:anywhere]',
	body: 'max-md:min-w-0 max-md:px-3 max-md:py-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]',
	previewFooter: 'max-md:flex-wrap max-md:px-3 max-md:pb-[max(1rem,env(safe-area-inset-bottom))]',
}
function initialTrackerLookup(query: string | undefined) {
	// The server can look up the original torrent by hash even when its name exceeds the explicit query limit.
	return query && query.length <= TRACKER_QUERY_MAX_LENGTH ? query : undefined
}

function TrackerContinuationControls({
	nextPages,
	loadingTracker,
	loadMore,
	checkingPages,
}: Pick<ReturnType<typeof useTrackerResultPages>, 'nextPages' | 'loadingTracker' | 'loadMore'> & { checkingPages: boolean }) {
	if (nextPages.length === 0) {
		return null
	}
	const status = loadingTracker ? `Loading more from ${loadingTracker}…` : checkingPages ? 'Checking tracker pages…' : ''
	return (
		<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 max-md:max-h-20 max-md:overflow-y-auto">
			{status && <output className="text-small text-default-600">{status}</output>}
			{nextPages.map((page) => (
				<Button
					key={page.id}
					size="sm"
					variant="flat"
					isLoading={loadingTracker === page.tracker}
					isDisabled={Boolean(loadingTracker && loadingTracker !== page.tracker)}
					onPress={() => loadMore(page)}
				>
					More from {page.tracker}
				</Button>
			))}
		</div>
	)
}

function useTrackerSearchOptions(target: TrackerTargetRef, enabled: boolean) {
	const [lookup, setLookup] = useState<{ options?: TrackerSearchOptions }>()
	useEffect(() => {
		if (!enabled) {
			return
		}
		const controller = new AbortController()
		requestLibraryMedia<TrackerSearchOptions>('tracker-search-options', controller.signal, 'POST', { target }).then(
			(options) => {
				if (!controller.signal.aborted) {
					setLookup(options?.criteria && Array.isArray(options.trackers) ? { options } : {})
				}
			},
			() => {
				if (!controller.signal.aborted) {
					setLookup({})
				}
			}
		)
		return () => controller.abort()
	}, [target, enabled])
	return { options: lookup?.options, checking: enabled && !lookup }
}

function useTrackerSources(tableId: string, availableTrackers: string[] | undefined) {
	const [savedTrackers, rememberTrackers] = useLibraryTablePreference(tableId, 'trackerSources', null, isTrackerSelection)
	const [selection, setSelection] = useState(savedTrackers)
	const initial = useRef(savedTrackers)
	const selected = availableTrackers?.filter((tracker) => selection === null || selection.includes(tracker))

	function change(next: Selection) {
		if (!availableTrackers) {
			return
		}
		const trackers = next === 'all' ? availableTrackers : availableTrackers.filter((tracker) => next.has(tracker))
		if (trackers.length > 0) {
			setSelection(trackers.length === availableTrackers.length ? null : trackers)
		}
	}

	function submit() {
		const trackers = availableTrackers && selected?.length === availableTrackers.length ? null : (selected ?? selection)
		setSelection(trackers)
		rememberTrackers(trackers)
		return trackers ?? undefined
	}

	return { initial, selected, change, submit, changed: selection !== savedTrackers }
}

function useTrackerQuery(tableId: string, initialQuery?: string, submitInitialQuery = false) {
	const [lookupQuery, setLookupQuery] = useState<string>()
	const [pattern, setPattern] = useLibraryTablePreference(tableId, 'trackerPattern', '', isTrackerPattern)
	const activePattern = initialQuery === undefined || lookupQuery !== undefined ? pattern : ''
	const defaultLookup = submitInitialQuery ? initialTrackerLookup(initialQuery) : undefined

	function change(value: string) {
		const nextPattern = value.startsWith('/') ? value : ''
		if (nextPattern !== pattern) {
			setPattern(nextPattern)
		}
		setLookupQuery(nextPattern ? '' : value)
	}

	return {
		value: activePattern || (lookupQuery ?? initialQuery ?? ''),
		submitted: (lookupQuery?.trim() ?? defaultLookup) || undefined,
		regex: compileSearchPattern(activePattern),
		regexQuery: activePattern,
		change,
	}
}

function useTrackerBackgroundPages(
	{
		loadMore,
		nextPage,
		nextIdPage,
		loadingTracker,
	}: Pick<ReturnType<typeof useTrackerResultPages>, 'loadMore' | 'nextPage' | 'nextIdPage' | 'loadingTracker'>,
	filtersActive: boolean,
	paused: boolean
) {
	const page = filtersActive ? nextPage : nextIdPage
	useEffect(() => {
		if (page && !(paused || loadingTracker)) {
			loadMore(page)
		}
	}, [page, paused, loadingTracker, loadMore])
	return Boolean(page && !paused)
}

function TrackerResults({
	target,
	label,
	initialQuery,
	hidden,
	onPreviewCrossSeed,
}: {
	target: TrackerTargetRef
	label: string
	initialQuery?: string
	hidden: boolean
	onPreviewCrossSeed?: ReleaseActions['onPreviewCrossSeed']
}) {
	const search = useProgressiveTrackerSearch()
	const downloads = useTrackerDownloads()
	const { run: searchRequest, detectedCriteria } = search
	const [criteriaDraft, setCriteriaDraft] = useState<TrackerCriteriaDraft | null>(null)
	const [lastCriteriaDraft, setLastCriteriaDraft] = useState<TrackerCriteriaDraft | null>(null)
	const crossSeed = target.kind === 'cross-seed'
	const manualSearch = target.kind === 'torrent'
	const { options: searchOptions, checking: checkingOptions } = useTrackerSearchOptions(target, manualSearch)
	const availableTrackers = search.availableTrackers ?? searchOptions?.trackers
	const sourceTorrent = search.data?.sourceTorrent ?? searchOptions?.sourceTorrent
	const tableId = releaseTableId[target.kind]
	const pages = useTrackerResultPages(search.data)
	const filters = useTrackerReleaseFilters(tableId, pages.releases)
	const {
		initial: initialTrackers,
		selected: selectedTrackers,
		change: changeTrackers,
		submit: submitTrackers,
		changed: trackerSelectionChanged,
	} = useTrackerSources(tableId, availableTrackers)
	const query = useTrackerQuery(tableId, manualSearch ? normalizeTorrentSearchPrefill(label) : initialQuery, manualSearch)
	const { regex } = query
	const waitingForSearch = manualSearch && !search.hasSearched
	const { invalid: invalidCriteria, criteria } = readTrackerCriteria(criteriaDraft)
	const canSearch = !(
		search.pending ||
		invalidCriteria ||
		selectedTrackers?.length === 0 ||
		(regex && !trackerSelectionChanged && !waitingForSearch && criteriaDraft === lastCriteriaDraft)
	)
	const checkingPages = useTrackerBackgroundPages(pages, filters.active, hidden || search.pending)
	const trackerStatus = (
		<TrackerSearchStatus
			sources={search.sources}
			releases={pages.releases}
			onRetry={(tracker) => search.retry(tracker, () => pages.resetTracker(tracker))}
		/>
	)

	const runSearch = useCallback(
		(trackers?: string[], query?: string, criteria?: TrackerSearchCriteria) => searchRequest({ target, query, trackers, criteria }),
		[target, searchRequest]
	)

	useEffect(() => {
		if (manualSearch) {
			return
		}
		let cancelled = false
		queueMicrotask(() => {
			if (!cancelled) {
				runSearch(initialTrackers.current ?? undefined)
			}
		})
		return () => {
			cancelled = true
		}
	}, [manualSearch, runSearch, initialTrackers])

	return (
		<div className={hidden ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col gap-2'}>
			<Form
				className="shrink-0 items-stretch"
				onSubmit={(event) => {
					event.preventDefault()
					if (!canSearch) {
						return
					}
					pages.reset()
					setLastCriteriaDraft(criteriaDraft)
					runSearch(submitTrackers(), query.submitted, criteria)
				}}
			>
				<div className="flex flex-wrap items-end gap-2 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-stretch">
					<Input
						aria-label="Tracker search query"
						placeholder="Search trackers"
						className="min-w-40 flex-1 max-md:col-span-2 max-md:min-w-0"
						classNames={{ input: 'max-md:text-base' }}
						isClearable={true}
						description={regex && 'Filtering loaded releases'}
						isInvalid={Boolean(regex?.error)}
						errorMessage={regex?.error}
						value={query.value}
						onValueChange={query.change}
					/>
					{availableTrackers && selectedTrackers && availableTrackers.length > 0 && (
						<TrackerPicker trackers={availableTrackers} selected={selectedTrackers} onChange={changeTrackers} />
					)}
					<Button
						type="submit"
						color="primary"
						className="max-md:col-start-2 max-md:min-h-11"
						isDisabled={!canSearch}
						isLoading={search.pending}
					>
						Search
					</Button>
				</div>
				{crossSeed ? (
					trackerStatus
				) : (
					<TrackerSearchCriteriaControls
						detected={detectedCriteria ?? searchOptions?.criteria ?? initialTrackerCriteria(target)}
						draft={criteriaDraft}
						onChange={setCriteriaDraft}
						trackerCriteria={search.data?.trackerCriteria ?? searchOptions?.trackerCriteria}
						pendingDetection={checkingOptions || (!manualSearch && search.pending && !detectedCriteria)}
						status={trackerStatus}
					/>
				)}
			</Form>
			<SourceTorrentSummary torrent={sourceTorrent} />
			{pages.errors.map(({ tracker, message }) => (
				<MediaError key={tracker} message={`${tracker} — ${message}`} />
			))}
			<TrackerReleaseTable
				kind={releaseResultKind(target)}
				tableId={tableId}
				waitingForSearch={waitingForSearch}
				checkingPages={checkingPages}
				paginationActions={<TrackerContinuationControls {...pages} checkingPages={checkingPages} />}
				moreAvailable={pages.nextPages.length > 0}
				search={search}
				releases={pages.releases}
				filters={filters}
				regex={regex}
				regexQuery={query.regexQuery}
				onPreviewCrossSeed={onPreviewCrossSeed}
				downloads={downloads}
			/>
		</div>
	)
}

export function TrackerSearchDialog({
	target,
	label,
	initialQuery,
	onClose,
}: SearchProps & { initialQuery?: string; onClose: () => void }) {
	const preview = useLibraryMediaAction<TorrentAddPreview>()
	const add = useLibraryMediaAction<TorrentAddOutcome>()
	const { data: previewData } = preview
	const [selection, setSelection] = useState<TrackerRelease>()
	const [addAttempted, setAddAttempted] = useState(false)
	const headingRef = useRef<HTMLSpanElement>(null)
	const crossSeed = target.kind === 'cross-seed'

	function selectRelease(release: TrackerRelease) {
		headingRef.current?.focus()
		setSelection(release)
		preview.run('add-previews', 'POST', { resultId: release.id })
	}

	function confirmAdd(previewId: string) {
		headingRef.current?.focus()
		setAddAttempted(true)
		add.run('adds', 'POST', { previewId })
	}

	function backToResults() {
		headingRef.current?.focus()
		setSelection(undefined)
		setAddAttempted(false)
		preview.reset()
		add.reset()
	}

	const canConfirm = previewData && !previewData.existing && (!add.data || add.data.status === 'pending')

	return (
		<Drawer
			isOpen={true}
			onClose={onClose}
			placement="bottom"
			classNames={{
				base: clsx('w-full max-h-[85%]', !selection && 'h-[85%]', compactDrawerStyles.base),
				closeButton: compactDrawerStyles.closeButton,
			}}
			scrollBehavior="inside"
			isDismissable={!add.pending}
			isKeyboardDismissDisabled={add.pending}
			hideCloseButton={add.pending}
		>
			<DrawerContent>
				<DrawerHeader
					className={clsx(
						'flex flex-col gap-1 border-b border-divider bg-gradient-to-r from-primary/10 to-transparent',
						compactDrawerStyles.header
					)}
				>
					<span tabIndex={-1} ref={headingRef} className="text-xl font-semibold tracking-tight outline-none md:text-2xl">
						{crossSeed ? (selection ? 'Review cross-seed' : 'Find cross-seed candidates') : 'Find torrents'}
					</span>
					<span className={clsx('text-small font-normal text-default-600', compactDrawerStyles.label)}>
						{target.kind === 'show' ? `${label} · Complete series` : label}
					</span>
				</DrawerHeader>
				<DrawerBody className={clsx('min-h-0', compactDrawerStyles.body)}>
					{selection && <CrossSeedDetails release={selection} preview={preview} add={add} />}
					<TrackerResults
						key={JSON.stringify(target)}
						target={target}
						label={label}
						initialQuery={initialQuery}
						hidden={Boolean(selection)}
						onPreviewCrossSeed={crossSeed ? selectRelease : undefined}
					/>
				</DrawerBody>
				{selection && (
					<DrawerFooter className={clsx('shrink-0', compactDrawerStyles.previewFooter)}>
						<Button variant="flat" onPress={backToResults} isDisabled={add.pending}>
							Back to results
						</Button>
						{preview.error && (
							<Button color="primary" onPress={() => selectRelease(selection)}>
								Retry preview
							</Button>
						)}
						{canConfirm && (
							<Button color="primary" isLoading={add.pending} onPress={() => confirmAdd(previewData.id)}>
								{addAttempted || previewData.confirmed ? 'Check status' : 'Recheck and seed'}
							</Button>
						)}
					</DrawerFooter>
				)}
			</DrawerContent>
		</Drawer>
	)
}

function CrossSeedDetails({
	release,
	preview,
	add,
}: {
	release: TrackerRelease
	preview: ReturnType<typeof useLibraryMediaAction<TorrentAddPreview>>
	add: ReturnType<typeof useLibraryMediaAction<TorrentAddOutcome>>
}) {
	return (
		<div className="flex flex-col gap-3">
			<p className="break-all font-medium">{release.name}</p>
			{preview.pending && <Spinner aria-label="Preparing cross-seed preview" size="sm" className="self-start" />}
			<MediaError message={preview.error ?? add.error} />
			{preview.data && <PreviewDetails preview={preview.data} savePath={add.data?.savePath} />}
			{add.data && <AddFeedback outcome={add.data} previewId={preview.data?.id} />}
		</div>
	)
}

function SavePath({ path }: { path: string }) {
	return (
		<dl className="text-small">
			<dt className="font-medium">Save path</dt>
			<dd className="break-all font-mono">{path}</dd>
		</dl>
	)
}

function PreviewDetails({ preview, savePath }: { preview: TorrentAddPreview; savePath?: string }) {
	return (
		<>
			{!preview.existing && (
				<p className="text-small text-default-600">
					qBittorrent will recheck the existing files in place and start seeding once every file passes.
				</p>
			)}
			<SavePath path={savePath ?? preview.savePath} />
			{preview.paths.length > 0 && (
				<Accordion isCompact={true} disableAnimation={true} className="rounded-medium border border-divider">
					<AccordionItem key="paths" title={`Torrent file paths (${preview.paths.length.toLocaleString()})`}>
						<ul className="max-h-40 list-inside list-disc space-y-1 overflow-auto break-all font-mono text-small">
							{preview.paths.map((path) => (
								<li key={path}>{path}</li>
							))}
						</ul>
					</AccordionItem>
				</Accordion>
			)}
			{preview.warnings.map((warning) => (
				<p key={warning} className="rounded-medium bg-warning-50 px-3 py-2 text-small text-warning-700">
					{warning}
				</p>
			))}
			{preview.existing && <output className="text-small text-default-600">This torrent is already in qBittorrent.</output>}
		</>
	)
}

function AddFeedback({ outcome, previewId }: { outcome: TorrentAddOutcome; previewId?: string }) {
	const jobId = outcome.id ?? (['pending', 'needs-review', 'stopped', 'failed'].includes(outcome.status) ? previewId : undefined)
	return (
		<>
			<output className="rounded-medium bg-default-100 px-3 py-2 text-small">{outcome.message}</output>
			{jobId && (
				<Link
					to={`/library/add-history?${new URLSearchParams({ job: jobId })}`}
					className="self-start text-small text-primary hover:underline"
				>
					Open Add history
				</Link>
			)}
		</>
	)
}

export function TrackerSearchButton({ target, label, className }: SearchProps & { className?: string }) {
	const [selection, setSelection] = useState<SearchProps>()
	const action = target.kind === 'cross-seed' ? 'Find candidates' : 'Find torrents'

	return (
		<>
			<Button
				size="sm"
				variant="flat"
				className={className}
				aria-label={`${action} for ${label}`}
				startContent={<IconSearch aria-hidden={true} size={16} />}
				onPress={() => setSelection({ target, label })}
			>
				{action}
			</Button>
			{selection && <TrackerSearchDialog {...selection} onClose={() => setSelection(undefined)} />}
		</>
	)
}
