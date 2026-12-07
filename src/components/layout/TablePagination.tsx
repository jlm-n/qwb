import { Pagination, Select, SelectItem, type SelectedItems, type Selection } from '@heroui/react'
import type { ReactNode } from 'react'

const pageSizes = ['auto', '5', '10', '20', '30', '40', '50', '70', '100'] as const
const compactPageWidth = 'max-md:w-7 max-md:min-w-7'

export type TablePageSize = (typeof pageSizes)[number]

export function parseTablePageSize(value: unknown): TablePageSize | undefined {
	return pageSizes.find((size) => size === value)
}

export function getSelectedTablePageSize(selection: Selection): TablePageSize | undefined {
	if (selection !== 'all') {
		return parseTablePageSize(selection.values().next().value)
	}
}

interface TablePaginationProps {
	page: number
	pages: number
	onPageChange: (page: number) => void
	rowsPerPage: string
	onRowsPerPageChange: (selection: Selection) => void
	summary?: ReactNode
	ariaLabel?: string
	compactOnMobile?: boolean
}

export function TablePagination({
	page,
	pages,
	onPageChange,
	rowsPerPage,
	onRowsPerPageChange,
	summary,
	ariaLabel,
	compactOnMobile,
}: TablePaginationProps) {
	const lastPage = Math.max(1, pages)
	return (
		<div
			data-table-pagination=""
			className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
		>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-default-400">{summary}</div>
			<Pagination
				aria-label={ariaLabel}
				className="col-span-2 row-start-2 justify-self-center sm:col-span-1 sm:col-start-2 sm:row-start-1"
				classNames={
					compactOnMobile
						? { item: compactPageWidth, prev: compactPageWidth, next: compactPageWidth, cursor: compactPageWidth }
						: undefined
				}
				isCompact={true}
				showControls={true}
				showShadow={true}
				color="primary"
				page={Math.min(page, lastPage)}
				total={lastPage}
				onChange={onPageChange}
			/>
			<div className="col-start-2 row-start-1 justify-self-end sm:col-start-3">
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
					{pageSizes.map((size) => (
						<SelectItem key={size}>{size}</SelectItem>
					))}
				</Select>
			</div>
		</div>
	)
}
