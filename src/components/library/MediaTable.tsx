import { SearchInput } from '@/components/layout/SearchInput'
import { TablePagination } from '@/components/layout/TablePagination'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useTablePageSize } from '@/hooks/useTablePageSize'
import { compileSearchPattern } from '@/lib/search'
import {
	Button,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	type Selection,
	type SortDescriptor,
	Spinner,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	type TableProps,
	TableRow,
} from '@heroui/react'
import type { CSSProperties, MouseEvent, ReactNode, RefObject } from 'react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { VirtualMediaTable } from './VirtualMediaTable.tsx'
import '@/styles/library-collection.css'

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const splitWords = /\s+/
const searchLabelPrefix = /^Search\b/
const virtualRowThreshold = 200
type Key = string | number

export interface MediaColumn<Row> {
	key: string
	label: string
	cell: (row: Row) => ReactNode
	sort?: (row: Row) => string | number | null
	sortable?: boolean
	rowHeader?: boolean
	virtualWidth?: number
	compact?: { span?: 'half' | 'three-quarters' | 'full'; showLabel?: boolean }
}

const compactTableSlots = {
	table: 'max-lg:block max-lg:w-full',
	thead: 'max-lg:hidden',
	tbody: 'max-lg:flex max-lg:flex-col max-lg:gap-2 max-lg:after:hidden',
	tr: 'max-lg:grid max-lg:min-w-0 max-lg:grid-cols-[minmax(0,1.15fr)_repeat(3,minmax(0,1fr))] max-lg:items-start max-lg:gap-x-2 max-lg:gap-y-2 max-lg:rounded-medium max-lg:border max-lg:border-divider max-lg:px-2 max-lg:py-2',
	td: 'max-lg:w-auto max-lg:min-w-0 max-lg:whitespace-normal max-lg:p-0 max-lg:before:hidden max-lg:[overflow-wrap:anywhere]',
	emptyWrapper: 'max-lg:block max-lg:w-full max-lg:py-4',
}
const compactColumnSpan = { half: 'max-lg:col-span-2', 'three-quarters': 'max-lg:col-span-3', full: 'max-lg:col-span-full' }
function collectionViewport(query: string) {
	return {
		matches: () => window.matchMedia?.(query).matches ?? false,
		subscribe(listener: () => void) {
			const viewport = window.matchMedia?.(query)
			viewport?.addEventListener('change', listener)
			return () => viewport?.removeEventListener('change', listener)
		},
	}
}

const collectionList = collectionViewport('(max-width: 1023px)')
const detailList = collectionViewport('(max-width: 1199px)')

export function useCollectionListLayout(includeLargeTablets = false) {
	const viewport = includeLargeTablets ? detailList : collectionList
	return useSyncExternalStore(viewport.subscribe, viewport.matches, () => false)
}

function collectionColumns<Row>(columns: MediaColumn<Row>[], cell?: (row: Row) => ReactNode): MediaColumn<Row>[] {
	const heading = columns.find(({ rowHeader }) => rowHeader) ?? columns[0]
	return heading && cell ? [{ ...heading, cell, compact: { span: 'full' } }] : columns
}

function useCollectionRows<Row>(columns: MediaColumn<Row>[], renderCompactRow: ((row: Row) => ReactNode) | undefined, tablet: boolean) {
	const compact = useCollectionListLayout(tablet) && Boolean(renderCompactRow)
	return { compact, shownColumns: compact ? collectionColumns(columns, renderCompactRow) : columns }
}

function compareValues(a: string | number | null, b: string | number | null, order: 1 | -1) {
	if (a === null) {
		return b === null ? 0 : 1
	}
	if (b === null) {
		return -1
	}
	return order * (typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b)))
}

function resetTableScroll(tableRef: RefObject<HTMLElement>) {
	const wrapper = tableRef.current?.parentElement
	if (wrapper) {
		wrapper.scrollTop = 0
	}
}

