import type { TorrentFileMatchMethod } from '@/lib/torrentFileMapping'
import { type FileRename, planFileRenames } from '@/lib/torrentFileRename'
import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Progress, Tab, Tabs } from '@heroui/react'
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
		<div className="max-h-64 overflow-auto rounded-medium border border-divider">
			<table className="w-full table-fixed text-left text-small" aria-label="Rename preview">
				<thead className="sticky top-0 bg-content2">
					<tr>
						<th className="px-3 py-2" scope="col">
							Current path
						</th>
						<th className="px-3 py-2" scope="col">
							New path
						</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-divider">
					{changes.map(({ index, oldPath, newPath }) => (
						<tr key={index}>
							<td className="break-all px-3 py-2 align-top">{oldPath}</td>
							<td className="break-all px-3 py-2 align-top">{newPath}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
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
			{failure && (
				<p role="alert" className="break-all text-danger">
					{failure}
				</p>
			)}
			{refreshFailed && (
				<p role="alert" className="text-warning-700">
					Could not refresh the file list after renaming.
				</p>
			)}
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
				<label className="flex flex-col gap-1 text-small text-default-700">
					Match files by
					<select
						className="rounded-medium border border-divider bg-content1 px-2 py-2 text-foreground"
						value={copy.method}
						onChange={(event) => copy.selectMethod(event.target.value as TorrentFileMatchMethod)}
						disabled={disabled}
					>
						<option value="size">File size</option>
						<option value="index">File index</option>
						<option value="name">Similar filename</option>
						<option value="manual">Manual</option>
					</select>
				</label>
			</div>
			{copy.loading && <output className="text-small text-default-600">Loading source files…</output>}
			{copy.error && (
				<div className="flex items-center gap-2">
					<p className="text-small text-danger" role="alert">
						{copy.error}
					</p>
					<Button size="sm" variant="flat" onPress={copy.retry}>
						Retry
					</Button>
				</div>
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
						classNames={{ panel: 'px-0 pb-0' }}
					>
						<Tab key="regex" title="Regex replace">
							<div className="grid gap-3 sm:grid-cols-2">
								<Input
									label="Regex pattern"
									value={pattern}
									onValueChange={setPattern}
									isDisabled={busy || finished}
									classNames={{ input: 'font-mono' }}
									description="Use /pattern/gi to replace every match and ignore case."
								/>
								<Input
									label="Replacement"
									value={replacement}
									onValueChange={setReplacement}
									isDisabled={busy || finished}
									classNames={{ input: 'font-mono' }}
									description={'Use $1 or $<name> to insert captured text.'}
								/>
							</div>
						</Tab>
						<Tab key="copy" title="Copy from torrent">
							<CopyTorrentPanel copy={copy} torrentHash={torrentHash} torrents={torrents} disabled={busy || finished} />
						</Tab>
					</Tabs>
					{warning && (
						<p role="alert" className="text-small text-warning-700">
							{warning}
						</p>
					)}
					{plan.error && (
						<p role="alert" className="text-small text-danger">
							{plan.error}
						</p>
					)}
					<RenamePreview changes={plan.changes} emptyMessage={emptyMessage} />
					{state && <RenameFeedback state={state} />}
				</ModalBody>
				<ModalFooter>
					<Button variant="flat" isDisabled={busy} onPress={close}>
						Close
					</Button>
					{!finished && (
						<Button color="primary" isDisabled={busy || plan.steps.length === 0} isLoading={busy} onPress={apply}>
							{confirmLabel}
						</Button>
					)}
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}
