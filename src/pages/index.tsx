import type { QBittorrentServerState } from '@/types/QBittorrentServerState'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'

import type { Selection, SortDescriptor } from '@heroui/react'

import { QBittorrentSyncError, useGetIncrementalMaindata } from '@/api/useGetMaindata'

import { PanelResizeHandle } from '@/components/PanelResizeHandle'
import { type TablePageSize, getSelectedTablePageSize, parseTablePageSize } from '@/components/layout/TablePagination'
import { TorrentContextMenu } from '@/components/torrentContextMenu/TorrentContextMenu'
import { TorrentDetails } from '@/components/torrentDetails/TorrentDetails'
import {
	MOBILE_TORRENT_ROW_HEIGHT,
	TORRENT_VIRTUALIZATION_THRESHOLD,
	TorrentTable,
	type TorrentTableItem,
} from '@/components/torrentTable/TorrentTable'
import { TorrentTableBottom } from '@/components/torrentTable/bottom/TorrentTableBottom'
import type { TorrentTableGroup } from '@/components/torrentTable/groupCrossSeeds'
import { sortAndFilterTorrents } from '@/components/torrentTable/sortAndFilterTorrents'
import { TorrentTableTop } from '@/components/torrentTable/top/TorrentTableTop'
import { useMobileTorrentControls } from '@/components/torrentTable/top/useMobileTorrentControls'
import { TORRENT_TABLE_COLUMNS } from '@/components/torrentTable/torrentColumns'
import type { TorrentStatusCounts } from '@/components/torrentTable/torrentStatus'
import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'

import { useMobileLayout } from '@/hooks/useMobileLayout'
import { usePersistentState } from '@/hooks/usePersistentState'
import { useQBittorrentMaindata } from '@/hooks/useQBittorrentMaindata'
import { useSettings } from '@/hooks/useSettings'
import { clearTorrentDetailsParams } from '@/lib/torrentLinks'
import { Alert, Button, useDisclosure } from '@heroui/react'
import { type Key, type RefObject, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Panel, PanelGroup } from 'react-resizable-panels'
import { useSearchParams } from 'react-router-dom'

type TorrentSelection = Exclude<Selection, 'all'> & { anchorKey?: string | null; currentKey?: string | null }

const DEFAULT_SORT: SortDescriptor = { column: 'added_on', direction: 'descending' }
const MOBILE_COLUMNS = TORRENT_TABLE_COLUMNS.filter(({ uid }) => uid === 'name').map((column) => ({ ...column, sortable: false as const }))
const PAGE_NUMBER_PATTERN = /^[1-9]\d*$/
const singleTorrentItems = new WeakMap<QBittorrentTorrent, TorrentTableItem>()

function itemForSingleTorrent(torrent: QBittorrentTorrent): TorrentTableItem {
	const existing = singleTorrentItems.get(torrent)
	if (existing) {
		return existing
	}
	// Unchanged torrent objects retain their collection nodes when incremental refreshes arrive.
	const item = { torrent, copy: false }
	singleTorrentItems.set(torrent, item)
	return item
}

function resolveTorrentPageSize(rowsPerPage: TablePageSize, autoRowsPerPage: number | undefined) {
	if (rowsPerPage === 'auto') {
		return autoRowsPerPage
	}
	return rowsPerPage === 'all' ? rowsPerPage : Number(rowsPerPage)
}

function useTorrentAutoPageSize(rowsPerPage: TablePageSize, tableRef: RefObject<HTMLTableElement>, rowHeight: number) {
	const [availableHeight, setAvailableHeight] = useState<number>()

	useEffect(() => {
		const table = tableRef.current
		const viewport = table?.parentElement
		if (rowsPerPage !== 'auto' || !table || !viewport) {
			return
		}

		const measure = () => {
			const style = getComputedStyle(viewport)
			const verticalInsets = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce(
				(total, value) => total + (Number.parseFloat(value) || 0),
				0
			)
			const headerHeight = table.tHead?.getBoundingClientRect().height ?? 0
			// The current rows and their scrollbars must not change which rows belong on the page.
			setAvailableHeight(Math.floor(viewport.getBoundingClientRect().height - verticalInsets - headerHeight))
		}

		const observer = new ResizeObserver(measure)
		observer.observe(viewport, { box: 'border-box' })
		if (table.tHead) {
			observer.observe(table.tHead, { box: 'border-box' })
		}
		measure()
		return () => observer.disconnect()
	}, [rowsPerPage, tableRef])

	return availableHeight === undefined ? undefined : Math.max(1, Math.floor(availableHeight / rowHeight))
}

