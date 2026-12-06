import { useDeleteTorrents } from '@/api/useDeleteTorrent'

import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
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
			<Modal isOpen={isOpen} onOpenChange={(isOpen) => !isOpen && onClose()}>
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
								{error && (
									<p role="alert" className="text-danger">
										{error.message}
									</p>
								)}
							</ModalBody>
							<ModalFooter>
								<Button color="danger" variant="light" onPress={onClose}>
									Close
								</Button>
								<Button
									color="primary"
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
