import { mediaErrorMessage, requestLibraryMedia, useLibraryMedia, useLibraryMediaAction } from '@/api/libraryMedia'
import type { MediaTitle, MediaTitleDetail, ShowRelocationPreview, ShowRelocationProgress } from '@/types/library-media'
import {
	Button,
	Checkbox,
	Form,
	Input,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Progress,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	TableRow,
} from '@heroui/react'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { MediaError } from './mediaStatus.tsx'

interface SavePathStatus {
	root: string
	folder: string | null
	relocation: ShowRelocationProgress | null
	refreshing: boolean
}

type SavePathResult = MediaTitleDetail & { relocation?: ShowRelocationProgress }

function useRelocationPreview(endpoint: string, folder: string | false) {
	const [revision, setRevision] = useState(0)
	const [snapshot, setSnapshot] = useState<{
		endpoint: string
		folder: string
		revision: number
		data?: ShowRelocationPreview
		error?: string
	}>()
	const current = snapshot?.endpoint === endpoint && snapshot.folder === folder && snapshot.revision === revision ? snapshot : undefined

	useEffect(() => {
		if (!folder) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		const timer = setTimeout(async () => {
			try {
				const data = await requestLibraryMedia<ShowRelocationPreview>(endpoint, signal, 'POST', { folder })
				if (!signal.aborted) {
					setSnapshot({ endpoint, folder, revision, data })
				}
			} catch (error) {
				if (!signal.aborted) {
					setSnapshot({ endpoint, folder, revision, error: mediaErrorMessage(error, 'Could not preview the relocation.') })
				}
			}
		}, 300)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [endpoint, folder, revision])

	return {
		data: current?.data,
		error: current?.error,
		pending: Boolean(folder && !current),
		refresh: () => setRevision((value) => value + 1),
	}
}

// HeroUI gives cells interactive grid roles by default. This preview is read-only.
const relocationRowHeader = { as: 'th', role: 'rowheader', scope: 'row' } as const
const relocationPathCell = { role: 'cell' } as const

function RelocationPreview({ torrents }: Pick<ShowRelocationPreview, 'torrents'>) {
	if (torrents.length === 0) {
		return <p className="text-default-600">No linked torrents to relocate.</p>
	}
	const moveCount = torrents.filter(({ state }) => state === 'move').length
	return (
		<div className="flex flex-col gap-2">
			<p className="font-medium">{moveCount === 1 ? '1 torrent will be moved.' : `${moveCount} torrents will be moved.`}</p>
			<Table
				// biome-ignore lint/a11y/useSemanticElements: HeroUI defaults to an interactive grid. The relocation preview is read-only.
				role="table"
				aria-label="Torrent relocation preview"
				removeWrapper={true}
				isKeyboardNavigationDisabled={true}
				classNames={{
					table: 'w-full table-fixed rounded-medium border border-divider text-left max-sm:block',
					thead: 'max-sm:sr-only',
					tbody: 'max-sm:block',
					tr: 'max-sm:grid max-sm:gap-2 max-sm:border-b max-sm:border-divider max-sm:px-3 max-sm:py-2 max-sm:last:border-b-0',
					td: 'align-top [overflow-wrap:anywhere] max-sm:p-0 sm:border-t sm:border-divider',
				}}
			>
				<TableHeader>
					<TableColumn className="w-2/5" isRowHeader={true}>
						Torrent
					</TableColumn>
					<TableColumn>Current save path</TableColumn>
					<TableColumn>New save path</TableColumn>
				</TableHeader>
				<TableBody items={torrents}>
					{({ hash, name, currentPath, newPath, state, reason }) => (
						<TableRow key={hash}>
							<TableCell {...relocationRowHeader} className="text-left font-medium">
								{name}
								{reason && <p className={state === 'blocked' ? 'text-warning-700' : 'text-default-600'}>{reason}</p>}
							</TableCell>
							<TableCell {...relocationPathCell}>
								<span aria-hidden="true" className="block text-tiny text-default-600 sm:hidden">
									Current save path
								</span>
								{currentPath ?? '—'}
							</TableCell>
							<TableCell {...relocationPathCell}>
								<span aria-hidden="true" className="block text-tiny text-default-600 sm:hidden">
									New save path
								</span>
								{newPath ?? '—'}
							</TableCell>
						</TableRow>
					)}
				</TableBody>
			</Table>
		</div>
	)
}

function RelocationPreviewPanel({ data, error, pending, refresh }: ReturnType<typeof useRelocationPreview>) {
	if (pending) {
		return <output className="text-default-600">Checking linked torrents…</output>
	}
	if (error) {
		return (
			<div className="flex flex-wrap items-center gap-2">
				<MediaError message={error} />
				<Button size="sm" variant="flat" onPress={refresh}>
					Refresh preview
				</Button>
			</div>
		)
	}
	return data ? <RelocationPreview torrents={data.torrents} /> : null
}

function SavePathInput({
	folders,
	root,
	value,
	disabled,
	onChange,
}: {
	folders: string[]
	root?: string
	value: string
	disabled: boolean
	onChange: (path: string) => void
}) {
	const suggestionsId = useId()
	return (
		<>
			<Input
				size="sm"
				label="Save path"
				classNames={{ input: 'max-sm:text-base' }}
				placeholder={folders.length === 1 ? `Automatic · ${folders[0]}` : 'Automatic destination'}
				value={value}
				onValueChange={onChange}
				isDisabled={disabled}
				list={folders.length > 0 ? suggestionsId : undefined}
				description={root && `Choose a path under ${root}.`}
			/>
			{folders.length > 0 && (
				<datalist id={suggestionsId}>
					{folders.map((option) => (
						<option key={option} value={option} />
					))}
				</datalist>
			)}
		</>
	)
}

function RelocationProgress({ progress }: { progress: ShowRelocationProgress }) {
	const { state, total, completed, moved, skipped, failed, current } = progress
	return (
		<div className="flex flex-col gap-1">
			{(total > 0 || state === 'running') && (
				<Progress
					size="sm"
					label="Torrent relocation"
					value={completed}
					maxValue={Math.max(total, 1)}
					valueLabel={`${completed} / ${total} torrents`}
					showValueLabel={total > 0}
					isIndeterminate={total === 0}
				/>
			)}
			<output className="text-default-600">
				{state === 'complete' &&
					(total === 0 ? 'No linked torrents to relocate.' : `${moved} moved, ${skipped} skipped, ${failed.length} failed.`)}
				{state === 'running' && (current ? <span className="break-all">{current}</span> : 'Preparing torrent relocation…')}
			</output>
			{failed.length > 0 && (
				<ul className="list-disc space-y-1 break-words pl-5 text-danger" aria-label="Torrent relocation failures">
					{failed.map(({ name, message }, index) => (
						// Duplicate torrents can have the same display name.
						// biome-ignore lint/suspicious/noArrayIndexKey: results only append during this operation
						<li key={index}>
							{name} · {message}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}

function useRelocationCompletion(progress: ShowRelocationProgress | null | undefined, onComplete: () => void) {
	const started = useRef<string>()
	const id = progress?.id
	const running = progress?.state === 'running'
	useEffect(() => {
		if (running) {
			started.current = id
		} else if (id && started.current === id) {
			started.current = undefined
			onComplete()
		}
	}, [id, running, onComplete])
}

export function PreferredMediaFolder({
	title,
	isOpen,
	onSaved,
	onClose,
}: { title: MediaTitle; isOpen: boolean; onSaved: () => void; onClose: () => void }) {
	const [draft, setDraft] = useState<string>()
	const [relocate, setRelocate] = useState(false)
	const [revision, setRevision] = useState(0)
	const formId = useId()
	const titlePath = `titles/${encodeURIComponent(title.key)}`
	const endpoint = `${titlePath}/preferred-folder`
	// Use a new resource key after saving so a preceding poll cannot replace the new job with an older one.
	const status = useLibraryMedia<SavePathStatus>(`${endpoint}?revision=${revision}`, Number(isOpen))
	const save = useLibraryMediaAction<SavePathResult>()
	const { folder: savedFolder, relocation: progress } = status.data ?? {
		folder: (save.data?.title ?? title).preferredFolder,
		relocation: save.data?.relocation,
	}
	const folders = title.observedFolders ?? []
	const preferred = savedFolder ?? ''
	const selected = draft ?? preferred
	const folder = selected.trim()
	const shouldRelocate = Boolean(folder && relocate)
	const busy = save.pending || status.loading || progress?.state === 'running'
	const previewFolder = isOpen && shouldRelocate && !busy && folder
	const preview = useRelocationPreview(`${titlePath}/preferred-folder-preview`, previewFolder)
	const canSave = !busy && (shouldRelocate ? Boolean(preview.data?.token) : folder !== preferred)
	const root = status.data?.root

	useRelocationCompletion(progress, onSaved)

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!canSave) {
			return
		}
		const result = await save.run(endpoint, 'PUT', {
			folder: folder || null,
			relocate: shouldRelocate,
			previewToken: preview.data?.token,
		})
		if (result) {
			setDraft(undefined)
			setRelocate(false)
			setRevision((value) => value + 1)
			onSaved()
		}
		preview.refresh()
	}

	function close() {
		if (save.pending) {
			return
		}
		setDraft(undefined)
		setRelocate(false)
		preview.refresh()
		if (save.error) {
			save.reset()
		}
		onClose()
	}

	return (
		<Modal
			isOpen={isOpen}
			onClose={close}
			isDismissable={!save.pending}
			isKeyboardDismissDisabled={save.pending}
			hideCloseButton={true}
			scrollBehavior="inside"
			size={shouldRelocate ? '3xl' : 'md'}
			classNames={{ base: 'qwb-sheet' }}
		>
			<ModalContent>
				<ModalHeader className="qwb-sheet-header">Download folder</ModalHeader>
				<ModalBody className="text-small">
					<Form id={formId} className="items-stretch gap-3" onSubmit={submit}>
						<SavePathInput
							folders={folders}
							root={root}
							value={selected}
							disabled={busy}
							onChange={(value) => {
								setDraft(value)
								preview.refresh()
							}}
						/>
						<Checkbox
							size="sm"
							isSelected={shouldRelocate}
							onValueChange={(value) => {
								setRelocate(value)
								preview.refresh()
							}}
							isDisabled={busy || !folder}
						>
							Relocate linked torrents
						</Checkbox>
					</Form>
					{folders.length > 1 && !preferred && (
						<p className="text-warning-700">Choose a download folder before adding torrents for this title.</p>
					)}
					<MediaError message={save.error ?? status.error} />
					<RelocationPreviewPanel {...preview} />
					{progress && <RelocationProgress progress={progress} />}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" className="max-sm:min-h-11" isDisabled={save.pending} onPress={close}>
						Close
					</Button>
					<Button
						type="submit"
						form={formId}
						color="primary"
						className="max-sm:min-h-11"
						isLoading={save.pending}
						isDisabled={!canSave}
					>
						Save folder
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
