import type { TorrentFileMatchMethod } from '@/lib/torrentFileMapping'
import { type FileRename, planFileRenames } from '@/lib/torrentFileRename'
import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import {
	Alert,
	Button,
	Input,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Progress,
	Select,
	SelectItem,
	Tab,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	TableRow,
	Tabs,
} from '@heroui/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CopyTorrentMappings } from './CopyTorrentMappings.tsx'
import { type CopyTorrentCandidate, CopyTorrentSource } from './CopyTorrentSource.tsx'
import { useTorrentFilenameCopy } from './useTorrentFilenameCopy.ts'

interface BatchRenameDialogProps {
	torrentHash: string
	torrents?: Iterable<CopyTorrentCandidate>
	files: readonly QBittorrentTorrentFile[]
	indexes: readonly number[]
	reload: (signal: AbortSignal) => Promise<QBittorrentTorrentFile[] | undefined>
	rename: (change: FileRename, signal: AbortSignal) => Promise<void>
	onClose: () => void
}

interface RenameProgress {
	completed: number
	total: number
	currentPath?: string
	failure?: string
	refreshFailed?: boolean
}

type RenameState = { phase: 'checking' } | { phase: 'renaming' | 'finished'; progress: RenameProgress }
type RenameMode = 'regex' | 'copy'

function sameChanges(preview: readonly FileRename[], current: readonly FileRename[]) {
	const byIndex = new Map(current.map((change) => [change.index, change]))
	return (
		preview.length === current.length &&
		preview.every(({ index, oldPath, newPath }) => {
			const change = byIndex.get(index)
			return change?.oldPath === oldPath && change.newPath === newPath
		})
	)
}

function errorText(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback
}

async function renameFiles(
	steps: readonly FileRename[],
	rename: BatchRenameDialogProps['rename'],
	signal: AbortSignal,
	onProgress: (progress: RenameProgress) => void
): Promise<RenameProgress> {
	const total = steps.length
	let completed = 0
	for (const step of steps) {
		if (signal.aborted) {
			break
		}
		onProgress({ completed, total, currentPath: step.oldPath })
		try {
			await rename(step, signal)
		} catch (error) {
			return { completed, total, failure: `Renaming stopped at ${step.oldPath}. ${errorText(error, 'The request failed.')}` }
		}
		completed += 1
	}
	return { completed, total }
}

function RenamePreview({ changes, emptyMessage }: { changes: readonly FileRename[]; emptyMessage?: string }) {
	if (changes.length === 0) {
		return emptyMessage ? <p className="text-small text-default-600">{emptyMessage}</p> : null
	}

	return (
		<Table
			aria-label="Rename preview"
			isHeaderSticky={true}
			isKeyboardNavigationDisabled={true}
			classNames={{
				wrapper: 'qwb-table-surface max-h-64 border border-divider p-0 shadow-none',
				table: 'table-fixed text-left text-small',
				tbody: 'divide-y divide-divider',
				td: 'break-all px-3 py-2 align-top',
			}}
		>
			<TableHeader>
				<TableColumn isRowHeader={true}>Current path</TableColumn>
				<TableColumn>New path</TableColumn>
			</TableHeader>
			<TableBody items={changes}>
				{({ index, oldPath, newPath }) => (
					<TableRow key={index}>
						<TableCell>{oldPath}</TableCell>
						<TableCell>{newPath}</TableCell>
					</TableRow>
				)}
			</TableBody>
		</Table>
	)
}

function RenameFeedback({ state }: { state: RenameState }) {
	if (state.phase === 'checking') {
		return <output className="text-small text-default-600">Checking the latest file list…</output>
	}
	const { completed, total, currentPath, failure, refreshFailed } = state.progress
	return (
		<div className="flex flex-col gap-1 text-small">
			<Progress aria-label="File rename progress" size="sm" value={completed} maxValue={total} />
			<output>
				{completed} of {total} files renamed.
			</output>
			{currentPath && <p className="break-all text-default-600">Renaming {currentPath}</p>}
			{failure && <Alert color="danger" description={failure} classNames={{ description: 'break-all' }} />}
			{refreshFailed && <Alert color="warning" description="Could not refresh the file list after renaming." />}
		</div>
	)
}

