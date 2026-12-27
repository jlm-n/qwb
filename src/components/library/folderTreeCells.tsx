import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { FolderTreeRow } from '@/hooks/useLibraryFolderTree'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryFile, LibraryFolderAssociation, LibraryTorrentLink } from '@/types/library-inventory'
import { Accordion, AccordionItem, Alert, Button, Spinner } from '@heroui/react'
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

export function FileAssociationStatus({
	association,
	stale,
	incomplete,
}: { association: LibraryFolderAssociation; stale?: boolean; incomplete?: boolean }) {
	const { icon, color, label } = ASSOCIATION[association]
	return (
		<CompactStatusIcon
			icon={icon}
			label={association === 'unknown' && incomplete ? 'Unknown (torrent inventory incomplete)' : label}
			color={association === 'unknown' && incomplete ? 'warning' : color}
			stale={association !== 'unknown' && stale}
		/>
	)
}

function TorrentLinkDetails({ torrent, sharedClient, stale }: { torrent: LibraryTorrentLink; sharedClient: boolean; stale?: boolean }) {
	return (
		<li className="min-w-0 border-t border-divider py-2 first:border-0">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<p className="break-all font-medium">{torrent.name}</p>
				{torrent.tracker && <TrackerChip tracker={torrent.tracker} />}
			</div>
			<div className="flex items-center gap-2 whitespace-nowrap text-tiny text-default-600">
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

export function FileAssociation({ file, evidenceStale }: { file: LibraryFile; evidenceStale?: boolean }) {
	const { sharedClient, status } = useLibraryCapabilities()
	const stale = file.stale || evidenceStale || status?.refreshes?.torrents.stale
	return (
		<div className="min-w-0 space-y-1 whitespace-nowrap">
			<FileAssociationStatus association={file.association} stale={stale} incomplete={file.incompleteEvidence} />
			{file.torrents.length > 0 && (
				<Accordion
					isCompact={true}
					disableAnimation={true}
					className="px-0"
					itemClasses={{ trigger: 'py-0', title: 'text-tiny text-primary' }}
				>
					<AccordionItem
						key="torrents"
						title={`${file.torrents.length} torrent ${file.torrents.length === 1 ? 'link' : 'links'}`}
					>
						<ul aria-label={`Torrent links for ${file.path}`} className="w-0 min-w-full whitespace-normal ps-3 text-tiny">
							{file.torrents.map((torrent) => (
								<TorrentLinkDetails
									key={`${torrent.hash}:${torrent.index}`}
									torrent={torrent}
									sharedClient={sharedClient}
									stale={stale}
								/>
							))}
						</ul>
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
