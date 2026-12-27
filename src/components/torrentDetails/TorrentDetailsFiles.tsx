import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import type { Selection, SortDescriptor } from '@heroui/react'

import { useGetTorrentFiles } from '@/api/useGetTorrentFiles'
import { renameAndConfirmTorrentFile, useRenameFile } from '@/api/useRenameFile'
import { useRenameFolder } from '@/api/useRenameFolder'
import { useSetFilePriority } from '@/api/useSetFilePriority'
import { withRequestTimeout } from '@/api/withRequestTimeout'
import { useLibraryCapabilities } from '@/components/library/LibraryLayout'
import { MediaInfoButton } from '@/components/library/MediaInfoButton'
import { useMobileLayout } from '@/hooks/useMobileLayout'
import { useSettings } from '@/hooks/useSettings'
import type { FileRename } from '@/lib/torrentFileRename'

import { QBittorrentFilePriority } from '@/types/QBittorrentTorrentFile'
import {
	BreadcrumbItem,
	Breadcrumbs,
	Button,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Select,
	SelectItem,
	Table,
	TableBody,
	TableCell,
	TableColumn,
	TableHeader,
	TableRow,
} from '@heroui/react'
import { IconDeviceFloppy, IconWand } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TorrentProgressCell } from '../torrentTable/cells/TorrentProgressCell.tsx'
import { normalizeFileName } from '../torrentTable/normalizeTorrentName.ts'
import { BatchRenameDialog } from './BatchRenameDialog.tsx'
import type { CopyTorrentCandidate } from './CopyTorrentSource.tsx'

const PRIORITY_TO_STRING: Record<QBittorrentFilePriority, string> = {
	[QBittorrentFilePriority.DO_NOT_DOWNLOAD]: 'Do not download',
	[QBittorrentFilePriority.NORMAL]: 'Normal',
	[QBittorrentFilePriority.HIGHT]: 'High',
	[QBittorrentFilePriority.MAXIMAL]: 'Maximal',
}

const compactColumn = 'w-px whitespace-nowrap'
const expandedFileColumn = 'w-px whitespace-nowrap max-sm:hidden'
const folderBreadcrumb = {
	base: 'min-w-0 max-w-max basis-full',
	item: 'min-w-0',
	separator: 'mx-0.5 shrink-0 px-0 [&>svg]:size-3',
}
const fileBreadcrumb = { base: 'min-w-[50%]', item: 'min-w-0 text-foreground' }

const TorrentPriorityCell = memo(
	({ torrentHash, fileId, priority }: { torrentHash?: string; fileId: string; priority: QBittorrentFilePriority }) => {
		const [selectedKeys, setSelectedKeys] = useState<Selection>(new Set([priority]))
		const [setFilePriority, isLoading] = useSetFilePriority()
		const onPressCallback = useCallback(async () => {
			if (torrentHash && selectedKeys !== 'all') {
				await setFilePriority(torrentHash, [fileId], selectedKeys.values().next().value as QBittorrentFilePriority)
			}
		}, [torrentHash, fileId, selectedKeys, setFilePriority])

		return (
			<Popover>
				<PopoverTrigger>
					<Button size="sm" variant="light" className="h-7 min-w-0 px-1 text-small font-normal text-foreground">
						{PRIORITY_TO_STRING[priority] ?? priority}
					</Button>
				</PopoverTrigger>
				<PopoverContent className="qwb-glass-menu flex w-full max-w-[calc(100vw-1.5rem)] flex-row items-center gap-3 p-3">
					<Select
						className="w-40"
						label="New priority"
						size="sm"
						variant="bordered"
						classNames={{ trigger: 'qwb-glass-control', popoverContent: 'qwb-glass-menu' }}
						selectedKeys={selectedKeys}
						onSelectionChange={setSelectedKeys}
					>
						{Object.entries(PRIORITY_TO_STRING).map(([key, value]) => (
							<SelectItem key={key}>{value}</SelectItem>
						))}
					</Select>
					<Button
						title="Save new priority"
						isDisabled={!torrentHash}
						isIconOnly={true}
						className="qwb-glass-control shrink-0"
						isLoading={isLoading}
						onPress={onPressCallback}
					>
						<IconDeviceFloppy />
					</Button>
				</PopoverContent>
			</Popover>
		)
	}
)

