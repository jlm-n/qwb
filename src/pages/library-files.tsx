import { getLibraryFolders } from '@/api/libraryInventory'
import { SearchInput } from '@/components/layout/SearchInput'
import { FolderDeleteDialog, folderLocation } from '@/components/library/FolderDeleteDialog'
import { LibraryTablePage, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { ScopedMediaInfoProgress, useScopedMediaInfoRefresh } from '@/components/library/ScopedMediaInfoRefresh'
import { TableDisclosureButton } from '@/components/library/TableDisclosureButton'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import {
	FileAssociation,
	FileAssociationStatus,
	FolderChildControls,
	FolderFileName,
	folderTreeIndent,
} from '@/components/library/folderTreeCells'
import { MediaError } from '@/components/library/mediaStatus'
import { type FolderTreeRow, folderTreeRowKey, useLibraryFolderTree } from '@/hooks/useLibraryFolderTree'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useTablePageSize } from '@/hooks/useTablePageSize'
import { libraryScanCounts, libraryScanDetail, libraryScanPhaseLabels } from '@/lib/libraryRefresh'
import type { TrackerTargetRef } from '@/types/library-acquisition'
import type { LibraryFolderRef } from '@/types/library-folder-actions'
import type {
	LibraryAssociation,
	LibraryFileSort,
	LibraryFolder,
	LibraryFolderFilters,
	LibraryFolderPage,
	LibraryStatus,
} from '@/types/library-inventory'
import type { MediaInfoFilesScope } from '@/types/media-info'
import {
	Accordion,
	AccordionItem,
	Button,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Progress,
	Select,
	SelectItem,
	type Selection,
	type SortDescriptor,
} from '@heroui/react'
import { IconChevronDown, IconFileInfo, IconFolder, IconFolderOpen, IconTrash, IconX } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useDebounce } from 'use-debounce'

const FILES_TABLE_ID = 'files'
const MAX_SEARCH_LENGTH = 200
const noFolders: LibraryFolder[] = []
const noSelectedRows: ReadonlySet<string | number> = new Set()
const FILTERS: Record<LibraryFolderFilters['association'], string> = {
	all: 'Any association',
	linked: 'Linked',
	unassociated: 'Unassociated',
	unknown: 'Unknown',
	mixed: 'Mixed',
}
const FOLDERS: Record<LibraryFolderFilters['root'], string> = { all: 'All roots', tvshows: 'TV shows', movies: 'Movies' }
const FILE_TYPES: Record<LibraryFolderFilters['type'], string> = {
	all: 'All file types',
	video: 'Video',
	subtitle: 'Subtitles',
	other: 'Other',
}
const ASSOCIATION_STATUSES: LibraryAssociation[] = ['linked', 'unassociated', 'unknown']
const FILE_SORT_COLUMNS: readonly LibraryFileSort[] = ['path', 'size', 'modified', 'association']
const INITIAL_SORT: SortDescriptor = { column: 'path', direction: 'ascending' }
const modifiedAtFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function hasFilter<Filter extends string>(options: Record<Filter, string>, value: unknown): value is Filter {
	return typeof value === 'string' && Object.prototype.hasOwnProperty.call(options, value)
}

function isFileSearch(value: unknown): value is string {
	return typeof value === 'string' && value.length <= MAX_SEARCH_LENGTH
}

function isFileSort(value: unknown): value is SortDescriptor {
	return (
		typeof value === 'object' &&
		value !== null &&
		'column' in value &&
		FILE_SORT_COLUMNS.some((column) => column === value.column) &&
		'direction' in value &&
		(value.direction === 'ascending' || value.direction === 'descending')
	)
}

interface FolderSnapshot {
	filters: LibraryFolderFilters
	page: number
	pageSize: number
	result: LibraryFolderPage
}

type InventoryRequest = Omit<FolderSnapshot, 'result'>
type InventoryAction = 'delete' | 'search'
type InventoryTarget = Extract<TrackerTargetRef, { kind: 'folder' | 'file' }>