function scrollTorrentListToStart(viewport: HTMLElement | null | undefined) {
	if (viewport) {
		viewport.scrollTop = 0
	}
}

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

function useTorrentPage() {
	const [params, setParams] = useSearchParams()
	const pageParam = params.get('page')
	const page = readPage(pageParam)
	const updatePage = useCallback(
		(nextPage: number, { replace = true, clearTorrent = false } = {}) => {
			const next = new URLSearchParams(params)
			if (clearTorrent) {
				clearTorrentDetailsParams(next)
			}
			if (nextPage !== 1 || next.has('page')) {
				next.set('page', String(nextPage))
			}
			if (next.toString() !== params.toString()) {
				setParams(next, { replace })
			}
		},
		[params, setParams]
	)
	const goToPage = useCallback((nextPage: number) => updatePage(nextPage, { replace: false }), [updatePage])
	return { page, pageParam, updatePage, goToPage }
}

function useTorrentTablePreferences() {
	const [storedPageSize, setRowsPerPage] = usePersistentState('rowsPerPage', '20')
	const [storedSort, setSortDescriptor] = usePersistentState('torrentSort', DEFAULT_SORT)
	return {
		rowsPerPage: parseTablePageSize(storedPageSize, true) ?? '20',
		setRowsPerPage,
		sortDescriptor: isTorrentSort(storedSort) ? storedSort : DEFAULT_SORT,
		setSortDescriptor,
	}
}

function useTorrentTableLayout(visibleColumns: Selection, groupCopies: boolean, mobile: boolean) {
	const headerColumns = useMemo(() => {
		if (visibleColumns === 'all') {
			return TORRENT_TABLE_COLUMNS
		}
		return TORRENT_TABLE_COLUMNS.filter((column) => visibleColumns.has(column.uid))
	}, [visibleColumns])
	const groupTorrents = groupCopies && (mobile || headerColumns.some(({ uid }) => uid === 'name'))
	const desktopRowHeight = groupTorrents ? 40 : 36
	return {
		headerColumns: mobile ? MOBILE_COLUMNS : headerColumns,
		groupTorrents,
		rowHeight: mobile ? MOBILE_TORRENT_ROW_HEIGHT : desktopRowHeight,
	}
}

function TorrentConnectionAlert({ description, isLoading, retry }: { description: string; isLoading: boolean; retry: () => void }) {
	return (
		<Alert
			color="warning"
			variant="flat"
			hideIcon={true}
			className="mx-3 mb-3 w-auto shrink-0 flex-wrap"
			description={description}
			endContent={
				<Button size="sm" variant="flat" isLoading={isLoading} onPress={retry}>
					Retry connection
				</Button>
			}
		/>
	)
}

function torrentConnectionMessage(status: number | undefined) {
	switch (status) {
		case 401:
		case 403:
			return 'qBittorrent denied access. Check the qBittorrent API token configured on the QWB server.'
		case 504:
			return 'The torrent list request timed out. Check the connection to qBittorrent and the QWB request timeout.'
		default:
			return 'Could not load torrents. Check that the QWB server can reach qBittorrent.'
	}
}

