import { indexedFileSize } from '@/lib/libraryFileSize'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaEpisode } from '@/types/library-media'
import { Button, Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader, Tab, Tabs } from '@heroui/react'
import prettyBytes from 'pretty-bytes'
import { useState } from 'react'
import { FolderDeleteDialog, folderLocation } from './FolderDeleteDialog.tsx'
import { MediaFileTags } from './MediaFileTags.tsx'
import { MediaInfoButton } from './MediaInfoButton.tsx'
import { FileAssociation } from './folderTreeCells.tsx'
import { type EpisodeEvidenceTab, EpisodeTorrentEvidence, episodeCode } from './mediaEvidence.tsx'

function EpisodeFileRow({ file, onDelete }: { file: LibraryFile; onDelete: (file: LibraryFile) => void }) {
	const separator = file.path.lastIndexOf('/')
	const name = file.path.slice(separator + 1)
	const folder = folderLocation({ root: file.root, path: file.path.substring(0, separator) })
	const location = folderLocation(file)

	return (
		<li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_6rem_minmax(7rem,12rem)_auto]">
			<div className="col-span-3 min-w-0 sm:col-span-1">
				<p className="break-all text-small font-medium">{name}</p>
				<p className="break-all text-tiny text-default-600">{folder}</p>
				{file.stale && <span className="text-tiny text-warning-700">Stale file record</span>}
				<MediaFileTags tags={file.mediaInfo} />
			</div>
			<span className="whitespace-nowrap text-small tabular-nums text-default-600">{prettyBytes(file.size)}</span>
			<FileAssociation file={file} />
			<div className="flex flex-wrap justify-end gap-1">
				<MediaInfoButton target={{ kind: 'file', root: file.root, path: file.path }} fileName={name} />
				<Button
					size="sm"
					color="danger"
					variant="light"
					aria-label={`Delete indexed file ${location}`}
					onPress={() => onDelete(file)}
				>
					Delete
				</Button>
			</div>
		</li>
	)
}

export function EpisodeFilesDrawer({
	episode,
	showTitle,
	initialTab,
	onClose,
	onFilesDeleted,
}: {
	episode: MediaEpisode
	showTitle: string
	initialTab: EpisodeEvidenceTab
	onClose: () => void
	onFilesDeleted?: () => void
}) {
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const confirming = fileToDelete !== undefined

	return (
		<>
			<Drawer
				isOpen={true}
				onClose={onClose}
				placement="bottom"
				classNames={{ base: 'w-full max-h-[85dvh]' }}
				scrollBehavior="inside"
				hideCloseButton={true}
				isDismissable={!confirming}
				isKeyboardDismissDisabled={confirming}
			>
				<DrawerContent>
					<DrawerHeader className="flex flex-col gap-1">
						<span>Episode details</span>
						<span className="break-words text-small font-normal text-default-600">
							{showTitle} · {episodeCode(episode)} · {episode.title}
						</span>
					</DrawerHeader>
					<DrawerBody className="min-h-0">
						<Tabs aria-label="Episode evidence" defaultSelectedKey={initialTab} size="sm">
							<Tab key="files" title="Files">
								{episode.files.length > 0 ? (
									<>
										<p className="text-small text-default-600">
											Total file size · {prettyBytes(indexedFileSize(episode.files))}
										</p>
										<ul aria-label="Episode files" className="divide-y divide-divider">
											{episode.files.map((file) => (
												<EpisodeFileRow key={folderLocation(file)} file={file} onDelete={setFileToDelete} />
											))}
										</ul>
									</>
								) : (
									<p className="py-2 text-small text-default-600">No local files for this episode.</p>
								)}
							</Tab>
							<Tab key="torrents" title="Torrents">
								{episode.torrents.length > 0 ? (
									<EpisodeTorrentEvidence torrents={episode.torrents} />
								) : (
									<p className="py-2 text-small text-default-600">No linked torrents for this episode.</p>
								)}
							</Tab>
						</Tabs>
					</DrawerBody>
					<DrawerFooter className="shrink-0">
						<Button variant="flat" onPress={onClose} isDisabled={confirming}>
							Close
						</Button>
					</DrawerFooter>
				</DrawerContent>
			</Drawer>
			{fileToDelete && (
				<FolderDeleteDialog
					target={{ kind: 'file', root: fileToDelete.root, path: fileToDelete.path }}
					onClose={() => setFileToDelete(undefined)}
					onDeleted={(deleted) => {
						if (deleted > 0) {
							onFilesDeleted?.()
						}
					}}
				/>
			)}
		</>
	)
}