function useTableScroll(scrollRef: RefObject<HTMLElement>, pageResetKey: string | undefined) {
	const virtualScrollRef = useRef<HTMLDivElement | HTMLTableElement>(null)
	function resetVirtualScroll() {
		if (virtualScrollRef.current) {
			virtualScrollRef.current.scrollTop = 0
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: Changing the filter scope resets the virtual viewport.
	useLayoutEffect(resetVirtualScroll, [pageResetKey])
	return {
		virtualScrollRef,
		resetScroll() {
			resetTableScroll(scrollRef)
			resetVirtualScroll()
		},
	}
}

function tableLayout(fillViewport: boolean, paginate: boolean, viewportHeight: number | undefined) {
	const areaClass = 'flex min-w-0 flex-col gap-3'
	const wrapperClass = 'qwb-table-surface min-w-0 overflow-auto border border-divider shadow-none px-3 py-2'
	// Keep HeroUI's row backgrounds behind text nodes as well as wrapped controls.
	const td = 'isolate before:-z-10'
	if (!paginate) {
		return { area: { className: areaClass }, slots: { wrapper: wrapperClass, td } }
	}
	if (fillViewport) {
		return {
			area: { 'data-library-table-fill': '', className: `${areaClass} min-h-44 flex-1` },
			slots: { base: 'min-h-0 min-w-0 flex-1', wrapper: `${wrapperClass} min-h-0 flex-1`, td },
		}
	}
	const height = viewportHeight === undefined ? 'calc(100dvh - 8rem)' : `${viewportHeight}px`
	return {
		area: { className: areaClass, style: { '--library-table-height': height } as CSSProperties },
		slots: { wrapper: `${wrapperClass} max-h-[var(--library-table-height)]`, td },
	}
}

function showVirtualRows(rowsPerPage: number | string, count: number, hasDetails: boolean) {
	return !hasDetails && rowsPerPage === 'all' && count > virtualRowThreshold
}

function compactTableClasses(slots: ReturnType<typeof tableLayout>['slots'], selectable: boolean) {
	const checkbox = 'max-lg:relative max-lg:[&>td:first-child]:absolute max-lg:[&>td:first-child]:start-2 max-lg:[&>td:first-child]:top-2'
	return {
		...slots,
		...compactTableSlots,
		tr: selectable ? `${compactTableSlots.tr} ${checkbox} max-lg:[&>[role=rowheader]]:ps-8` : compactTableSlots.tr,
		td: `${slots.td} ${compactTableSlots.td}`,
		wrapper: `${slots.wrapper} max-lg:border-0 max-lg:bg-transparent max-lg:p-0`,
	}
}

function displayTableClasses(slots: ReturnType<typeof tableLayout>['slots'], compact: boolean, selectable: boolean) {
	return compact ? compactTableClasses(slots, selectable) : slots
}

function columnSizing(column: string, fillColumn: string | undefined, compactCards: boolean) {
	if (fillColumn === undefined) {
		return ''
	}
	if (column === fillColumn) {
		return `w-full min-w-40 [overflow-wrap:anywhere] ${compactCards ? 'lg:max-xl:min-w-32' : ''}`
	}
	return `w-px whitespace-nowrap px-2 ${compactCards ? 'lg:max-xl:px-1' : ''}`
}

function renderMediaCell<Row>(column: MediaColumn<Row>, row: Row, fillColumn: string | undefined, compactCards: boolean) {
	const compact = compactCards ? column.compact : undefined
	const span = compact?.span ? compactColumnSpan[compact.span] : ''
	return (
		<TableCell key={column.key} className={`text-small ${columnSizing(column.key, fillColumn, compactCards)} ${span}`}>
			{compact?.showLabel && <span className="block text-tiny text-default-600 lg:hidden">{column.label}</span>}
			{column.cell(row)}
		</TableCell>
	)
}

function isSearch(value: unknown): value is string {
	return typeof value === 'string'
}

function useMediaSearch<Row>(tableId: string | undefined, fields: ((row: Row) => string[]) | undefined) {
	const [search, setSearch] = useLibraryTablePreference(tableId, 'search', '', isSearch)
	const query = fields ? search : ''
	const pattern = useMemo(() => compileMediaSearch(query), [query])
	const filterRowsBySearch = useCallback(
		(rows: Row[]) => (fields ? filterMediaRows(rows, pattern.matches, fields) : [...rows]),
		[fields, pattern.matches]
	)
	return { search, setSearch, pattern, filterRowsBySearch }
}

function isSort<Row>(value: unknown, columns: MediaColumn<Row>[]): value is SortDescriptor {
	if (typeof value !== 'object' || value === null || !('column' in value) || !('direction' in value)) {
		return false
	}
	const { column, direction } = value
	return (
		(direction === 'ascending' || direction === 'descending') && columns.some(({ key, sort }) => key === column && sort !== undefined)
	)
}

export function compileMediaSearch(query: string) {
	const regex = compileSearchPattern(query)
	if (regex) {
		return { matches: (fields: string[]) => fields.some(regex.matches), error: regex.error }
	}
	const terms = query.trim().toLocaleLowerCase().split(splitWords).filter(Boolean)
	if (terms.length === 0) {
		return { matches: undefined, error: undefined }
	}
	return {
		matches: (fields: string[]) => {
			const lowercase = fields.map((field) => field.toLocaleLowerCase())
			return terms.every((term) => lowercase.some((field) => field.includes(term)))
		},
		error: undefined,
	}
}

export function filterMediaRows<Row>(
	rows: Row[],
	matches: ReturnType<typeof compileMediaSearch>['matches'],
	searchFields: (row: Row) => string[]
) {
	return matches ? rows.filter((row) => matches(searchFields(row))) : [...rows]
}

function sortMediaRows<Row>(rows: Row[], columns: MediaColumn<Row>[], sort: SortDescriptor | undefined) {
	const sortValue = columns.find((column) => column.key === sort?.column)?.sort
	if (sortValue) {
		const order = sort?.direction === 'descending' ? -1 : 1
		rows.sort((a, b) => compareValues(sortValue(a), sortValue(b), order))
	}
	return rows
}

function tableEmptyState({ error, matches }: ReturnType<typeof compileMediaSearch>, rowCount: number, emptyContent: ReactNode) {
	if (error) {
		return null
	}
	return matches && rowCount > 0 ? 'No rows match this search.' : emptyContent
}

interface RemoteTable {
	sort: SortDescriptor
	onSortChange: (sort: SortDescriptor) => void
	page: number
	pages: number
	onPageChange: (page: number) => void
	rowsPerPage: string
	onRowsPerPageChange: (selection: Selection) => void
	tableRef: RefObject<HTMLTableElement>
}

function useMediaTablePaging<Row>(
	rows: Row[],
	tableId: string | undefined,
	paginate: boolean,
	remote: RemoteTable | undefined,
	pageResetKey: string | undefined,
	cards: boolean,
	allowAllRows: boolean
) {
	const [page, setPage] = useState(1)
	const previousResetKey = useRef(pageResetKey)
	const { pageSize, rowsPerPage, setRowsPerPage, tableRef, cardRef, viewportHeight } = useTablePageSize(
		paginate ? tableId : undefined,
		cards,
		allowAllRows
	)
	const pages = Math.max(1, Math.ceil(rows.length / pageSize))
	const currentPage = Math.min(page, pages)
	const items = remote || !paginate || rowsPerPage === 'all' ? rows : rows.slice((currentPage - 1) * pageSize, currentPage * pageSize)

	useLayoutEffect(() => {
		if (previousResetKey.current !== pageResetKey) {
			previousResetKey.current = pageResetKey
			setPage(1)
			resetTableScroll(cards ? cardRef : tableRef)
		}
	}, [pageResetKey, cards, cardRef, tableRef])

	const pagination = remote ?? {
		page: currentPage,
		pages,
		onPageChange: setPage,
		rowsPerPage,
		onRowsPerPageChange: (selection: Selection) => {
			setRowsPerPage(selection)
			setPage(1)
		},
		tableRef,
	}
	return {
		items,
		pagination,
		cardRef,
		scrollRef: cards ? cardRef : pagination.tableRef,
		viewportHeight,
		resetPage: () => setPage(1),
	}
}

function renderToolbar(search: ReactNode, controls: ReactNode, mobileSort: ReactNode, collection: boolean) {
	if (!(search || controls || mobileSort)) {
		return null
	}
	return (
		<div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 ${collection ? 'qwb-collection-toolbar' : ''}`}>
			{search}
			{controls}
			{mobileSort}
		</div>
	)
}

function resolveTableControls<Row>(controls: MediaTableProps<Row>['controls'], filter: (rows: Row[]) => Row[]) {
	return typeof controls === 'function' ? controls(filter) : controls
}

const sortDirections = ['ascending', 'descending'] as const

function CompactTableSort<Row>({
	label,
	columns,
	sort,
	onSort,
	alwaysVisible,
}: {
	label: string
	columns: MediaColumn<Row>[]
	sort: SortDescriptor | undefined
	onSort: (descriptor: SortDescriptor) => void
	alwaysVisible: boolean
}) {
	const options = columns
		.filter((column) => column.sort || column.sortable)
		.flatMap((column) =>
			sortDirections.map((direction) => ({
				key: `${column.key}:${direction}`,
				label: `${column.label} ${direction}`,
				column: column.key,
				direction,
			}))
		)
	if (options.length === 0) {
		return null
	}
	const sortLabel = `Sort ${label.toLocaleLowerCase()}`
	return (
		<Dropdown placement="bottom-end" classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					aria-label={sortLabel}
					className={`qwb-glass-control shrink-0 max-sm:min-h-11 ${alwaysVisible ? '' : 'lg:hidden'}`}
					variant="flat"
				>
					Sort
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label={sortLabel}
				items={options}
				selectionMode="single"
				selectedKeys={sort ? [`${sort.column}:${sort.direction}`] : []}
				onAction={(key) => {
					const option = options.find((entry) => entry.key === key)
					if (option) {
						onSort({ column: option.column, direction: option.direction })
					}
				}}
			>
				{(option) => <DropdownItem key={option.key}>{option.label}</DropdownItem>}
			</DropdownMenu>
		</Dropdown>
	)
}

type RowSelection<Row> = {
	keys: ReadonlySet<Key> & { anchorKey?: Key | null; currentKey?: Key | null }
	onChange: (selection: Selection, pageKeys: Key[]) => void
	isSelectable: (row: Row) => boolean
}

function tableSelection<Row>(selection: RowSelection<Row> | undefined, items: Row[], rowKey: (row: Row) => Key) {
	if (!selection) {
		return undefined
	}
	const pageKeys: Key[] = []
	const disabledKeys: Key[] = []
	const { keys: selectedKeys } = selection
	for (const item of items) {
		const keys = selection.isSelectable(item) ? pageKeys : disabledKeys
		keys.push(rowKey(item))
	}
	const pageSelection = pageKeys.filter((key) => selectedKeys.has(key))
	const { anchorKey, currentKey } = selectedKeys
	const rangeOutsidePage = [anchorKey, currentKey].some((key) => key != null && !pageKeys.includes(key))
	return {
		selectionMode: 'multiple' as const,
		selectionBehavior: 'replace' as const,
		allowDuplicateSelectionEvents: true,
		showSelectionCheckboxes: true,
		disabledBehavior: 'selection' as const,
		// React Stately stores the range anchor on its selection object.
		selectedKeys: pageSelection.length === selectedKeys.size && !rangeOutsidePage ? selectedKeys : pageSelection,
		disabledKeys,
		onSelectionChange: (keys: Selection) => selection.onChange(keys, pageKeys),
	}
}

type MediaTableProps<Row> = {
	sharedSort?: { descriptor: SortDescriptor; onSortChange: (descriptor: SortDescriptor) => void }
	label: string
	columns: MediaColumn<Row>[]
	rows: Row[]
	rowKey: (row: Row) => Key
	measureRow?: (row: Row) => boolean
	renderRowDetails?: (row: Row) => ReactNode
	renderCompactRow?: (row: Row) => ReactNode
	compactAtTablet?: boolean
	fillViewport?: boolean
	allowAllRows?: boolean
	fillColumn?: string
	compactCards?: boolean
	searchLabel?: string
	searchFields?: (row: Row) => string[]
	renderCard?: (row: Row) => ReactNode
	loading?: boolean
	emptyContent: ReactNode
	controls?: ReactNode | ((filterRowsBySearch: (rows: Row[]) => Row[]) => ReactNode)
	summary?: ReactNode
	rowSelection?: RowSelection<Row>
	onRowContextMenu?: (row: Row, event: MouseEvent<HTMLElement>) => void
	belowRows?: ReactNode
} & (
	| {
			tableId: string
			initialSort: SortDescriptor
			remote?: never
			paginate?: boolean
			pageResetKey?: string
	  }
	| { tableId?: never; initialSort?: never; remote: RemoteTable; paginate?: never; pageResetKey?: never }
)

function MediaCardGrid<Row>({
	cardRef,
	label,
	items,
	rowKey,
	renderCard,
	loading,
	emptyContent,
}: {
	cardRef: RefObject<HTMLUListElement>
	label: string
	items: Row[]
	rowKey: (row: Row) => Key
	renderCard: (row: Row) => ReactNode
	loading?: boolean
	emptyContent: ReactNode
}) {
	return (
		<div className="min-h-0 flex-1 overflow-auto" aria-busy={loading}>
			<ul
				ref={cardRef}
				aria-label={label}
				className="grid grid-cols-2 items-start gap-3 p-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8"
			>
				{items.map((row) => (
					<li key={rowKey(row)} data-list-table-row="" className="min-w-0">
						{renderCard(row)}
					</li>
				))}
			</ul>
			{loading && <Spinner aria-label={`Loading ${label.toLocaleLowerCase()}`} size="sm" />}
			{!loading && items.length === 0 && <div className="p-3 text-small text-default-600">{emptyContent}</div>}
		</div>
	)
}

function NativeMediaTable<Row>({
	label,
	items,
	columns,
	rowKey,
	measureRow,
	renderRowDetails,
	fillColumn,
	compactCards,
	loading,
	emptyContent,
	onRowContextMenu,
	tableRef,
	classNames,
	sortDescriptor,
	onSortChange,
	selection,
}: Pick<
	MediaTableProps<Row>,
	| 'label'
	| 'columns'
	| 'rowKey'
	| 'measureRow'
	| 'renderRowDetails'
	| 'fillColumn'
	| 'compactCards'
	| 'loading'
	| 'emptyContent'
	| 'onRowContextMenu'
> & {
	items: Row[]
	tableRef: RefObject<HTMLTableElement>
	classNames: TableProps['classNames']
	sortDescriptor: SortDescriptor | undefined
	onSortChange: (sort: SortDescriptor) => void
	selection: ReturnType<typeof tableSelection<Row>>
}) {
	return (
		<Table
			ref={tableRef}
			aria-label={label}
			isStriped={true}
			isHeaderSticky={true}
			color="primary"
			classNames={classNames}
			sortDescriptor={sortDescriptor}
			onSortChange={onSortChange}
			{...selection}
		>
			<TableHeader>
				{columns.map((column) => (
					<TableColumn
						key={column.key}
						allowsSorting={Boolean(column.sort ?? column.sortable)}
						isRowHeader={column.rowHeader}
						className={`text-nowrap ${columnSizing(column.key, fillColumn, Boolean(compactCards))}`}
					>
						{column.label}
					</TableColumn>
				))}
			</TableHeader>
			<TableBody
				isLoading={loading}
				loadingContent={<Spinner aria-label={`Loading ${label.toLocaleLowerCase()}`} size="sm" />}
				emptyContent={emptyContent}
			>
				{items.flatMap((row) => {
					const details = renderRowDetails?.(row)
					const key = rowKey(row)
					const regularRow = (
						<TableRow
							key={key}
							className={details && compactCards ? 'max-lg:rounded-b-none' : undefined}
							data-list-table-row={(measureRow?.(row) ?? true) ? '' : undefined}
							onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(row, event) : undefined}
						>
							{columns.map((column) => renderMediaCell(column, row, fillColumn, Boolean(compactCards)))}
						</TableRow>
					)
					return details
						? [
								regularRow,
								<TableRow
									key={`${key}:details`}
									className={compactCards ? 'max-lg:-mt-2 max-lg:rounded-t-none' : undefined}
								>
									<TableCell colSpan={columns.length} className="p-0 max-lg:col-span-full">
										{details}
									</TableCell>
								</TableRow>,
							]
						: regularRow
				})}
			</TableBody>
		</Table>
	)
}

export function MediaTable<Row>({
	label,
	columns,
	rows,
	rowKey,
	measureRow,
	renderRowDetails,
	renderCompactRow,
	compactAtTablet = false,
	fillViewport = false,
	fillColumn,
	compactCards = false,
	searchLabel,
	searchFields,
	renderCard,
	tableId,
	initialSort,
	sharedSort,
	remote,
	paginate = true,
	allowAllRows = false,
	pageResetKey,
	loading,
	emptyContent,
	controls,
	summary,
	rowSelection,
	onRowContextMenu,
	belowRows,
}: MediaTableProps<Row>) {
	const { compact: compactCollection, shownColumns } = useCollectionRows(columns, renderCompactRow, compactAtTablet)
	const { search, setSearch, pattern: searchPattern, filterRowsBySearch } = useMediaSearch(tableId, searchFields)
	const [sort, setSort] = useLibraryTablePreference(tableId, 'sort', initialSort, (value): value is SortDescriptor =>
		isSort(value, columns)
	)
	const localSort = sharedSort?.descriptor ?? sort
	const filtered = useMemo(
		() => (remote ? rows : sortMediaRows(filterRowsBySearch(rows), columns, localSort)),
		[rows, filterRowsBySearch, columns, localSort, remote]
	)
	const { items, pagination, cardRef, scrollRef, viewportHeight, resetPage } = useMediaTablePaging(
		filtered,
		tableId,
		paginate,
		remote,
		pageResetKey,
		Boolean(renderCard),
		allowAllRows
	)
	const layout = tableLayout(fillViewport, paginate, viewportHeight)
	const virtualized = showVirtualRows(pagination.rowsPerPage, items.length, Boolean(renderRowDetails))
	const tableClasses = displayTableClasses(layout.slots, compactCards, Boolean(rowSelection))
	const { virtualScrollRef, resetScroll } = useTableScroll(scrollRef, pageResetKey)
	const sortDescriptor = remote?.sort ?? localSort
	const selectionProps = tableSelection(rowSelection, items, rowKey)
	const saveLocalSort = sharedSort?.onSortChange ?? setSort
	const saveSort =
		remote?.onSortChange ??
		((descriptor: SortDescriptor) => {
			saveLocalSort(descriptor)
			resetPage()
		})
	function changeSort(descriptor: SortDescriptor) {
		resetScroll()
		saveSort(descriptor)
	}
	const searchInput = searchLabel && (
		<SearchInput
			label={searchLabel}
			placeholder={searchLabel.replace(searchLabelPrefix, 'Filter')}
			value={search}
			error={searchPattern.error}
			compact={compactCards}
			onChange={(value) => {
				resetScroll()
				setSearch(value)
				resetPage()
			}}
		/>
	)
	const empty = tableEmptyState(searchPattern, rows.length, emptyContent)

	return (
		<div data-library-table="" data-native-collection-list={compactCollection || undefined} {...layout.area}>
			{renderToolbar(
				searchInput,
				resolveTableControls(controls, filterRowsBySearch),
				(compactCards || renderCard) && (
					<CompactTableSort
						label={label}
						columns={columns}
						sort={sortDescriptor}
						onSort={changeSort}
						alwaysVisible={Boolean(renderCard)}
					/>
				),
				Boolean(renderCompactRow)
			)}
			{renderCard ? (
				<MediaCardGrid
					cardRef={cardRef}
					label={label}
					items={items}
					rowKey={rowKey}
					renderCard={renderCard}
					loading={loading}
					emptyContent={empty}
				/>
			) : virtualized ? (
				<VirtualMediaTable
					label={label}
					items={items}
					columns={shownColumns}
					rowKey={rowKey}
					fillColumn={fillColumn}
					compactOnMobile={compactCards}
					collection={compactCollection}
					sort={sortDescriptor}
					onSort={changeSort}
					selection={selectionProps}
					scrollRef={virtualScrollRef}
					onRowContextMenu={onRowContextMenu}
				/>
			) : (
				<NativeMediaTable
					label={label}
					items={items}
					columns={shownColumns}
					rowKey={rowKey}
					measureRow={measureRow}
					renderRowDetails={renderRowDetails}
					fillColumn={fillColumn}
					compactCards={compactCards}
					loading={loading}
					emptyContent={empty}
					onRowContextMenu={onRowContextMenu}
					tableRef={pagination.tableRef}
					classNames={tableClasses}
					sortDescriptor={sortDescriptor}
					onSortChange={changeSort}
					selection={selectionProps}
				/>
			)}
			{belowRows}
			{paginate && (
				<TablePagination
					ariaLabel={`${label} pages`}
					compactOnMobile={compactCards}
					allowAllRows={allowAllRows}
					page={pagination.page}
					pages={pagination.pages}
					onPageChange={(page) => {
						resetScroll()
						pagination.onPageChange(page)
					}}
					rowsPerPage={pagination.rowsPerPage}
					onRowsPerPageChange={(selection) => {
						resetScroll()
						pagination.onRowsPerPageChange(selection)
					}}
					summary={summary ?? (!remote && `${filtered.length.toLocaleString()} ${filtered.length === 1 ? 'result' : 'results'}`)}
				/>
			)}
		</div>
	)
}
