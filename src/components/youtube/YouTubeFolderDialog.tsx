import { MediaError } from '@/components/library/mediaStatus'
import { Button, Form, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'
import { useEffect, useId, useState } from 'react'
import { type YouTubeSource, requestYouTube, useYouTubeAction } from './api.ts'

export function YouTubeFolderDialog({
	source,
	onClose,
	onSaved,
}: {
	source: YouTubeSource
	onClose: () => void
	onSaved: (source: YouTubeSource) => void
}) {
	const [folder, setFolder] = useState(source.localFolder ?? '')
	const [folders, setFolders] = useState<string[]>([])
	const suggestions = useId()
	const save = useYouTubeAction()
	const selected = folder.trim()
	const canSave = selected !== '' || Boolean(source.localFolder)

	useEffect(() => {
		const controller = new AbortController()
		requestYouTube<{ folders: string[] }>('folders', 'GET', controller.signal)
			.then(({ folders }) => {
				if (!controller.signal.aborted) {
					setFolders(folders)
				}
			})
			.catch(() => {
				// Folder suggestions are optional. The server validates a manually entered path on save.
			})
		return () => controller.abort()
	}, [])

	async function submit() {
		if (!canSave || save.pending) {
			return
		}
		const updated = await save.run((signal) =>
			requestYouTube<YouTubeSource>(`sources/${source.id}/folder`, 'PUT', signal, { folder: selected })
		)
		if (updated) {
			onSaved(updated)
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			scrollBehavior="inside"
			isDismissable={!save.pending}
			hideCloseButton={save.pending}
			isKeyboardDismissDisabled={save.pending}
		>
			<ModalContent>
				<ModalHeader>YouTube folder</ModalHeader>
				<Form
					className="min-h-0 w-full flex-1"
					onSubmit={(event) => {
						event.preventDefault()
						submit()
					}}
				>
					<ModalBody className="min-h-0 w-full">
						<Input
							label="Local folder"
							placeholder="Channel or playlist folder"
							description="Enter a path relative to the YouTube media root. Saving creates the folder if needed. Leave empty to unlink it."
							value={folder}
							onValueChange={setFolder}
							isDisabled={save.pending}
							list={folders.length > 0 ? suggestions : undefined}
						/>
						{folders.length > 0 && (
							<datalist id={suggestions}>
								{folders.map((path) => (
									<option key={path} value={path} />
								))}
							</datalist>
						)}
						<MediaError message={save.error} />
					</ModalBody>
					<ModalFooter className="w-full shrink-0">
						<Button variant="flat" onPress={onClose} isDisabled={save.pending}>
							Cancel
						</Button>
						<Button type="submit" color="primary" isDisabled={!canSave} isLoading={save.pending}>
							Save folder
						</Button>
					</ModalFooter>
				</Form>
			</ModalContent>
		</Modal>
	)
}
