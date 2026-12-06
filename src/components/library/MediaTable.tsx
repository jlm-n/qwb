import { SearchInput } from '@/components/layout/SearchInput'
import { TablePagination } from '@/components/layout/TablePagination'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { useTablePageSize } from '@/hooks/useTablePageSize'
import { compileSearchPattern } from '@/lib/search'
import {
	Button,
	type Selection,
	type SortDescriptor,
	Spinner,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	TableRow,
} from '@heroui/react'
import type { CSSProperties, Key, MouseEvent, ReactNode, RefObject } from 'react'
import { useLayoutEffect, useMemo, useState } from 'react'
import { PageSearch } from './LibraryLayout.tsx'

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const splitWords = /\s+/

export interface MediaColumn<Row> {
	key: string
	label: string
	cell: (row: Row) => ReactNode
	sort?: (row: Row) => string | number | null
	sortable?: boolean
	rowHeader?: boolean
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

function resetTableScroll(tableRef: RefObject<HTMLTableElement>) {
	const wrapper = tableRef.current?.parentElement
	if (wrapper) {
		wrapper.scrollTop = 0
	}
}

function tableLayout(fillViewport: boolean, paginate: boolean, viewportHeight: number | undefined) {
	const areaClass = 'flex min-w-0 flex-col gap-3'
	const wrapperClass = 'min-w-0 overflow-auto rounded-medium border border-divider shadow-none px-3 py-2'
	if (!paginate) {
		return { area: { className: areaClass }, slots: { wrapper: wrapperClass } }
	}
	if (fillViewport) {
		return {
			area: { 'data-library-table-fill': '', className: `${areaClass} min-h-44 flex-1` },
			slots: { base: 'min-h-0 min-w-0 flex-1', wrapper: `${wrapperClass} min-h-0 flex-1` },
		}
	}
	const height = viewportHeight === undefined ? 'calc(100dvh - 8rem)' : `${viewportHeight}px`
	return {
		area: { className: areaClass, style: { '--library-table-height': height } as CSSProperties },
		slots: { wrapper: `${wrapperClass} max-h-[var(--library-table-height)]` },
	}
}

function columnSizing(column: string, fillColumn: string | undefined) {
	if (fillColumn === undefined) {
		return ''
	}
	return column === fillColumn ? 'min-w-40 [overflow-wrap:anywhere]' : 'w-px whitespace-nowrap px-2'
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

function scrollToJumpRow(table: HTMLTableElement | null) {
	const wrapper = table?.parentElement
	const row = table?.querySelector('[data-table-jump-target]')
	if (wrapper && row) {
		const top = table?.tHead?.getBoundingClientRect().bottom ?? wrapper.getBoundingClientRect().top
		wrapper.scrollTop += row.getBoundingClientRect().top - top
	}
}

function useMediaTablePaging<Row>(
	rows: Row[],
	tableId: string | undefined,
	paginate: boolean,
	remote: RemoteTable | undefined,
	rowKey: (row: Row) => Key,
	findJumpTarget?: (rows: readonly Row[]) => Row | undefined
) {
	const [view, setView] = useState<{ page: number; anchor?: Key }>()
	const { pageSize, rowsPerPage, setRowsPerPage, tableRef, viewportHeight } = useTablePageSize(paginate ? tableId : undefined)
	const pages = Math.max(1, Math.ceil(rows.length / pageSize))
	const target = findJumpTarget?.(rows)
	const jumpTarget = target === undefined ? undefined : rowKey(target)
	// Keep the target row on its page as automatic sizing settles.
	const anchor = view === undefined ? jumpTarget : view.anchor
	const anchorIndex = anchor === undefined ? -1 : rows.findIndex((row) => rowKey(row) === anchor)
	const currentPage = paginate && anchorIndex >= 0 ? Math.floor(anchorIndex / pageSize) + 1 : Math.min(view?.page ?? 1, pages)
	const items = remote || !paginate ? rows : rows.slice((currentPage - 1) * pageSize, currentPage * pageSize)

	useLayoutEffect(() => {
		if (anchorIndex < 0) {
			return
		}
		if (view === undefined) {
			setView({ page: currentPage, anchor })
		} else {
			scrollToJumpRow(tableRef.current)
		}
	}, [anchor, anchorIndex, currentPage, tableRef, view])

	function setPage(page: number) {
		setView({ page })
	}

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
		viewportHeight,
		anchor,
		canJump: jumpTarget !== undefined,
		resetPage: () => setPage(1),
		jump: () => setView({ page: currentPage, anchor: jumpTarget }),
	}
}

function tableControls(controls: ReactNode, jumpLabel: string | undefined, canJump: boolean, jump: () => void) {
	if (!jumpLabel) {
		return controls
	}
	return (
		<div className="flex flex-wrap items-center gap-2">
			{controls}
			<Button size="sm" variant="flat" onPress={jump} isDisabled={!canJump}>
				{jumpLabel}
			</Button>
		</div>
	)
}

type RowJump<Row> = { label: string; find: (rows: readonly Row[]) => Row | undefined }

type MediaTableProps<Row> = {
	label: string
	columns: MediaColumn<Row>[]
	rows: Row[]
	rowKey: (row: Row) => Key
	measureRow?: (row: Row) => boolean
	fillViewport?: boolean
	fillColumn?: string
	searchLabel?: string
	searchFields?: (row: Row) => string[]
	pageSearch?: boolean
	loading?: boolean
	emptyContent: ReactNode
	controls?: ReactNode
	summary?: ReactNode
	onRowContextMenu?: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void
} & (
	| { tableId: string; initialSort: SortDescriptor; remote?: never; paginate?: boolean; rowJump?: RowJump<Row> }
	| { tableId?: never; initialSort?: never; remote: RemoteTable; paginate?: never; rowJump?: never }
)

export function MediaTable<Row>({
	label,
	columns,
	rows,
	rowKey,
	measureRow,
	fillViewport = false,
	fillColumn,
	searchLabel,
	searchFields,
	pageSearch = false,
	tableId,
	initialSort,
	remote,
	paginate = true,
	rowJump,
	loading,
	emptyContent,
	controls,
	summary,
	onRowContextMenu,
}: MediaTableProps<Row>) {
	const [search, setSearch] = useLibraryTablePreference(tableId, 'search', '', isSearch)
	const [sort, setSort] = useLibraryTablePreference(tableId, 'sort', initialSort, (value): value is SortDescriptor =>
		isSort(value, columns)
	)
	const hasSearch = Boolean(searchFields)
	const { matches, error } = useMemo(() => compileMediaSearch(hasSearch ? search : ''), [hasSearch, search])
	const filtered = useMemo(() => {
		if (remote) {
			return rows
		}
		const results = searchFields ? filterMediaRows(rows, matches, searchFields) : [...rows]
		const sortValue = columns.find((column) => column.key === sort?.column)?.sort
		if (sortValue) {
			const order = sort?.direction === 'descending' ? -1 : 1
			results.sort((a, b) => compareValues(sortValue(a), sortValue(b), order))
		}
		return results
	}, [rows, matches, searchFields, columns, sort, remote])
	const { items, pagination, viewportHeight, anchor, canJump, resetPage, jump } = useMediaTablePaging(
		filtered,
		tableId,
		paginate,
		remote,
		rowKey,
		rowJump?.find
	)
	const layout = tableLayout(fillViewport, paginate, viewportHeight)
	const toolbar = tableControls(controls, rowJump?.label, canJump, jump)
	const searchInput = searchLabel && (
		<SearchInput
			label={searchLabel}
			value={search}
			error={error}
			onChange={(value) => {
				resetTableScroll(pagination.tableRef)
				setSearch(value)
				resetPage()
			}}
		/>
	)

	return (
		<div data-library-table="" {...layout.area}>
			{pageSearch && searchInput && <PageSearch>{searchInput}</PageSearch>}
			{((!pageSearch && searchInput) || toolbar) && (
				<div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
					{!pageSearch && searchInput}
					{toolbar}
				</div>
			)}
			<Table
				ref={pagination.tableRef}
				aria-label={label}
				isStriped={true}
				isHeaderSticky={true}
				color="primary"
				classNames={layout.slots}
				sortDescriptor={remote?.sort ?? sort}
				onSortChange={(descriptor) => {
					resetTableScroll(pagination.tableRef)
					if (remote) {
						remote.onSortChange(descriptor)
					} else {
						setSort(descriptor)
						resetPage()
					}
				}}
			>
				<TableHeader>
					{columns.map((column) => (
						<TableColumn
							key={column.key}
							allowsSorting={Boolean(column.sort ?? column.sortable)}
							isRowHeader={column.rowHeader}
							className={`text-nowrap ${columnSizing(column.key, fillColumn)}`}
						>
							{column.label}
						</TableColumn>
					))}
				</TableHeader>
				<TableBody
					isLoading={loading}
					loadingContent={<Spinner aria-label={`Loading ${label.toLocaleLowerCase()}`} size="sm" />}
					emptyContent={error ? null : matches && rows.length > 0 ? 'No rows match this search.' : emptyContent}
				>
					{items.map((row) => {
						const key = rowKey(row)
						const isJumpTarget = key === anchor
						return (
							<TableRow
								key={key}
								data-list-table-row={(measureRow?.(row) ?? true) ? '' : undefined}
								data-table-jump-target={isJumpTarget ? '' : undefined}
								className={isJumpTarget ? 'bg-primary/10' : undefined}
								onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(row, event) : undefined}
							>
								{columns.map((column) => (
									<TableCell key={column.key} className={`text-small ${columnSizing(column.key, fillColumn)}`}>
										{column.cell(row)}
									</TableCell>
								))}
							</TableRow>
						)
					})}
				</TableBody>
			</Table>
			{paginate && (
				<TablePagination
					ariaLabel={`${label} pages`}
					page={pagination.page}
					pages={pagination.pages}
					onPageChange={(page) => {
						resetTableScroll(pagination.tableRef)
						pagination.onPageChange(page)
					}}
					rowsPerPage={pagination.rowsPerPage}
					onRowsPerPageChange={(selection) => {
						resetTableScroll(pagination.tableRef)
						pagination.onRowsPerPageChange(selection)
					}}
					summary={summary ?? (!remote && `${filtered.length.toLocaleString()} ${filtered.length === 1 ? 'result' : 'results'}`)}
				/>
			)}
		</div>
	)
}
