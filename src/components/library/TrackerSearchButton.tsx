import { requestLibraryMedia, useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useMobileLayout } from '@/hooks/useMobileLayout'
import { useTrackerDownloads } from '@/hooks/useTrackerDownloads'
import { useTrackerResultPages } from '@/hooks/useTrackerResultPages'
import { compileSearchPattern, normalizeTorrentSearchPrefill } from '@/lib/search'
import {
	crossSeedOpportunityIds,
	trackerReleaseCodecs,
	trackerReleaseGroup,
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
	type TrackerSearchCriteria,
	type TrackerSearchOptions,
	type TrackerSearchResponse,
	type TrackerTargetRef,
} from '@/types/library-acquisition'
import {
	Accordion,
	AccordionItem,
	Button,
	Checkbox,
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
import { IconAdjustmentsHorizontal, IconArrowLeft, IconArrowUp, IconCaretDownFilled, IconPlus, IconSearch } from '@tabler/icons-react'
import clsx from 'clsx'
import prettyBytes from 'pretty-bytes'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { type MediaColumn, MediaTable } from './MediaTable.tsx'
import { type ReleaseTag, ReleaseTagChip } from './ReleaseTagChip.tsx'
import {
	type TrackerCriteriaDraft,
	TrackerSearchCriteriaControls,
	initialTrackerCriteria,
	readTrackerCriteria,
} from './TrackerSearchCriteriaControls.tsx'
import { MediaError } from './mediaStatus.tsx'
import { codecLabels, releaseTypeLabels, useTrackerReleaseFilters, videoFormatLabels } from './trackerReleaseFilters.tsx'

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

function releaseTags(name: string): ReleaseTag[] {
	const resolution = trackerReleaseResolution(name)
	const type = trackerReleaseType(name)
	const tags: ReleaseTag[] = [{ filter: 'resolution', key: resolution, label: resolution === 'other' ? 'Other' : resolution }]
	for (const codec of trackerReleaseCodecs(name)) {
		tags.push({ filter: 'codec', key: codec, label: codecLabels[codec] })
	}
	if (type) {
		tags.push({ filter: 'type', key: type, label: releaseTypeLabels[type] })
	}
	for (const format of trackerReleaseVideoFormats(name)) {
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

function ReleaseTags({ name, filters }: { name: string; filters: ReleaseTagSelection }) {
	return (
		<div className="flex flex-nowrap gap-1 whitespace-nowrap max-xl:-m-1 max-xl:overflow-x-auto max-xl:p-1 lg:w-max lg:max-xl:max-w-36">
			{releaseTags(name).map((tag) => (
				<ReleaseTagButton key={tag.key} tag={tag} filters={filters} />
			))}
		</div>
	)
}

function releaseSearchFields({ name, tracker }: TrackerRelease) {
	return [
		name,
		tracker,
		trackerReleaseGroup(name) ?? '',
		...releaseTags(name).flatMap(({ filter, key, label }) => {
			if (key === 'dolby-vision') {
				return [label, 'Dolby Vision']
			}
			return filter === 'resolution' ? key : label
		}),
	]
}

function releaseColumns(filters: ReleaseTagSelection): MediaColumn<TrackerRelease>[] {
	return [
		{
			key: 'name',
			label: 'Release',
			rowHeader: true,
			compact: { span: 'full' },
			sort: (release) => release.name,
			cell: ({ name }) => (
				<span className="block font-medium max-md:leading-snug lg:w-0 lg:min-w-full lg:truncate" title={name}>
					{name}
				</span>
			),
		},
		{
			key: 'tags',
			label: 'Tags',
			compact: { span: 'three-quarters' },
			sort: (release) =>
				releaseTags(release.name)
					.map(({ label }) => label)
					.join(' '),
			cell: (release) => <ReleaseTags name={release.name} filters={filters} />,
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
		...releaseMetricColumns,
	]
}

const releaseMetricColumns: MediaColumn<TrackerRelease>[] = [
	{
		key: 'size',
		label: 'Size',
		compact: { showLabel: true },
		sort: (release) => release.size,
		cell: (release) => (release.size === null ? '—' : prettyBytes(release.size)),
	},
	{
		key: 'seeders',
		label: 'Seeders',
		compact: { showLabel: true },
		sort: (release) => release.seeders,
		cell: (release) => release.seeders ?? '—',
	},
	{
		key: 'completed',
		label: 'Completed',
		compact: { showLabel: true },
		sort: (release) => release.completed,
		cell: (release) => release.completed ?? '—',
	},
]

const sizeDifferenceColumn: MediaColumn<TrackerRelease> = {
	key: 'size-difference',
	label: 'Size difference',
	compact: { showLabel: true },
	sort: (row) => (row.sizeDifference === undefined ? null : Math.abs(row.sizeDifference)),
	cell: (row) => {
		const delta = row.sizeDifference
		if (delta === undefined) {
			return 'Unknown'
		}
		return <span title={`${delta.toLocaleString()} bytes`}>{delta === 0 ? 'Exact size' : prettyBytes(delta, { signed: true })}</span>
	},
}

const trackerColumn: MediaColumn<TrackerRelease> = {
	key: 'tracker',
	label: 'Tracker',
	compact: { span: 'half' },
	sort: (release) => release.tracker,
	cell: (release) => {
		const link = trackerLink(release.detailsUrl)
		const chip = <TrackerChip tracker={release.tracker} />
		return link ? (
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
	},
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
	existing: 'Already added',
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
	const label = outcome ? addStoppedLabels[outcome.status] : state?.error ? 'Retry add' : 'Add stopped'
	const outcomeError = outcome && addFailureStatuses.has(outcome.status) ? outcome.message : undefined

	useEffect(() => {
		if (job && job.state !== 'pending') {
			settle(release.id, { id: job.id, status: job.state, hash: job.hash, savePath: job.savePath, message: job.message })
		}
	}, [job, release.id, settle])

	return (
		<div className="flex min-w-32 flex-col items-start gap-1 max-lg:min-w-0 max-lg:items-stretch">
			<Button
				aria-label={outcome ? `${label} for ${release.name}` : `${label}: ${release.name}`}
				aria-busy={isLoading}
				size="sm"
				className="max-md:min-h-11 max-md:whitespace-normal"
				startContent={<IconPlus size={16} aria-hidden={true} />}
				color="primary"
				isLoading={isLoading}
				isDisabled={Boolean(outcome)}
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

function CompactRelease({
	release,
	filters,
	action,
	showSizeDifference,
}: {
	release: TrackerRelease
	filters: ReleaseTagSelection
	action: MediaColumn<TrackerRelease>
	showSizeDifference: boolean
}) {
	const { name } = release
	const group = trackerReleaseGroup(name)
	return (
		<div className="space-y-2 p-1">
			<p className="font-semibold leading-snug [overflow-wrap:anywhere]">{name}</p>
			<div className="flex flex-nowrap gap-1 overflow-x-auto py-0.5">
				{releaseTags(name).map((tag) => (
					<ReleaseTagButton key={tag.key} tag={tag} filters={filters} />
				))}
				{group && <ReleaseTagButton tag={{ filter: 'group', key: group.toLowerCase(), label: group }} filters={filters} />}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-2 text-tiny text-default-600">
					{trackerColumn.cell(release)}
					{release.size !== null && <span>{prettyBytes(release.size)}</span>}
					{release.seeders !== null && (
						<span className="inline-flex items-center gap-0.5" aria-label={`${release.seeders} seeders`}>
							<IconArrowUp size={13} aria-hidden={true} /> {release.seeders}
						</span>
					)}
					{showSizeDifference && sizeDifferenceColumn.cell(release)}
				</div>
				{action.cell(release)}
			</div>
		</div>
	)
}

function MobileReleaseFilters({
	filters,
	opportunitiesOnly,
	setOpportunitiesOnly,
}: {
	filters: ReturnType<typeof useTrackerReleaseFilters>
	opportunitiesOnly: boolean
	setOpportunitiesOnly: (next: boolean) => void
}) {
	const [open, setOpen] = useState(false)
	const activeCount = Object.values(filters.selected).reduce((sum, items) => sum + items.length, Number(opportunitiesOnly))
	return (
		<>
			<Button
				size="sm"
				variant="bordered"
				className="min-h-11"
				startContent={<IconAdjustmentsHorizontal size={17} aria-hidden={true} />}
				onPress={() => setOpen(true)}
			>
				{activeCount > 0 ? `Filters (${activeCount})` : 'Filters'}
			</Button>
			{open && (
				<Drawer
					isOpen={open}
					onClose={() => setOpen(false)}
					placement="bottom"
					scrollBehavior="inside"
					classNames={{ base: 'qwb-sheet max-h-[85dvh]', closeButton: 'size-11' }}
				>
					<DrawerContent>
						<DrawerHeader className="qwb-sheet-header pr-14">Filter releases</DrawerHeader>
						<DrawerBody className="gap-4 px-4 py-3">
							{filters.groups
								.filter(({ options }) => options.length > 0)
								.map(({ filter, label, options }) => (
									<fieldset key={filter} className="min-w-0 space-y-2">
										<legend className="font-semibold">{label}</legend>
										<div className="flex flex-wrap gap-1.5">
											{options.map(({ key, label }) => (
												<ReleaseTagButton key={key} tag={{ filter, key, label }} filters={filters} />
											))}
										</div>
									</fieldset>
								))}
							<Checkbox isSelected={opportunitiesOnly} onValueChange={setOpportunitiesOnly}>
								Cross-seed opportunities
							</Checkbox>
						</DrawerBody>
						<DrawerFooter className="items-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
							{filters.active && (
								<Button variant="light" onPress={filters.clear}>
									Clear tags
								</Button>
							)}
							<Button color="primary" className="min-h-11 flex-1" onPress={() => setOpen(false)}>
								Show results
							</Button>
						</DrawerFooter>
					</DrawerContent>
				</Drawer>
			)}
		</>
	)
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

function TrackerReleaseTable({
	kind,
	tableId,
	waitingForSearch,
	checkingPages,
	search,
	releases,
	filters,
	regex,
	onPreviewCrossSeed,
	downloads,
}: {
	kind: TrackerTargetRef['kind']
	tableId: string
	waitingForSearch: boolean
	checkingPages: boolean
	search: { data?: TrackerSearchResponse; pending: boolean; error?: string }
	releases: TrackerRelease[]
	filters: ReturnType<typeof useTrackerReleaseFilters>
	regex: ReturnType<typeof compileSearchPattern>
} & ReleaseActions) {
	const crossSeed = kind === 'cross-seed'
	const mobile = useMobileLayout()
	const showSizeDifference = crossSeed || kind === 'torrent'
	const [opportunitiesOnly, setOpportunitiesOnly] = useLibraryTablePreference<boolean>(
		tableId,
		'crossSeedOpportunities',
		false,
		(value): value is boolean => typeof value === 'boolean'
	)
	// Find counterparts across all loaded pages before applying the display filters.
	const opportunities = opportunitiesOnly
		? crossSeedOpportunityIds(releases, crossSeed ? search.data?.targetLabel : undefined)
		: undefined
	const rows = releases.filter(
		(release) =>
			(!opportunities || opportunities.has(release.id)) &&
			filters.matches(release) &&
			(!regex || releaseSearchFields(release).some(regex.matches))
	)
	const action = releaseActionColumn({ onPreviewCrossSeed, downloads })
	const columns = [...releaseColumns(filters), ...(showSizeDifference ? [sizeDifferenceColumn] : []), trackerColumn, action]

	return (
		<>
			<MediaError message={search.error} />
			{search.data?.errors.map((error) => (
				<MediaError key={error.tracker} message={`${error.tracker} — ${error.message}`} />
			))}
			<MediaTable
				key={tableId}
				tableId={tableId}
				compactCards={true}
				fillViewport={true}
				fillColumn="name"
				label="Tracker releases"
				columns={columns}
				renderCompactRow={(release) => (
					<CompactRelease release={release} filters={filters} action={action} showSizeDifference={showSizeDifference} />
				)}
				rows={rows}
				rowKey={(row) => row.id}
				pageResetKey={JSON.stringify([filters.selected, opportunitiesOnly, search.data?.traceId])}
				searchLabel="Filter releases"
				searchFields={releaseSearchFields}
				controls={
					mobile ? (
						<MobileReleaseFilters
							filters={filters}
							opportunitiesOnly={opportunitiesOnly}
							setOpportunitiesOnly={setOpportunitiesOnly}
						/>
					) : (
						<div className="flex min-w-0 flex-wrap items-center gap-2">
							{filters.controls}
							<Checkbox size="sm" isSelected={opportunitiesOnly} onValueChange={setOpportunitiesOnly}>
								Cross-seed opportunities
							</Checkbox>
						</div>
					)
				}
				initialSort={
					crossSeed ? { column: 'size-difference', direction: 'ascending' } : { column: 'completed', direction: 'descending' }
				}
				loading={search.pending || (checkingPages && rows.length === 0)}
				emptyContent={emptyReleaseMessage({
					waitingForSearch,
					searchError: search.error,
					tagsFiltered: filters.active,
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
		<Dropdown classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					type="button"
					variant="flat"
					className="qwb-glass-control max-md:min-h-11 max-md:min-w-0 max-md:justify-between"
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
const compactDrawerStyles = {
	base: 'max-md:h-[100dvh] max-md:max-h-[100dvh] max-md:rounded-none',
	closeButton: 'max-md:right-1 max-md:top-[max(0.25rem,env(safe-area-inset-top))] max-md:grid max-md:size-11 max-md:place-items-center',
	header: 'max-md:px-3 max-md:pb-2 max-md:pr-14 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]',
	label: 'max-md:line-clamp-2 max-md:break-words [overflow-wrap:anywhere]',
	body: 'max-md:min-w-0 max-md:px-3 max-md:py-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]',
	previewFooter: 'max-md:flex-wrap max-md:px-3 max-md:pb-[max(1rem,env(safe-area-inset-bottom))]',
	resultsFooter: 'max-md:hidden',
}
function initialTrackerLookup(query: string | undefined) {
	// The server can look up the original torrent by hash even when its name exceeds the explicit query limit.
	return query && query.length <= TRACKER_QUERY_MAX_LENGTH ? query : undefined
}

function TrackerContinuationControls({
	nextPages,
	loadingTracker,
	errors,
	loadMore,
	checkingPages,
}: Pick<ReturnType<typeof useTrackerResultPages>, 'nextPages' | 'loadingTracker' | 'errors' | 'loadMore'> & { checkingPages: boolean }) {
	return (
		<>
			{checkingPages && <output className="shrink-0 text-small text-default-600">Checking remaining tracker pages…</output>}
			{errors.map(({ tracker, message }) => (
				<MediaError key={tracker} message={`${tracker} — ${message}`} />
			))}
			{nextPages.length > 0 && (
				<div className="flex shrink-0 flex-wrap gap-2 max-md:max-h-20 max-md:overflow-y-auto">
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
			)}
		</>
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

function useTrackerQuery(tableId: string, sourceName?: string) {
	const [lookupQuery, setLookupQuery] = useState<string>()
	const [pattern, setPattern] = useLibraryTablePreference(tableId, 'trackerPattern', '', isTrackerPattern)
	const initialQuery = sourceName === undefined ? undefined : normalizeTorrentSearchPrefill(sourceName)
	const activePattern = initialQuery === undefined || lookupQuery !== undefined ? pattern : ''

	function change(value: string) {
		const nextPattern = value.startsWith('/') ? value : ''
		if (nextPattern !== pattern) {
			setPattern(nextPattern)
		}
		setLookupQuery(nextPattern ? '' : value)
	}

	return {
		value: activePattern || (lookupQuery ?? initialQuery ?? ''),
		submitted: lookupQuery === undefined ? initialTrackerLookup(initialQuery) : lookupQuery.trim() || undefined,
		regex: compileSearchPattern(activePattern),
		change,
	}
}

function TrackerResults({
	target,
	label,
	hidden,
	onPreviewCrossSeed,
}: {
	target: TrackerTargetRef
	label: string
	hidden: boolean
	onPreviewCrossSeed?: ReleaseActions['onPreviewCrossSeed']
}) {
	const search = useLibraryMediaAction<TrackerSearchResponse>()
	const downloads = useTrackerDownloads()
	const [resultTrackers, setResultTrackers] = useState<string[]>()
	const [detectedCriteria, setDetectedCriteria] = useState<TrackerSearchCriteria>()
	const [criteriaDraft, setCriteriaDraft] = useState<TrackerCriteriaDraft | null>(null)
	const [lastCriteriaDraft, setLastCriteriaDraft] = useState<TrackerCriteriaDraft | null>(null)
	const searchRequest = search.run
	const crossSeed = target.kind === 'cross-seed'
	const manualSearch = target.kind === 'torrent'
	const { options: searchOptions, checking: checkingOptions } = useTrackerSearchOptions(target, manualSearch)
	const availableTrackers = resultTrackers ?? searchOptions?.trackers
	const tableId = releaseTableId[target.kind]
	const pages = useTrackerResultPages(search.data)
	const { loadNext, hasMoreToLoad, loadingTracker } = pages
	const filters = useTrackerReleaseFilters(tableId, pages.releases)
	const {
		initial: initialTrackers,
		selected: selectedTrackers,
		change: changeTrackers,
		submit: submitTrackers,
		changed: trackerSelectionChanged,
	} = useTrackerSources(tableId, availableTrackers)
	const query = useTrackerQuery(tableId, manualSearch ? label : undefined)
	const { regex } = query
	const waitingForSearch = manualSearch && !search.pending && !search.data && !search.error
	const { invalid: invalidCriteria, criteria } = readTrackerCriteria(criteriaDraft)
	const canSearch = !(
		search.pending ||
		invalidCriteria ||
		selectedTrackers?.length === 0 ||
		(regex && !trackerSelectionChanged && !waitingForSearch && criteriaDraft === lastCriteriaDraft)
	)
	const checkingPages = filters.active && hasMoreToLoad && !hidden && !search.pending

	const runSearch = useCallback(
		async (trackers?: string[], query?: string, criteria?: TrackerSearchCriteria) => {
			const result = await searchRequest('tracker-search', 'POST', { target, query, trackers, criteria })
			if (result?.trackers) {
				setResultTrackers(result.trackers)
			}
			if (!criteria && result?.criteria) {
				setDetectedCriteria(result.criteria)
			}
		},
		[target, searchRequest]
	)

	useEffect(() => {
		if (checkingPages && !loadingTracker) {
			loadNext()
		}
	}, [checkingPages, loadingTracker, loadNext])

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
		<div className={hidden ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 max-md:gap-2'}>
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
						label="Tracker search query"
						placeholder="Optional release name"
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
						startContent={<IconSearch size={17} aria-hidden={true} />}
						isDisabled={!canSearch}
						isLoading={search.pending}
					>
						Search
					</Button>
				</div>
				{!crossSeed && (
					<TrackerSearchCriteriaControls
						detected={detectedCriteria ?? searchOptions?.criteria ?? initialTrackerCriteria(target)}
						draft={criteriaDraft}
						onChange={setCriteriaDraft}
						trackerCriteria={search.data?.trackerCriteria ?? searchOptions?.trackerCriteria}
						pendingDetection={checkingOptions || (!manualSearch && search.pending && !detectedCriteria)}
					/>
				)}
			</Form>
			<TrackerContinuationControls {...pages} checkingPages={checkingPages} />
			<TrackerReleaseTable
				kind={target.kind}
				tableId={tableId}
				waitingForSearch={waitingForSearch}
				checkingPages={checkingPages}
				search={search}
				releases={pages.releases}
				filters={filters}
				regex={regex}
				onPreviewCrossSeed={onPreviewCrossSeed}
				downloads={downloads}
			/>
		</div>
	)
}

function TrackerDrawerHeading({
	mobile,
	kind,
	review,
	label,
	pending,
	headingRef,
	onClose,
}: {
	mobile: boolean
	kind: TrackerTargetRef['kind']
	review: boolean
	label: string
	pending: boolean
	headingRef: RefObject<HTMLSpanElement>
	onClose: () => void
}) {
	const title =
		kind === 'cross-seed'
			? review
				? 'Review cross-seed'
				: 'Find cross-seed candidates'
			: mobile && kind === 'torrent'
				? 'Find alternatives'
				: 'Find torrents'
	return (
		<DrawerHeader className={clsx('qwb-sheet-header flex items-center gap-2', compactDrawerStyles.header, mobile && 'max-md:pr-3')}>
			{mobile && (
				<Button
					aria-label="Close tracker search"
					variant="bordered"
					isIconOnly={true}
					isDisabled={pending}
					className="size-11 shrink-0"
					onPress={onClose}
				>
					<IconArrowLeft size={20} aria-hidden={true} />
				</Button>
			)}
			<div className="grid min-w-0 gap-1">
				<span tabIndex={-1} ref={headingRef} className={clsx('outline-none', mobile && 'text-2xl font-bold tracking-tight')}>
					{title}
				</span>
				<span className={clsx('break-all text-small font-normal text-default-600', compactDrawerStyles.label)}>
					{kind === 'show' ? `${label} · Complete series` : label}
				</span>
			</div>
		</DrawerHeader>
	)
}

export function TrackerSearchDialog({ target, label, onClose }: SearchProps & { onClose: () => void }) {
	const preview = useLibraryMediaAction<TorrentAddPreview>()
	const add = useLibraryMediaAction<TorrentAddOutcome>()
	const { data: previewData } = preview
	const [selection, setSelection] = useState<TrackerRelease>()
	const [addAttempted, setAddAttempted] = useState(false)
	const headingRef = useRef<HTMLSpanElement>(null)
	const mobile = useMobileLayout()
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
				base: clsx('qwb-sheet w-full max-h-[85dvh]', !selection && 'h-[85dvh]', compactDrawerStyles.base),
				closeButton: compactDrawerStyles.closeButton,
			}}
			scrollBehavior="inside"
			isDismissable={!add.pending}
			isKeyboardDismissDisabled={add.pending}
			hideCloseButton={add.pending || mobile}
		>
			<DrawerContent>
				<TrackerDrawerHeading
					mobile={mobile}
					kind={target.kind}
					review={Boolean(selection)}
					label={label}
					pending={add.pending}
					headingRef={headingRef}
					onClose={onClose}
				/>
				<DrawerBody className={clsx('min-h-0', compactDrawerStyles.body)}>
					{selection && <CrossSeedDetails release={selection} preview={preview} add={add} />}
					<TrackerResults
						key={JSON.stringify(target)}
						target={target}
						label={label}
						hidden={Boolean(selection)}
						onPreviewCrossSeed={crossSeed ? selectRelease : undefined}
					/>
				</DrawerBody>
				<DrawerFooter
					className={clsx('shrink-0', selection ? compactDrawerStyles.previewFooter : compactDrawerStyles.resultsFooter)}
				>
					{selection ? (
						<Button variant="flat" onPress={backToResults} isDisabled={add.pending}>
							Back to results
						</Button>
					) : (
						<Button variant="flat" onPress={onClose}>
							Close
						</Button>
					)}
					{selection && preview.error && (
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

export function TrackerSearchButton({ target, label, className, buttonLabel }: SearchProps & { className?: string; buttonLabel?: string }) {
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
				{buttonLabel ?? action}
			</Button>
			{selection && <TrackerSearchDialog {...selection} onClose={() => setSelection(undefined)} />}
		</>
	)
}