function useTorrentDetailsLink(
	torrents: ReadonlyMap<string, QBittorrentTorrent>,
	showBottomPanel: boolean,
	openTorrent: (hash: string) => void
) {
	const [params, setParams] = useSearchParams()
	const linkedHash = params.get('torrent')?.toLowerCase()
	const linkedTorrent = linkedHash ? torrents.get(linkedHash) : undefined
	const filterLinkedTorrent = Boolean(linkedHash && params.get('torrentView') !== 'details')
	const focusedTorrent = filterLinkedTorrent ? linkedTorrent : undefined
	const resolvedLink = useRef<string | null>(null)
	const torrentDetailsTitle = useRef<HTMLHeadingElement>(null)

	const clearTorrentLink = useCallback(() => {
		if (linkedHash) {
			const next = new URLSearchParams(params)
			clearTorrentDetailsParams(next)
			setParams(next, { replace: true })
		}
	}, [linkedHash, params, setParams])

	useEffect(() => {
		if (!linkedHash) {
			resolvedLink.current = null
		} else if (linkedTorrent && linkedHash !== resolvedLink.current) {
			resolvedLink.current = linkedHash
			openTorrent(linkedHash)
		}
	}, [linkedHash, linkedTorrent, openTorrent])

	const openedTorrent = showBottomPanel ? linkedTorrent : undefined
	const openedHash = openedTorrent?.hash
	useEffect(() => {
		if (openedHash) {
			torrentDetailsTitle.current?.focus({ preventScroll: true })
		}
	}, [openedHash])

	return { linkedHash, linkedTorrent, focusedTorrent, filterLinkedTorrent, openedTorrent, clearTorrentLink, torrentDetailsTitle }
}

