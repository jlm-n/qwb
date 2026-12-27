import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { FolderTreeRow } from '@/hooks/useLibraryFolderTree'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryAssociation, LibraryFile, LibraryTorrentLink } from '@/types/library-inventory'
import { Accordion, AccordionItem, Alert, Button, Chip, Spinner } from '@heroui/react'
import { Link } from 'react-router-dom'
import { folderLocation } from './FolderDeleteDialog.tsx'
import { useLibraryCapabilities } from './LibraryLayout.tsx'
import { MediaFileTags } from './MediaFileTags.tsx'

export const folderTreeIndent = 18
const folderLabelIndent = 24 + 4
const ASSOCIATION = {
	linked: { color: 'success', label: 'Linked' },
	unassociated: { color: 'default', label: 'Unassociated' },
	unknown: { color: 'warning', label: 'Unknown' },
} as const satisfies Record<LibraryAssociation, { color: string; label: string }>

function TorrentLinkDetails({ torrent, sharedClient }: { torrent: LibraryTorrentLink; sharedClient: boolean }) {
	const progress = torrent.progress === 1 ? 'Complete' : `${Math.floor(torrent.progress * 100)}% downloaded`
	return (
		<li className="min-w-0 border-t border-divider py-2 first:border-0">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<p className="break-all font-medium">{torrent.name}</p>
				{torrent.tracker && <TrackerChip tracker={torrent.tracker} />}
			</div>
			<p className="text-tiny text-default-600">
				{torrent.evidence === 'hardlink' ? 'Hardlink' : 'Path match'} · {torrent.priority === 0 ? 'Skipped' : progress}
			</p>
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

export function FileAssociation({ file }: { file: LibraryFile }) {
	const { sharedClient } = useLibraryCapabilities()
	const { color, label } = ASSOCIATION[file.association]
	return (
		<div className="min-w-0 space-y-1 whitespace-nowrap">
			<Chip size="sm" variant="flat" color={color}>
				{label}
			</Chip>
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