const FileNameCell = memo(
	({
		fileName,
		onNamePressed,
	}: {
		fileName: string
		onNamePressed: (target: HTMLElement, path: string, fullPath: string) => void
	}) => (
		<Breadcrumbs classNames={{ list: 'flex-nowrap' }}>
			{fileName.split('/').map((item, i, array) => {
				const path = array.slice(0, i + 1).join('/')
				const isFile = i === array.length - 1
				return (
					<BreadcrumbItem
						key={path}
						isCurrent={false}
						classNames={isFile ? fileBreadcrumb : folderBreadcrumb}
						onPress={(e) => onNamePressed(e.target as HTMLElement, path, fileName)}
					>
						<span className="truncate" title={path}>
							{item}
						</span>
					</BreadcrumbItem>
				)
			})}
		</Breadcrumbs>
	)
)

export function TorrentDetailsFiles({ torrentHash, torrents }: { torrentHash?: string; torrents?: Iterable<CopyTorrentCandidate> }) {
	const [sortDescriptor, setSortDescriptor] = useState<SortDescriptor>({ column: 'index', direction: 'ascending' })
	return (
		<TorrentFileList
			key={torrentHash}
			torrentHash={torrentHash}
			torrents={torrents}
			sortDescriptor={sortDescriptor}
			onSortChange={setSortDescriptor}
		/>
	)
}

