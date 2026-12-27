import { useDeleteTorrents } from '@/api/useDeleteTorrent'

import { Alert, Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { memo } from 'react'

export const TorrentRemoveConfirmationModal = memo(
	({
		torrentHashes,
		torrentNames,
		isOpen,
		onClose,
		withFiles = false,
	}: {
		torrentHashes: string[]
		torrentNames: string[]
		isOpen: boolean
		withFiles?: boolean
		onClose: () => void
	}) => {
		const [deleteTorrent, isDeleteTorrentLoading, error] = useDeleteTorrents()

		return (
			<Modal
				isOpen={isOpen}
				onOpenChange={(isOpen) => !isOpen && onClose()}
				scrollBehavior="inside"
				classNames={{ base: 'qwb-sheet', header: 'qwb-sheet-header' }}
			>
				<ModalContent>
					{(onClose) => (
						<>
							<ModalHeader className="flex flex-col gap-1">
								Remove {torrentHashes.length} {torrentHashes.length === 1 ? 'torrent' : 'torrents'}
								{withFiles ? ' and files' : ''}
							</ModalHeader>
							<ModalBody>
								<ul className="max-h-44 list-inside list-disc overflow-auto break-all">
									{torrentNames.map((name, index) => (
										<li key={torrentHashes[index]}>{name}</li>
									))}
								</ul>
								{withFiles && <p>qBittorrent will also delete the associated files from disk.</p>}
								{error && <Alert color="danger" variant="flat" hideIcon={true} description={error.message} />}
							</ModalBody>
							<ModalFooter>
								<Button variant="flat" className="qwb-glass-control" onPress={onClose}>
									Close
								</Button>
								<Button
									color="danger"
									radius="full"
									isLoading={isDeleteTorrentLoading}
									onPress={async () => {
										if (await deleteTorrent(torrentHashes, withFiles)) {
											onClose()
										}
									}}
								>
									{withFiles ? 'Remove torrent & files' : 'Remove torrent'}
								</Button>
							</ModalFooter>
						</>
					)}
				</ModalContent>
			</Modal>
		)
	}
)
