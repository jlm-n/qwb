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
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { VirtualMediaTable } from './VirtualMediaTable.tsx'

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
	compact?: { span?: 'half' | 'three-quarters' | 'full'; showLabel?: boolean; cellClassName?: string }
}

interface MediaRowGroup {
	key: string
	label: string
	order: number
}

type MediaRowGroupCount = MediaRowGroup & { count: number }

const compactTableSlots = {
	table: 'max-lg:block max-lg:w-full',
	thead: 'max-lg:hidden',
	tbody: 'max-lg:flex max-lg:flex-col max-lg:gap-2 max-lg:after:hidden',
	tr: 'max-lg:grid max-lg:min-w-0 max-lg:grid-cols-[minmax(0,1.15fr)_repeat(3,minmax(0,1fr))] max-lg:items-start max-lg:gap-x-2 max-lg:gap-y-2 max-lg:rounded-medium max-lg:border max-lg:border-divider max-lg:px-2 max-lg:py-2',
	td: 'max-lg:w-auto max-lg:min-w-0 max-lg:whitespace-normal max-lg:p-0 max-lg:before:hidden max-lg:[overflow-wrap:anywhere]',
	emptyWrapper: 'max-lg:block max-lg:w-full max-lg:py-4',
}
const compactColumnSpan = { half: 'max-lg:col-span-2', 'three-quarters': 'max-lg:col-span-3', full: 'max-lg:col-span-full' }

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
	const wrapperClass = 'min-w-0 overflow-auto rounded-medium border border-divider shadow-none px-3 py-2'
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

function compactTableClasses(slots: ReturnType<typeof tableLayout>['slots'], rowClassName = '') {
	return {
		...slots,
		...compactTableSlots,
		tr: `${compactTableSlots.tr} ${rowClassName}`,
		td: `${slots.td} ${compactTableSlots.td}`,
		wrapper: `${slots.wrapper} max-lg:border-0 max-lg:bg-transparent max-lg:p-0`,
	}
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
		<TableCell
			key={column.key}
			className={`text-small ${columnSizing(column.key, fillColumn, compactCards)} ${span} ${compact?.cellClassName ?? ''}`}
		>
			{compact?.showLabel && <span className="block text-tiny text-default-600 lg:hidden">{column.label}</span>}
			{column.cell(row)}
		</TableCell>
	)
}