function FolderName({
	row: { folder, depth, expanded },
	onToggle,
}: {
	row: Extract<FolderTreeRow, { kind: 'folder' }>
	onToggle: () => void
}) {
	const name = folder.path.slice(folder.path.lastIndexOf('/') + 1) || `Root files (${FOLDERS[folder.root]})`
	const location = folderLocation(folder)
	const FolderIcon = expanded ? IconFolderOpen : IconFolder
	return (
		<div className="flex w-0 min-w-full items-start gap-1" style={{ paddingInlineStart: depth * folderTreeIndent }}>
			<TableDisclosureButton expanded={expanded} label={`${expanded ? 'Collapse' : 'Expand'} ${location}`} onToggle={onToggle} />
			<FolderIcon size={16} className="mt-0.5 shrink-0 text-default-500" aria-hidden={true} />
			<div className="min-w-0 flex-1">
				<div className="font-medium [overflow-wrap:anywhere]">{name}</div>
				{folder.stale && <span className="text-tiny text-warning-700">Includes stale file records</span>}
			</div>
		</div>
	)
}

function FolderAssociation({ folder, evidenceStale }: { folder: LibraryFolder; evidenceStale?: boolean }) {
	return (
		<div className="space-y-1 whitespace-nowrap">
			<FileAssociationStatus association={folder.association} stale={folder.stale || evidenceStale} />
			{folder.association === 'mixed' && (
				<ul aria-label="Association breakdown" className="flex items-center gap-x-2 text-tiny text-default-600">
					{ASSOCIATION_STATUSES.map((status) => (
						<li key={status} className="whitespace-nowrap">
							{folder.counts[status].toLocaleString()} {status}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}

function InventoryActions({
	target,
	onAction,
}: { target: InventoryTarget; onAction: (action: InventoryAction, target: InventoryTarget) => void }) {
	const location = folderLocation(target)
	return (
		<div className="flex flex-nowrap items-center gap-1 whitespace-nowrap">
			<Button
				size="sm"
				variant="flat"
				className="min-w-fit shrink-0 px-2"
				aria-label={`Search trackers for ${location}`}
				onPress={() => onAction('search', target)}
			>
				Search for torrent
			</Button>
			{target.kind === 'file' && (
				<MediaInfoButton isIconOnly={true} target={target} fileName={target.path.slice(target.path.lastIndexOf('/') + 1)} />
			)}
			<Button
				size="sm"
				variant="light"
				color="danger"
				className="min-w-fit shrink-0 px-2"
				aria-label={target.kind === 'file' ? `Delete indexed file ${location}` : `Delete indexed files in ${location}`}
				onPress={() => onAction('delete', target)}
			>
				Delete
			</Button>
		</div>
	)
}

function inventoryEntry(row: FolderTreeRow) {
	if (row.kind === 'folder') {
		return row.folder
	}
	if (row.kind === 'file') {
		return row.file
	}
}

function isTopFolder(row: FolderTreeRow) {
	return row.kind === 'folder' && row.depth === 0
}

function canSelectInventoryRow(row: FolderTreeRow) {
	return row.kind !== 'children'
}

function inventoryColumns(
	onAction: (action: InventoryAction, target: InventoryTarget) => void,
	toggle: ReturnType<typeof useLibraryFolderTree>['toggle'],
	loadChildren: ReturnType<typeof useLibraryFolderTree>['loadChildren'],
	torrentEvidenceStale?: boolean
): MediaColumn<FolderTreeRow>[] {
	return [
		{
			key: 'path',
			label: 'Name',
			rowHeader: true,
			sortable: true,
			cell: (row) => {
				switch (row.kind) {
					case 'folder':
						return <FolderName row={row} onToggle={() => toggle(row.folder)} />
					case 'file':
						return <FolderFileName file={row.file} depth={row.depth} />
					default:
						return <FolderChildControls row={row} onLoad={() => loadChildren(row.folder, row.branch)} />
				}
			},
		},
		{
			key: 'fileCount',
			label: 'Files',
			virtualWidth: 64,
			cell: (row) =>
				row.kind === 'folder' && (
					<span className="whitespace-nowrap tabular-nums text-default-600">{row.folder.fileCount.toLocaleString()}</span>
				),
		},
		{
			key: 'size',
			label: 'Size',
			virtualWidth: 84,
			sortable: true,
			cell: (row) => {
				const entry = inventoryEntry(row)
				return entry && <span className="whitespace-nowrap text-default-600">{prettyBytes(entry.size)}</span>
			},
		},
		{
			key: 'modified',
			label: 'Modified',
			virtualWidth: 166,
			sortable: true,
			cell: (row) => {
				const entry = inventoryEntry(row)
				if (!entry) {
					return null
				}
				const { modifiedAt } = entry
				const value = Date.parse(modifiedAt)
				return Number.isFinite(value) ? (
					<time className="whitespace-nowrap text-default-600" dateTime={modifiedAt}>
						{modifiedAtFormat.format(value)}
					</time>
				) : (
					'—'
				)
			},
		},
		{
			key: 'association',
			label: 'Torrent association',
			virtualWidth: 224,
			sortable: true,
			cell: (row) => {
				if (row.kind === 'folder') {
					return <FolderAssociation folder={row.folder} evidenceStale={torrentEvidenceStale} />
				}
				return row.kind === 'file' && <FileAssociation file={row.file} />
			},
		},
		{
			key: 'actions',
			label: 'Actions',
			virtualWidth: 218,
			cell: (row) => {
				if (row.kind === 'children') {
					return null
				}
				const { root, path } = row.kind === 'folder' ? row.folder : row.file
				return <InventoryActions target={{ kind: row.kind, root, path }} onAction={onAction} />
			},
		},
	]
}

function isCurrentPage<T extends InventoryRequest>(
	snapshot: T | undefined,
	filters: LibraryFolderFilters,
	page: number,
	pageSize: number
): snapshot is T {
	return snapshot?.filters === filters && snapshot.page === page && snapshot.pageSize === pageSize
}

function useInventory(
	filters: LibraryFolderFilters,
	page: number,
	pageSize: number,
	setPage: (page: number) => void,
	revision: number,
	deletionRevision: number
) {
	const [snapshot, setSnapshot] = useState<FolderSnapshot>()
	const [failure, setFailure] = useState<InventoryRequest & { revision: number; deletionRevision: number; message: string }>()
	const result = isCurrentPage(snapshot, filters, page, pageSize) ? snapshot.result : undefined
	const error =
		isCurrentPage(failure, filters, page, pageSize) && failure.revision === revision && failure.deletionRevision === deletionRevision
			? failure.message
			: undefined
	const total = snapshot?.filters === filters ? snapshot.result.total : undefined

	useEffect(() => {
		const controller = new AbortController()
		const limit = pageSize === Number.POSITIVE_INFINITY ? 'all' : pageSize
		const offset = limit === 'all' ? 0 : (page - 1) * limit
		getLibraryFolders(filters, offset, limit, controller.signal).then(
			(result) => {
				if (!controller.signal.aborted) {
					const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
					if (page > lastPage) {
						setPage(lastPage)
					}
					setSnapshot({ filters, page, pageSize, result })
					setFailure(undefined)
				}
			},
			(reason: unknown) => {
				if (!controller.signal.aborted) {
					const message = reason instanceof Error ? reason.message : 'Could not load library folders.'
					setFailure({ filters, page, pageSize, revision, deletionRevision, message })
				}
			}
		)
		return () => controller.abort()
	}, [filters, page, pageSize, setPage, revision, deletionRevision])
	return { result, total, error }
}

function ScanProgress({ scanning, status }: { scanning: boolean; status?: LibraryStatus }) {
	if (!scanning) {
		return null
	}
	const progress = status?.scanning ? status.progress : undefined
	const label = progress ? libraryScanPhaseLabels[progress.phase] : 'Starting library scan'
	const counts = libraryScanCounts(progress)
	const detail = libraryScanDetail(progress, counts)
	return (
		<div className="qwb-content-card p-3">
			<div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-small">
				<span className="font-medium" aria-live="polite">
					{label}
				</span>
				{detail && (
					<span id="library-scan-detail" className="tabular-nums text-default-600">
						{detail}
					</span>
				)}
			</div>
			<Progress
				aria-label="Library scan progress"
				aria-describedby={detail && !counts ? 'library-scan-detail' : undefined}
				size="sm"
				isIndeterminate={!counts}
				value={counts?.current}
				maxValue={counts?.total}
				valueLabel={counts ? detail : undefined}
			/>
		</div>
	)
}

function InventoryStatus({ status }: { status: LibraryStatus }) {
	const staleRoots = status.roots.filter((root) => root.stale && root.error)
	const partialRoots = status.roots.filter((root) => !root.stale && (root.unreadablePaths?.length ?? 0) > 0)
	if (staleRoots.length === 0 && partialRoots.length === 0) {
		return null
	}
	return (
		<ul className="space-y-2 rounded-medium bg-warning-50 px-3 py-2 text-small text-warning-700" aria-label="Filesystem details">
			{staleRoots.map((root) => (
				<li key={root.id}>
					<p>
						/{root.id} could not be fully scanned. {root.lastScanAt && 'Showing its last available inventory.'}
					</p>
					<p>{root.error}</p>
				</li>
			))}
			{partialRoots.map(({ id, unreadablePaths = [] }) => (
				<li key={id}>
					<p>Showing readable files under /{id}. Previously indexed files from skipped paths are marked stale.</p>
					<Accordion
						defaultExpandedKeys={unreadablePaths.length <= 3 ? ['paths'] : []}
						className="px-0"
						itemClasses={{ trigger: 'w-fit gap-2 py-0', title: 'text-small text-warning-700', content: 'pb-0 pt-1' }}
					>
						<AccordionItem
							key="paths"
							title={`${unreadablePaths.length} ${unreadablePaths.length === 1 ? 'path' : 'paths'} skipped`}
						>
							<ul className="list-disc pl-6">
								{unreadablePaths.map((path) => (
									<li key={path}>
										<code className="break-all">
											/{id}/{path}
										</code>
									</li>
								))}
							</ul>
						</AccordionItem>
					</Accordion>
				</li>
			))}
		</ul>
	)
}

function inventoryEmptyMessage(filters: LibraryFolderFilters, scanning: boolean, error: string | undefined) {
	if (error) {
		return 'File inventory unavailable.'
	}
	if (scanning) {
		return 'Scan in progress.'
	}
	const narrowed = filters.association !== 'all' || filters.root !== 'all' || filters.type !== 'all' || filters.q.trim().length > 0
	return narrowed ? 'No folders match these filters.' : 'No folders indexed.'
}

function FolderFilter<Value extends string>({
	label,
	options,
	value,
	onChange,
}: { label: string; options: Record<Value, string>; value: Value; onChange: (value: Value) => void }) {
	return (
		<Select
			aria-label={label}
			variant="flat"
			color={value === 'all' ? 'default' : 'primary'}
			className="min-w-0 sm:w-40"
			classNames={{ trigger: 'qwb-glass-control max-sm:min-h-11', popoverContent: 'qwb-glass-menu' }}
			selectedKeys={[value]}
			disallowEmptySelection={true}
			onChange={({ target }) => {
				if (hasFilter(options, target.value)) {
					onChange(target.value)
				}
			}}
		>
			{Object.entries(options).map(([key, text]) => (
				<SelectItem key={key}>{String(text)}</SelectItem>
			))}
		</Select>
	)
}

function FileInventoryFilters({
	query,
	root,
	type,
	association,
	onQueryChange,
	onRootChange,
	onTypeChange,
	onAssociationChange,
}: Pick<LibraryFolderFilters, 'root' | 'type' | 'association'> & {
	query: string
	onQueryChange: (value: string) => void
	onRootChange: (value: LibraryFolderFilters['root']) => void
	onTypeChange: (value: LibraryFolderFilters['type']) => void
	onAssociationChange: (value: LibraryFolderFilters['association']) => void
}) {
	const hasFilters = association !== 'all' || root !== 'all' || type !== 'all'

	return (
		<fieldset className="flex w-full min-w-0 flex-wrap items-center gap-2">
			<legend className="sr-only">File filters</legend>
			<SearchInput
				label="Search files"
				placeholder="Filter files and folders"
				maxLength={MAX_SEARCH_LENGTH}
				value={query}
				onChange={onQueryChange}
				compact={true}
				className="w-full min-w-0 lg:w-auto lg:flex-1"
			/>
			<div className="grid w-full min-w-0 grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap lg:w-auto">
				<FolderFilter label="Library root" options={FOLDERS} value={root} onChange={onRootChange} />
				<FolderFilter label="File type" options={FILE_TYPES} value={type} onChange={onTypeChange} />
				<FolderFilter label="Torrent association" options={FILTERS} value={association} onChange={onAssociationChange} />
				{hasFilters && (
					<Button
						size="sm"
						variant="light"
						className="justify-self-start max-sm:min-h-11"
						onPress={() => {
							onAssociationChange('all')
							onRootChange('all')
							onTypeChange('all')
						}}
					>
						Reset filters
					</Button>
				)}
			</div>
		</fieldset>
	)
}

function FileInventorySummary({ total, selected, onClear }: { total?: number; selected: number; onClear: () => void }) {
	return (
		<>
			{total !== undefined && (
				<span className="whitespace-nowrap">
					{total.toLocaleString()} {total === 1 ? 'folder' : 'folders'}
				</span>
			)}
			<div className={selected === 0 ? 'sr-only' : 'inline-flex items-center gap-1 whitespace-nowrap'}>
				<output>{selected.toLocaleString()} selected</output>
				{selected > 0 && (
					<Button isIconOnly={true} size="sm" variant="light" aria-label="Clear selection" onPress={onClear}>
						<IconX size={14} aria-hidden={true} />
					</Button>
				)}
			</div>
		</>
	)
}

function FileBatchActions({
	rows,
	selectedRows,
	mediaInfoRunning,
	onDeleted,
	onMediaInfoChanged,
}: {
	rows: FolderTreeRow[]
	selectedRows: ReadonlySet<string | number>
	mediaInfoRunning: boolean
	onDeleted: (count: number) => void
	onMediaInfoChanged: () => void
}) {
	const [batchDelete, setBatchDelete] = useState<LibraryFolderRef[]>()
	const mediaInfo = useScopedMediaInfoRefresh<MediaInfoFilesScope>(onMediaInfoChanged)

	function runBatch(action: string) {
		const targets = rows.flatMap<LibraryFolderRef>((row) => {
			const entry = inventoryEntry(row)
			return entry && selectedRows.has(folderTreeRowKey(row))
				? [{ root: entry.root, path: entry.path, kind: row.kind === 'file' ? 'file' : undefined }]
				: []
		})
		if (targets.length === 0) {
			return
		}
		if (action === 'delete') {
			setBatchDelete(targets)
		} else if (action === 'mediainfo') {
			mediaInfo.start({ targets }, 'Selected files and folders')
		}
	}

	return (
		<div className="flex w-full flex-wrap items-center gap-2">
			<Dropdown placement="bottom-start" classNames={{ content: 'qwb-glass-menu' }}>
				<DropdownTrigger>
					<Button
						size="sm"
						variant="flat"
						className="qwb-glass-control max-sm:min-h-11"
						isDisabled={selectedRows.size === 0}
						endContent={<IconChevronDown aria-hidden={true} size={16} />}
					>
						Batch actions
					</Button>
				</DropdownTrigger>
				<DropdownMenu
					aria-label="Batch actions"
					disabledKeys={mediaInfo.pending || mediaInfoRunning ? ['mediainfo'] : []}
					onAction={(action) => runBatch(String(action))}
				>
					<DropdownItem key="mediainfo" startContent={<IconFileInfo aria-hidden={true} size={16} />}>
						Scan MediaInfo
					</DropdownItem>
					<DropdownItem key="delete" color="danger" startContent={<IconTrash aria-hidden={true} size={16} />}>
						Delete
					</DropdownItem>
				</DropdownMenu>
			</Dropdown>
			<ScopedMediaInfoProgress job={mediaInfo.job} />
			{batchDelete && <FolderDeleteDialog targets={batchDelete} onClose={() => setBatchDelete(undefined)} onDeleted={onDeleted} />}
		</div>
	)
}

function CompactFolderRow({ row, columns }: { row: FolderTreeRow; columns: MediaColumn<FolderTreeRow>[] }) {
	const [name, , size, modified, association, actions] = columns
	return (
		<div className="qwb-folder-list-row">
			{name.cell(row)}
			{row.kind !== 'children' && (
				<div className="qwb-folder-list-info" style={{ paddingInlineStart: row.depth * folderTreeIndent }}>
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-tiny">
						{row.kind === 'folder' && (
							<span className="text-default-600">
								{row.folder.fileCount.toLocaleString()} {row.folder.fileCount === 1 ? 'file' : 'files'}
							</span>
						)}
						{size.cell(row)}
						{modified.cell(row)}
					</div>
					<div className="flex flex-wrap items-start justify-between gap-1">
						{association.cell(row)}
						{actions.cell(row)}
					</div>
				</div>
			)}
		</div>
	)
}

function describeFolderCount(total?: number) {
	return total === undefined ? undefined : `${total.toLocaleString()} indexed ${total === 1 ? 'folder' : 'folders'}`
}

export function LibraryFilesPage() {
	const [association, setAssociation] = useLibraryTablePreference<LibraryFolderFilters['association']>(
		FILES_TABLE_ID,
		'association',
		'all',
		(value) => hasFilter(FILTERS, value)
	)
	const [root, setRoot] = useLibraryTablePreference<LibraryFolderFilters['root']>(FILES_TABLE_ID, 'root', 'all', (value) =>
		hasFilter(FOLDERS, value)
	)
	const [type, setType] = useLibraryTablePreference<LibraryFolderFilters['type']>(FILES_TABLE_ID, 'fileType', 'all', (value) =>
		hasFilter(FILE_TYPES, value)
	)
	const [query, setQuery] = useLibraryTablePreference(FILES_TABLE_ID, 'search', '', isFileSearch)
	const [q] = useDebounce(query, 250)
	const [sort, setSort] = useLibraryTablePreference(FILES_TABLE_ID, 'sort', INITIAL_SORT, isFileSort)
	const [pageSelection, setPageSelection] = useState<InventoryRequest>()
	const [selection, setSelection] = useState<{ action: InventoryAction; target: InventoryTarget }>()
	const [rowSelection, setRowSelection] = useState<{ keys: Exclude<Selection, 'all'>; pageSize: number }>()
	const [deletedCount, setDeletedCount] = useState(0)
	const [localRevision, setLocalRevision] = useState(0)
	const { rowsPerPage, pageSize: measuredPageSize, tableRef, setRowsPerPage } = useTablePageSize(FILES_TABLE_ID, false, true)
	const selectedRows = rowSelection?.keys ?? noSelectedRows
	// Keep the current server page while the toolbar or selection summary resizes the table.
	const pageSize = rowsPerPage === 'auto' ? (rowSelection?.pageSize ?? measuredPageSize) : measuredPageSize
	const filters = useMemo<LibraryFolderFilters>(
		() => ({
			association,
			root,
			type,
			q,
			sort: FILE_SORT_COLUMNS.find((column) => column === sort.column) ?? 'path',
			direction: sort.direction === 'descending' ? 'desc' : 'asc',
		}),
		[association, root, type, q, sort]
	)
	const page = pageSelection?.filters === filters && pageSelection.pageSize === pageSize ? pageSelection.page : 1
	const setPage = useCallback((next: number) => setPageSelection({ filters, pageSize, page: next }), [filters, pageSize])
	const { status, revision } = useLibraryRefreshes()
	const { result, total, error } = useInventory(filters, page, pageSize, setPage, revision, localRevision)
	const { rows, toggle, loadChildren } = useLibraryFolderTree(result?.folders ?? noFolders, revision, localRevision)
	const visibleKeys = useMemo(() => new Set<string | number>(rows.filter(canSelectInventoryRow).map(folderTreeRowKey)), [rows])
	useEffect(() => {
		setRowSelection((current) => {
			if (!current) {
				return current
			}
			const visibleSelection = [...current.keys].filter((key) => visibleKeys.has(key))
			if (visibleSelection.length === 0) {
				return undefined
			}
			return visibleSelection.length === current.keys.size ? current : { ...current, keys: new Set(visibleSelection) }
		})
	}, [visibleKeys])

	function changeRowSelection(selection: Selection) {
		const keys = selection === 'all' ? new Set(visibleKeys) : selection
		setRowSelection(keys.size > 0 ? { keys, pageSize } : undefined)
	}

	function refreshInventoryView() {
		setLocalRevision((current) => current + 1)
	}

	function onDeleted(count: number) {
		setDeletedCount(count)
		refreshInventoryView()
	}

	const torrentEvidenceStale = status?.refreshes?.torrents.stale
	const columns = useMemo(
		() => inventoryColumns((action, target) => setSelection({ action, target }), toggle, loadChildren, torrentEvidenceStale),
		[toggle, loadChildren, torrentEvidenceStale]
	)
	const scanning = status?.scanning === true
	const emptyMessage = inventoryEmptyMessage(filters, scanning, error)

	return (
		<LibraryTablePage label="Library inventory" title="Files" description={describeFolderCount(total)}>
			<ScanProgress scanning={scanning} status={status} />
			<MediaError message={error && (result ? `${error} Showing the last loaded folder list.` : error)} />
			{deletedCount > 0 && (
				<output className="text-small text-success-700">
					Deleted {deletedCount.toLocaleString()} {deletedCount === 1 ? 'file' : 'files'}.
				</output>
			)}
			{status && <InventoryStatus status={status} />}
			<MediaTable
				fillViewport={true}
				fillColumn="path"
				compactCards={true}
				renderCompactRow={(row) => <CompactFolderRow row={row} columns={columns} />}
				allowAllRows={true}
				label="Library folders"
				columns={columns}
				rows={rows}
				rowKey={folderTreeRowKey}
				rowSelection={{ keys: selectedRows, onChange: changeRowSelection, isSelectable: canSelectInventoryRow }}
				measureRow={isTopFolder}
				loading={!(result || error)}
				emptyContent={emptyMessage}
				controls={
					<>
						<FileInventoryFilters
							query={query}
							root={root}
							type={type}
							association={association}
							onQueryChange={setQuery}
							onRootChange={setRoot}
							onTypeChange={setType}
							onAssociationChange={setAssociation}
						/>
						<FileBatchActions
							rows={rows}
							selectedRows={selectedRows}
							mediaInfoRunning={status?.mediainfo?.running === true}
							onDeleted={onDeleted}
							onMediaInfoChanged={refreshInventoryView}
						/>
					</>
				}
				summary={<FileInventorySummary total={total} selected={selectedRows.size} onClear={() => setRowSelection(undefined)} />}
				remote={{
					sort,
					onSortChange: setSort,
					page,
					pages: Math.max(1, Math.ceil((total ?? 0) / pageSize)),
					onPageChange: setPage,
					rowsPerPage,
					onRowsPerPageChange: (selection) => {
						setRowSelection(undefined)
						setRowsPerPage(selection)
						setPage(1)
					},
					tableRef,
				}}
			/>
			{selection?.action === 'delete' && (
				<FolderDeleteDialog target={selection.target} onClose={() => setSelection(undefined)} onDeleted={onDeleted} />
			)}
			{selection?.action === 'search' && (
				<TrackerSearchDialog
					target={selection.target}
					label={folderLocation(selection.target)}
					onClose={() => setSelection(undefined)}
				/>
			)}
		</LibraryTablePage>
	)
}
