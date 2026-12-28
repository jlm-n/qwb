import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { FolderTreeRow } from '@/hooks/useLibraryFolderTree'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryFile, LibraryFolder, LibraryFolderAssociation, LibraryTorrentLink } from '@/types/library-inventory'
import {
	Accordion,
	AccordionItem,
	Alert,
	Button,
	Chip,
	Drawer,
	DrawerBody,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	Spinner,
	Tooltip,
} from '@heroui/react'
import { IconHelpCircle, IconLayersIntersect2, IconLink, IconLinkOff } from '@tabler/icons-react'
import { Link } from 'react-router-dom'
import { folderLocation } from './FolderDeleteDialog.tsx'
import { useLibraryCapabilities } from './LibraryLayout.tsx'
import { MediaFileTags } from './MediaFileTags.tsx'
import { TorrentLinkProgress } from './mediaEvidence.tsx'
import { CompactStatusIcon } from './mediaStatus.tsx'

export const folderTreeIndent = 18
const folderLabelIndent = 24 + 4
const ASSOCIATION = {
	linked: { icon: IconLink, color: 'success', label: 'Linked' },
	unassociated: { icon: IconLinkOff, color: 'default', label: 'Unassociated' },
	unknown: { icon: IconHelpCircle, color: 'default', label: 'Unknown' },
	mixed: { icon: IconLayersIntersect2, color: 'primary', label: 'Mixed' },
} as const
const associationStatuses = ['linked', 'unassociated', 'unknown'] as const

export function FileAssociationStatus({
	association,
	stale,
	incomplete,
	action,
	pill = false,
}: {
	association: LibraryFolderAssociation
	stale?: boolean
	incomplete?: boolean
	action?: { label: string; caption: string; onPress: () => void }
	pill?: boolean
}) {
	const { icon: Icon, color, label } = ASSOCIATION[association]
	const isIncomplete = association === 'unknown' && incomplete
	const statusLabel = isIncomplete ? 'Unknown (torrent inventory incomplete)' : label
	const statusColor = isIncomplete ? 'warning' : color
	const lastKnown = association !== 'unknown' && stale
	const description = lastKnown ? `${statusLabel} (last known)` : statusLabel
	const displayColor = lastKnown ? 'warning' : statusColor
	if (action) {
		return (
			<Tooltip content={`${description} · ${action.caption}`} delay={300}>
				<Button
					isIconOnly={true}
					variant="light"
					size="sm"
					className="size-8 min-w-0 p-0"
					color={displayColor}
					aria-label={action.label}
					aria-description={description}
					aria-haspopup="dialog"
					onPress={action.onPress}
				>
					<Icon size={18} aria-hidden={true} />
				</Button>
			</Tooltip>
		)
	}
	if (pill) {
		const caption = association === 'unassociated' ? 'Unlinked' : label
		return (
			<Tooltip content={description} delay={300}>
				<Chip size="sm" radius="full" variant="flat" color={displayColor} className="h-5 px-1.5" classNames={{ content: 'px-0' }}>
					{caption === description ? (
						caption
					) : (
						<>
							<span aria-hidden={true}>{caption}</span>
							<span className="sr-only">{description}</span>
						</>
					)}
				</Chip>
			</Tooltip>
		)
	}
	return <CompactStatusIcon icon={Icon} label={statusLabel} color={statusColor} stale={lastKnown} />
}

export function FolderAssociation({ folder, evidenceStale }: { folder: LibraryFolder; evidenceStale?: boolean }) {
	return (
		<div className="min-w-0 space-y-1">
			<FileAssociationStatus association={folder.association} stale={folder.stale || evidenceStale} pill={true} />
			{folder.association === 'mixed' && (
				<ul aria-label="Association breakdown" className="flex flex-wrap gap-x-1.5 gap-y-1 text-tiny text-default-600">
					{associationStatuses.map((status) => {
						const count = folder.counts[status].toLocaleString()
						const description = `${count} ${status}`
						const Icon = ASSOCIATION[status].icon
						return (
							<li key={status}>
								<Tooltip content={description} delay={300}>
									<span className="inline-flex items-center gap-0.5 whitespace-nowrap tabular-nums">
										<Icon size={12} aria-hidden={true} />
										<span aria-hidden={true}>{count}</span>
										<span className="sr-only">{description}</span>
									</span>
								</Tooltip>
							</li>
						)
					})}
				</ul>
			)}
		</div>
	)
}

function TorrentLinkDetails({ torrent, sharedClient, stale }: { torrent: LibraryTorrentLink; sharedClient: boolean; stale?: boolean }) {
	return (
		<li className="min-w-0 border-t border-divider py-2 first:border-0">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<p className="font-medium [overflow-wrap:anywhere]">{torrent.name}</p>
				{torrent.tracker && <TrackerChip tracker={torrent.tracker} />}
			</div>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap text-tiny text-default-600">
				<span>{torrent.evidence === 'hardlink' ? 'Hardlink' : 'Path match'}</span>
				<TorrentLinkProgress torrent={torrent} stale={stale} />
			</div>
			<code className="break-all text-tiny text-default-500">
				{sharedClient ? (
					<Link className="text-primary hover:underline" to={torrentDetailsPath(torrent.hash)}>
						{torrent.hash}
					</Link>
				) : (
					torrent.hash
				)}
			</code>
		</li>
	)
}

