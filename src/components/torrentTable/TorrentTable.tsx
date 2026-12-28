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
import { type CSSProperties, type FocusEvent, type MouseEvent, type RefObject, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Cell, Column, ResizableTableContainer, Row, Table, TableBody, TableHeader, TableLayout, Virtualizer } from 'react-aria-components'
import { type TorrentNameGroup, torrentCopiesLabel } from './cells/TorrentNameCell.tsx'
import { renderCell } from './cells/renderCells.tsx'

export const TORRENT_VIRTUALIZATION_THRESHOLD = 500

export interface TorrentTableItem {
	torrent: QBittorrentTorrent
	copy: boolean
	group?: TorrentNameGroup
}

interface VirtualizedTorrentTableProps {
	columns: ColumnOption[]
	items: TorrentTableItem[]
	rowHeight: number
	viewportRef: RefObject<HTMLDivElement>
	selectedKeys: Selection
	sortDescriptor: SortDescriptor
	onSelectionChange: (selection: Selection) => void
	onSortChange: (sort: SortDescriptor) => void
	onTorrentContextMenu: (torrentHash: string, target: HTMLElement, x: number) => void
}

interface TorrentTableProps extends VirtualizedTorrentTableProps {
	virtualized: boolean
	tableRef: RefObject<HTMLTableElement>
	isLoading: boolean
}

const headingHeight = 40
const compactColumn = 'w-px whitespace-nowrap'
const minimumNameWidth = 200
// React Aria forwards this option to React Stately to retain an updated Shift-selection anchor.
const selectionOptions = { selectionMode: 'multiple', selectionBehavior: 'replace', allowDuplicateSelectionEvents: true } as const
const focusClasses =
	'outline-none data-[focus-visible]:outline data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-focus'

function isIconColumn(column: ColumnOption) {
	return column.uid === 'state' || column.uid === 'normalized_priority' || column.uid === 'actions'
}

function torrentColumnWidth(column: ColumnOption, nameWidth: number) {
	if (column.uid === 'name') {
		return { width: '1fr' as const, minWidth: nameWidth }
	}
	if (isIconColumn(column)) {
		return { width: 44, minWidth: 44 }
	}
	return { width: column.width ?? 340 }
}

