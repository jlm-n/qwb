import { TableDisclosureButton } from '@/components/library/TableDisclosureButton'
import { memo } from 'react'

export interface TorrentNameGroup {
	count: number
	expanded: boolean
	toggle: () => void
}

export function torrentCopiesLabel(count: number) {
	return `${count} copies`
}

export const TorrentNameCell = memo(({ name, group, copy }: { name: string; group?: TorrentNameGroup; copy?: boolean }) => (
	<div className={`flex min-w-0 items-center gap-2 ${copy ? 'ps-4' : ''}`}>
		<p className="shrink-0 whitespace-nowrap text-small" title={name}>
			{name}
		</p>
		{group && (
			<TableDisclosureButton
				expanded={group.expanded}
				label={`${group.expanded ? 'Hide' : 'Show'} copies of ${name}`}
				caption={torrentCopiesLabel(group.count)}
				onToggle={group.toggle}
			/>
		)}
	</div>
))
