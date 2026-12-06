import type { MediaTitle } from '@/types/library-media'
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger } from '@heroui/react'
import { IconDotsVertical } from '@tabler/icons-react'

export function MediaTitleMenu({
	title,
	isOpen,
	onOpenChange,
	onMatch,
}: {
	title: MediaTitle
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	onMatch: () => void
}) {
	const label = `Actions for ${title.title}`

	return (
		<Dropdown isOpen={isOpen} onOpenChange={onOpenChange} placement="bottom-end" shouldCloseOnScroll={false}>
			<DropdownTrigger>
				<Button aria-label={label} size="sm" isIconOnly={true} variant="light">
					<IconDotsVertical aria-hidden={true} size={16} />
				</Button>
			</DropdownTrigger>
			<DropdownMenu aria-label={label} onAction={onMatch}>
				<DropdownItem key="match">{title.matchStatus === 'matched' ? 'Change match' : 'Match title'}</DropdownItem>
			</DropdownMenu>
		</Dropdown>
	)
}
