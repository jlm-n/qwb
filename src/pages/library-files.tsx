import { getLibraryFolders } from '@/api/libraryInventory'
import { SearchInput } from '@/components/layout/SearchInput'
import { FolderDeleteDialog, folderLocation } from '@/components/library/FolderDeleteDialog'
import { LibraryTablePage, PageSearch, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import { FileAssociation, FolderChildControls, FolderFileName, folderTreeIndent } from '@/components/library/folderTreeCells'
import { type FolderTreeRow, folderTreeRowKey, useLibraryFolderTree } from '@/hooks/useLibraryFolderTree'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useTablePageSize } from '@/hooks/useTablePageSize'
import type { TrackerTargetRef } from '@/types/library-acquisition'
import type {
	LibraryAssociation,
	LibraryFileSort,
	LibraryFolder,
	LibraryFolderAssociation,
	LibraryFolderFilters,
	LibraryFolderPage,
	LibraryScanProgress,
	LibraryStatus,
} from '@/types/library-inventory'
import { Button, ButtonGroup, Chip, Progress, type Selection, type SortDescriptor } from '@heroui/react'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useDebounce } from 'use-debounce'

const FILES_TABLE_ID = 'files'
const MAX_SEARCH_LENGTH = 200
const noFolders: LibraryFolder[] = []
const FILTERS: Record<LibraryFolderFilters['association'], string> = {
	all: 'All folders',
	linked: 'Linked',
	unassociated: 'Unassociated',
	unknown: 'Unknown',
	mixed: 'Mixed',
}
const FOLDERS: Record<LibraryFolderFilters['root'], string> = { all: 'All roots', tvshows: 'TV shows', movies: 'Movies' }
const FILE_TYPES: Record<LibraryFolderFilters['type'], string> = { all: 'All types', video: 'Video', subtitle: 'Subtitles', other: 'Other' }
const ASSOCIATION_STATUSES: LibraryAssociation[] = ['linked', 'unassociated', 'unknown']
const ASSOCIATION_COLORS: Record<LibraryFolderAssociation, 'success' | 'default' | 'warning' | 'secondary'> = {
	linked: 'success',
	unassociated: 'default',
	unknown: 'warning',
	mixed: 'secondary',
}
const SCAN_PHASE_LABELS: Record<LibraryScanProgress['phase'], string> = {
	discovering: 'Scanning library folders',
	'reading-torrents': 'Reading qBittorrent inventory',
	matching: 'Checking torrent files',
	saving: 'Saving inventory',
}
const FILE_SORT_COLUMNS: readonly LibraryFileSort[] = ['path', 'size', 'modified', 'association']
const INITIAL_SORT: SortDescriptor = { column: 'path', direction: 'ascending' }
const FILTER_SELECT = 'rounded-small border border-default-300 bg-content1 px-2 py-1 text-small'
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
	return (
		<div className="flex items-start gap-2" style={{ paddingInlineStart: depth * folderTreeIndent }}>
			<Button
				isIconOnly={true}
				size="sm"
				variant="flat"
				className="h-6 w-6 min-w-6 shrink-0"
				aria-expanded={expanded}
				aria-label={`${expanded ? 'Collapse' : 'Expand'} ${location}`}
				onPress={onToggle}
			>
				{expanded ? <IconChevronDown size={14} aria-hidden="true" /> : <IconChevronRight size={14} aria-hidden="true" />}
			</Button>
			<div className="min-w-36">
				<div className="break-all font-medium">{name}</div>
				{folder.stale && <span className="text-tiny text-warning-700">Includes stale file records</span>}
			</div>
		</div>
	)
}

