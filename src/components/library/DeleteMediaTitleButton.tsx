import { useLibraryMediaAction } from '@/api/libraryMedia'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { LibraryShowDeletePreview, LibraryShowDeleteResult } from '@/types/library-folder-actions'
import type { LibraryRootId } from '@/types/library-inventory'
import type { MediaTitle } from '@/types/library-media'
import { Button, Checkbox, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { useState } from 'react'
import { MediaError } from './mediaStatus.tsx'

const deletionScopes = {
	movie: { root: 'movies', description: 'This removes the movie from Movies.' },
	show: { root: 'tvshows', description: 'This removes the show from TV Shows and Calendar.' },
} as const

function DeletionPaths({ root, label, paths }: { root: LibraryRootId; label: string; paths: string[] }) {
	if (paths.length === 0) {
		return null
	}
	return (
		<div className="space-y-1">
			<p className="text-small font-medium">{label}</p>
			<ul aria-label={label} className="list-inside list-disc break-all text-small">
				{paths.map((path) => (
					<li className="font-mono" key={path}>
						/{root}/{path}
					</li>
				))}
			</ul>
		</div>
	)
}

function DeleteFilesPreview({
	root,
	files,
	folders,
	removeTorrents,
}: Pick<LibraryShowDeletePreview, 'files' | 'folders'> & { root: LibraryRootId; removeTorrents: boolean }) {
	const linked = files.filter(({ association }) => association === 'linked').length
	if (files.length === 0 && folders.length === 0) {
		return <p>No indexed files or folders are available to delete.</p>
	}
	return (
		<div className="space-y-2">
			<p>This permanently deletes the listed files and folders from disk.</p>
			{linked > 0 && !removeTorrents && (
				<p className="text-warning-700">
					{linked === 1 ? 'One file is' : `${linked.toLocaleString()} files are`} linked to torrents. Those torrents may show
					missing files.
				</p>
			)}
			<div className="max-h-60 space-y-3 overflow-auto">
				<DeletionPaths root={root} label="Folders to delete" paths={folders} />
				<DeletionPaths root={root} label="Files to delete" paths={files.map(({ path }) => path)} />
			</div>
		</div>
	)
}

function DeleteTorrentsPreview({ torrents = [] }: Pick<LibraryShowDeletePreview, 'torrents'>) {
	if (torrents.length === 0) {
		return <p>No linked torrents were found in qBittorrent.</p>
	}
	return (
		<div className="space-y-1">
			<p className="text-small font-medium">Torrents to remove</p>
			<ul aria-label="Torrents to remove" className="max-h-60 divide-y divide-default-200 overflow-auto text-small">
				{torrents.map(({ hash, name, tracker }) => (
					<li className="space-y-1 py-1" key={hash}>
						<p className="break-all">{name}</p>
						<div className="flex flex-wrap items-center gap-2">
							{tracker && <TrackerChip tracker={tracker} />}
							<span className="font-mono text-tiny text-default-600" title={hash}>
								{hash.slice(0, 12)}
							</span>
						</div>
					</li>
				))}
			</ul>
		</div>
	)
}

function DeleteErrors({ root, result }: { root: LibraryRootId; result: LibraryShowDeleteResult }) {
	return (
		<div role="alert" className="space-y-2">
			{result.errors.length > 0 && <p>Some files or folders could not be deleted.</p>}
			{(result.torrentErrors?.length ?? 0) > 0 && <p>Some torrents could not be removed from qBittorrent.</p>}
			<ul className="max-h-60 list-inside list-disc space-y-1 overflow-auto break-all text-small">
				{result.errors.map(({ path, message }) => (
					<li key={path}>
						<span className="font-mono">{`/${root}/${path}`}</span> <span>{message}</span>
					</li>
				))}
				{result.torrentErrors?.map(({ hash, name, message }) => (
					<li key={hash}>
						<span>{name}</span> <span>{message}</span>
					</li>
				))}
			</ul>
		</div>
	)
}

function DeletionReview({
	root,
	preview,
	includeFiles,
	removeTorrents,
	partial,
	error,
	onRefresh,
}: {
	root: LibraryRootId
	preview: { pending: boolean; data?: LibraryShowDeletePreview; error?: string }
	includeFiles: boolean
	removeTorrents: boolean
	partial?: LibraryShowDeleteResult
	error?: string
	onRefresh: () => void
}) {
	const ready = partial || error ? undefined : preview.data
	return (
		<>
			{preview.pending && <Spinner size="sm" label={removeTorrents ? 'Checking deletion scope' : 'Checking files and folders'} />}
			{ready && includeFiles && <DeleteFilesPreview {...ready} root={root} removeTorrents={removeTorrents} />}
			{ready && removeTorrents && <DeleteTorrentsPreview torrents={ready.torrents} />}
			{partial && <DeleteErrors root={root} result={partial} />}
			<MediaError message={preview.error} />
			<MediaError message={error} />
			{(includeFiles || removeTorrents) && (preview.error || error || partial) && (
				<div>
					<Button size="sm" variant="flat" onPress={onRefresh}>
						Refresh deletion preview
					</Button>
				</div>
			)}
		</>
	)
}

export function DeleteMediaTitleButton({
	title,
	onDeleted,
	onFilesChanged,
}: { title: MediaTitle; onDeleted: () => void; onFilesChanged?: () => void }) {
	const [open, setOpen] = useState(false)
	const [includeFiles, setIncludeFiles] = useState(false)
	const [removeTorrents, setRemoveTorrents] = useState(false)
	const preview = useLibraryMediaAction<LibraryShowDeletePreview>()
	const deletion = useLibraryMediaAction<LibraryShowDeleteResult | { deleted: true }>()
	const path = `titles/${encodeURIComponent(title.key)}`
	const { root, description } = deletionScopes[title.kind]
	const partial = deletion.data?.deleted === false ? deletion.data : undefined
	const confirmedPreview = preview.data
	const needsPreview = includeFiles || removeTorrents
	const hasPaths = includeFiles && confirmedPreview && confirmedPreview.files.length + confirmedPreview.folders.length > 0
	const hasTorrents = removeTorrents && (confirmedPreview?.torrents?.length ?? 0) > 0
	const canConfirm = !needsPreview || ((hasPaths || hasTorrents) && !partial && !deletion.error)
	const scopeDescription = includeFiles ? 'Torrents remain in qBittorrent.' : 'Local files and torrents stay in place.'
	const label = `Delete ${title.kind}`
	const fileAction = includeFiles ? `${label} and files` : label
	const torrentAction = includeFiles ? `${label}, files and torrents` : `${label} and remove torrents`

	function reviewDeletion(files: boolean, torrents: boolean) {
		preview.reset()
		deletion.reset()
		setIncludeFiles(files)
		setRemoveTorrents(torrents)
		if (files || torrents) {
			preview.run(`${path}/delete-preview`, 'POST', torrents ? { deleteFiles: files, removeTorrents: true } : undefined)
		}
	}

	function close() {
		if (!deletion.pending) {
			reviewDeletion(false, false)
			setOpen(false)
		}
	}

	async function confirm() {
		if (!canConfirm) {
			return
		}
		const result =
			needsPreview && confirmedPreview
				? await deletion.run(`${path}/delete-files`, 'POST', { id: confirmedPreview.id })
				: await deletion.run(path, 'DELETE')
		if (result?.deleted) {
			close()
			onDeleted()
		} else if (result && (result.deletedFiles > 0 || result.deletedFolders > 0 || (result.deletedTorrents ?? 0) > 0)) {
			onFilesChanged?.()
		}
	}

	return (
		<>
			<Button size="sm" color="danger" variant="light" onPress={() => setOpen(true)}>
				{label}
			</Button>
			{open && (
				<Modal
					isOpen={true}
					onClose={close}
					isDismissable={!deletion.pending}
					isKeyboardDismissDisabled={deletion.pending}
					hideCloseButton={deletion.pending}
					scrollBehavior="inside"
				>
					<ModalContent>
						<ModalHeader>Delete {title.title}?</ModalHeader>
						<ModalBody>
							<p>
								{description}
								{!removeTorrents && ` ${scopeDescription}`}
							</p>
							<Checkbox
								isSelected={includeFiles}
								onValueChange={(selected) => reviewDeletion(selected, removeTorrents)}
								isDisabled={deletion.pending}
							>
								Also delete files and folders
							</Checkbox>
							<Checkbox
								isSelected={removeTorrents}
								onValueChange={(selected) => reviewDeletion(includeFiles, selected)}
								isDisabled={deletion.pending}
							>
								Also remove linked torrents from qBittorrent
							</Checkbox>
							<DeletionReview
								root={root}
								preview={preview}
								includeFiles={includeFiles}
								removeTorrents={removeTorrents}
								partial={partial}
								error={deletion.error}
								onRefresh={() => reviewDeletion(includeFiles, removeTorrents)}
							/>
						</ModalBody>
						<ModalFooter>
							<Button variant="flat" onPress={close} isDisabled={deletion.pending}>
								Cancel
							</Button>
							<Button color="danger" onPress={confirm} isLoading={deletion.pending} isDisabled={!canConfirm}>
								{removeTorrents ? torrentAction : fileAction}
							</Button>
						</ModalFooter>
					</ModalContent>
				</Modal>
			)}
		</>
	)
}
