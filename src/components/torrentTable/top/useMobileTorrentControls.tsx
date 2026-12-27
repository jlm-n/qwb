import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, type SortDescriptor } from '@heroui/react'
import { IconArrowsSort, IconListCheck } from '@tabler/icons-react'
import { type Key, useState } from 'react'

const sorts = [
	{ column: 'added_on', direction: 'descending', label: 'Newest added' },
	{ column: 'added_on', direction: 'ascending', label: 'Oldest added' },
	{ column: 'progress', direction: 'descending', label: 'Most complete' },
	{ column: 'progress', direction: 'ascending', label: 'Least complete' },
	{ column: 'name', direction: 'ascending', label: 'Name A–Z' },
	{ column: 'name', direction: 'descending', label: 'Name Z–A' },
] as const

function MobileTorrentSort({
	sort,
	onSortChange,
}: {
	sort: SortDescriptor
	onSortChange: (sort: SortDescriptor) => void
}) {
	const selected = sorts.find(({ column, direction }) => column === sort.column && direction === sort.direction)
	return (
		<Dropdown placement="bottom-end" classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					size="sm"
					variant="flat"
					className="qwb-glass-control"
					aria-label={selected ? `Sort torrents, ${selected.label}` : 'Sort torrents'}
					startContent={<IconArrowsSort size={16} aria-hidden={true} />}
				>
					Sort
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label="Torrent sort order"
				selectionMode="single"
				selectedKeys={selected ? [selected.label] : []}
				onAction={(key) => {
					const choice = sorts.find(({ label }) => label === key)
					if (choice) {
						const { column, direction } = choice
						onSortChange({ column, direction })
					}
				}}
			>
				{sorts.map(({ label }) => (
					<DropdownItem key={label}>{label}</DropdownItem>
				))}
			</DropdownMenu>
		</Dropdown>
	)
}

export function useMobileTorrentControls(
	mobile: boolean,
	sort: SortDescriptor,
	onSortChange: (sort: SortDescriptor) => void,
	onOpen: (key: Key) => void
) {
	const [select, setSelect] = useState(false)
	const selecting = mobile && select
	const controls = mobile && (
		<>
			<MobileTorrentSort sort={sort} onSortChange={onSortChange} />
			<Button
				size="sm"
				variant="flat"
				color={selecting ? 'primary' : 'default'}
				className="qwb-glass-control"
				aria-pressed={selecting}
				startContent={<IconListCheck size={16} aria-hidden={true} />}
				onPress={() => setSelect((selected) => !selected)}
			>
				Select
			</Button>
		</>
	)
	return { controls, selecting, onTorrentOpen: mobile && !selecting ? onOpen : undefined }
}
