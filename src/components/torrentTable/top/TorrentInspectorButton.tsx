import { Button } from '@heroui/button'
import { IconLayoutSidebarRight } from '@tabler/icons-react'
import { memo } from 'react'

export const TorrentInspectorButton = memo(
	({
		showInspector,
		onShowInspectorChange,
	}: {
		showInspector: boolean
		onShowInspectorChange: (showInspector: boolean) => void
	}) => (
		<Button
			className="qwb-torrent-control"
			aria-pressed={showInspector}
			color={showInspector ? 'primary' : 'default'}
			variant="bordered"
			startContent={<IconLayoutSidebarRight size={16} aria-hidden={true} />}
			onPress={() => onShowInspectorChange(!showInspector)}
		>
			Inspector
		</Button>
	)
)
