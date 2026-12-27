import { Button } from '@heroui/react'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'

export function TableDisclosureButton({
	expanded,
	label,
	controls,
	onToggle,
}: {
	expanded: boolean
	label: string
	controls?: string
	onToggle: () => void
}) {
	const Chevron = expanded ? IconChevronDown : IconChevronRight
	return (
		<Button
			isIconOnly={true}
			size="sm"
			variant="light"
			className="size-6 min-w-0 shrink-0 text-default-600"
			aria-label={label}
			aria-expanded={expanded}
			aria-controls={controls}
			onPress={onToggle}
		>
			<Chevron size={16} aria-hidden={true} />
		</Button>
	)
}