function measureTextWidth(context: CanvasRenderingContext2D, element: HTMLElement) {
	const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(element)
	const font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`
	const widths = new Map<string, number>()
	return (text: string) => {
		const cached = widths.get(text)
		if (cached !== undefined) {
			return cached
		}
		context.font = font
		const width = context.measureText(text).width
		widths.set(text, width)
		return width
	}
}

function useTorrentNameWidth(items: TorrentTableItem[]) {
	const nameProbe = useRef<HTMLDivElement>(null)
	const badgeProbe = useRef<HTMLSpanElement>(null)
	const [measure, setMeasure] = useState<(item: TorrentTableItem) => number>()

	useLayoutEffect(() => {
		const name = nameProbe.current
		const badge = badgeProbe.current
		const context = typeof CanvasRenderingContext2D !== 'undefined' && document.createElement('canvas').getContext('2d')
		if (!(name && badge && context)) {
			return
		}
		const measureWithCurrentFonts = () => {
			const nameWidth = measureTextWidth(context, name)
			const captionWidth = measureTextWidth(context, badge)
			const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
			// Include cell padding, copy indentation, and the badge's padding, gaps and chevron.
			setMeasure(() => ({ torrent, copy, group }: TorrentTableItem) => {
				const badgeWidth = group ? captionWidth(torrentCopiesLabel(group.count)) + 1.75 * rem + 16 : 0
				return nameWidth(torrent.name) + rem + (copy ? rem : 0) + badgeWidth
			})
		}
		measureWithCurrentFonts()
		document.fonts?.addEventListener('loadingdone', measureWithCurrentFonts)
		return () => document.fonts?.removeEventListener('loadingdone', measureWithCurrentFonts)
	}, [])

	const width = useMemo(
		() => (measure ? Math.ceil(items.reduce((widest, item) => Math.max(widest, measure(item)), minimumNameWidth)) : minimumNameWidth),
		[items, measure]
	)
	return { width, nameProbe, badgeProbe }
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
	const { columns, items, rowHeight, selectedKeys, sortDescriptor, onSelectionChange, onSortChange, onTorrentContextMenu } = props
	return (
		<HeroTable
			isHeaderSticky={true}
			ref={tableRef}
			aria-label="Torrent list"
			style={{ '--torrent-row-height': `${rowHeight}px` } as CSSProperties}
			classNames={{
				base: 'min-h-0 min-w-0 flex-1',
				wrapper: 'min-h-0 min-w-0 flex-1 rounded-none',
				table: 'w-max min-w-full',
				th: 'px-2',
				tr: 'h-[var(--torrent-row-height)]',
				td: 'px-2 py-0',
			}}
			isStriped={true}
			color="primary"
			{...selectionOptions}
			selectedKeys={selectedKeys}
			sortDescriptor={sortDescriptor}
			onSelectionChange={onSelectionChange}
			onSortChange={onSortChange}
			onContextMenu={(event) => handleTorrentContextMenu(event, onTorrentContextMenu)}
		>
			<HeroTableHeader columns={columns}>
				{(column) => (
					<HeroTableColumn
						key={column.uid}
						align={['actions', 'state'].includes(column.uid) ? 'center' : 'start'}
						allowsSorting={column.sortable}
						hideHeader={column.hideHeader}
						className={column.uid === 'name' ? 'min-w-40' : compactColumn}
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
						{(columnKey) => (
							<HeroTableCell data-role="torrent-table-cell" className={columnKey === 'name' ? undefined : compactColumn}>
								{renderCell(columnKey as ColumnOption['uid'], torrent, group, copy)}
							</HeroTableCell>
						)}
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
	viewportRef,
	selectedKeys,
	sortDescriptor,
	onSelectionChange,
	onSortChange,
	onTorrentContextMenu,
}: VirtualizedTorrentTableProps) {
	const layoutOptions = useMemo(() => ({ rowHeight, headingHeight }), [rowHeight])
	const { width: nameWidth, nameProbe, badgeProbe } = useTorrentNameWidth(items)
	const rowHeader = columns.find(({ uid }) => uid === 'name')?.uid ?? columns[0]?.uid
	function onFocusCapture(event: FocusEvent<HTMLElement>) {
		const viewport = viewportRef.current
		const row = event.target.closest<HTMLElement>('[data-torrent-hash]')
		if (!(viewport && row)) {
			return
		}
		// A focused item can be mounted outside the viewport after a keyboard jump.
		const bounds = viewport.getBoundingClientRect()
		const visibleTop = bounds.top + headingHeight
		const rowBounds = row.getBoundingClientRect()
		if (rowBounds.top < visibleTop) {
			viewport.scrollTop += rowBounds.top - visibleTop
		} else if (rowBounds.bottom > bounds.bottom) {
			viewport.scrollTop += rowBounds.bottom - bounds.bottom
		}
	}

	return (
		<ResizableTableContainer
			className="relative z-0 flex min-h-0 min-w-0 flex-1 flex-col bg-content1 p-4 shadow-small"
			render={(containerProps) => <div {...containerProps} onFocusCapture={onFocusCapture} />}
		>
			<div ref={nameProbe} className="hidden text-small font-normal" aria-hidden={true}>
				<span ref={badgeProbe} className="text-tiny" />
			</div>
			<Virtualizer layout={TableLayout} layoutOptions={layoutOptions}>
				<Table
					ref={viewportRef}
					aria-label="Torrent list"
					className={`min-h-0 min-w-0 flex-1 overflow-auto ${focusClasses}`}
					{...selectionOptions}
					selectedKeys={selectedKeys}
					onSelectionChange={onSelectionChange}
					sortDescriptor={sortDescriptor}
					onSortChange={onSortChange}
					onContextMenu={(event) => handleTorrentContextMenu(event, onTorrentContextMenu)}
				>
					<TableHeader columns={columns} dependencies={[nameWidth]} className="h-full bg-default-100 shadow-small">
						{(column) => (
							<Column
								id={column.uid}
								textValue={column.name}
								isRowHeader={column.uid === rowHeader}
								allowsSorting={column.sortable}
								{...torrentColumnWidth(column, nameWidth)}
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
					<TableBody items={items} dependencies={[columns]}>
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
												{renderCell(column.uid, torrent, group, copy)}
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
