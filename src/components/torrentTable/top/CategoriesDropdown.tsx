import type { Selection } from '@heroui/react'
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger } from '@heroui/react'
import { IconCaretDownFilled } from '@tabler/icons-react'
import { memo } from 'react'

export const CategoriesDropdown = memo(
	({
		categories,
		categoriesFilter,
		onCategoriesFilterChange,
	}: {
		categories: Record<string, { total: number }>
		categoriesFilter: Selection
		onCategoriesFilterChange: (selection: Selection) => void
	}) => (
		<Dropdown classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button endContent={<IconCaretDownFilled width={16} />}>Categories</Button>
			</DropdownTrigger>
			<DropdownMenu
				disallowEmptySelection={true}
				aria-label="Category filter"
				closeOnSelect={false}
				selectedKeys={categoriesFilter}
				selectionMode="single"
				onSelectionChange={onCategoriesFilterChange}
			>
				{[
					<DropdownItem showDivider={true} key="all" value="all">
						All
					</DropdownItem>,
					...Object.keys(categories)
						.sort()
						.map((category) => <DropdownItem key={category}>{`${category} (${categories[category].total})`}</DropdownItem>),
				]}
			</DropdownMenu>
		</Dropdown>
	)
)
