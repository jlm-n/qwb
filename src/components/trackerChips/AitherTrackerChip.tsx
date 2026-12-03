import { Chip } from '@heroui/react'

export function AitherTrackerChip() {
	return (
		<Chip
			classNames={{
				base: 'bg-gradient-to-br from-teal-500 to-blue-500',
				content: 'text-white font-bold',
			}}
			size="sm"
		>
			ATH
		</Chip>
	)
}
