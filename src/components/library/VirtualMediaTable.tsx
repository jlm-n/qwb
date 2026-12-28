import { IconChevronDown, IconChevronUp } from '@tabler/icons-react'
import type { MouseEvent, RefObject } from 'react'
import { useSyncExternalStore } from 'react'
import {
	Cell,
	Collection,
	Column,
	GridList,
	GridListItem,
	type Key,
	ListLayout,
	ResizableTableContainer,
	Row,
	type SortDescriptor,
	Table,
	TableBody,
	TableHeader,
	TableLayout,
	Virtualizer,
} from 'react-aria-components'
import type { MediaColumn } from './MediaTable.tsx'

const tableLayoutOptions = { estimatedRowHeight: 76, headingHeight: 44 }
const listLayoutOptions = { estimatedRowHeight: 240, gap: 8 }
const mobileSpans = { half: 'col-span-2', 'three-quarters': 'col-span-3', full: 'col-span-full' }
const listClass = 'min-h-0 min-w-0 flex-1 overflow-auto outline-none'
const focusRing =
	'outline-none data-[focus-visible]:outline data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-focus'
const rowColors = 'bg-content1 data-[stripe]:bg-default-100 data-[hovered]:bg-default-100'

interface VirtualMediaTableProps<Item> {
	label: string
	items: Item[]
	columns: MediaColumn<Item>[]
	rowKey: (item: Item) => Key
	fillColumn?: string
	compactOnMobile: boolean
	sort?: SortDescriptor
	onSort: (sort: SortDescriptor) => void
	scrollRef: RefObject<HTMLDivElement | HTMLTableElement>
	onRowContextMenu?: (row: Item, event: MouseEvent<HTMLElement>) => void
}

function desktopTable() {
	return window.matchMedia('(min-width: 1024px)').matches
}

function subscribeToViewport(listener: () => void) {
	window.addEventListener('resize', listener)
	return () => window.removeEventListener('resize', listener)
}

export function VirtualMediaTable<Item>({
	label,
	items,
	columns,
	rowKey,
	fillColumn,
	compactOnMobile,
	sort,
	onSort,
	scrollRef,
	onRowContextMenu,
}: VirtualMediaTableProps<Item>) {
	const desktop = useSyncExternalStore(subscribeToViewport, desktopTable)
	const rows = items.map((item, index) => ({ id: rowKey(item), item, index }))
	if (compactOnMobile && !desktop) {
		const rowLabel = columns.find((column) => column.rowHeader)?.sort
		return (
			<Virtualizer layout={ListLayout} layoutOptions={listLayoutOptions} shouldObserveItemSize={true}>
				<GridList
					aria-label={label}
					ref={scrollRef}
					className="min-h-0 min-w-0 flex-1 overflow-auto outline-none"
					items={rows}
					dependencies={[columns, rowLabel, onRowContextMenu]}
				>
					{({ id, item }) => (
						<GridListItem
							id={id}
							className={`relative grid grid-cols-[minmax(0,1.15fr)_repeat(3,minmax(0,1fr))] items-start gap-2 rounded-medium border border-divider px-2 py-2 text-small ${rowColors} ${focusRing}`}
							textValue={String(rowLabel?.(item) ?? id)}
							onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(item, event) : undefined}
						>
							{() =>
								columns.map((column) => (
									<div
										key={column.key}
										className={`min-w-0 [overflow-wrap:anywhere] ${column.compact?.span ? mobileSpans[column.compact.span] : ''}`}
									>
										{column.compact?.showLabel && (
											<span className="block text-tiny text-default-600">{column.label}</span>
										)}
										{column.cell(item)}
									</div>
								))
							}
						</GridListItem>
					)}
				</GridList>
			</Virtualizer>
		)
	}

	return (
		<ResizableTableContainer className="flex min-h-0 min-w-0 flex-1 flex-col rounded-medium border border-divider bg-content1 px-3 py-2">
			<Virtualizer layout={TableLayout} layoutOptions={tableLayoutOptions} shouldObserveItemSize={true}>
				<Table aria-label={label} ref={scrollRef} className={listClass} sortDescriptor={sort} onSortChange={onSort}>
					<TableHeader className="z-20 h-full bg-default-100 text-tiny font-semibold text-default-600">
						<Collection items={columns} dependencies={[fillColumn]}>
							{(column) => (
								<Column
									id={column.key}
									width={column.key === fillColumn ? '1fr' : (column.virtualWidth ?? 100)}
									minWidth={column.key === fillColumn ? 160 : column.virtualWidth}
									className={`flex h-full items-center gap-1 whitespace-nowrap px-2 data-[allows-sorting]:cursor-pointer ${focusRing}`}
									allowsSorting={Boolean(column.sort ?? column.sortable)}
									isRowHeader={column.rowHeader}
								>
									{({ sortDirection }) => (
										<>
											{column.label}
											{sortDirection === 'ascending' && <IconChevronUp size={12} aria-hidden={true} />}
											{sortDirection === 'descending' && <IconChevronDown size={12} aria-hidden={true} />}
										</>
									)}
								</Column>
							)}
						</Collection>
					</TableHeader>
					<TableBody items={rows} dependencies={[columns, fillColumn, onRowContextMenu]}>
						{({ id, item, index }) => (
							<Row
								id={id}
								data-stripe={index % 2 !== 0 ? '' : undefined}
								className={`h-full ${rowColors} ${focusRing}`}
								onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(item, event) : undefined}
							>
								<Collection items={columns}>
									{(column) => (
										<Cell
											id={`${id}:${column.key}`}
											className={`flex min-h-full min-w-0 items-center px-2 py-2 text-small ${focusRing}`}
										>
											{() => (
												<div
													className={`w-full min-w-0 ${column.key === fillColumn ? '[overflow-wrap:anywhere]' : 'whitespace-nowrap'}`}
												>
													{column.cell(item)}
												</div>
											)}
										</Cell>
									)}
								</Collection>
							</Row>
						)}
					</TableBody>
				</Table>
			</Virtualizer>
		</ResizableTableContainer>
	)
}
