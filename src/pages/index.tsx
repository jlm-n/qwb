import type { ColumnOption } from '@/types/ColumnOption'
import type { QBittorrentServerState } from '@/types/QBittorrentServerState'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'

import type { Selection, SortDescriptor } from '@heroui/react'

import { QBittorrentSyncError, useGetIncrementalMaindata } from '@/api/useGetMaindata'

import { PanelResizeHandle } from '@/components/PanelResizeHandle'
import { getSelectedTablePageSize, parseTablePageSize } from '@/components/layout/TablePagination'
import { TorrentContextMenu } from '@/components/torrentContextMenu/TorrentContextMenu'
import { TorrentDetails } from '@/components/torrentDetails/TorrentDetails'
import { TorrentTableBottom } from '@/components/torrentTable/bottom/TorrentTableBottom'
import { renderCell } from '@/components/torrentTable/cells/renderCells'
import type { TorrentTableGroup } from '@/components/torrentTable/groupCrossSeeds'
import { sortAndFilterTorrents } from '@/components/torrentTable/sortAndFilterTorrents'
import { TorrentTableTop } from '@/components/torrentTable/top/TorrentTableTop'
import { TORRENT_TABLE_COLUMNS } from '@/components/torrentTable/torrentColumns'
import type { TorrentStatusCounts } from '@/components/torrentTable/torrentStatus'
import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'

import { usePersistentState } from '@/hooks/usePersistentState'
import { useQBittorrentMaindata } from '@/hooks/useQBittorrentMaindata'
import { useSettings } from '@/hooks/useSettings'
import { Button, Spinner, Table, TableBody, TableCell, TableColumn, TableHeader, TableRow, useDisclosure } from '@heroui/react'
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Panel, PanelGroup } from 'react-resizable-panels'
import { useSearchParams } from 'react-router-dom'

type TorrentSelection = Exclude<Selection, 'all'> & { anchorKey?: string | null; currentKey?: string | null }

const DEFAULT_SORT: SortDescriptor = { column: 'added_on', direction: 'descending' }
const PAGE_NUMBER_PATTERN = /^[1-9]\d*$/

function isTorrentSort(value: unknown): value is SortDescriptor {
	return (
		typeof value === 'object' &&
		value !== null &&
		'column' in value &&
		'direction' in value &&
		(value.direction === 'ascending' || value.direction === 'descending') &&
		TORRENT_TABLE_COLUMNS.some(({ uid, sortable }) => sortable && uid === value.column)
	)
}

function readPage(value: string | null) {
	const page = Number(value)
	return value && PAGE_NUMBER_PATTERN.test(value) && Number.isSafeInteger(page) ? page : 1
}

function useTorrentTablePreferences() {
	const [storedPageSize, setRowsPerPage] = usePersistentState('rowsPerPage', '20')
	const [storedSort, setSortDescriptor] = usePersistentState('torrentSort', DEFAULT_SORT)
	return {
		rowsPerPage: parseTablePageSize(storedPageSize) ?? '20',
		setRowsPerPage,
		sortDescriptor: isTorrentSort(storedSort) ? storedSort : DEFAULT_SORT,
		setSortDescriptor,
	}
}

function TorrentConnectionAlert({ accessDenied, isLoading, retry }: { accessDenied: boolean; isLoading: boolean; retry: () => void }) {
	return (
		<div className="mx-3 mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-medium bg-warning-50 p-3">
			<p className="text-small" role="alert">
				{accessDenied
					? 'qBittorrent denied access. Check the qBittorrent API token configured on the QWB server.'
					: 'Could not load torrents. Check that the QWB server can reach qBittorrent.'}
			</p>
			<Button size="sm" variant="flat" isLoading={isLoading} onPress={retry}>
				Retry connection
			</Button>
		</div>
	)
}