function isSearch(value: unknown): value is string {
	return typeof value === 'string'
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

function groupMediaRows<Row>(rows: Row[], rowKey: (row: Row) => Key, groupBy?: (row: Row) => MediaRowGroup) {
	if (!groupBy) {
		return { rows, groupsByRow: undefined }
	}
	const groups = new Map<string, { heading: MediaRowGroupCount; rows: Row[] }>()
	const groupsByRow = new Map<Key, MediaRowGroupCount>()
	for (const row of rows) {
		const heading = groupBy(row)
		let group = groups.get(heading.key)
		if (!group) {
			group = { heading: { ...heading, count: 0 }, rows: [] }
			groups.set(heading.key, group)
		}
		group.heading.count++
		group.rows.push(row)
		groupsByRow.set(rowKey(row), group.heading)
	}
	const ordered = [...groups.values()].sort(
		(a, b) => a.heading.order - b.heading.order || collator.compare(a.heading.label, b.heading.label)
	)
	return { rows: ordered.flatMap((group) => group.rows), groupsByRow }
}

function resultCount(count: number) {
	return `${count.toLocaleString()} ${count === 1 ? 'result' : 'results'}`
}

type MediaTableSummary = ReactNode | ((count: number) => ReactNode)

function renderTableSummary(summary: MediaTableSummary, count: number | undefined) {
	if (typeof summary === 'function') {
		return summary(count ?? 0)
	}
	return summary ?? (count === undefined ? undefined : resultCount(count))
}

function renderGroupRow(group: MediaRowGroupCount, columnCount: number, compactCards: boolean | undefined) {
	return (
		<TableRow
			key={`group:${group.key}`}
			data-list-table-group={group.key}
			className={compactCards ? 'max-lg:!border-0 max-lg:!p-0' : undefined}
		>
			<TableCell colSpan={columnCount} className="p-0 before:!hidden max-lg:col-span-full">
				<div className="flex items-baseline gap-2 rounded-small bg-default-100 px-3 py-1.5 text-small">
					<h3 className="font-semibold">{group.label}</h3>
					<span className="text-tiny tabular-nums text-default-600">{resultCount(group.count)}</span>
				</div>
			</TableCell>
		</TableRow>
	)
}

function mediaRowsOnPage<Row>(items: Row[], rowKey: (row: Row) => Key, groupsByRow?: ReadonlyMap<Key, MediaRowGroupCount>) {
	let previous: MediaRowGroupCount | undefined
	return items.map((row) => {
		const key = rowKey(row)
		const group = groupsByRow?.get(key)
		const heading = group === previous ? undefined : group
		previous = group
		return { row, heading, key: groupsByRow ? `row:${key}` : key, detailsKey: groupsByRow ? `details:${key}` : `${key}:details` }
	})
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

function renderToolbar(leadingControls: ReactNode, search: ReactNode, controls: ReactNode, mobileSort: ReactNode) {
	if (!(leadingControls || search || controls || mobileSort)) {
		return null
	}
	return (
		<div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
			{leadingControls}
			{search}
			{controls}
			{mobileSort}
		</div>
	)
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
		<Dropdown placement="bottom-end">
			<DropdownTrigger>
				<Button aria-label={sortLabel} className={alwaysVisible ? 'shrink-0' : 'shrink-0 lg:hidden'} variant="flat">
					Sort
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label={sortLabel}
				classNames={{ list: 'max-h-[min(20rem,42dvh)] overflow-y-auto overscroll-contain' }}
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
				{(option) => (
					<DropdownItem key={option.key} className="shrink-0">
						{option.label}
					</DropdownItem>
				)}
			</DropdownMenu>
		</Dropdown>
	)
}

type MediaTableProps<Row> = {
	label: string
	columns: MediaColumn<Row>[]
	rows: Row[]
	rowKey: (row: Row) => Key
	groupBy?: (row: Row) => MediaRowGroup
	measureRow?: (row: Row) => boolean
	renderRowDetails?: (row: Row) => ReactNode
	fillViewport?: boolean
	allowAllRows?: boolean
	fillColumn?: string
	compactCards?: boolean
	compactRowClassName?: string
	searchLabel?: string
	searchClassName?: string
	searchFields?: (row: Row) => string[]
	renderCard?: (row: Row) => ReactNode
	loading?: boolean
	emptyContent: ReactNode
	leadingControls?: (filterRowsBySearch: (rows: Row[]) => Row[]) => ReactNode
	controls?: ReactNode | ((filterRowsBySearch: (rows: Row[]) => Row[]) => ReactNode)
	paginationActions?: ReactNode
	summary?: MediaTableSummary
	onRowContextMenu?: (row: Row, event: MouseEvent<HTMLElement>) => void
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
	groupsByRow,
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
	groupsByRow?: ReadonlyMap<Key, MediaRowGroupCount>
	tableRef: RefObject<HTMLTableElement>
	classNames: TableProps['classNames']
	sortDescriptor: SortDescriptor | undefined
	onSortChange: (sort: SortDescriptor) => void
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
				{mediaRowsOnPage(items, rowKey, groupsByRow).flatMap(({ row, key, heading, detailsKey }) => {
					const details = renderRowDetails?.(row)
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
					const itemRows = details
						? [
								regularRow,
								<TableRow key={detailsKey} className={compactCards ? 'max-lg:-mt-2 max-lg:rounded-t-none' : undefined}>
									<TableCell colSpan={columns.length} className="p-0 max-lg:col-span-full">
										{details}
									</TableCell>
								</TableRow>,
							]
						: [regularRow]
					if (heading) {
						itemRows.unshift(renderGroupRow(heading, columns.length, compactCards))
					}
					return itemRows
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
	groupBy,
	measureRow,
	renderRowDetails,
	fillViewport = false,
	fillColumn,
	compactCards = false,
	compactRowClassName,
	searchLabel,
	searchClassName,
	searchFields,
	renderCard,
	tableId,
	initialSort,
	remote,
	paginate = true,
	allowAllRows = false,
	pageResetKey,
	loading,
	emptyContent,
	leadingControls,
	controls,
	paginationActions,
	summary,
	onRowContextMenu,
}: MediaTableProps<Row>) {
	const [search, setSearch] = useLibraryTablePreference(tableId, 'search', '', isSearch)
	const [savedSort, setSort] = useLibraryTablePreference(tableId, 'sort', initialSort, (value): value is SortDescriptor =>
		isSort(value, columns)
	)
	const sort = isSort(savedSort, columns) ? savedSort : initialSort
	const hasSearch = Boolean(searchFields)
	const searchPattern = useMemo(() => compileMediaSearch(hasSearch ? search : ''), [hasSearch, search])
	const { matches, error } = searchPattern
	const filterRowsBySearch = useCallback(
		(candidates: Row[]) => (searchFields ? filterMediaRows(candidates, matches, searchFields) : [...candidates]),
		[matches, searchFields]
	)
	const filtered = useMemo(
		() => (remote ? rows : sortMediaRows(filterRowsBySearch(rows), columns, sort)),
		[rows, filterRowsBySearch, columns, sort, remote]
	)
	const { rows: orderedRows, groupsByRow } = useMemo(
		() => groupMediaRows(filtered, rowKey, remote || renderCard ? undefined : groupBy),
		[filtered, rowKey, remote, renderCard, groupBy]
	)
	const { items, pagination, cardRef, scrollRef, viewportHeight, resetPage } = useMediaTablePaging(
		orderedRows,
		tableId,
		paginate,
		remote,
		pageResetKey,
		Boolean(renderCard),
		allowAllRows
	)
	const layout = tableLayout(fillViewport, paginate, viewportHeight)
	const virtualized = !(groupsByRow ?? renderRowDetails) && pagination.rowsPerPage === 'all' && items.length > virtualRowThreshold
	const tableClasses = compactCards ? compactTableClasses(layout.slots, compactRowClassName) : layout.slots
	const { virtualScrollRef, resetScroll } = useTableScroll(scrollRef, pageResetKey)
	const sortDescriptor = remote?.sort ?? sort
	const saveSort =
		remote?.onSortChange ??
		((descriptor: SortDescriptor) => {
			setSort(descriptor)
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
			className={searchClassName}
			value={search}
			error={error}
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
		<div data-library-table="" {...layout.area}>
			{renderToolbar(
				leadingControls?.(filterRowsBySearch),
				searchInput,
				typeof controls === 'function' ? controls(filterRowsBySearch) : controls,
				(compactCards || renderCard) && (
					<CompactTableSort
						label={label}
						columns={columns}
						sort={sortDescriptor}
						onSort={changeSort}
						alwaysVisible={Boolean(renderCard)}
					/>
				)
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
					columns={columns}
					rowKey={rowKey}
					fillColumn={fillColumn}
					compactOnMobile={compactCards}
					sort={sortDescriptor}
					onSort={changeSort}
					scrollRef={virtualScrollRef}
					onRowContextMenu={onRowContextMenu}
				/>
			) : (
				<NativeMediaTable
					label={label}
					items={items}
					columns={columns}
					rowKey={rowKey}
					groupsByRow={groupsByRow}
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
				/>
			)}
			{paginationActions}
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
					summary={renderTableSummary(summary, remote ? undefined : orderedRows.length)}
				/>
			)}
		</div>
	)
}
