import { Chip } from '@heroui/react'

export function C411TrackerChip() {
	return (
		<Chip
			classNames={{
				base: 'bg-gradient-to-br from-green-600 to-green-800',
				content: 'text-white font-bold',
			}}
			size="sm"
		>
			C411
		</Chip>
	)
}