export function IndexPage() {
	const [params, setParams] = useSearchParams()
	const linkedHash = params.get('torrent')
	const pageParam = params.get('page')
	const page = readPage(pageParam)
	const { visibleColumns, torrentListRefreshRate } = useSettings()
	const { TORRENTS, mergeMaindata } = useQBittorrentMaindata()

	const [trackers, setTrackers] = useState<Record<string, { total: number }>>({})
	const [trackerFilter, setTrackerFilter] = useState<Selection>('all')
	const [trackerAlertFilter, setTrackerAlertFilter] = useState<TrackerAlertFilter>('all')
	const [{ torrents, statusCounts, trackerAlertCounts, loaded }, setTorrentSnapshot] = useState<{
		torrents: QBittorrentTorrent[]
		statusCounts: TorrentStatusCounts
		trackerAlertCounts: TrackerAlertCounts
		loaded: boolean
	}>({ torrents: [], statusCounts: { all: 0, active: 0 }, trackerAlertCounts: { any: 0, error: 0, warning: 0 }, loaded: false })
	const [categories, setCategories] = useState<Record<string, { total: number }>>({})
	const [categoryFilter, setCategoryFilter] = useState<Selection>(new Set(['all']))
	const [tags, setTags] = useState<Record<string, { total: number }>>({})
	const [tagFilter, setTagFilter] = useState<Selection>(new Set(['all']))
	const [statusFilter, setStatusFilter] = useState<Selection>(new Set(['all']))
	const [searchText, setSearchText] = useState('')
	const searchFilter = linkedHash ?? searchText
	const [selectedTorrents, setSelectedTorrents] = useState<TorrentSelection>(() => new Set())
	const [groupCopies, setGroupCopies] = usePersistentState('groupTorrentCopies', true)
	const [expandedGroups, setExpandedGroups] = useState(new Set<string>())
	const { rowsPerPage, setRowsPerPage, sortDescriptor, setSortDescriptor } = useTorrentTablePreferences()
	const [autoRowsPerPage, setAutoRowsPerPage] = useState<number>()
	const [serverState, setServerState] = useState<QBittorrentServerState>({})
	const [autoRefreshEnabled, setAutoRefreshEnabled] = usePersistentState('autoRefresh', true)
	const [showBottomPanel, setShowBottomPanel] = usePersistentState('showBottomPanel', false)
	const [pages, setPages] = useState(1)
	// const [selectionMode, setSelectionMode] = usePersistentState<SelectionMode>('selectionMode', 'multiple')
	const torrentTableRef = useRef<HTMLTableElement>(null)

	const headerColumns = useMemo(() => {
		if (visibleColumns === 'all') {
			return TORRENT_TABLE_COLUMNS
		}
		return TORRENT_TABLE_COLUMNS.filter((column) => visibleColumns.has(column.uid))
	}, [visibleColumns])
	const canGroupCopies = headerColumns.some(({ uid }) => uid === 'name')

	useEffect(() => {
		const table = torrentTableRef.current
		const viewport = table?.parentElement
		if (rowsPerPage !== 'auto' || !table || !viewport) {
			return
		}

		const updatePageSize = () => {
			const { paddingTop, paddingBottom } = getComputedStyle(viewport)
			const headerHeight = table.tHead?.getBoundingClientRect().height ?? 0
			const rowHeight = table.querySelector('[data-role="torrent-table-row"]')?.getBoundingClientRect().height || 40
			const padding = (Number.parseFloat(paddingTop) || 0) + (Number.parseFloat(paddingBottom) || 0)
			const availableHeight = viewport.clientHeight - padding - headerHeight
			setAutoRowsPerPage(Math.max(1, Math.floor(availableHeight / rowHeight)))
		}

		const observer = new ResizeObserver(updatePageSize)
		observer.observe(viewport)
		observer.observe(table)
		updatePageSize()
		return () => observer.disconnect()
	}, [rowsPerPage])

	// biome-ignore lint/correctness/useExhaustiveDependencies: Scroll the list each time the URL page changes.
	useEffect(() => {
		const viewport = torrentTableRef.current?.parentElement
		if (viewport) {
			viewport.scrollTop = 0
		}
	}, [page])

	const updatePage = useCallback(
		(nextPage: number, { replace = true, clearTorrent = false } = {}) => {
			const next = new URLSearchParams(params)
			if (nextPage !== 1 || next.has('page')) {
				next.set('page', String(nextPage))
			}
			if (clearTorrent) {
				next.delete('torrent')
			}
			if (next.toString() !== params.toString()) {
				setParams(next, { replace })
			}
		},
		[params, setParams]
	)
	const goToPage = useCallback((nextPage: number) => updatePage(nextPage, { replace: false }), [updatePage])

	const onRowsPerPageChange = useCallback(
		(value: Selection) => {
			const size = getSelectedTablePageSize(value)
			if (!size) {
				return
			}
			setRowsPerPage(size)
			updatePage(1)
		},
		[setRowsPerPage, updatePage]
	)

	const onGroupCopiesChange = useCallback(
		(group: boolean) => {
			setGroupCopies(group)
			updatePage(1)
		},
		[setGroupCopies, updatePage]
	)

	const onSearchChange = useCallback(
		(value?: string) => {
			setSearchText(value ?? '')
			updatePage(1, { clearTorrent: true })
		},
		[updatePage]
	)

	const onTrackerAlertFilterChange = useCallback(
		(filter: TrackerAlertFilter) => {
			setTrackerAlertFilter(filter)
			updatePage(1)
		},
		[updatePage]
	)

	const [pagedGroups, setPagedGroups] = useState<TorrentTableGroup[]>([])
	const [filteredItemsLength, setFilteredItemsLength] = useState(0)

	const sortAndFilterTorrentsCallback = useCallback(
		(torrents: QBittorrentTorrent[]) => {
			const pageSize = rowsPerPage === 'auto' ? autoRowsPerPage : +rowsPerPage
			if (!loaded || pageSize === undefined) {
				return
			}
			startTransition(() => {
				const {
					pagedGroups,
					totalTorrentsCount: filteredTorrentLength,
					pagesCount: pages,
				} = sortAndFilterTorrents(
					torrents,
					searchFilter,
					statusFilter,
					trackerFilter,
					tagFilter,
					categoryFilter,
					sortDescriptor,
					pageSize,
					page,
					trackerAlertFilter,
					canGroupCopies && groupCopies
				)
				const lastPage = Math.max(1, pages)
				if (page > lastPage) {
					updatePage(lastPage)
					return
				}
				if (pageParam !== null && pageParam !== String(page)) {
					updatePage(page)
				}
				setFilteredItemsLength(filteredTorrentLength)
				setPages(lastPage)
				setPagedGroups(pagedGroups)
			})
		},
		[
			searchFilter,
			statusFilter,
			trackerFilter,
			tagFilter,
			categoryFilter,
			sortDescriptor,
			rowsPerPage,
			autoRowsPerPage,
			loaded,
			page,
			pageParam,
			trackerAlertFilter,
			updatePage,
			canGroupCopies,
			groupCopies,
		]
	)

	const [getIncrementalMaindata, isLoading, getIncrementalMaindataError] = useGetIncrementalMaindata()
	const accessDenied =
		getIncrementalMaindataError instanceof QBittorrentSyncError && [401, 403].includes(getIncrementalMaindataError.status)
	const refreshing = useRef(false)
	const getIncrementalMaindataCallback = useCallback(async () => {
		if (refreshing.current) {
			return
		}
		refreshing.current = true
		try {
			const updatedMaindata = await getIncrementalMaindata()
			if (!updatedMaindata) {
				return
			}
			const { torrents, statusCounts, trackerAlertCounts, trackers, categories, tags, serverState } = mergeMaindata(updatedMaindata)
			setTorrentSnapshot({ torrents, statusCounts, trackerAlertCounts, loaded: true })
			setCategories(categories)
			setTags(tags)
			setTrackers(trackers)
			setServerState((oldServerState) => ({ ...oldServerState, ...serverState }))
		} finally {
			refreshing.current = false
		}
	}, [getIncrementalMaindata, mergeMaindata])

	useEffect(() => {
		getIncrementalMaindataCallback()
	}, [getIncrementalMaindataCallback])

	useEffect(() => {
		if (!autoRefreshEnabled || accessDenied) {
			return
		}
		let active = true
		let timer: ReturnType<typeof setTimeout>
		function schedule() {
			timer = setTimeout(async () => {
				await getIncrementalMaindataCallback()
				if (active) {
					schedule()
				}
			}, torrentListRefreshRate)
		}
		schedule()
		return () => {
			active = false
			clearTimeout(timer)
		}
	}, [accessDenied, autoRefreshEnabled, torrentListRefreshRate, getIncrementalMaindataCallback])

	const resolvedLink = useRef<string | null>(null)
	useEffect(() => {
		if (!linkedHash) {
			resolvedLink.current = null
		} else if (linkedHash !== resolvedLink.current && torrents.some(({ hash }) => hash === linkedHash)) {
			resolvedLink.current = linkedHash
			setSelectedTorrents(new Set([linkedHash]))
			setShowBottomPanel(true)
		}
	}, [linkedHash, torrents, setShowBottomPanel])

	useEffect(() => {
		sortAndFilterTorrentsCallback(torrents)
	}, [sortAndFilterTorrentsCallback, torrents])

	const toggleCopies = useCallback((group: TorrentTableGroup, expanded: boolean) => {
		setExpandedGroups((current) => {
			const next = new Set(current)
			if (expanded) {
				next.delete(group.key)
			} else {
				next.add(group.key)
			}
			return next
		})
		if (expanded) {
			setSelectedTorrents((current) => {
				const copies = group.torrents.slice(1)
				if (!copies.some(({ hash }) => current.has(hash))) {
					return current
				}
				const remaining = new Set(current)
				for (const { hash } of copies) {
					remaining.delete(hash)
				}
				return remaining
			})
		}
	}, [])

	const items = useMemo(
		() =>
			pagedGroups.flatMap((group) => {
				const { torrents } = group
				const hasSelectedCopy = torrents.slice(1).some(({ hash }) => selectedTorrents.has(hash))
				const expanded = expandedGroups.has(group.key) || hasSelectedCopy
				return (expanded ? torrents : torrents.slice(0, 1)).map((torrent, index) => ({
					torrent,
					copy: index > 0,
					group:
						index === 0 && torrents.length > 1
							? { count: torrents.length, expanded, toggle: () => toggleCopies(group, expanded) }
							: undefined,
				}))
			}),
		[pagedGroups, expandedGroups, selectedTorrents, toggleCopies]
	)

	const visibleTorrentKeys = useMemo(() => new Set(items.map(({ torrent }) => torrent.hash)), [items])
	const tableSelection = useMemo(() => {
		const { anchorKey, currentKey } = selectedTorrents
		const rangeOutsidePage = [anchorKey, currentKey].some((key) => key != null && !visibleTorrentKeys.has(key))
		// React Stately cannot extend a range whose endpoints are outside this collection.
		return rangeOutsidePage ? new Set(selectedTorrents) : selectedTorrents
	}, [selectedTorrents, visibleTorrentKeys])
	const selectedTorrentHashes = useMemo(() => Array.from(selectedTorrents, String), [selectedTorrents])
	const selectedTorrentHash = selectedTorrentHashes.length === 1 ? selectedTorrentHashes[0] : undefined

	const triggerRef = useRef<HTMLElement | null>(null)
	const [contextMenuOffset, setContextMenuOffset] = useState(0)
	const { isOpen, onOpen: openContextMenu, onClose: closeContextMenu } = useDisclosure()
	const onContextMenuCallback = (torrentHash: string, target: HTMLElement, x: number) => {
		triggerRef.current = target
		const { left, width } = target.getBoundingClientRect()
		setContextMenuOffset(x - (left + width / 2))
		if (!selectedTorrents.has(torrentHash)) {
			setSelectedTorrents(new Set([torrentHash]))
		}
		openContextMenu()
	}

	return (
		<>
			<PanelGroup direction="vertical" className="h-full w-full">
				<Panel id="main-panel" order={1} className={`flex flex-col ${showBottomPanel ? '' : 'h-full'}`} minSize={30}>
					<TorrentTableTop
						autoRefreshEnabled={autoRefreshEnabled}
						isRefreshing={isLoading}
						onAutoRefreshChange={setAutoRefreshEnabled}
						onIncrementalTorrentRefresh={getIncrementalMaindataCallback}
						onSearchFilterChange={onSearchChange}
						onShowBottomPanelChange={setShowBottomPanel}
						onStatusFilterChange={setStatusFilter}
						onTrackerAlertFilterChange={onTrackerAlertFilterChange}
						onTrackerFilterChange={setTrackerFilter}
						searchFilter={searchFilter}
						selectedTorrentHashes={selectedTorrentHashes}
						serverDownloadSessionTotal={serverState.dl_info_data || 0}
						serverDownloadSpeed={serverState.dl_info_speed || 0}
						serverUploadSessionTotal={serverState.up_info_data || 0}
						serverUploadSpeed={serverState.up_info_speed || 0}
						showBottomPanel={showBottomPanel}
						statusCounts={statusCounts}
						statusFilter={statusFilter}
						trackerAlertCounts={trackerAlertCounts}
						trackerAlertFilter={trackerAlertFilter}
						trackers={trackers}
						trackerFilter={trackerFilter}
						categories={categories}
						categoryFilter={categoryFilter}
						onCategoryFilterChange={setCategoryFilter}
						tags={tags}
						tagFilter={tagFilter}
						onTagFilterChange={setTagFilter}
						torrents={TORRENTS}
					/>
					{getIncrementalMaindataError && (
						<TorrentConnectionAlert accessDenied={accessDenied} isLoading={isLoading} retry={getIncrementalMaindataCallback} />
					)}
					<Table
						isHeaderSticky={true}
						ref={torrentTableRef}
						aria-label="Torrent list"
						classNames={{
							base: 'flex-1 min-h-0',
							wrapper: 'flex-1 min-h-0 rounded-none',
						}}
						isStriped={true}
						color="primary"
						selectedKeys={tableSelection}
						selectionMode="multiple"
						selectionBehavior="replace"
						allowDuplicateSelectionEvents={true}
						sortDescriptor={sortDescriptor}
						onSelectionChange={(selection) => {
							// Keep React Stately's range anchor when the selection is controlled.
							setSelectedTorrents(selection === 'all' ? new Set(visibleTorrentKeys) : selection)
						}}
						onSortChange={setSortDescriptor}
					>
						<TableHeader columns={headerColumns}>
							{(column: ColumnOption) => (
								<TableColumn
									key={column.uid}
									align={['actions', 'state'].includes(column.uid) ? 'center' : 'start'}
									allowsSorting={'sortable' in column ? column.sortable : false}
									hideHeader={column.hideHeader}
									maxWidth={column.uid === 'tracker' ? 80 : undefined}
									width={column.width}
								>
									{column.name}
								</TableColumn>
							)}
						</TableHeader>
						<TableBody
							isLoading={isLoading && items.length === 0}
							items={items}
							loadingContent={<Spinner />}
							emptyContent={
								linkedHash && !getIncrementalMaindataError ? 'This torrent isn’t in the connected client.' : undefined
							}
						>
							{({ torrent, group, copy }) => (
								<TableRow
									key={torrent.hash}
									data-role="torrent-table-row"
									aria-roledescription="torrent table row"
									onContextMenu={(e) => {
										e.preventDefault()
										onContextMenuCallback(torrent.hash, e.currentTarget, e.clientX)
									}}
								>
									{(columnKey) => (
										<TableCell data-role="torrent-table-cell" className="text-nowrap">
											{renderCell(columnKey as ColumnOption['uid'], torrent, group, copy)}
										</TableCell>
									)}
								</TableRow>
							)}
						</TableBody>
					</Table>
					<TorrentTableBottom
						selectedTorrents={selectedTorrents}
						filteredItemsLength={filteredItemsLength}
						onPageChange={goToPage}
						onRowsPerPageChange={onRowsPerPageChange}
						page={page}
						pages={pages}
						rowsPerPage={rowsPerPage}
						groupCopies={groupCopies}
						onGroupCopiesChange={canGroupCopies ? onGroupCopiesChange : undefined}
					/>
				</Panel>
				{showBottomPanel && (
					<>
						<PanelResizeHandle />
						<Panel id="details-panel" order={2} minSize={30} defaultSize={30}>
							<TorrentDetails
								torrentHash={selectedTorrentHash}
								torrentComment={selectedTorrentHash ? TORRENTS.get(selectedTorrentHash)?.comment : undefined}
								torrents={torrents}
							/>
						</Panel>
					</>
				)}
			</PanelGroup>
			<TorrentContextMenu
				isOpen={isOpen}
				onClose={closeContextMenu}
				triggerRef={triggerRef}
				torrentHashes={selectedTorrentHashes}
				torrents={TORRENTS}
				tags={Object.keys(tags)}
				crossOffset={contextMenuOffset}
			/>
		</>
	)
}
