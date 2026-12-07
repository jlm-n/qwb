import { useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useTrackerDownloads } from '@/hooks/useTrackerDownloads'
import { compileSearchPattern } from '@/lib/search'
import type {
	TorrentAddJob,
	TorrentAddOutcome,
	TorrentAddPreview,
	TrackerRelease,
	TrackerSearchResponse,
	TrackerTargetRef,
} from '@/types/library-acquisition'
import {
	Button,
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Input,
	type Selection,
	Spinner,
} from '@heroui/react'
import { IconCaretDownFilled, IconSearch } from '@tabler/icons-react'
import clsx from 'clsx'
import prettyBytes from 'pretty-bytes'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { type MediaColumn, MediaTable } from './MediaTable.tsx'
import { MediaError } from './mediaStatus.tsx'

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

const releaseColumns: MediaColumn<TrackerRelease>[] = [
	{
		key: 'name',
		label: 'Release',
		rowHeader: true,
		compact: { span: 'full' },
		sort: (release) => release.name,
		cell: (release) => (
			<span className="block font-medium [overflow-wrap:anywhere] max-md:leading-snug md:min-w-52 md:break-all">{release.name}</span>
		),
	},
	{
		key: 'tracker',
		label: 'Tracker',
		sort: (release) => release.tracker,
		cell: (release) => {
			const link = trackerLink(release.detailsUrl)
			const chip = <TrackerChip tracker={release.tracker} />
			return link ? (
				<a
					href={link.href}
					target="_blank"
					rel="noreferrer"
					aria-label={`View ${release.name} on ${release.tracker}`}
					className="whitespace-nowrap text-primary hover:underline"
				>
					{chip}
				</a>
			) : (
				chip
			)
		},
	},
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
	compact: { span: 'half', showLabel: true },
	sort: (row) => (row.sizeDifference === undefined ? null : Math.abs(row.sizeDifference)),
	cell: (row) => {
		const delta = row.sizeDifference
		if (delta === undefined) {
			return 'Unknown'
		}
		return (
			<span className="whitespace-nowrap" title={`${delta.toLocaleString()} bytes`}>
				{delta === 0 ? 'Exact size' : prettyBytes(delta, { signed: true })}
			</span>
		)
	},
}

interface SearchProps {
	target: TrackerTargetRef
	label: string
}

interface ReleaseActions {
	onPreview?: (release: TrackerRelease) => void
	downloads?: ReturnType<typeof useTrackerDownloads>
}

const downloadLabel: Record<TorrentAddOutcome['status'], string> = {
	added: 'Added stopped',
	existing: 'Already added',
	pending: 'Adding stopped',
	stopped: 'Stopped',
	'needs-review': 'Needs review',
	failed: 'Add failed',
	cancelled: 'Cancelled',
}
const downloadFailureStatuses = new Set<TorrentAddOutcome['status']>(['stopped', 'needs-review', 'failed'])