function FolderAssociation({ folder }: { folder: LibraryFolder }) {
	return (
		<div className="space-y-1">
			<Chip size="sm" variant="flat" color={ASSOCIATION_COLORS[folder.association]}>
				{FILTERS[folder.association]}
			</Chip>
			{folder.association === 'mixed' && (
				<ul aria-label="Association breakdown" className="flex flex-wrap gap-x-2 gap-y-1 text-tiny text-default-600">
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
		<div className="flex flex-wrap gap-2">
			<Button size="sm" variant="flat" aria-label={`Search trackers for ${location}`} onPress={() => onAction('search', target)}>
				Search for torrent
			</Button>
			{target.kind === 'file' && <MediaInfoButton target={target} fileName={target.path.slice(target.path.lastIndexOf('/') + 1)} />}
			<Button
				size="sm"
				variant="light"
				color="danger"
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
	loadChildren: ReturnType<typeof useLibraryFolderTree>['loadChildren']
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
			cell: (row) =>
				row.kind === 'folder' && <span className="tabular-nums text-default-600">{row.folder.fileCount.toLocaleString()}</span>,
		},
		{
			key: 'size',
			label: 'Size',
			sortable: true,
			cell: (row) => {
				const entry = inventoryEntry(row)
				return entry && <span className="whitespace-nowrap text-default-600">{prettyBytes(entry.size)}</span>
			},
		},
		{
			key: 'modified',
			label: 'Modified',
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
			sortable: true,
			cell: (row) => {
				if (row.kind === 'folder') {
					return <FolderAssociation folder={row.folder} />
				}
				return row.kind === 'file' && <FileAssociation file={row.file} />
			},
		},
		{
			key: 'actions',
			label: 'Actions',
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
		getLibraryFolders(filters, (page - 1) * pageSize, pageSize, controller.signal).then(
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

function scanCounts(progress: LibraryScanProgress | null | undefined) {
	if (progress?.phase === 'matching' && progress.torrentFilesTotal > 0) {
		return { current: progress.torrentFilesChecked, total: progress.torrentFilesTotal, unit: 'torrent files checked' }
	}
	if (progress?.phase === 'saving' && progress.filesToSave && progress.filesSaved !== undefined) {
		return { current: progress.filesSaved, total: progress.filesToSave, unit: 'files saved' }
	}
}

function scanDetail(progress: LibraryScanProgress | null | undefined, counts: ReturnType<typeof scanCounts>) {
	if (counts) {
		return `${counts.current.toLocaleString()} of ${counts.total.toLocaleString()} ${counts.unit}`
	}
	if (progress) {
		return `${progress.filesFound.toLocaleString()} ${progress.filesFound === 1 ? 'file' : 'files'} found`
	}
}

function ScanProgress({ scanning, status }: { scanning: boolean; status?: LibraryStatus }) {
	if (!scanning) {
		return null
	}
	const progress = status?.scanning ? status.progress : undefined
	const label = progress ? SCAN_PHASE_LABELS[progress.phase] : 'Starting library scan'
	const counts = scanCounts(progress)
	const detail = scanDetail(progress, counts)
	return (
		<div className="rounded-medium border border-divider bg-content1 p-3">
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
					<details open={unreadablePaths.length <= 3}>
						<summary className="cursor-pointer">
							{unreadablePaths.length} {unreadablePaths.length === 1 ? 'path' : 'paths'} skipped
						</summary>
						<ul className="list-disc pl-6">
							{unreadablePaths.map((path) => (
								<li key={path}>
									<code className="break-all">
										/{id}/{path}
									</code>
								</li>
							))}
						</ul>
					</details>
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

export function LibraryFilesPage() {
	const [filter, setFilter] = useLibraryTablePreference<LibraryFolderFilters['association']>(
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
	const [selectedRows, setSelectedRows] = useState<Exclude<Selection, 'all'>>(() => new Set())
	const [deletion, setDeletion] = useState({ revision: 0, count: 0 })
	const { rowsPerPage, pageSize, tableRef, setRowsPerPage } = useTablePageSize(FILES_TABLE_ID)
	const filters = useMemo<LibraryFolderFilters>(
		() => ({
			association: filter,
			root,
			type,
			q,
			sort: FILE_SORT_COLUMNS.find((column) => column === sort.column) ?? 'path',
			direction: sort.direction === 'descending' ? 'desc' : 'asc',
		}),
		[filter, root, type, q, sort]
	)
	const page = pageSelection?.filters === filters && pageSelection.pageSize === pageSize ? pageSelection.page : 1
	const setPage = useCallback((next: number) => setPageSelection({ filters, pageSize, page: next }), [filters, pageSize])
	const { status, revision } = useLibraryRefreshes()
	const { result, total, error } = useInventory(filters, page, pageSize, setPage, revision, deletion.revision)
	const { rows, toggle, loadChildren } = useLibraryFolderTree(result?.folders ?? noFolders, revision, deletion.revision)
	const visibleKeys = useMemo(() => new Set<string | number>(rows.filter(canSelectInventoryRow).map(folderTreeRowKey)), [rows])
	useEffect(() => {
		setSelectedRows((current) => {
			const visibleSelection = [...current].filter((key) => visibleKeys.has(key))
			return visibleSelection.length === current.size ? current : new Set(visibleSelection)
		})
	}, [visibleKeys])

	function changeRowSelection(selection: Selection) {
		setSelectedRows(selection === 'all' ? new Set(visibleKeys) : selection)
	}

	const columns = useMemo(
		() => inventoryColumns((action, target) => setSelection({ action, target }), toggle, loadChildren),
		[toggle, loadChildren]
	)
	const scanning = status?.scanning === true
	const emptyMessage = inventoryEmptyMessage(filters, scanning, error)

	return (
		<LibraryTablePage label="Library inventory">
			<PageSearch>
				<SearchInput label="Search files" maxLength={MAX_SEARCH_LENGTH} value={query} onChange={setQuery} />
			</PageSearch>
			<ScanProgress scanning={scanning} status={status} />
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex flex-col gap-1 text-tiny text-default-600">
					Library root
					<select
						className={FILTER_SELECT}
						value={root}
						onChange={(event) => setRoot(event.target.value as LibraryFolderFilters['root'])}
					>
						{Object.entries(FOLDERS).map(([value, label]) => (
							<option key={value} value={value}>
								{label}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1 text-tiny text-default-600">
					File type
					<select
						className={FILTER_SELECT}
						value={type}
						onChange={(event) => setType(event.target.value as LibraryFolderFilters['type'])}
					>
						{Object.entries(FILE_TYPES).map(([value, label]) => (
							<option key={value} value={value}>
								{label}
							</option>
						))}
					</select>
				</label>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<ButtonGroup size="sm" aria-label="Torrent association">
					{(Object.keys(FILTERS) as LibraryFolderFilters['association'][]).map((value) => (
						<Button
							key={value}
							color={filter === value ? 'primary' : 'default'}
							variant="flat"
							aria-pressed={filter === value}
							onPress={() => setFilter(value)}
						>
							{FILTERS[value]}
						</Button>
					))}
				</ButtonGroup>
				<div className="flex items-center gap-2 text-small text-default-600">
					<output>{selectedRows.size.toLocaleString()} selected</output>
					<Button size="sm" variant="light" onPress={() => setSelectedRows(new Set())} isDisabled={selectedRows.size === 0}>
						Clear selection
					</Button>
				</div>
			</div>
			{error && (
				<p role="alert" className="rounded-medium bg-danger-50 px-3 py-2 text-small text-danger-700">
					{error} {result && 'Showing the last loaded folder list.'}
				</p>
			)}
			{deletion.count > 0 && (
				<output className="text-small text-success-700">
					Deleted {deletion.count.toLocaleString()} {deletion.count === 1 ? 'file' : 'files'}.
				</output>
			)}
			{status && <InventoryStatus status={status} />}
			<MediaTable
				fillViewport={true}
				label="Library folders"
				columns={columns}
				rows={rows}
				rowKey={folderTreeRowKey}
				rowSelection={{ keys: selectedRows, onChange: changeRowSelection, isSelectable: canSelectInventoryRow }}
				measureRow={isTopFolder}
				loading={!(result || error)}
				emptyContent={emptyMessage}
				summary={total === undefined ? null : `${total.toLocaleString()} ${total === 1 ? 'folder' : 'folders'}`}
				remote={{
					sort,
					onSortChange: setSort,
					page,
					pages: Math.max(1, Math.ceil((total ?? 0) / pageSize)),
					onPageChange: setPage,
					rowsPerPage,
					onRowsPerPageChange: (selection) => {
						setRowsPerPage(selection)
						setPage(1)
					},
					tableRef,
				}}
			/>
			{selection?.action === 'delete' && (
				<FolderDeleteDialog
					target={selection.target}
					onClose={() => setSelection(undefined)}
					onDeleted={(count) => setDeletion((current) => ({ revision: current.revision + 1, count }))}
				/>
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
