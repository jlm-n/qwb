import {
	deleteLibraryFolder,
	deleteLibraryFolderBatch,
	previewLibraryFolderBatchDelete,
	previewLibraryFolderDelete,
} from '@/api/libraryFolderActions'
import type { LibraryFolderBatchDeletePreview, LibraryFolderRef } from '@/types/library-folder-actions'
import type { LibraryFolder } from '@/types/library-inventory'
import { Alert, Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'

type DeleteResult = Awaited<ReturnType<typeof deleteLibraryFolder>>

export function folderLocation({ root, path }: Pick<LibraryFolder, 'root' | 'path'>) {
	return path ? `/${root}/${path}` : `/${root}`
}

function errorText(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback
}

function PreviewFiles({
	preview,
	singleFile,
	batch,
}: {
	preview: LibraryFolderBatchDeletePreview
	singleFile: boolean
	batch: boolean
}) {
	const linked = preview.files.filter(({ association }) => association === 'linked').length
	return (
		<div className="space-y-2">
			{singleFile ? (
				<p>Permanently delete this indexed file?</p>
			) : preview.files.length === 0 ? (
				<p>No indexed files to delete.</p>
			) : (
				<p>
					Permanently delete {preview.files.length.toLocaleString()} indexed {preview.files.length === 1 ? 'file' : 'files'} in
					{batch ? ' this selection.' : ' this group.'}
				</p>
			)}
			{linked > 0 && (
				<p className="text-warning-700">
					{singleFile
						? 'This file is linked to a torrent.'
						: `${linked.toLocaleString()} of these ${linked === 1 ? 'files is' : 'files are'} linked to a torrent.`}
				</p>
			)}
			<ul aria-label="Files to delete" className="max-h-60 list-inside list-disc space-y-1 overflow-auto break-all text-small">
				{preview.files.map((file) => {
					const location = folderLocation(file)
					return (
						<li className="font-mono" key={location}>
							{location}
						</li>
					)
				})}
			</ul>
		</div>
	)
}

function DeleteErrors({ result, singleFile }: { result: DeleteResult; singleFile: boolean }) {
	return (
		<Alert color="danger" variant="flat" hideIcon={true} classNames={{ mainWrapper: 'space-y-2' }}>
			<p className="font-medium">{singleFile ? 'The file could not be deleted.' : 'Some files could not be deleted.'}</p>
			<ul className="max-h-60 list-inside list-disc space-y-1 overflow-auto break-all text-small">
				{result.errors.map(({ path, message }) => (
					<li key={path}>
						<span className="font-mono">{path}</span> <span>{message}</span>
					</li>
				))}
			</ul>
		</Alert>
	)
}

type DeleteDialogTarget =
	| { target: Pick<LibraryFolder, 'root' | 'path'> & { kind: 'folder' | 'file' }; targets?: never }
	| { target?: never; targets: LibraryFolderRef[] }

export function FolderDeleteDialog({
	target,
	targets,
	onClose,
	onDeleted,
}: DeleteDialogTarget & {
	onClose: () => void
	onDeleted: (deleted: number) => void
}) {
	const [preview, setPreview] = useState<LibraryFolderBatchDeletePreview>()
	const [error, setError] = useState<string>()
	const [result, setResult] = useState<DeleteResult>()
	const [deleting, setDeleting] = useState(false)
	const removal = useRef<AbortController>()
	const { root, path, kind } = target ?? {}
	const singleFile = kind === 'file'
	const deleteFiles = targets ? deleteLibraryFolderBatch : deleteLibraryFolder
	const confirmFailure = singleFile ? 'Could not delete the file.' : 'Could not delete the indexed files.'

	useEffect(() => {
		const controller = new AbortController()
		const { signal } = controller
		const request = targets
			? previewLibraryFolderBatchDelete(targets, signal)
			: root && path !== undefined
				? previewLibraryFolderDelete({ root, path, kind: singleFile ? 'file' : undefined }, signal).then(({ id, root, files }) => ({
						id,
						files: files.map((file) => ({ ...file, root })),
					}))
				: undefined
		request?.then(
			(next) => {
				if (!signal.aborted) {
					setPreview(next)
				}
			},
			(reason: unknown) => {
				if (!signal.aborted) {
					setError(errorText(reason, singleFile ? 'Could not load the file to delete.' : 'Could not load the files to delete.'))
				}
			}
		)
		return () => {
			controller.abort()
			removal.current?.abort()
		}
	}, [singleFile, root, path, targets])

	function confirm() {
		if (!preview || removal.current) {
			return
		}
		const controller = new AbortController()
		removal.current = controller
		setDeleting(true)
		setError(undefined)
		deleteFiles(preview.id, controller.signal)
			.then(
				(next) => {
					if (controller.signal.aborted) {
						return
					}
					setResult(next)
					onDeleted(next.deleted)
					if (next.errors.length === 0) {
						onClose()
					}
				},
				(reason: unknown) => {
					if (!controller.signal.aborted) {
						setPreview(undefined)
						setError(errorText(reason, confirmFailure))
					}
				}
			)
			.finally(() => {
				if (!controller.signal.aborted) {
					setDeleting(false)
				}
				removal.current = undefined
			})
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			isDismissable={!deleting}
			isKeyboardDismissDisabled={deleting}
			hideCloseButton={deleting}
			scrollBehavior="inside"
			classNames={{ base: 'qwb-sheet' }}
		>
			<ModalContent>
				<ModalHeader className="qwb-sheet-header">{singleFile ? 'Delete indexed file' : 'Delete indexed files'}</ModalHeader>
				<ModalBody>
					{target && !(singleFile && preview) && <p className="break-all font-mono text-small">{folderLocation(target)}</p>}
					{result ? (
						<DeleteErrors result={result} singleFile={singleFile} />
					) : (
						preview && <PreviewFiles preview={preview} singleFile={singleFile} batch={Boolean(targets)} />
					)}
					{error && <Alert color="danger" variant="flat" hideIcon={true} description={error} />}
					{!(preview || error) && <Spinner label={singleFile ? 'Checking indexed file' : 'Checking indexed files'} />}
				</ModalBody>
				<ModalFooter>
					<Button onPress={onClose} isDisabled={deleting} variant="flat">
						{result ? 'Close' : 'Cancel'}
					</Button>
					{preview && preview.files.length > 0 && !result && (
						<Button onPress={confirm} color="danger" isLoading={deleting}>
							{singleFile ? 'Delete file' : 'Delete files'}
						</Button>
					)}
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