function ReleaseDownloadButton({
	release,
	downloads: { states, start, settle },
}: { release: TrackerRelease; downloads: ReturnType<typeof useTrackerDownloads> }) {
	const state = states.get(release.id)
	const outcome = state?.outcome
	const pendingId = outcome?.status === 'pending' ? outcome.id : undefined
	const { data: job, error } = useLibraryMedia<TorrentAddJob>(pendingId ? `add-jobs/${encodeURIComponent(pendingId)}` : null, 0, 2_000)
	const isLoading = Boolean(state?.requesting || pendingId)
	const label = outcome ? downloadLabel[outcome.status] : state?.error ? 'Retry download' : 'Download'
	const outcomeError = outcome && downloadFailureStatuses.has(outcome.status) ? outcome.message : undefined

	useEffect(() => {
		if (job && job.state !== 'pending') {
			settle(release.id, { id: job.id, status: job.state, hash: job.hash, savePath: job.savePath, message: job.message })
		}
	}, [job, release.id, settle])

	return (
		<div className="flex min-w-32 flex-col items-start gap-1 max-md:min-w-0 max-md:items-stretch">
			<Button
				aria-label={outcome ? `${label} for ${release.name}` : `${label} ${release.name} stopped`}
				aria-busy={isLoading}
				size="sm"
				className="max-md:min-h-11 max-md:whitespace-normal"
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

function releaseActionColumn(crossSeed: boolean, { onPreview, downloads }: ReleaseActions): MediaColumn<TrackerRelease> {
	const action = crossSeed ? 'Preview cross-seed for' : 'Preview download of'
	return {
		key: 'action',
		label: crossSeed ? 'Cross-seed' : 'Download',
		compact: { span: crossSeed ? 'half' : 'full' },
		cell: (row) => (
			<div className="flex flex-wrap items-start gap-2 max-md:flex-nowrap max-md:[&>*]:flex-1">
				{onPreview && (
					<Button
						aria-label={`${action} ${row.name}`}
						size="sm"
						variant="flat"
						className="max-md:min-h-11"
						onPress={() => onPreview(row)}
					>
						Preview
					</Button>
				)}
				{downloads && <ReleaseDownloadButton release={row} downloads={downloads} />}
			</div>
		),
	}
}

function TrackerReleaseTable({
	tableId,
	crossSeed,
	search,
	onPreview,
	downloads,
}: {
	tableId: string
	crossSeed: boolean
	search: { data?: TrackerSearchResponse; pending: boolean; error?: string }
} & ReleaseActions) {
	const columns = [...releaseColumns, ...(crossSeed ? [sizeDifferenceColumn] : [])]
	if (onPreview || downloads) {
		columns.push(releaseActionColumn(crossSeed, { onPreview, downloads }))
	}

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
				label="Tracker releases"
				columns={columns}
				rows={search.data?.releases ?? []}
				rowKey={(row) => row.id}
				searchLabel="Filter releases"
				searchFields={(row) => [row.name, row.tracker]}
				initialSort={
					crossSeed ? { column: 'size-difference', direction: 'ascending' } : { column: 'completed', direction: 'descending' }
				}
				loading={search.pending}
				emptyContent={search.error ? 'Tracker search unavailable.' : 'No releases found.'}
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
}
const previewKinds: readonly TrackerTargetRef['kind'][] = ['episode', 'cross-seed']
const compactDrawerStyles = {
	base: 'max-md:h-[100dvh] max-md:max-h-[100dvh] max-md:rounded-none',
	closeButton: 'max-md:right-1 max-md:top-[max(0.25rem,env(safe-area-inset-top))] max-md:grid max-md:size-11 max-md:place-items-center',
	header: 'max-md:px-3 max-md:pb-2 max-md:pr-14 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]',
	label: 'max-md:line-clamp-2 max-md:break-words [overflow-wrap:anywhere]',
	body: 'max-md:min-w-0 max-md:px-3 max-md:py-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]',
	previewFooter: 'max-md:flex-wrap max-md:px-3 max-md:pb-[max(1rem,env(safe-area-inset-bottom))]',
	resultsFooter: 'max-md:hidden',
}
type LoadedTrackerPage = { requestedId: string; data: TrackerSearchResponse }

function mergeTrackerPages(initial: TrackerSearchResponse | undefined, pages: LoadedTrackerPage[]) {
	const nextPages = new Map((initial?.more ?? []).map((entry) => [entry.id, entry]))
	const releases = new Map((initial?.releases ?? []).map((entry) => [entry.id, entry]))
	for (const { requestedId, data } of pages) {
		nextPages.delete(requestedId)
		for (const next of data.more ?? []) {
			nextPages.set(next.id, next)
		}
		for (const entry of data.releases) {
			releases.set(entry.id, entry)
		}
	}
	return { releases, nextPages }
}

function TrackerResults({
	target,
	hidden,
	onPreview,
}: {
	target: TrackerTargetRef
	hidden: boolean
	onPreview?: ReleaseActions['onPreview']
}) {
	const search = useLibraryMediaAction<TrackerSearchResponse>()
	const more = useLibraryMediaAction<TrackerSearchResponse>()
	const downloads = useTrackerDownloads()
	const [pages, setPages] = useState<LoadedTrackerPage[]>([])
	const [loadingTracker, setLoadingTracker] = useState<string>()
	const [lookupQuery, setLookupQuery] = useState('')
	const [availableTrackers, setAvailableTrackers] = useState<string[]>()
	const searchRequest = search.run
	const crossSeed = target.kind === 'cross-seed'
	const tableId = releaseTableId[target.kind]
	const [pattern, setPattern] = useLibraryTablePreference(tableId, 'trackerPattern', '', isTrackerPattern)
	const [savedTrackers, rememberTrackers] = useLibraryTablePreference(tableId, 'trackerSources', null, isTrackerSelection)
	const [trackerSelection, setTrackerSelection] = useState(savedTrackers)
	const initialTrackers = useRef(savedTrackers)
	const selectedTrackers = availableTrackers?.filter((tracker) => trackerSelection === null || trackerSelection.includes(tracker))
	const trackersToSearch = selectedTrackers?.length === availableTrackers?.length ? undefined : selectedTrackers
	const query = pattern || lookupQuery
	const regex = compileSearchPattern(query)
	const { nextPages, releases } = mergeTrackerPages(search.data, pages)
	const visible = [...releases.values()].filter((release) => !regex || regex.matches(release.name) || regex.matches(release.tracker))
	const trackerSelectionChanged = trackerSelection !== savedTrackers
	const canSearch = !(search.pending || more.pending || selectedTrackers?.length === 0 || (regex && !trackerSelectionChanged))

	const runSearch = useCallback(
		async (trackers?: string[], query?: string) => {
			const result = await searchRequest('tracker-search', 'POST', { target, query, trackers })
			if (result?.trackers) {
				setAvailableTrackers(result.trackers)
			}
		},
		[target, searchRequest]
	)

	function changeTrackers(selection: Selection) {
		if (!availableTrackers) {
			return
		}
		const selected = selection === 'all' ? availableTrackers : availableTrackers.filter((tracker) => selection.has(tracker))
		if (selected.length > 0) {
			setTrackerSelection(selected.length === availableTrackers.length ? null : selected)
		}
	}

	function changeQuery(value: string) {
		const nextPattern = value.startsWith('/') ? value : ''
		if (nextPattern !== pattern) {
			setPattern(nextPattern)
		}
		setLookupQuery(nextPattern ? '' : value)
	}

	async function loadMore(tracker: string, id: string) {
		if (loadingTracker) {
			return
		}
		setLoadingTracker(tracker)
		const data = await more.run('tracker-search', 'POST', { continuationId: id })
		if (data) {
			setPages((current) => [...current, { requestedId: id, data }])
		}
		setLoadingTracker(undefined)
	}

	useEffect(() => {
		let cancelled = false
		queueMicrotask(() => {
			if (!cancelled) {
				runSearch(initialTrackers.current ?? undefined)
			}
		})
		return () => {
			cancelled = true
		}
	}, [runSearch])

	return (
		<div className={hidden ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 max-md:gap-2'}>
			<form
				className="flex shrink-0 flex-wrap items-end gap-2 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-stretch"
				onSubmit={(event) => {
					event.preventDefault()
					if (!canSearch) {
						return
					}
					setPages([])
					more.reset()
					const selection = trackersToSearch ?? (availableTrackers ? null : trackerSelection)
					setTrackerSelection(selection)
					rememberTrackers(selection)
					runSearch(selection ?? undefined, regex ? undefined : query.trim() || undefined)
				}}
			>
				<Input
					label="Tracker search query"
					placeholder="Optional release name"
					className="min-w-40 flex-1 max-md:col-span-2 max-md:min-w-0"
					classNames={{ input: 'max-md:text-base' }}
					isClearable={true}
					description={regex && 'Filtering loaded releases'}
					isInvalid={Boolean(regex?.error)}
					errorMessage={regex?.error}
					value={query}
					onValueChange={changeQuery}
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
			</form>
			<MediaError message={more.error} />
			{nextPages.size > 0 && (
				<div className="flex shrink-0 flex-wrap gap-2 max-md:max-h-20 max-md:overflow-y-auto">
					{[...nextPages.values()].map(({ tracker, id }) => (
						<Button
							key={id}
							size="sm"
							variant="flat"
							isLoading={loadingTracker === tracker}
							isDisabled={more.pending && loadingTracker !== tracker}
							onPress={() => loadMore(tracker, id)}
						>
							More from {tracker}
						</Button>
					))}
				</div>
			)}
			<TrackerReleaseTable
				tableId={tableId}
				crossSeed={crossSeed}
				search={{ ...search, data: search.data && { ...search.data, releases: visible } }}
				onPreview={onPreview}
				downloads={crossSeed ? undefined : downloads}
			/>
		</div>
	)
}

export function TrackerSearchDialog({ target, label, onClose }: SearchProps & { onClose: () => void }) {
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
	const headings = crossSeed
		? { results: 'Find cross-seed candidates', preview: 'Review cross-seed' }
		: { results: 'Find torrents', preview: 'Preview download' }
	const confirmLabel = crossSeed ? 'Recheck and seed' : 'Add stopped'

	return (
		<Drawer
			isOpen={true}
			onClose={onClose}
			placement="bottom"
			classNames={{
				base: clsx('w-full max-h-[85dvh]', !selection && 'h-[85dvh]', compactDrawerStyles.base),
				closeButton: compactDrawerStyles.closeButton,
			}}
			scrollBehavior="inside"
			isDismissable={!add.pending}
			isKeyboardDismissDisabled={add.pending}
			hideCloseButton={add.pending}
		>
			<DrawerContent>
				<DrawerHeader className={clsx('flex flex-col gap-1', compactDrawerStyles.header)}>
					<span tabIndex={-1} ref={headingRef} className="outline-none">
						{headings[selection ? 'preview' : 'results']}
					</span>
					<span className={clsx('break-all text-small font-normal text-default-600', compactDrawerStyles.label)}>
						{target.kind === 'show' ? `${label} · Complete series` : label}
					</span>
				</DrawerHeader>
				<DrawerBody className={clsx('min-h-0', compactDrawerStyles.body)}>
					{selection && <ReleaseDetails release={selection} crossSeed={crossSeed} preview={preview} add={add} />}
					<TrackerResults
						key={JSON.stringify(target)}
						target={target}
						hidden={Boolean(selection)}
						onPreview={previewKinds.includes(target.kind) ? selectRelease : undefined}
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
							{addAttempted || previewData.confirmed ? 'Check status' : confirmLabel}
						</Button>
					)}
				</DrawerFooter>
			</DrawerContent>
		</Drawer>
	)
}

function ReleaseDetails({
	release,
	crossSeed,
	preview,
	add,
}: {
	release: TrackerRelease
	crossSeed: boolean
	preview: ReturnType<typeof useLibraryMediaAction<TorrentAddPreview>>
	add: ReturnType<typeof useLibraryMediaAction<TorrentAddOutcome>>
}) {
	return (
		<div className="flex flex-col gap-3">
			<p className="break-all font-medium">{release.name}</p>
			{preview.pending && <Spinner aria-label="Preparing download preview" size="sm" className="self-start" />}
			<MediaError message={preview.error ?? add.error} />
			{preview.data && <PreviewDetails crossSeed={crossSeed} preview={preview.data} savePath={add.data?.savePath} />}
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

function PreviewDetails({ crossSeed, preview, savePath }: { crossSeed: boolean; preview: TorrentAddPreview; savePath?: string }) {
	return (
		<>
			{!preview.existing && (
				<p className="text-small text-default-600">
					{crossSeed
						? 'qBittorrent will recheck the existing files in place and start seeding once every file passes.'
						: 'Review the save path and the files in this release. Adding it leaves the torrent stopped in qBittorrent.'}
				</p>
			)}
			<SavePath path={savePath ?? preview.savePath} />
			{preview.paths.length > 0 && (
				<details className="rounded-medium border border-divider px-3 py-2 text-small">
					<summary className="cursor-pointer">Torrent file paths ({preview.paths.length.toLocaleString()})</summary>
					<ul className="mt-2 max-h-40 list-inside list-disc space-y-1 overflow-auto break-all font-mono">
						{preview.paths.map((path) => (
							<li key={path}>{path}</li>
						))}
					</ul>
				</details>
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
