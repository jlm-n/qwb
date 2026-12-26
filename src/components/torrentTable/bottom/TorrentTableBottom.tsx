import { TablePagination } from '@/components/layout/TablePagination'
import { type Selection, Switch } from '@heroui/react'
import { memo } from 'react'

export const TorrentTableBottom = memo(
	({
		selectedTorrents,
		filteredItemsLength,
		page,
		pages,
		onPageChange,
		rowsPerPage,
		onRowsPerPageChange,
		groupCopies,
		onGroupCopiesChange,
	}: {
		selectedTorrents: Selection
		filteredItemsLength: number
		page: number
		pages: number
		onPageChange: (page: number) => void
		rowsPerPage: string
		onRowsPerPageChange: (rowsPerPage: Selection) => void
		groupCopies: boolean
		onGroupCopiesChange?: (groupCopies: boolean) => void
	}) => (
		<TablePagination
			page={page}
			pages={pages}
			allowAllRows={true}
			onPageChange={onPageChange}
			rowsPerPage={rowsPerPage}
			onRowsPerPageChange={onRowsPerPageChange}
			summary={
				<>
					<span className="text-small text-default-400">
						{selectedTorrents === 'all' ? 'All items selected' : `${selectedTorrents.size} of ${filteredItemsLength} selected`}
					</span>
					{onGroupCopiesChange && (
						<Switch size="sm" isSelected={groupCopies} onValueChange={onGroupCopiesChange}>
							Group copies
						</Switch>
					)}
				</>
			}
		/>
	)
)
