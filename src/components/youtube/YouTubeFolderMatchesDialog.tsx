import { MediaError } from '@/components/library/mediaStatus'
import {
	Button,
	Checkbox,
	Chip,
	Modal,
	ModalBody,
	ModalContent,
	ModalFooter,
	ModalHeader,
	Progress,
	Select,
	SelectItem,
} from '@heroui/react'
import { IconFolderSearch } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { type YouTubeSource, requestYouTube } from './api.ts'

interface FolderCandidate {
	folder: string
	matchedBy: 'name' | 'video-id'
	videoMatches?: number
}

interface FolderMatch {
	sourceId: number
	sourceName: string
	sourceUrl: string
	kind: YouTubeSource['kind']
	status: 'assigned' | 'suggested' | 'ambiguous' | 'unmatched'
	currentFolder?: string
	candidates: FolderCandidate[]
}

interface FolderPreview {
	previewId: string
	scannedFolders: number
	skippedFolders?: number
	matches: FolderMatch[]
}

interface SelectedFolder {
	sourceId: number
	folder: string
}

type ScanState =
	| { phase: 'scanning' }
	| { phase: 'error'; error: string }
	| { phase: 'review'; preview: FolderPreview; applying?: boolean; error?: string }
	| { phase: 'done'; count: number }

const noFolderKey = 'none'
const folderKey = (folder: string) => `folder:${folder}`

