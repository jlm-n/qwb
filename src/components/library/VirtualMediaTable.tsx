import { IconCheck, IconChevronDown, IconChevronUp, IconMinus } from '@tabler/icons-react'
import type { MouseEvent, RefObject } from 'react'
import { useSyncExternalStore } from 'react'
import {
	Cell,
	Checkbox,
	Collection,
	Column,
	GridList,
	GridListItem,
	type Key,
	ListLayout,
	ResizableTableContainer,
	Row,
	type Selection,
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
const selectionWidth = 48
const columnWidths: Readonly<Record<string, number>> = {
	year: 60,
	match: 115,
	files: 52,
	'total-size': 88,
	local: 73,
	torrent: 135,
	episodes: 73,
	missing: 72,
	'show-status': 60,
	'next-air-date': 112,
	fileCount: 65,
	size: 84,
	modified: 166,
	association: 224,
	actions: 218,
}
const mobileSpans = { half: 'col-span-2', 'three-quarters': 'col-span-3', full: 'col-span-full' }
const listClass = 'min-h-0 min-w-0 flex-1 overflow-auto outline-none'
const focusRing =
	'outline-none data-[focus-visible]:outline data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-focus'
const rowColors = 'bg-content1 data-[stripe]:bg-default-100 data-[hovered]:bg-default-100 data-[selected]:!bg-primary/15'

type VirtualSelection = {
	selectionMode: 'multiple'
	selectionBehavior: 'replace'
	disabledBehavior: 'selection'
	selectedKeys: Key[]
	disabledKeys: Key[]
	onSelectionChange: (selection: Selection) => void
}

interface VirtualMediaTableProps<Item> {
	label: string
	items: Item[]
	columns: MediaColumn<Item>[]
	rowKey: (item: Item) => Key
	fillColumn?: string
	compactOnMobile: boolean
	sort?: SortDescriptor
	onSort: (sort: SortDescriptor) => void
	selection?: VirtualSelection
	scrollRef: RefObject<HTMLDivElement | HTMLTableElement>
	onRowContextMenu?: (row: Item, event: MouseEvent<HTMLElement>) => void
}

function SelectionCheckbox() {
	return (
		<Checkbox
			slot="selection"
			className={`mr-0.5 grid size-5 shrink-0 place-items-center rounded-small border-2 border-default-300 text-primary-foreground data-[selected]:border-primary data-[selected]:bg-primary ${focusRing}`}
		>
			{({ isIndeterminate, isSelected }) =>
				isIndeterminate ? <IconMinus size={13} aria-hidden={true} /> : isSelected && <IconCheck size={13} aria-hidden={true} />
			}
		</Checkbox>
	)
}

function virtualColumnSize<MediaRow>(column: MediaColumn<MediaRow>, fillColumn?: string) {
	if (fillColumn === column.key || column.rowHeader) {
		return { width: '1fr' as const, minWidth: 140 }
	}
	return { width: columnWidths[column.key] ?? 100 }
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
	selection,
	scrollRef,
	onRowContextMenu,
}: VirtualMediaTableProps<Item>) {
	const desktop = useSyncExternalStore(subscribeToViewport, desktopTable)
	const rows = items.map((item, index) => ({ id: rowKey(item), item, index }))
	const selectable = Boolean(selection)
	if (compactOnMobile && !desktop) {
		const rowLabel = columns.find((column) => column.rowHeader)?.sort
		return (
			<Virtualizer layout={ListLayout} layoutOptions={listLayoutOptions} shouldObserveItemSize={true}>
				<GridList
					{...selection}
					aria-label={label}
					ref={scrollRef}
					className="min-h-0 min-w-0 flex-1 overflow-auto outline-none"
					items={rows}
					dependencies={[columns, rowLabel, selectable, onRowContextMenu]}
				>
					{({ id, item }) => (
						<GridListItem
							id={id}
							className={`relative grid grid-cols-[minmax(0,1.15fr)_repeat(3,minmax(0,1fr))] items-start gap-2 rounded-medium border border-divider px-2 py-2 text-small ${rowColors} ${focusRing}`}
							textValue={String(rowLabel?.(item) ?? id)}
							onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(item, event) : undefined}
						>
							{() => (
								<>
									{selectable && (
										<span className="absolute start-2 top-2">
											<SelectionCheckbox />
										</span>
									)}
									{columns.map((column) => (
										<div
											key={column.key}
											className={`min-w-0 [overflow-wrap:anywhere] ${column.compact?.span ? mobileSpans[column.compact.span] : ''} ${selectable && column.rowHeader ? 'ps-8' : ''}`}
										>
											{column.compact?.showLabel && (
												<span className="block text-tiny text-default-600">{column.label}</span>
											)}
											{column.cell(item)}
										</div>
									))}
								</>
							)}
						</GridListItem>
					)}
				</GridList>
			</Virtualizer>
		)
	}

	return (
		<ResizableTableContainer className="flex min-h-0 min-w-0 flex-1 flex-col rounded-medium border border-divider bg-content1 px-3 py-2">
			<Virtualizer layout={TableLayout} layoutOptions={tableLayoutOptions} shouldObserveItemSize={true}>
				<Table {...selection} aria-label={label} ref={scrollRef} className={listClass} sortDescriptor={sort} onSortChange={onSort}>
					<TableHeader className="z-20 h-full bg-default-100 text-tiny font-semibold text-default-600">
						{selection && (
							<Column id="select" width={selectionWidth} className="flex h-full items-center px-3" aria-label="Select all">
								<SelectionCheckbox />
							</Column>
						)}
						<Collection items={columns} dependencies={[fillColumn]}>
							{(column) => (
								<Column
									id={column.key}
									{...virtualColumnSize(column, fillColumn)}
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
					<TableBody items={rows} dependencies={[columns, selectable, onRowContextMenu]}>
						{({ id, item, index }) => (
							<Row
								id={id}
								data-stripe={index % 2 !== 0 ? '' : undefined}
								className={`h-full ${rowColors} ${focusRing}`}
								onContextMenu={onRowContextMenu ? (event) => onRowContextMenu(item, event) : undefined}
							>
								{selectable && (
									<Cell className={`flex min-h-full items-center px-3 py-2 ${focusRing}`}>
										<SelectionCheckbox />
									</Cell>
								)}
								<Collection items={columns}>
									{(column) => (
										<Cell
											id={`${id}:${column.key}`}
											className={`flex min-h-full min-w-0 items-center px-2 py-2 text-small ${focusRing}`}
										>
											{() => <div className="w-full min-w-0 [overflow-wrap:anywhere]">{column.cell(item)}</div>}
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