function CopyTorrentPanel({
	copy,
	torrentHash,
	torrents,
	disabled,
}: Pick<BatchRenameDialogProps, 'torrentHash' | 'torrents'> & {
	copy: ReturnType<typeof useTorrentFilenameCopy>
	disabled: boolean
}) {
	return (
		<div className="flex flex-col gap-3">
			<div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
				<CopyTorrentSource
					torrents={torrents}
					torrentHash={torrentHash}
					sourceHash={copy.sourceHash}
					onSourceChange={copy.selectSource}
					isDisabled={disabled}
				/>
				<Select
					label="Match files by"
					labelPlacement="outside"
					size="sm"
					variant="bordered"
					className="sm:w-44"
					classNames={{ trigger: 'qwb-glass-control', popoverContent: 'qwb-glass-menu' }}
					disallowEmptySelection={true}
					selectedKeys={[copy.method]}
					onChange={(event) => copy.selectMethod(event.target.value as TorrentFileMatchMethod)}
					isDisabled={disabled}
				>
					<SelectItem key="size">File size</SelectItem>
					<SelectItem key="index">File index</SelectItem>
					<SelectItem key="name">Similar filename</SelectItem>
					<SelectItem key="manual">Manual</SelectItem>
				</Select>
			</div>
			{copy.loading && <output className="text-small text-default-600">Loading source files…</output>}
			{copy.error && (
				<Alert
					color="danger"
					description={copy.error}
					endContent={
						<Button size="sm" variant="flat" onPress={copy.retry}>
							Retry
						</Button>
					}
				/>
			)}
			{copy.sourceFiles.length > 0 && (
				<CopyTorrentMappings
					key={copy.sourceHash}
					targets={copy.targets}
					sources={copy.sourceFiles}
					mapping={copy.mapping}
					onMappingChange={copy.assignSource}
					isDisabled={disabled}
				/>
			)}
			{copy.sourceHash && !copy.loading && !copy.error && copy.sourceFiles.length === 0 && (
				<p className="text-small text-default-600">The source torrent has no files available.</p>
			)}
		</div>
	)
}