function formatCount(count: number, noun: string) {
	return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

function evidence(candidate: FolderCandidate) {
	if (candidate.matchedBy === 'name') {
		return 'Matching name'
	}
	return candidate.videoMatches ? formatCount(candidate.videoMatches, 'matching video ID') : 'Matching video ID'
}

function foldersOverlap(a: string, b: string) {
	const first = a.normalize().toLowerCase()
	const second = b.normalize().toLowerCase()
	return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`)
}

function isFolderClaimed(selected: SelectedFolder[], sourceId: number, folder: string) {
	return selected.some((item) => item.sourceId !== sourceId && foldersOverlap(item.folder, folder))
}

function ReviewChoice({
	match,
	selected,
	disabled,
	onSelect,
}: { match: FolderMatch; selected: SelectedFolder[]; disabled: boolean; onSelect: (folder: string) => void }) {
	const chosen = selected.find(({ sourceId }) => sourceId === match.sourceId)?.folder
	const blocked = match.candidates.filter(({ folder }) => isFolderClaimed(selected, match.sourceId, folder))
	const [first] = match.candidates
	if (match.status === 'suggested' && first && match.candidates.length === 1) {
		return (
			<Checkbox
				size="sm"
				isSelected={chosen === first.folder}
				isDisabled={disabled || blocked.length > 0}
				onValueChange={(checked) => onSelect(checked ? first.folder : '')}
			>
				<span className="sr-only">Link folder for {match.sourceName} </span>
				<span className="font-medium [overflow-wrap:anywhere]">{first.folder}</span>
				<span className="mt-0.5 block text-tiny text-default-600">
					{evidence(first)}
					{blocked.length > 0 && ' · Folder already selected'}
				</span>
			</Checkbox>
		)
	}
	return (
		<Select
			aria-label={`Choose folder for ${match.sourceName}`}
			size="sm"
			selectedKeys={[chosen ? folderKey(chosen) : noFolderKey]}
			disabledKeys={blocked.map(({ folder }) => folderKey(folder))}
			disallowEmptySelection={true}
			isDisabled={disabled}
			onChange={(event) => onSelect(match.candidates.find(({ folder }) => folderKey(folder) === event.target.value)?.folder ?? '')}
		>
			{[
				<SelectItem key={noFolderKey}>Leave unassigned</SelectItem>,
				...match.candidates.map((candidate) => (
					<SelectItem
						key={folderKey(candidate.folder)}
						textValue={candidate.folder}
						description={`${evidence(candidate)}${blocked.includes(candidate) ? ' · Folder already selected' : ''}`}
					>
						{candidate.folder}
					</SelectItem>
				)),
			]}
		</Select>
	)
}

function OverviewSection({ title, matches }: { title: string; matches: FolderMatch[] }) {
	if (matches.length === 0) {
		return null
	}
	return (
		<details className="rounded-medium bg-default-100 px-3 py-2 text-small">
			<summary className="cursor-pointer font-medium">
				{title} ({matches.length.toLocaleString()})
			</summary>
			<ul className="mt-2 space-y-1">
				{matches.map((match) => (
					<li key={match.sourceId} className="[overflow-wrap:anywhere]">
						{match.sourceName}
						{match.currentFolder && <span className="text-default-600"> · {match.currentFolder}</span>}
					</li>
				))}
			</ul>
		</details>
	)
}

function FolderMatchPreview({
	preview,
	selected,
	disabled,
	onSelect,
}: { preview: FolderPreview; selected: SelectedFolder[]; disabled: boolean; onSelect: (match: SelectedFolder) => void }) {
	const review = preview.matches.filter((match) => match.status === 'suggested' || match.status === 'ambiguous')
	const assigned = preview.matches.filter((match) => match.status === 'assigned')
	const unmatched = preview.matches.filter((match) => match.status === 'unmatched')
	return (
		<>
			<p className="text-small text-default-600">
				{formatCount(preview.scannedFolders, 'folder')} scanned
				{Boolean(preview.skippedFolders) && ` · ${formatCount(preview.skippedFolders ?? 0, 'unreadable folder')}`}
			</p>
			{review.length > 0 ? (
				<ul aria-label="Proposed folder matches" className="divide-y divide-divider rounded-medium border border-divider">
					{review.map((match) => (
						<li key={match.sourceId} className="grid items-start gap-2 px-3 py-2.5 sm:grid-cols-2 sm:items-center">
							<div className="min-w-0 text-small">
								<div className="flex flex-wrap items-center gap-1.5">
									<p className="font-medium [overflow-wrap:anywhere]">{match.sourceName}</p>
									{match.status === 'ambiguous' && (
										<Chip color="warning" variant="flat" size="sm">
											Needs review
										</Chip>
									)}
								</div>
								<p className="truncate text-tiny text-default-600" title={match.sourceUrl}>
									{match.kind === 'channel' ? 'Channel' : 'Playlist'} · {match.sourceUrl}
								</p>
							</div>
							<ReviewChoice
								match={match}
								selected={selected}
								disabled={disabled}
								onSelect={(folder) => onSelect({ sourceId: match.sourceId, folder })}
							/>
						</li>
					))}
				</ul>
			) : (
				<p className="text-small">No folder matches to review.</p>
			)}
			<OverviewSection title="Already assigned" matches={assigned} />
			<OverviewSection title="No folder found" matches={unmatched} />
		</>
	)
}

function failureMessage(error: unknown) {
	return error instanceof Error ? error.message : 'Could not complete the folder request.'
}

export function YouTubeFolderMatchesDialog({ enabled, onApplied }: { enabled: boolean; onApplied: (sources: YouTubeSource[]) => void }) {
	const [state, setState] = useState<ScanState>()
	const [selected, setSelected] = useState<SelectedFolder[]>([])
	const active = useRef<AbortController>()
	useEffect(
		() => () => {
			const controller = active.current
			active.current = undefined
			controller?.abort()
		},
		[]
	)
	const applying = state?.phase === 'review' && state.applying === true

	function startScan() {
		if (active.current) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		setSelected([])
		setState({ phase: 'scanning' })
		requestYouTube<FolderPreview>('folder-matches/preview', 'POST', controller.signal).then(
			(preview) => {
				if (active.current === controller) {
					active.current = undefined
					setState({ phase: 'review', preview })
				}
			},
			(error: unknown) => {
				if (active.current === controller) {
					active.current = undefined
					setState({ phase: 'error', error: failureMessage(error) })
				}
			}
		)
	}

	function updateSelection(match: SelectedFolder) {
		setSelected((current) => {
			if (match.folder && isFolderClaimed(current, match.sourceId, match.folder)) {
				return current
			}
			const others = current.filter(({ sourceId }) => sourceId !== match.sourceId)
			return match.folder ? [...others, match] : others
		})
	}

	function applySelected(preview: FolderPreview) {
		if (active.current || selected.length === 0) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		setState({ phase: 'review', preview, applying: true })
		requestYouTube<{ sources: YouTubeSource[] }>('folder-matches/apply', 'POST', controller.signal, {
			previewId: preview.previewId,
			matches: selected,
		}).then(
			({ sources }) => {
				if (active.current === controller) {
					active.current = undefined
					setState({ phase: 'done', count: sources.length })
					onApplied(sources)
				}
			},
			(error: unknown) => {
				if (active.current === controller) {
					active.current = undefined
					setState({ phase: 'review', preview, error: failureMessage(error) })
				}
			}
		)
	}

	function close() {
		if (!applying) {
			active.current?.abort()
			active.current = undefined
			setState(undefined)
		}
	}

	return (
		<>
			<Button
				size="sm"
				variant="flat"
				className="qwb-glass-control max-sm:min-h-11"
				isDisabled={!enabled}
				title={enabled ? undefined : 'Configure the YouTube media root to find matching folders.'}
				startContent={<IconFolderSearch aria-hidden={true} size={16} />}
				onPress={startScan}
			>
				Scan YouTube folders
			</Button>
			{state && (
				<Modal
					isOpen={true}
					onClose={close}
					size="2xl"
					scrollBehavior="inside"
					isDismissable={!applying}
					isKeyboardDismissDisabled={applying}
					hideCloseButton={applying}
					classNames={{ base: 'qwb-sheet', header: 'qwb-sheet-header' }}
				>
					<ModalContent>
						<ModalHeader>Review YouTube folder matches</ModalHeader>
						<ModalBody>
							{state.phase === 'scanning' && <Progress label="Scanning YouTube folders" isIndeterminate={true} size="sm" />}
							{state.phase === 'error' && <MediaError message={state.error} />}
							{state.phase === 'review' && (
								<>
									<MediaError message={state.error} />
									<FolderMatchPreview
										preview={state.preview}
										selected={selected}
										disabled={applying}
										onSelect={updateSelection}
									/>
								</>
							)}
							{state.phase === 'done' && <output className="text-small">{formatCount(state.count, 'folder')} linked.</output>}
						</ModalBody>
						<ModalFooter className="flex-wrap">
							<Button size="sm" variant="flat" onPress={close} isDisabled={applying}>
								{state.phase === 'done' ? 'Done' : 'Cancel'}
							</Button>
							{(state.phase === 'error' || state.phase === 'review') && (
								<Button size="sm" variant="flat" isDisabled={applying} onPress={startScan}>
									Scan again
								</Button>
							)}
							{state.phase === 'review' && (
								<Button
									size="sm"
									color="primary"
									isDisabled={selected.length === 0}
									isLoading={applying}
									onPress={() => applySelected(state.preview)}
								>
									{selected.length > 0 ? `Link ${formatCount(selected.length, 'folder')}` : 'Link selected folders'}
								</Button>
							)}
						</ModalFooter>
					</ModalContent>
				</Modal>
			)}
		</>
	)
}
