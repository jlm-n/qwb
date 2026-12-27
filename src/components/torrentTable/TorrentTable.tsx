import type { ColumnOption } from '@/types/ColumnOption'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import {
	Table as HeroTable,
	TableBody as HeroTableBody,
	TableCell as HeroTableCell,
	TableColumn as HeroTableColumn,
	TableHeader as HeroTableHeader,
	TableRow as HeroTableRow,
	type Selection,
	type SortDescriptor,
	Spinner,
} from '@heroui/react'
import { IconChevronDown } from '@tabler/icons-react'
import { type CSSProperties, type FocusEvent, type Key, type MouseEvent, type RefObject, useMemo } from 'react'
import { Cell, Column, ResizableTableContainer, Row, Table, TableBody, TableHeader, TableLayout, Virtualizer } from 'react-aria-components'
import { MobileTorrentCell } from './cells/MobileTorrentCell.tsx'
import type { TorrentNameGroup } from './cells/TorrentNameCell.tsx'
import { renderCell } from './cells/renderCells.tsx'

export const TORRENT_VIRTUALIZATION_THRESHOLD = 500
export const MOBILE_TORRENT_ROW_HEIGHT = 80

export interface TorrentTableItem {
	torrent: QBittorrentTorrent
	copy: boolean
	group?: TorrentNameGroup
}

interface VirtualizedTorrentTableProps {
	columns: ColumnOption[]
	items: TorrentTableItem[]
	rowHeight: number
	mobile?: boolean
	selecting?: boolean
	viewportRef: RefObject<HTMLDivElement>
	selectedKeys: Selection
	sortDescriptor: SortDescriptor
	onSelectionChange: (selection: Selection) => void
	onSortChange: (sort: SortDescriptor) => void
	onTorrentOpen?: (key: Key) => void
	onTorrentContextMenu: (torrentHash: string, target: HTMLElement, x: number) => void
}

interface TorrentTableProps extends VirtualizedTorrentTableProps {
	virtualized: boolean
	tableRef: RefObject<HTMLTableElement>
	isLoading: boolean
}

const headingHeight = 40
const compactColumn = 'w-px whitespace-nowrap'
// React Aria forwards this option to React Stately to retain an updated Shift-selection anchor.
const selectionOptions = { selectionMode: 'multiple', selectionBehavior: 'replace', allowDuplicateSelectionEvents: true } as const
const focusClasses =
	'outline-none data-[focus-visible]:outline data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-focus'

function isIconColumn(column: ColumnOption) {
	return column.uid === 'state' || column.uid === 'normalized_priority' || column.uid === 'actions'
}

function torrentColumnWidth(column: ColumnOption, mobile: boolean) {
	if (column.uid === 'name') {
		return { width: '1fr' as const, minWidth: mobile ? 0 : 160 }
	}
	if (isIconColumn(column)) {
		return { width: 44, minWidth: 44 }
	}
	return { width: column.width ?? 340 }
}

// Handle the event on the table so cached rows use the current selection.
function handleTorrentContextMenu(event: MouseEvent<HTMLElement>, onTorrentContextMenu: TorrentTableProps['onTorrentContextMenu']) {
	const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-torrent-hash]') : null
	const hash = row?.dataset.torrentHash
	if (row && hash) {
		event.preventDefault()
		onTorrentContextMenu(hash, row, event.clientX)
	}
}

export function TorrentTable({ virtualized, tableRef, isLoading, ...props }: TorrentTableProps) {
	if (virtualized && props.items.length > 0) {
		return <VirtualizedTorrentTable {...props} />
	}
	const {
		columns,
		items,
		rowHeight,
		mobile,
		selecting,
		selectedKeys,
		sortDescriptor,
		onSelectionChange,
		onSortChange,
		onTorrentOpen,
		onTorrentContextMenu,
	} = props
	return (
		<HeroTable
			isHeaderSticky={!mobile}
			ref={tableRef}
			aria-label="Torrent list"
			style={{ '--torrent-row-height': `${rowHeight}px` } as CSSProperties}
			classNames={{
				base: 'min-h-0 min-w-0 flex-1',
				wrapper: mobile ? 'min-h-0 min-w-0 flex-1 overflow-x-hidden rounded-none px-3 py-0' : 'min-h-0 min-w-0 flex-1 rounded-none',
				table: mobile ? 'w-full table-fixed' : undefined,
				thead: mobile ? 'sr-only' : undefined,
				th: 'px-2',
				tr: 'h-[var(--torrent-row-height)]',
				td: 'px-2 py-0',
			}}
			isStriped={true}
			color="primary"
			{...selectionOptions}
			selectionBehavior={selecting ? 'toggle' : 'replace'}
			selectedKeys={selectedKeys}
			sortDescriptor={sortDescriptor}
			onSelectionChange={onSelectionChange}
			onSortChange={onSortChange}
			onRowAction={onTorrentOpen}
			onContextMenu={(event) => handleTorrentContextMenu(event, onTorrentContextMenu)}
		>
			<HeroTableHeader columns={columns}>
				{(column) => (
					<HeroTableColumn
						key={column.uid}
						align={['actions', 'state'].includes(column.uid) ? 'center' : 'start'}
						allowsSorting={column.sortable}
						hideHeader={column.hideHeader}
						className={mobile ? undefined : column.uid === 'name' ? 'min-w-40' : compactColumn}
					>
						{column.name}
					</HeroTableColumn>
				)}
			</HeroTableHeader>
			<HeroTableBody isLoading={isLoading && items.length === 0} items={items} loadingContent={<Spinner />}>
				{({ torrent, group, copy }) => (
					<HeroTableRow
						key={torrent.hash}
						data-role="torrent-table-row"
						data-torrent-hash={torrent.hash}
						aria-roledescription="torrent table row"
					>
						{(columnKey) => {
							if (mobile) {
								return (
									<HeroTableCell data-role="torrent-table-cell" className="min-w-0">
										<MobileTorrentCell torrent={torrent} group={group} copy={copy} />
									</HeroTableCell>
								)
							}
							const content = renderCell(columnKey as ColumnOption['uid'], torrent, group, copy)
							return (
								<HeroTableCell data-role="torrent-table-cell" className={columnKey === 'name' ? undefined : compactColumn}>
									{columnKey === 'name' ? <div className="w-0 min-w-full">{content}</div> : content}
								</HeroTableCell>
							)
						}}
					</HeroTableRow>
				)}
			</HeroTableBody>
		</HeroTable>
	)
}

