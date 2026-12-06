import { Button } from '@heroui/react'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'
import { memo } from 'react'

export interface TorrentNameGroup {
	count: number
	expanded: boolean
	toggle: () => void
}

export const TorrentNameCell = memo(({ name, group, copy }: { name: string; group?: TorrentNameGroup; copy?: boolean }) => (
	<div className={`flex items-center gap-2 ${copy ? 'ps-4' : ''}`}>
		<p className="text-bold text-small">{name}</p>
		{group && (
			<Button
				size="sm"
				variant="flat"
				className="h-6 min-w-fit gap-1 px-2"
				aria-expanded={group.expanded}
				aria-label={`${group.expanded ? 'Hide' : 'Show'} copies of ${name}`}
				startContent={group.expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
				onPress={group.toggle}
			>
				{group.count} copies
			</Button>
		)}
	</div>
))
