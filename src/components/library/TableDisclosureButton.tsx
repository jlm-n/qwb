import { Button } from '@heroui/react'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'

export function TableDisclosureButton({
	expanded,
	label,
	controls,
	caption,
	onToggle,
}: {
	expanded: boolean
	label: string
	controls?: string
	caption?: string
	onToggle: () => void
}) {
	const Chevron = expanded ? IconChevronDown : IconChevronRight
	return (
		<Button
			isIconOnly={!caption}
			size="sm"
			variant="light"
			className={caption ? 'h-6 min-w-fit shrink-0 gap-1 px-2 text-default-600' : 'size-6 min-w-0 shrink-0 text-default-600'}
			aria-label={label}
			aria-expanded={expanded}
			aria-controls={controls}
			onPress={onToggle}
		>
			<Chevron className="pointer-events-none" size={16} aria-hidden={true} />
			{caption && <span className="pointer-events-none">{caption}</span>}
		</Button>
	)
}
