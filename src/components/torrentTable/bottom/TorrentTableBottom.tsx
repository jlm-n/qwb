import { Pagination, Select, SelectItem, type SelectedItems, type Selection } from '@heroui/react'
import { memo } from 'react'

const RowsPerPageSelect = memo(
	({ rowsPerPage, onRowsPerPageChange }: { rowsPerPage: string; onRowsPerPageChange: (rowsPerPage: Selection) => void }) => (
		<Select
			aria-label="Rows per page"
			classNames={{
				base: 'text-default-400 text-small w-fit min-w-32',
				value: 'flex gap-1',
			}}
			disallowEmptySelection={true}
			selectedKeys={[rowsPerPage]}
			variant="underlined"
			renderValue={(items: SelectedItems) => (
				<>
					<strong>{items.map((item) => item.key).join(',')}</strong>
					<span>per page</span>
				</>
			)}
			onSelectionChange={onRowsPerPageChange}
		>
			<SelectItem key="auto">auto</SelectItem>
			<SelectItem key="5">5</SelectItem>
			<SelectItem key="10">10</SelectItem>
			<SelectItem key="20">20</SelectItem>
			<SelectItem key="30">30</SelectItem>
			<SelectItem key="40">40</SelectItem>
			<SelectItem key="50">50</SelectItem>
			<SelectItem key="70">70</SelectItem>
			<SelectItem key="100">100</SelectItem>
		</Select>
	)
)

export const TorrentTableBottom = memo(
	({
		selectedTorrents,
		filteredItemsLength,
		page,
		pages,
		onPageChange,
		rowsPerPage,
		onRowsPerPageChange,
	}: {
		selectedTorrents: Selection
		filteredItemsLength: number
		page: number
		pages: number
		onPageChange: (page: number) => void
		rowsPerPage: string
		onRowsPerPageChange: (rowsPerPage: Selection) => void
	}) => (
		<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
			<span className="text-small text-default-400">
				{selectedTorrents === 'all' ? 'All items selected' : `${selectedTorrents.size} of ${filteredItemsLength} selected`}
			</span>
			<Pagination
				className="col-span-2 row-start-2 justify-self-center sm:col-span-1 sm:col-start-2 sm:row-start-1"
				isCompact={true}
				showControls={true}
				showShadow={true}
				color="primary"
				page={page}
				total={pages}
				onChange={onPageChange}
			/>
			<div className="col-start-2 row-start-1 justify-self-end sm:col-start-3">
				<RowsPerPageSelect rowsPerPage={rowsPerPage} onRowsPerPageChange={onRowsPerPageChange} />
			</div>
		</div>
	)
)