function TorrentFileList({
	torrentHash,
	torrents,
	sortDescriptor,
	onSortChange,
}: {
	torrentHash?: string
	torrents?: Iterable<CopyTorrentCandidate>
	sortDescriptor: SortDescriptor
	onSortChange: (descriptor: SortDescriptor) => void
}) {
	const mobile = useMobileLayout()
	const [getTorrentFiles] = useGetTorrentFiles()
	const { sharedClient: libraryAvailable } = useLibraryCapabilities()
	const [renameFolder, renameFolderLoading] = useRenameFolder()
	const [renameFile, renameFileLoading] = useRenameFile()
	const [selectedKeys, setSelectedKeys] = useState<Selection>(new Set([]))
	const [isRenamePopoverOpen, setIsRenamePopoverOpen] = useState(false)
	const [batch, setBatch] = useState<{ files: QBittorrentTorrentFile[]; indexes: number[]; torrentName?: string }>()
	const { torrentFilesRefreshRate } = useSettings()
	const [files, setFiles] = useState<QBittorrentTorrentFile[] | undefined>()
	const refreshTorrentFiles = useRef<(signal?: AbortSignal) => Promise<QBittorrentTorrentFile[] | undefined>>()

	useEffect(() => {
		if (!torrentHash) {
			return
		}

		let timeout: ReturnType<typeof setTimeout> | undefined
		let isActive = true
		let latestRequestId = 0

		const refresh = async (signal?: AbortSignal) => {
			clearTimeout(timeout)
			const requestId = ++latestRequestId
			const nextFiles = await getTorrentFiles(torrentHash, signal)
			if (isActive && requestId === latestRequestId) {
				if (nextFiles) {
					setFiles(nextFiles)
				}
				timeout = setTimeout(refresh, torrentFilesRefreshRate)
				return nextFiles
			}
		}

		refreshTorrentFiles.current = refresh
		refresh()
		return () => {
			isActive = false
			clearTimeout(timeout)
			refreshTorrentFiles.current = undefined
		}
	}, [getTorrentFiles, torrentHash, torrentFilesRefreshRate])

	const [inputElement, setInputElement] = useState<HTMLInputElement | null>(null)
	const [popoverTarget, setPopoverTarget] = useState<HTMLElement | null>(null)

	const popoverTargetRef = useRef<HTMLElement | null>(null)
	useEffect(() => {
		popoverTargetRef.current = popoverTarget
	}, [popoverTarget])

	const [oldPath, setOldPath] = useState('')
	const [newName, setNewName] = useState('')
	const [fullPath, setFullPath] = useState('')

	const onNamePressed = useCallback((target: HTMLElement, path: string, fullPath: string) => {
		setPopoverTarget(target)
		setFullPath(fullPath)
		setNewName(path.split('/').at(-1) || '')
		setOldPath(path)
		setIsRenamePopoverOpen(true)
	}, [])

	useEffect(() => {
		if (inputElement && popoverTarget) {
			inputElement.style.width = `${Math.max(popoverTarget.getBoundingClientRect().width + 10, 100)}px`
			inputElement.select()
		}
	}, [inputElement, popoverTarget])

	const onSaveButtonPressed = useCallback(async () => {
		if (torrentHash && oldPath) {
			const p = oldPath.split('/')
			p.pop()
			p.push(newName)
			if (oldPath === fullPath) {
				await renameFile(torrentHash, oldPath, p.join('/'))
			} else {
				await renameFolder(torrentHash, oldPath, p.join('/'))
			}
			await refreshTorrentFiles.current?.()
			setIsRenamePopoverOpen(false)
		}
	}, [torrentHash, oldPath, renameFile, renameFolder, newName, fullPath])

	const reloadBatchFiles = useCallback(
		(signal: AbortSignal) =>
			withRequestTimeout(signal, (requestSignal) => refreshTorrentFiles.current?.(requestSignal) ?? Promise.resolve(undefined)),
		[]
	)
	const renameBatchFile = useCallback(
		(change: FileRename, signal: AbortSignal) =>
			torrentHash
				? renameAndConfirmTorrentFile(torrentHash, change, signal, batch?.torrentName)
				: Promise.reject(new Error('Select a torrent first.')),
		[torrentHash, batch?.torrentName]
	)
	const hasSelection = selectedKeys === 'all' || selectedKeys.size > 0
	const targetFiles =
		selectedKeys === 'all' || selectedKeys.size === 0
			? (files ?? [])
			: (files ?? []).filter(({ index }) => selectedKeys.has(index) || selectedKeys.has(String(index)))

	const sortedFiles = useMemo(() => {
		return files?.slice().sort((a, b) => {
			if (!sortDescriptor?.column) {
				return 0
			}
			const key = sortDescriptor?.column as keyof QBittorrentTorrentFile
			const cmp = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0
			return sortDescriptor.direction === 'descending' ? -cmp : cmp
		})
	}, [files, sortDescriptor])

	return (
		<>
			{torrentHash && files && files.length > 0 && (
				<div className="sticky left-0 flex flex-wrap items-center gap-2 px-4 py-1">
					<Button
						size="sm"
						variant="flat"
						className="qwb-glass-control"
						isDisabled={targetFiles.length === 0 || renameFileLoading || renameFolderLoading}
						onPress={() =>
							setBatch({
								files,
								indexes: targetFiles.map(({ index }) => index),
								torrentName: Array.from(torrents ?? []).find(({ hash }) => hash === torrentHash)?.name,
							})
						}
					>
						Batch rename
					</Button>
					{hasSelection && <span className="text-small text-default-600">{targetFiles.length} selected</span>}
				</div>
			)}
			<Table
				aria-label="Files information"
				isHeaderSticky={true}
				isStriped={true}
				className="min-w-0 px-4"
				classNames={{
					table: 'w-full table-auto',
					th: 'px-2 first:w-px',
					td: 'px-2 first:w-px max-sm:py-1',
				}}
				selectionMode="multiple"
				selectionBehavior="replace"
				showSelectionCheckboxes={true}
				selectedKeys={selectedKeys}
				onSelectionChange={setSelectedKeys}
				sortDescriptor={sortDescriptor}
				onSortChange={onSortChange}
				removeWrapper={true}
			>
				<TableHeader>
					<TableColumn className={expandedFileColumn} allowsSorting={true} key="index">
						INDEX
					</TableColumn>
					<TableColumn className="w-full min-w-0 sm:min-w-40" allowsSorting={true} key="name" isRowHeader={true}>
						NAME
					</TableColumn>
					<TableColumn className={expandedFileColumn} allowsSorting={true} key="size">
						SIZE
					</TableColumn>
					<TableColumn className={expandedFileColumn} allowsSorting={true} key="progress">
						PROGRESS
					</TableColumn>
					<TableColumn className={expandedFileColumn} allowsSorting={true} key="availability">
						AVAIL.
					</TableColumn>
					<TableColumn className={expandedFileColumn} allowsSorting={true} key="priority">
						PRIORITY
					</TableColumn>
					<TableColumn className={compactColumn} hideHeader={true} key="media-info">
						MediaInfo
					</TableColumn>
				</TableHeader>
				<TableBody items={sortedFiles || []}>
					{({ index, name, size, progress, availability, priority }) => (
						<TableRow key={index}>
							<TableCell className={expandedFileColumn}>{index}</TableCell>
							<TableCell className="whitespace-nowrap">
								<div className="w-0 min-w-full overflow-clip" title={name}>
									<FileNameCell fileName={name} onNamePressed={onNamePressed} />
									{mobile && (
										<div className="flex items-center gap-1 text-tiny tabular-nums text-default-600">
											<span>{prettyBytes(size)}</span>
											<span aria-hidden="true">·</span>
											<span>{Math.floor(progress * 100)}%</span>
											<TorrentPriorityCell fileId={index.toString()} torrentHash={torrentHash} priority={priority} />
										</div>
									)}
								</div>
							</TableCell>
							<TableCell className={expandedFileColumn}>{prettyBytes(size)}</TableCell>
							<TableCell className={expandedFileColumn}>
								<TorrentProgressCell progress={progress} torrentState="unknown" />
							</TableCell>
							<TableCell className={expandedFileColumn}>{availability.toFixed(2)}</TableCell>
							<TableCell className={expandedFileColumn}>
								{!mobile && <TorrentPriorityCell fileId={index.toString()} torrentHash={torrentHash} priority={priority} />}
							</TableCell>
							<TableCell className={compactColumn}>
								<div className="size-6">
									{libraryAvailable && torrentHash && progress === 1 && (
										<MediaInfoButton
											target={{ kind: 'torrent', hash: torrentHash, index }}
											fileName={name.slice(name.lastIndexOf('/') + 1)}
											isIconOnly={true}
										/>
									)}
								</div>
							</TableCell>
						</TableRow>
					)}
				</TableBody>
			</Table>
			<Popover
				isOpen={isRenamePopoverOpen}
				crossOffset={45}
				onClose={() => setIsRenamePopoverOpen(false)}
				triggerRef={popoverTargetRef}
			>
				{/* HeroUI expects a first child for the trigger, and triggerRef points to the clicked file name. */}
				<span hidden={true} />
				<PopoverContent className="qwb-glass-menu flex w-full max-w-[calc(100vw-1.5rem)] flex-row items-center gap-3 p-3">
					<Input
						ref={(node) => setInputElement(node)}
						label="New name"
						size="sm"
						variant="bordered"
						classNames={{ inputWrapper: 'qwb-glass-control' }}
						value={newName}
						endContent={
							<Button
								variant="light"
								isIconOnly={true}
								size="sm"
								title="Normalize name"
								radius="sm"
								className="m-auto -mr-1"
								onPress={() => setNewName(normalizeFileName(newName) || newName)}
							>
								<IconWand width={16} />
							</Button>
						}
						onValueChange={setNewName}
					/>
					<Button
						isLoading={renameFolderLoading || renameFileLoading}
						title="Save changes"
						isIconOnly={true}
						className="qwb-glass-control shrink-0"
						onPress={onSaveButtonPressed}
					>
						<IconDeviceFloppy />
					</Button>
				</PopoverContent>
			</Popover>
			{batch && torrentHash && (
				<BatchRenameDialog
					{...batch}
					torrentHash={torrentHash}
					torrents={torrents}
					reload={reloadBatchFiles}
					rename={renameBatchFile}
					onClose={() => setBatch(undefined)}
				/>
			)}
		</>
	)
}
