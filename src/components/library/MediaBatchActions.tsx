import { mediaErrorMessage, requestLibraryMedia } from '@/api/libraryMedia'
import type { MediaKind, MediaTitle } from '@/types/library-media'
import {
	Button,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Progress,
} from '@heroui/react'
import { IconChevronDown, IconFolderOpen, IconRefresh, IconTrash } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'

const actions = {
	delete: { label: 'Delete', icon: IconTrash },
	metadata: { label: 'Refresh metadata', icon: IconRefresh },
	'rescan-match': { label: 'Re-scan & match', icon: IconFolderOpen },
} as const
type BatchAction = keyof typeof actions

const deletionLabels = {
	movie: { singular: 'movie', plural: 'movies', list: 'Movies to delete', scope: 'the library catalog' },
	show: { singular: 'TV show', plural: 'TV shows', list: 'TV shows to delete', scope: 'the library, calendar, and watchlist' },
} as const

type BatchProgress = { action: BatchAction; processed: number; total: number }
type BatchResult = {
	action: BatchAction
	completed: number
	skipped: number
	unmatched: number
	errors: { key: string; title: string; message: string }[]
}

async function submitTitleAction(action: BatchAction, target: MediaTitle, signal: AbortSignal) {
	const path = `titles/${encodeURIComponent(target.key)}`
	if (action === 'metadata' && target.matchStatus !== 'matched') {
		return { skipped: true as const }
	}
	if (action === 'delete') {
		await requestLibraryMedia<{ deleted: true }>(path, signal, 'DELETE')
		return { key: null, unmatched: false }
	}
	const endpoint = action === 'metadata' ? 'refresh-metadata' : 'rescan-match'
	const { title } = await requestLibraryMedia<{ title: MediaTitle }>(`${path}/${endpoint}`, signal, 'POST')
	return { key: title.key, unmatched: action === 'rescan-match' && title.matchStatus !== 'matched' }
}