export function BatchRenameDialog({ torrentHash, torrents, files, indexes, reload, rename, onClose }: BatchRenameDialogProps) {
	const [previewFiles, setPreviewFiles] = useState<readonly QBittorrentTorrentFile[]>(() => [...files])
	const [mode, setMode] = useState<RenameMode>('regex')
	const [pattern, setPattern] = useState('')
	const [replacement, setReplacement] = useState('')
	const [state, setState] = useState<RenameState>()
	const [warning, setWarning] = useState<string>()
	const active = useRef<AbortController>()
	const regexPlan = useMemo(
		() => planFileRenames(previewFiles, indexes, pattern, replacement),
		[previewFiles, indexes, pattern, replacement]
	)
	const copy = useTorrentFilenameCopy(previewFiles, indexes)
	const { plan, confirmLabel, emptyMessage } = {
		regex: {
			plan: regexPlan,
			confirmLabel: 'Rename files',
			emptyMessage: pattern ? 'This replacement produces no filename changes.' : 'Enter a regex pattern to preview the changes.',
		},
		copy: {
			plan: copy.plan,
			confirmLabel: 'Copy filenames',
			emptyMessage: copy.mapping.size > 0 ? 'The mapped filenames already match.' : undefined,
		},
	}[mode]
	const busy = state?.phase === 'checking' || state?.phase === 'renaming'
	const finished = state?.phase === 'finished'

	useEffect(() => () => active.current?.abort(), [])

	async function verifyPreview(signal: AbortSignal) {
		const latest = await reload(signal)
		signal.throwIfAborted()
		if (!latest) {
			throw new Error('Could not reload the torrent files. Try again.')
		}
		const updated = mode === 'copy' ? await copy.replan(latest, signal) : planFileRenames(latest, indexes, pattern, replacement)
		if (updated.error || !sameChanges(plan.changes, updated.changes)) {
			setPreviewFiles(latest)
			throw new Error('The file list changed. Review the updated preview before renaming.')
		}
		return updated.steps
	}

	async function apply() {
		if (active.current || finished || plan.steps.length === 0) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		setWarning(undefined)
		setState({ phase: 'checking' })
		try {
			const steps = await verifyPreview(controller.signal)
			const progress = await renameFiles(steps, rename, controller.signal, (progress) => setState({ phase: 'renaming', progress }))
			controller.signal.throwIfAborted()
			setState({ phase: 'renaming', progress })
			const refreshed = await reload(controller.signal).catch(() => undefined)
			controller.signal.throwIfAborted()
			setState({ phase: 'finished', progress: { ...progress, refreshFailed: refreshed === undefined } })
		} catch (error) {
			if (!controller.signal.aborted) {
				setWarning(errorText(error, 'Could not verify the torrent files.'))
				setState(undefined)
			}
		} finally {
			active.current = undefined
		}
	}

	function close() {
		if (!active.current) {
			onClose()
		}
	}

	return (
		<Modal
			isOpen={true}
			onClose={close}
			size="3xl"
			scrollBehavior="inside"
			isDismissable={!busy}
			isKeyboardDismissDisabled={busy}
			hideCloseButton={busy}
			classNames={{ base: 'qwb-sheet', header: 'qwb-sheet-header' }}
		>
			<ModalContent>
				<ModalHeader>Batch rename files</ModalHeader>
				<ModalBody>
					<p className="text-small text-default-600">
						Apply to {indexes.length} {indexes.length === 1 ? 'file' : 'files'}. Folders stay in place.
					</p>
					<Tabs
						aria-label="Rename mode"
						selectedKey={mode}
						onSelectionChange={(key) => {
							setWarning(undefined)
							setMode(key as RenameMode)
						}}
						isDisabled={busy || finished}
						classNames={{ tabList: 'qwb-control-group max-w-full overflow-x-auto', cursor: 'hidden', panel: 'px-0 pb-0' }}
					>
						<Tab key="regex" title="Regex replace">
							<div className="grid gap-3 sm:grid-cols-2">
								<Input
									label="Regex pattern"
									value={pattern}
									onValueChange={setPattern}
									isDisabled={busy || finished}
									classNames={{ input: 'font-mono', inputWrapper: 'qwb-glass-control' }}
									description="Use /pattern/gi to replace every match and ignore case."
								/>
								<Input
									label="Replacement"
									value={replacement}
									onValueChange={setReplacement}
									isDisabled={busy || finished}
									classNames={{ input: 'font-mono', inputWrapper: 'qwb-glass-control' }}
									description={'Use $1 or $<name> to insert captured text.'}
								/>
							</div>
						</Tab>
						<Tab key="copy" title="Copy from torrent">
							<CopyTorrentPanel copy={copy} torrentHash={torrentHash} torrents={torrents} disabled={busy || finished} />
						</Tab>
					</Tabs>
					{warning && <Alert color="warning" description={warning} />}
					{plan.error && <Alert color="danger" description={plan.error} />}
					<RenamePreview changes={plan.changes} emptyMessage={emptyMessage} />
					{state && <RenameFeedback state={state} />}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" className="qwb-glass-control" isDisabled={busy} onPress={close}>
						Close
					</Button>
					{!finished && (
						<Button color="primary" radius="full" isDisabled={busy || plan.steps.length === 0} isLoading={busy} onPress={apply}>
							{confirmLabel}
						</Button>
					)}
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
