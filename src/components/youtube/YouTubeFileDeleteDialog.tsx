import { MediaError } from '@/components/library/mediaStatus'
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { requestYouTube, useYouTubeAction } from './api.ts'

export function YouTubeFileDeleteDialog({
	sourceId,
	path,
	onClose,
	onDeleted,
}: { sourceId: number; path: string; onClose: () => void; onDeleted: () => void }) {
	const action = useYouTubeAction()

	async function deleteFile() {
		const deleted = await action.run(async (signal) => {
			await requestYouTube(`sources/${sourceId}/files?${new URLSearchParams({ path })}`, 'DELETE', signal)
			return true
		})
		if (deleted) {
			onDeleted()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			isDismissable={!action.pending}
			isKeyboardDismissDisabled={action.pending}
			hideCloseButton={action.pending}
		>
			<ModalContent>
				<ModalHeader>Delete YouTube file</ModalHeader>
				<ModalBody>
					<p className="[overflow-wrap:anywhere]">
						Permanently delete <strong>{path}</strong> from disk?
					</p>
					<MediaError message={action.error} />
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" onPress={onClose} isDisabled={action.pending}>
						Cancel
					</Button>
					<Button color="danger" isLoading={action.pending} onPress={deleteFile}>
						Delete file
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