function FileTorrentLinks({ file, stale, className }: { file: LibraryFile; stale?: boolean; className: string }) {
	const { sharedClient } = useLibraryCapabilities()
	return (
		<ul aria-label={`Torrent links for ${file.path}`} className={className}>
			{file.torrents.map((torrent) => (
				<TorrentLinkDetails key={`${torrent.hash}:${torrent.index}`} torrent={torrent} sharedClient={sharedClient} stale={stale} />
			))}
		</ul>
	)
}

export function FileTorrentLinksDrawer({
	file,
	evidenceStale,
	onClose,
}: { file: LibraryFile; evidenceStale?: boolean; onClose: () => void }) {
	return (
		<Drawer isOpen={true} onClose={onClose} placement="bottom" classNames={{ base: 'w-full max-h-[85dvh]' }} scrollBehavior="inside">
			<DrawerContent>
				<DrawerHeader className="flex flex-col gap-1">
					<span>Linked torrents</span>
					<span className="text-small font-normal text-default-600 [overflow-wrap:anywhere]">{folderLocation(file)}</span>
				</DrawerHeader>
				<DrawerBody className="min-h-0">
					<FileTorrentLinks file={file} stale={file.stale || evidenceStale} className="min-w-0 text-small" />
				</DrawerBody>
				<DrawerFooter className="shrink-0">
					<Button variant="flat" onPress={onClose}>
						Close
					</Button>
				</DrawerFooter>
			</DrawerContent>
		</Drawer>
	)
}

export function FolderFileName({ file, depth }: { file: LibraryFile; depth: number }) {
	const name = file.path.slice(file.path.lastIndexOf('/') + 1)
	return (
		<div className="w-0 min-w-full" style={{ paddingInlineStart: depth * folderTreeIndent + folderLabelIndent }}>
			<div className="font-medium [overflow-wrap:anywhere]">{name}</div>
			{file.stale && <span className="text-tiny text-warning-700">Stale file record</span>}
			<MediaFileTags tags={file.mediaInfo} />
		</div>
	)
}

export function FileAssociation({
	file,
	evidenceStale,
	onViewTorrents,
}: { file: LibraryFile; evidenceStale?: boolean; onViewTorrents?: (file: LibraryFile) => void }) {
	const { status } = useLibraryCapabilities()
	const stale = file.stale || evidenceStale || status?.refreshes?.torrents.stale
	const count = file.torrents.length
	const links = `${count.toLocaleString()} torrent ${count === 1 ? 'link' : 'links'}`
	const action =
		onViewTorrents && count > 0
			? { label: `View ${links} for ${folderLocation(file)}`, caption: links, onPress: () => onViewTorrents(file) }
			: undefined
	return (
		<div className="min-w-0 space-y-1 whitespace-nowrap">
			<FileAssociationStatus
				association={file.association}
				stale={stale}
				incomplete={file.incompleteEvidence}
				action={action}
				pill={Boolean(onViewTorrents)}
			/>
			{count > 0 && !onViewTorrents && (
				<Accordion
					isCompact={true}
					disableAnimation={true}
					className="px-0"
					itemClasses={{ trigger: 'py-0', title: 'whitespace-normal text-tiny text-primary' }}
				>
					<AccordionItem key="torrents" title={links}>
						<FileTorrentLinks file={file} stale={stale} className="w-0 min-w-full whitespace-normal ps-3 text-tiny" />
					</AccordionItem>
				</Accordion>
			)}
		</div>
	)
}

export function FolderChildControls({
	row: { folder, depth, branch },
	onLoad,
}: {
	row: Extract<FolderTreeRow, { kind: 'children' }>
	onLoad: () => void
}) {
	const location = folderLocation(folder)
	const style = { paddingInlineStart: depth * folderTreeIndent + folderLabelIndent }
	if (!branch || branch.pending) {
		return (
			<div style={style}>
				<Spinner size="sm" label={`Loading contents of ${location}`} />
			</div>
		)
	}
	if (branch.error) {
		return (
			<div style={style} className="space-y-1">
				<Alert color="danger" variant="flat" hideIcon={true} description={branch.error} />
				<Button size="sm" variant="flat" aria-label={`Retry loading ${location}`} onPress={onLoad}>
					Retry
				</Button>
			</div>
		)
	}
	if (branch.total === 0) {
		return (
			<p style={style} className="text-small text-default-600">
				No indexed items in this folder.
			</p>
		)
	}

	return (
		<div style={style}>
			<Button size="sm" variant="flat" aria-label={`Load more items in ${location}`} onPress={onLoad}>
				Load more
			</Button>
		</div>
	)
}