function VirtualizedTorrentTable({
	columns,
	items,
	rowHeight,
	mobile = false,
	selecting,
	viewportRef,
	selectedKeys,
	sortDescriptor,
	onSelectionChange,
	onSortChange,
	onTorrentOpen,
	onTorrentContextMenu,
}: VirtualizedTorrentTableProps) {
	const visibleHeadingHeight = mobile ? 0 : headingHeight
	const layoutOptions = useMemo(() => ({ rowHeight, headingHeight: visibleHeadingHeight }), [rowHeight, visibleHeadingHeight])
	const rowHeader = columns.find(({ uid }) => uid === 'name')?.uid ?? columns[0]?.uid
	function onFocusCapture(event: FocusEvent<HTMLElement>) {
		const viewport = viewportRef.current
		const row = event.target.closest<HTMLElement>('[data-torrent-hash]')
		if (!(viewport && row)) {
			return
		}
		// A focused item can be mounted outside the viewport after a keyboard jump.
		const bounds = viewport.getBoundingClientRect()
		const visibleTop = bounds.top + visibleHeadingHeight
		const rowBounds = row.getBoundingClientRect()
		if (rowBounds.top < visibleTop) {
			viewport.scrollTop += rowBounds.top - visibleTop
		} else if (rowBounds.bottom > bounds.bottom) {
			viewport.scrollTop += rowBounds.bottom - bounds.bottom
		}
	}

	return (
		<ResizableTableContainer
			className={`relative z-0 flex min-h-0 min-w-0 flex-1 flex-col bg-content1 shadow-small ${mobile ? 'px-3' : 'p-4'}`}
			render={(containerProps) => <div {...containerProps} onFocusCapture={onFocusCapture} />}
		>
			<Virtualizer layout={TableLayout} layoutOptions={layoutOptions}>
				<Table
					ref={viewportRef}
					aria-label="Torrent list"
					className={`min-h-0 min-w-0 flex-1 overflow-auto ${mobile ? 'overflow-x-hidden' : ''} ${focusClasses}`}
					{...selectionOptions}
					selectionBehavior={selecting ? 'toggle' : 'replace'}
					selectedKeys={selectedKeys}
					onSelectionChange={onSelectionChange}
					sortDescriptor={sortDescriptor}
					onSortChange={onSortChange}
					onRowAction={onTorrentOpen}
					onContextMenu={(event) => handleTorrentContextMenu(event, onTorrentContextMenu)}
				>
					<TableHeader columns={columns} className={mobile ? 'sr-only' : 'h-full bg-default-100 shadow-small'}>
						{(column) => (
							<Column
								id={column.uid}
								textValue={column.name}
								isRowHeader={column.uid === rowHeader}
								allowsSorting={column.sortable}
								{...torrentColumnWidth(column, mobile)}
								className={`flex h-full items-center gap-1 whitespace-nowrap px-2 text-tiny font-semibold text-foreground-500 data-[allows-sorting]:cursor-pointer ${focusClasses}`}
							>
								{({ sortDirection }) => (
									<>
										<span className={column.hideHeader ? 'sr-only' : undefined}>{column.name}</span>
										{sortDirection && (
											<IconChevronDown
												size={14}
												className={sortDirection === 'ascending' ? 'rotate-180' : undefined}
												aria-hidden="true"
											/>
										)}
									</>
								)}
							</Column>
						)}
					</TableHeader>
					<TableBody items={items} dependencies={[columns, mobile]}>
						{({ torrent, group, copy }) => (
							<Row
								id={torrent.hash}
								columns={columns}
								textValue={torrent.name}
								aria-roledescription="torrent table row"
								data-role="torrent-table-row"
								data-torrent-hash={torrent.hash}
								className={({ isSelected, state }) => {
									const index = state.collection.getItem(torrent.hash)?.index ?? 0
									const background = isSelected
										? 'bg-primary/20 text-primary'
										: index % 2
											? 'bg-default-100'
											: 'bg-content1'
									return `h-full ${background} ${isSelected ? '' : 'data-[hovered]:bg-default-200/50'} ${focusClasses}`
								}}
							>
								{(column) => (
									<Cell
										id={`${torrent.hash}:${column.uid}`}
										data-role="torrent-table-cell"
										className={`flex h-full min-w-0 items-center whitespace-nowrap px-2 text-small ${isIconColumn(column) ? 'justify-center' : ''} ${focusClasses}`}
									>
										{() => (
											<div
												className={
													column.uid === 'name' ? 'w-full min-w-0' : 'min-w-0 overflow-hidden text-ellipsis'
												}
											>
												{mobile ? (
													<MobileTorrentCell torrent={torrent} group={group} copy={copy} />
												) : (
													renderCell(column.uid, torrent, group, copy)
												)}
											</div>
										)}
									</Cell>
								)}
							</Row>
						)}
					</TableBody>
				</Table>
			</Virtualizer>
		</ResizableTableContainer>
	)
}