export function IndexPage() {
	const { page, pageParam, updatePage, goToPage } = useTorrentPage()
	const { visibleColumns, torrentListRefreshRate, groupCopies } = useSettings()
	const { TORRENTS, mergeMaindata } = useQBittorrentMaindata()
	const mobile = useMobileLayout()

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
	const [searchFilter, setSearchFilter] = useState('')
	const [selectedTorrents, setSelectedTorrents] = useState<TorrentSelection>(() => new Set())
	const [expandedGroups, setExpandedGroups] = useState(new Set<string>())
	const { rowsPerPage, setRowsPerPage, sortDescriptor, setSortDescriptor } = useTorrentTablePreferences()
	const [serverState, setServerState] = useState<QBittorrentServerState>({})
	const [autoRefreshEnabled, setAutoRefreshEnabled] = usePersistentState('autoRefresh', true)
	const [showBottomPanel, setShowBottomPanel] = usePersistentState('showBottomPanel', false)
	const [pages, setPages] = useState(1)
	// const [selectionMode, setSelectionMode] = usePersistentState<SelectionMode>('selectionMode', 'multiple')
	const torrentTableRef = useRef<HTMLTableElement>(null)
	const virtualizedViewportRef = useRef<HTMLDivElement>(null)
	const openLinkedTorrent = useCallback(
		(hash: string) => {
			setSelectedTorrents(new Set([hash]))
			setShowBottomPanel(true)
		},
		[setShowBottomPanel]
	)
	const { linkedHash, linkedTorrent, focusedTorrent, filterLinkedTorrent, openedTorrent, clearTorrentLink, torrentDetailsTitle } =
		useTorrentDetailsLink(TORRENTS, showBottomPanel, openLinkedTorrent)

	const { headerColumns, groupTorrents, rowHeight } = useTorrentTableLayout(visibleColumns, groupCopies, mobile)
	const autoRowsPerPage = useTorrentAutoPageSize(rowsPerPage, torrentTableRef, rowHeight)

	const onRowsPerPageChange = useCallback(
		(value: Selection) => {
			const size = getSelectedTablePageSize(value, true)
			if (!size) {
				return
			}
			setRowsPerPage(size)
			updatePage(1)
		},
		[setRowsPerPage, updatePage]
	)

	const onSearchChange = useCallback(
		(value?: string) => {
			setSearchFilter(value ?? '')
			scrollTorrentListToStart(virtualizedViewportRef.current)
			updatePage(1, { clearTorrent: filterLinkedTorrent })
		},
		[filterLinkedTorrent, updatePage]
	)

	const onTrackerAlertFilterChange = useCallback(
		(filter: TrackerAlertFilter) => {
			setTrackerAlertFilter(filter)
			updatePage(1)
		},
		[updatePage]
	)

	const [pagedGroups, setPagedGroups] = useState<TorrentTableGroup[]>([])

	const sortAndFilterTorrentsCallback = useCallback(
		(torrents: QBittorrentTorrent[]) => {
			const pageSize = resolveTorrentPageSize(rowsPerPage, autoRowsPerPage)
			if (!loaded || pageSize === undefined) {
				return
			}
			startTransition(() => {
				const { pagedGroups, pagesCount: pages } = sortAndFilterTorrents(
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
					groupTorrents
				)
				const lastPage = Math.max(1, pages)
				if (page > lastPage) {
					updatePage(lastPage)
					return
				}
				if (pageParam !== null && pageParam !== String(page)) {
					updatePage(page)
				}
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
			groupTorrents,
		]
	)

	const [getIncrementalMaindata, isLoading, getIncrementalMaindataError] = useGetIncrementalMaindata()
	const syncStatus = getIncrementalMaindataError instanceof QBittorrentSyncError ? getIncrementalMaindataError.status : undefined
	const accessDenied = syncStatus === 401 || syncStatus === 403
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

	const previousGrouping = useRef(groupTorrents)
	useEffect(() => {
		const changed = previousGrouping.current !== groupTorrents
		previousGrouping.current = groupTorrents
		if (changed && page > 1) {
			updatePage(1)
			return
		}
		sortAndFilterTorrentsCallback(torrents)
	}, [groupTorrents, page, updatePage, sortAndFilterTorrentsCallback, torrents])

	const toggleCopies = useCallback(
		(group: TorrentTableGroup, expanded: boolean) => {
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
				const copies = group.torrents.slice(1)
				if (copies.some(({ hash }) => hash === linkedHash)) {
					clearTorrentLink()
				}
				setSelectedTorrents((current) => {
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
		},
		[clearTorrentLink, linkedHash]
	)

	const {
		items,
		page: tablePage,
		pages: tablePages,
		virtualized: virtualizeRows,
	} = useMemo(() => {
		if (focusedTorrent) {
			return { items: [itemForSingleTorrent(focusedTorrent)], page: 1, pages: 1, virtualized: false }
		}
		const items = pagedGroups.flatMap((group) => {
			const { torrents } = group
			if (torrents.length === 1) {
				return [itemForSingleTorrent(torrents[0])]
			}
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
		})
		return { items, page, pages, virtualized: rowsPerPage === 'all' && torrents.length >= TORRENT_VIRTUALIZATION_THRESHOLD }
	}, [focusedTorrent, pagedGroups, expandedGroups, selectedTorrents, toggleCopies, page, pages, rowsPerPage, torrents.length])

	// biome-ignore lint/correctness/useExhaustiveDependencies: Reset the scroll position each time the page or page size changes.
	useEffect(() => {
		scrollTorrentListToStart(virtualizedViewportRef.current ?? torrentTableRef.current?.parentElement)
	}, [tablePage, rowsPerPage, virtualizeRows])

	const visibleTorrentKeys = useMemo(() => new Set(items.map(({ torrent }) => torrent.hash)), [items])
	const tableSelection = useMemo(() => {
		const { anchorKey, currentKey } = selectedTorrents
		const rangeOutsidePage = [anchorKey, currentKey].some((key) => key != null && !visibleTorrentKeys.has(key))
		// React Stately cannot extend a range whose endpoints are outside this collection.
		return rangeOutsidePage ? new Set(selectedTorrents) : selectedTorrents
	}, [selectedTorrents, visibleTorrentKeys])
	const selectedTorrentHashes = useMemo(() => Array.from(selectedTorrents, String), [selectedTorrents])
	const selectedTorrentHash = selectedTorrentHashes.length === 1 ? selectedTorrentHashes[0] : undefined
	const detailsTorrent = TORRENTS.get(linkedHash ?? selectedTorrentHash ?? '')
	function onTorrentSelectionChange(selection: Selection) {
		if (selection === 'all' || selection.size !== 1 || (linkedHash && !selection.has(linkedHash))) {
			clearTorrentLink()
		}
		// Keep React Stately's range anchor when the selection is controlled.
		setSelectedTorrents(selection === 'all' ? new Set(visibleTorrentKeys) : selection)
	}

	function showMobileTorrent(key: Key) {
		const hash = String(key)
		if (linkedHash && linkedHash !== hash) {
			clearTorrentLink()
		}
		openLinkedTorrent(hash)
	}

	const { controls, selecting, onTorrentOpen } = useMobileTorrentControls(mobile, sortDescriptor, setSortDescriptor, showMobileTorrent)

	const triggerRef = useRef<HTMLElement | null>(null)
	const [contextMenuOffset, setContextMenuOffset] = useState(0)
	const { isOpen, onOpen: openContextMenu, onClose: closeContextMenu } = useDisclosure()
	const onContextMenuCallback = (torrentHash: string, target: HTMLElement, x: number) => {
		triggerRef.current = target
		const { left, width } = target.getBoundingClientRect()
		setContextMenuOffset(x - (left + width / 2))
		if (selectedTorrents.size < 2 && !selectedTorrents.has(torrentHash)) {
			clearTorrentLink()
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
						onShowBottomPanelChange={(show) => {
							if (!show) {
								clearTorrentLink()
							}
							setShowBottomPanel(show)
						}}
						onStatusFilterChange={setStatusFilter}
						onTrackerAlertFilterChange={onTrackerAlertFilterChange}
						onTrackerFilterChange={setTrackerFilter}
						searchFilter={focusedTorrent?.hash ?? searchFilter}
						selectedTorrentHashes={selectedTorrentHashes}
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
						mobileControls={controls}
					/>
					{getIncrementalMaindataError && (
						<TorrentConnectionAlert
							description={torrentConnectionMessage(syncStatus)}
							isLoading={isLoading}
							retry={getIncrementalMaindataCallback}
						/>
					)}
					{linkedHash && loaded && !linkedTorrent && !getIncrementalMaindataError && (
						<Alert
							color="warning"
							variant="flat"
							hideIcon={true}
							className="mx-3 mb-3 w-auto shrink-0"
							description="This torrent isn’t in the connected client."
						/>
					)}
					<TorrentTable
						virtualized={virtualizeRows}
						columns={headerColumns}
						items={items}
						rowHeight={rowHeight}
						mobile={mobile}
						selecting={selecting}
						tableRef={torrentTableRef}
						viewportRef={virtualizedViewportRef}
						isLoading={isLoading}
						selectedKeys={tableSelection}
						sortDescriptor={sortDescriptor}
						onSelectionChange={onTorrentSelectionChange}
						onSortChange={setSortDescriptor}
						onTorrentOpen={onTorrentOpen}
						onTorrentContextMenu={onContextMenuCallback}
					/>
					<TorrentTableBottom
						onPageChange={goToPage}
						onRowsPerPageChange={onRowsPerPageChange}
						page={tablePage}
						pages={tablePages}
						rowsPerPage={rowsPerPage}
						serverDownloadSessionTotal={serverState.dl_info_data ?? 0}
						serverDownloadSpeed={serverState.dl_info_speed ?? 0}
						serverUploadSessionTotal={serverState.up_info_data ?? 0}
						serverUploadSpeed={serverState.up_info_speed ?? 0}
					/>
				</Panel>
				{showBottomPanel && (
					<>
						<PanelResizeHandle />
						<Panel id="details-panel" order={2} minSize={30} defaultSize={30} className="flex min-h-0 min-w-0 flex-col">
							{openedTorrent && (
								<h2
									ref={torrentDetailsTitle}
									className="shrink-0 truncate px-4 py-2 text-small font-semibold"
									tabIndex={-1}
									title={openedTorrent.name}
								>
									{openedTorrent.name}
								</h2>
							)}
							<div className="min-h-0 flex-1">
								<TorrentDetails
									key={linkedHash ?? undefined}
									torrentHash={detailsTorrent?.hash}
									torrentComment={detailsTorrent?.comment}
									torrents={torrents}
								/>
							</div>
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
