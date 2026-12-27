import { Button } from '@heroui/react'
import { IconPlus } from '@tabler/icons-react'
import { memo, useState } from 'react'
import { TorrentAddModal } from './TorrentAddModal.tsx'

export const TorrentAddButton = memo(() => {
	const [isOpen, setIsOpen] = useState(false)

	return (
		<>
			<Button
				color="primary"
				className="qwb-torrent-add"
				isDisabled={isOpen}
				onPress={() => setIsOpen(true)}
				startContent={<IconPlus width={18} aria-hidden={true} />}
			>
				Add
			</Button>
			<TorrentAddModal isOpen={isOpen} onOpenChange={(isOpen) => setIsOpen(isOpen)} />
		</>
	)
})
