import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, type Selection } from '@heroui/react'
import { IconColumns } from '@tabler/icons-react'

export function TrackerReleaseColumnsMenu({
	columns,
	hiddenColumns,
	onHiddenColumnsChange,
}: {
	columns: readonly { key: string; label: string }[]
	hiddenColumns: string[]
	onHiddenColumnsChange: (columns: string[]) => void
}) {
	const visibleColumns = columns.filter(({ key }) => key === 'name' || !hiddenColumns.includes(key)).map(({ key }) => key)

	function select(selection: Selection) {
		const unavailable = hiddenColumns.filter((key) => key !== 'name' && !columns.some((column) => column.key === key))
		const unchecked = columns.flatMap(({ key }) => (key === 'name' || selection === 'all' || selection.has(key) ? [] : [key]))
		onHiddenColumnsChange([...unavailable, ...unchecked])
	}

	return (
		<Dropdown placement="bottom-end" closeOnSelect={false} shouldCloseOnScroll={false}>
			<DropdownTrigger>
				<Button
					aria-label="Columns"
					size="sm"
					variant="flat"
					className="shrink-0 gap-1.5 px-2.5 max-md:min-h-9"
					startContent={<IconColumns size={15} aria-hidden="true" />}
				>
					<span className="max-sm:sr-only">Columns</span>
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label="Columns"
				data-react-aria-top-layer=""
				classNames={{ list: 'max-h-[min(20rem,42dvh)] overflow-y-auto overscroll-contain' }}
				disabledKeys={['name']}
				selectedKeys={visibleColumns}
				selectionMode="multiple"
				onSelectionChange={select}
			>
				{columns.map(({ key, label }) => (
					<DropdownItem key={key} className="shrink-0">
						{label}
					</DropdownItem>
				))}
			</DropdownMenu>
		</Dropdown>
	)
}
