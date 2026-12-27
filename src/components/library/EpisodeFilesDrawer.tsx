import { indexedFileSize } from '@/lib/libraryFileSize'
import { episodeOverviewPath } from '@/lib/mediaLinks'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaEpisode } from '@/types/library-media'
import { Button, Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader, Tab, Tabs } from '@heroui/react'
import prettyBytes from 'pretty-bytes'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FolderDeleteDialog, folderLocation } from './FolderDeleteDialog.tsx'
import { MediaFileTags } from './MediaFileTags.tsx'
import { MediaInfoButton } from './MediaInfoButton.tsx'
import { ScopedMediaInfoProgress, type ScopedMediaInfoRefresh } from './ScopedMediaInfoRefresh.tsx'
import { FileAssociation } from './folderTreeCells.tsx'
import { type EpisodeEvidenceTab, EpisodeTorrentEvidence, episodeCode } from './mediaEvidence.tsx'

function EpisodeFileRow({
	file,
	onDelete,
	onMediaInfoSaved,
	evidenceStale,
}: { file: LibraryFile; onDelete: (file: LibraryFile) => void; onMediaInfoSaved?: () => void; evidenceStale?: boolean }) {
	const separator = file.path.lastIndexOf('/')
	const name = file.path.slice(separator + 1)
	const folder = folderLocation({ root: file.root, path: file.path.substring(0, separator) })
	const location = folderLocation(file)

	return (
		<li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_repeat(3,max-content)]">
			<div className="col-span-3 min-w-0 sm:col-span-1">
				<p className="text-small font-medium [overflow-wrap:anywhere] sm:truncate" title={name}>
					{name}
				</p>
				<p className="text-tiny text-default-600 [overflow-wrap:anywhere] sm:truncate" title={folder}>
					{folder}
				</p>
				{file.stale && <span className="text-tiny text-warning-700">Stale file record</span>}
				<MediaFileTags tags={file.mediaInfo} />
			</div>
			<span className="whitespace-nowrap text-small tabular-nums text-default-600">{prettyBytes(file.size)}</span>
			<FileAssociation file={file} evidenceStale={evidenceStale} />
			<div className="flex flex-wrap justify-end gap-1 sm:flex-nowrap">
				<MediaInfoButton target={{ kind: 'file', root: file.root, path: file.path }} fileName={name} onSaved={onMediaInfoSaved} />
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

export function EpisodeFiles({
	episode,
	onDelete,
	onMediaInfoSaved,
}: { episode: MediaEpisode; onDelete: (file: LibraryFile) => void; onMediaInfoSaved?: () => void }) {
	if (episode.files.length === 0) {
		return <p className="py-2 text-small text-default-600">No local files for this episode.</p>
	}
	return (
		<ul aria-label="Episode files" className="divide-y divide-divider">
			{episode.files.map((file) => (
				<EpisodeFileRow
					key={folderLocation(file)}
					file={file}
					evidenceStale={episode.torrentEvidenceStale}
					onDelete={onDelete}
					onMediaInfoSaved={onMediaInfoSaved}
				/>
			))}
		</ul>
	)
}

export function EpisodeFilesDrawer({
	episode,
	showKey,
	showTitle,
	initialTab,
	mediaInfo,
	onClose,
	onFilesDeleted,
	onMediaInfoSaved,
}: {
	episode: MediaEpisode
	showKey: string
	showTitle: string
	initialTab: EpisodeEvidenceTab
	mediaInfo?: ScopedMediaInfoRefresh
	onClose: () => void
	onFilesDeleted?: () => void
	onMediaInfoSaved?: () => void
}) {
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const confirming = fileToDelete !== undefined
	const code = episodeCode(episode)
	const episodeJob = mediaInfo?.job?.scope.episodeId === episode.id ? mediaInfo.job : undefined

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
							{showTitle} · {code} · {episode.title}
						</span>
					</DrawerHeader>
					<DrawerBody className="min-h-0">
						<ScopedMediaInfoProgress job={episodeJob} />
						<Tabs aria-label="Episode evidence" defaultSelectedKey={initialTab} size="sm">
							<Tab key="files" title="Files">
								{episode.files.length > 0 && (
									<div className="flex flex-wrap items-center justify-between gap-2">
										<p className="text-small text-default-600">
											Total file size · {prettyBytes(indexedFileSize(episode.files))}
										</p>
										{mediaInfo && (
											<Button
												size="sm"
												variant="flat"
												aria-label={`Scan MediaInfo for ${code}`}
												isDisabled={mediaInfo.pending}
												onPress={() =>
													mediaInfo.start({ showKey, episodeId: episode.id }, `${showTitle} · ${code}`)
												}
											>
												Scan MediaInfo
											</Button>
										)}
									</div>
								)}
								<EpisodeFiles episode={episode} onDelete={setFileToDelete} onMediaInfoSaved={onMediaInfoSaved} />
							</Tab>
							<Tab key="torrents" title="Torrents">
								{episode.torrents.length > 0 ? (
									<EpisodeTorrentEvidence torrents={episode.torrents} stale={episode.torrentEvidenceStale} />
								) : (
									<p className="py-2 text-small text-default-600">No linked torrents for this episode.</p>
								)}
							</Tab>
						</Tabs>
					</DrawerBody>
					<DrawerFooter className="shrink-0">
						{!confirming && (
							<Link
								className="qwb-glass-control inline-flex items-center px-4 text-small font-medium"
								to={episodeOverviewPath(showKey, episode.id)}
							>
								Open episode page
							</Link>
						)}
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
