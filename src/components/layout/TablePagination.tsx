import {
	Button,
	Input,
	Pagination,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Select,
	SelectItem,
	type SelectedItems,
	type Selection,
} from '@heroui/react'
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react'
import { type ReactNode, useState } from 'react'

const pageSizes = ['auto', '5', '10', '20', '30', '40', '50', '70', '100'] as const
const compactPageWidth = 'max-md:w-7 max-md:min-w-7'

export type TablePageSize = (typeof pageSizes)[number] | 'all'

export function parseTablePageSize(value: unknown, allowAllRows = false): TablePageSize | undefined {
	return allowAllRows && value === 'all' ? 'all' : pageSizes.find((size) => size === value)
}

export function getSelectedTablePageSize(selection: Selection, allowAllRows = false): TablePageSize | undefined {
	if (selection !== 'all') {
		return parseTablePageSize(selection.values().next().value, allowAllRows)
	}
}

function PageJump({ page, pages, onPageChange }: { page: number; pages: number; onPageChange: (page: number) => void }) {
	const [open, setOpen] = useState(false)
	const [nextPage, setNextPage] = useState('')
	return (
		<Popover
			isOpen={open}
			onOpenChange={(visible) => {
				setOpen(visible)
				if (visible) {
					setNextPage(String(page))
				}
			}}
			placement="top"
		>
			<PopoverTrigger>
				<Button
					size="sm"
					variant="light"
					isDisabled={pages <= 1}
					aria-label={`Page ${page} of ${pages}. Jump to page.`}
					className="h-8 min-w-0 px-1 tabular-nums"
				>
					{page} / {pages}
				</Button>
			</PopoverTrigger>
			<PopoverContent className="qwb-glass-menu p-3">
				<form
					className="flex items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault()
						const selected = Number(nextPage)
						if (Number.isInteger(selected) && selected >= 1 && selected <= pages) {
							onPageChange(selected)
							setOpen(false)
						}
					}}
				>
					<Input
						type="number"
						label="Page number"
						min={1}
						max={pages}
						size="sm"
						className="w-28"
						isRequired={true}
						value={nextPage}
						onValueChange={setNextPage}
					/>
					<Button type="submit" size="sm" color="primary">
						Go
					</Button>
				</form>
			</PopoverContent>
		</Popover>
	)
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
	allowAllRows?: boolean
	compactNavigation?: boolean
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
	allowAllRows = false,
	compactNavigation = false,
}: TablePaginationProps) {
	const lastPage = Math.max(1, pages)
	const currentPage = Math.min(page, lastPage)
	const sizes = allowAllRows ? [...pageSizes, 'all'] : pageSizes
	return (
		<div
			data-table-pagination=""
			className={
				compactNavigation
					? 'qwb-compact-page-grid'
					: 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'
			}
		>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-default-400">{summary}</div>
			{rowsPerPage !== 'all' &&
				(compactNavigation ? (
					<nav className="qwb-compact-page-navigation" aria-label={ariaLabel ?? 'List pagination'}>
						<Button
							size="sm"
							isIconOnly={true}
							aria-label="Previous page"
							isDisabled={currentPage === 1}
							className="qwb-glass-control"
							onPress={() => onPageChange(currentPage - 1)}
						>
							<IconChevronLeft size={17} aria-hidden={true} />
						</Button>
						<PageJump page={currentPage} pages={lastPage} onPageChange={onPageChange} />
						<Button
							size="sm"
							isIconOnly={true}
							aria-label="Next page"
							isDisabled={currentPage === lastPage}
							className="qwb-glass-control"
							onPress={() => onPageChange(currentPage + 1)}
						>
							<IconChevronRight size={17} aria-hidden={true} />
						</Button>
					</nav>
				) : (
					<Pagination
						aria-label={ariaLabel}
						className="col-span-2 row-start-2 justify-self-center sm:col-span-1 sm:col-start-2 sm:row-start-1"
						classNames={{
							wrapper: 'qwb-glass-control',
							...(compactOnMobile
								? { item: compactPageWidth, prev: compactPageWidth, next: compactPageWidth, cursor: compactPageWidth }
								: {}),
						}}
						isCompact={true}
						showControls={true}
						showShadow={true}
						color="primary"
						page={currentPage}
						total={lastPage}
						onChange={onPageChange}
					/>
				))}
			<div className={compactNavigation ? 'qwb-compact-page-size' : 'col-start-2 row-start-1 justify-self-end sm:col-start-3'}>
				<Select
					aria-label="Rows per page"
					classNames={{
						base: compactNavigation ? 'text-small w-fit min-w-20' : 'text-default-400 text-small w-fit min-w-32',
						trigger: compactNavigation ? 'qwb-glass-control h-8 min-h-8 px-2.5 pe-8' : 'qwb-glass-control',
						popoverContent: 'qwb-glass-menu',
						value: 'flex gap-1 whitespace-nowrap',
					}}
					disallowEmptySelection={true}
					selectedKeys={[rowsPerPage]}
					variant="flat"
					renderValue={(items: SelectedItems) => (
						<>
							<strong>
								{items.map(({ textValue }) => (compactNavigation && textValue === 'auto' ? 'Auto' : textValue)).join(',')}
							</strong>
							{!compactNavigation && <span>per page</span>}
						</>
					)}
					onSelectionChange={onRowsPerPageChange}
				>
					{sizes.map((size) => (
						<SelectItem key={size}>{size === 'all' ? 'All' : size}</SelectItem>
					))}
				</Select>
			</div>
		</div>
	)
}