function BatchStatus({ progress, result }: { progress?: BatchProgress; result?: BatchResult }) {
	if (progress) {
		const { action, processed, total } = progress
		return (
			<div className="w-full max-w-sm space-y-1">
				<p className="text-tiny text-default-600">
					{actions[action].label} · {processed.toLocaleString()} of {total.toLocaleString()}
				</p>
				<Progress size="sm" aria-label={`${actions[action].label} progress`} maxValue={total} value={processed} />
			</div>
		)
	}
	if (!result) {
		return null
	}
	const { action, completed, skipped, unmatched, errors } = result
	return (
		<div className="basis-full space-y-1">
			<output className="text-small">
				{actions[action].label} · {completed.toLocaleString()} completed
				{skipped > 0 && ` · ${skipped.toLocaleString()} skipped (unmatched)`}
				{unmatched > 0 && ` · ${unmatched.toLocaleString()} still unmatched`}
				{errors.length > 0 && ` · ${errors.length.toLocaleString()} failed`}
			</output>
			{errors.length > 0 && (
				<ul role="alert" className="max-h-28 list-inside list-disc overflow-auto text-small text-danger-700">
					{errors.map(({ key, title, message }) => (
						<li key={key}>
							{title} · {message}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}

export function MediaBatchActions({
	kind,
	titles,
	visible,
	canMatch,
	onClear,
	onSettled,
}: {
	kind: MediaKind
	titles: MediaTitle[]
	visible: boolean
	canMatch: boolean
	onClear: () => void
	onSettled: (updatedKeys: ReadonlyMap<string, string | null>) => void
}) {
	const [deletion, setDeletion] = useState<MediaTitle[]>()
	const [progress, setProgress] = useState<BatchProgress>()
	const [result, setResult] = useState<BatchResult>()
	const running = useRef<AbortController>()
	useEffect(() => () => running.current?.abort(), [])

	async function run(action: BatchAction, targets: MediaTitle[]) {
		if (running.current || targets.length === 0) {
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		running.current = controller
		const updatedKeys = new Map<string, string | null>()
		const summary: BatchResult = { action, completed: 0, skipped: 0, unmatched: 0, errors: [] }
		let processed = 0
		setResult(undefined)
		setProgress({ action, processed, total: targets.length })
		for (const title of targets) {
			try {
				const outcome = await submitTitleAction(action, title, signal)
				if (outcome.skipped) {
					summary.skipped++
				} else {
					updatedKeys.set(title.key, outcome.key)
					summary.unmatched += Number(outcome.unmatched)
				}
			} catch (error) {
				summary.errors.push({
					key: title.key,
					title: title.title,
					message: mediaErrorMessage(error, 'Could not complete the request.'),
				})
			}
			if (signal.aborted) {
				running.current = undefined
				return
			}
			processed++
			setProgress({ action, processed, total: targets.length })
		}
		running.current = undefined
		summary.completed = updatedKeys.size
		setProgress(undefined)
		setResult(summary)
		setDeletion(undefined)
		onSettled(updatedKeys)
	}

	const canRefreshMetadata = canMatch && titles.some(({ matchStatus }) => matchStatus === 'matched')
	const disabledKeys = [...(canRefreshMetadata ? [] : ['metadata']), ...(canMatch ? [] : ['rescan-match'])]
	const labels = deletionLabels[kind]
	return (
		<>
			{visible && titles.length > 0 && (
				<div className="flex items-center gap-2 text-small text-default-600">
					<output>{titles.length.toLocaleString()} selected</output>
					<Dropdown placement="bottom-start">
						<DropdownTrigger>
							<Button
								size="sm"
								variant="flat"
								isDisabled={Boolean(progress)}
								endContent={<IconChevronDown aria-hidden="true" size={16} />}
							>
								Batch actions
							</Button>
						</DropdownTrigger>
						<DropdownMenu
							aria-label="Batch actions"
							disabledKeys={disabledKeys}
							onAction={(key) => {
								if (key === 'delete') {
									setDeletion(titles)
								} else if (key === 'metadata' || key === 'rescan-match') {
									run(key, titles)
								}
							}}
						>
							{Object.entries(actions).map(([key, { label, icon: Icon }]) => (
								<DropdownItem
									key={key}
									startContent={<Icon size={16} aria-hidden="true" />}
									color={key === 'delete' ? 'danger' : 'default'}
								>
									{label}
								</DropdownItem>
							))}
						</DropdownMenu>
					</Dropdown>
					<Button size="sm" variant="light" onPress={onClear} isDisabled={Boolean(progress)}>
						Clear selection
					</Button>
				</div>
			)}
			{!deletion && <BatchStatus progress={progress} result={result} />}
			{deletion && (
				<Modal
					isOpen={true}
					onClose={() => {
						if (!running.current) {
							setDeletion(undefined)
						}
					}}
					isDismissable={!progress}
					isKeyboardDismissDisabled={Boolean(progress)}
					hideCloseButton={Boolean(progress)}
					scrollBehavior="inside"
					classNames={{ base: 'qwb-sheet' }}
				>
					<ModalContent>
						<ModalHeader className="qwb-sheet-header">
							Delete {deletion.length.toLocaleString()} {deletion.length === 1 ? labels.singular : labels.plural}?
						</ModalHeader>
						<ModalBody>
							<p>
								Remove the selected {deletion.length === 1 ? labels.singular : labels.plural} from {labels.scope}.
							</p>
							<ul aria-label={labels.list} className="max-h-48 list-inside list-disc overflow-auto text-small">
								{deletion.map(({ key, title, year }) => (
									<li key={key}>
										{title}
										{year ? ` (${year})` : ''}
									</li>
								))}
							</ul>
							{progress && <BatchStatus progress={progress} />}
						</ModalBody>
						<ModalFooter>
							<Button variant="flat" isDisabled={Boolean(progress)} onPress={() => setDeletion(undefined)}>
								Cancel
							</Button>
							<Button color="danger" isLoading={Boolean(progress)} onPress={() => run('delete', deletion)}>
								Delete from library
							</Button>
						</ModalFooter>
					</ModalContent>
				</Modal>
			)}
		</>
	)
}
