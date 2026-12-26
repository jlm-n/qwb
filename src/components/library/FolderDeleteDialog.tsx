import { deleteLibraryFolder, previewLibraryFolderDelete } from '@/api/libraryFolderActions'
import type { LibraryFolder } from '@/types/library-inventory'
import { Alert, Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { useEffect, useRef, useState } from 'react'

type DeletePreview = Awaited<ReturnType<typeof previewLibraryFolderDelete>>
type DeleteResult = Awaited<ReturnType<typeof deleteLibraryFolder>>

export function folderLocation({ root, path }: Pick<LibraryFolder, 'root' | 'path'>) {
	return path ? `/${root}/${path}` : `/${root}`
}

function errorText(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback
}

function PreviewFiles({ preview, singleFile }: { preview: DeletePreview; singleFile: boolean }) {
	const linked = preview.files.filter(({ association }) => association === 'linked').length
	return (
		<div className="space-y-2">
			{singleFile ? (
				<p>Permanently delete this indexed file?</p>
			) : (
				<p>
					Permanently delete {preview.files.length.toLocaleString()} indexed {preview.files.length === 1 ? 'file' : 'files'} in
					this group.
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
				{preview.files.map(({ path }) => (
					<li className="font-mono" key={path}>
						/{preview.root}/{path}
					</li>
				))}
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

export function FolderDeleteDialog({
	target: { kind, root, path },
	onClose,
	onDeleted,
}: {
	target: Pick<LibraryFolder, 'root' | 'path'> & { kind: 'folder' | 'file' }
	onClose: () => void
	onDeleted: (deleted: number) => void
}) {
	const [preview, setPreview] = useState<DeletePreview>()
	const [error, setError] = useState<string>()
	const [result, setResult] = useState<DeleteResult>()
	const [deleting, setDeleting] = useState(false)
	const removal = useRef<AbortController>()
	const singleFile = kind === 'file'
	const confirmFailure = singleFile ? 'Could not delete the file.' : 'Could not delete the folder files.'

	useEffect(() => {
		const controller = new AbortController()
		previewLibraryFolderDelete(singleFile ? { root, path, kind: 'file' } : { root, path }, controller.signal).then(
			(next) => {
				if (!controller.signal.aborted) {
					setPreview(next)
				}
			},
			(reason: unknown) => {
				if (!controller.signal.aborted) {
					setError(errorText(reason, singleFile ? 'Could not load the file to delete.' : 'Could not load the files to delete.'))
				}
			}
		)
		return () => {
			controller.abort()
			removal.current?.abort()
		}
	}, [singleFile, root, path])

	async function confirm() {
		if (!preview || removal.current) {
			return
		}
		const controller = new AbortController()
		removal.current = controller
		setDeleting(true)
		setError(undefined)
		try {
			const next = await deleteLibraryFolder(preview.id, controller.signal)
			if (controller.signal.aborted) {
				return
			}
			setResult(next)
			onDeleted(next.deleted)
			if (next.errors.length === 0) {
				onClose()
			}
		} catch (reason) {
			if (!controller.signal.aborted) {
				setPreview(undefined)
				setError(errorText(reason, confirmFailure))
			}
		} finally {
			if (!controller.signal.aborted) {
				setDeleting(false)
			}
			removal.current = undefined
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			isDismissable={!deleting}
			isKeyboardDismissDisabled={deleting}
			hideCloseButton={deleting}
			scrollBehavior="inside"
		>
			<ModalContent>
				<ModalHeader>{singleFile ? 'Delete indexed file' : 'Delete indexed files'}</ModalHeader>
				<ModalBody>
					{!(singleFile && preview) && <p className="break-all font-mono text-small">{folderLocation({ root, path })}</p>}
					{result ? (
						<DeleteErrors result={result} singleFile={singleFile} />
					) : (
						preview && <PreviewFiles preview={preview} singleFile={singleFile} />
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
