import { useChangeTorrentLocation } from '@/api/useChangeTorrentLocation'
import { useGetTorrentFiles } from '@/api/useGetTorrentFiles'
import { Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react'

import { IconWand } from '@tabler/icons-react'
import { memo, useCallback, useEffect, useState } from 'react'
import { normalizeTorrentPath } from '../torrentTable/normalizeTorrentPath.ts'

export const TorrentChangeLocationModal = memo(
	({
		torrentHashes,
		isOpen,
		onClose,
		currentLocation,
		currentName,
	}: {
		torrentHashes: string[]
		isOpen: boolean
		onClose: () => void
		currentLocation: string
		currentName: string
	}) => {
		const [changeLocation, isChangeLocationLoading] = useChangeTorrentLocation()
		const [location, setLocation] = useState<string>(currentLocation)

		useEffect(() => {
			setLocation(currentLocation)
		}, [currentLocation])

		const [getTorrentFiles, getTorrentFilesLoading] = useGetTorrentFiles()
		const onNormalizeTorrentPathPressed = useCallback(async () => {
			if (torrentHashes[0]) {
				const files = await getTorrentFiles(torrentHashes[0])
				const path = normalizeTorrentPath(currentName, files)

				setLocation(path)
			}
		}, [currentName, torrentHashes, getTorrentFiles])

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
							<ModalHeader className="flex flex-col gap-1">Move torrent and files</ModalHeader>
							<ModalBody>
								<Input isReadOnly={true} className="opacity-50" label="Current name" value={currentName} />
								<Input isReadOnly={true} className="opacity-50" label="Current location" value={currentLocation} />
								<Input
									isRequired={true}
									label="New location"
									value={location}
									classNames={{ inputWrapper: 'qwb-glass-control' }}
									endContent={
										<Button
											isLoading={getTorrentFilesLoading}
											variant="light"
											isIconOnly={true}
											size="sm"
											title="Normalize location"
											radius="sm"
											className="m-auto -mr-1"
											onPress={onNormalizeTorrentPathPressed}
										>
											<IconWand width={16} />
										</Button>
									}
									onValueChange={setLocation}
								/>
							</ModalBody>
							<ModalFooter>
								<Button variant="flat" className="qwb-glass-control" onPress={onClose}>
									Close
								</Button>
								<Button
									color="primary"
									radius="full"
									isDisabled={!location || location === currentLocation}
									isLoading={isChangeLocationLoading}
									onPress={async () => {
										await changeLocation(torrentHashes, location)
										onClose()
									}}
								>
									Move torrent
								</Button>
							</ModalFooter>
						</>
					)}
				</ModalContent>
			</Modal>
		)
	}
)
