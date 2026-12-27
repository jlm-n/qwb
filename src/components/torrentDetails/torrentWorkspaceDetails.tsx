import { TorrentProgressCell } from '@/components/torrentTable/cells/TorrentProgressCell'
import { TorrentTimestampCell } from '@/components/torrentTable/cells/TorrentTimestampCell'
import { torrentStatusLabel } from '@/components/torrentTable/torrentStatus'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { Button, Chip, Modal, ModalBody, ModalContent, ModalHeader } from '@heroui/react'
import { IconArrowLeft, IconArrowUpRight, IconFiles, IconX } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useCallback } from 'react'
import { TorrentContextMenu } from '../torrentContextMenu/TorrentContextMenu.tsx'
import { TorrentDetails } from './TorrentDetails.tsx'

export type TorrentDetailsTab = 'general' | 'content'

function transferRate(bytes: number) {
	return Number.isFinite(bytes) && bytes > 0 ? `${prettyBytes(bytes)}/s` : '—'
}

function torrentSize(bytes: number) {
	return Number.isFinite(bytes) && bytes >= 0 ? prettyBytes(bytes) : '—'
}

export function TorrentInspector({
	torrent,
	onClose,
	onDetails,
}: {
	torrent?: QBittorrentTorrent
	onClose: () => void
	onDetails: (tab: TorrentDetailsTab) => void
}) {
	return (
		<aside className="qwb-torrent-inspector" aria-label="Torrent inspector">
			<div className="flex items-center justify-between gap-2">
				<p className="text-small text-default-600">Selected torrent</p>
				<Button size="sm" isIconOnly={true} aria-label="Close inspector" className="qwb-torrent-control" onPress={onClose}>
					<IconX size={17} aria-hidden={true} />
				</Button>
			</div>
			{torrent ? (
				<>
					<h2 className="font-semibold leading-tight [overflow-wrap:anywhere]">{torrent.name}</h2>
					<div className="flex flex-wrap items-center gap-1">
						<Chip size="sm" color="primary" variant="flat">
							{torrentStatusLabel(torrent.state)}
						</Chip>
						{torrent.tracker && <TrackerChip tracker={torrent.tracker} torrentComment={torrent.comment} />}
					</div>
					<TorrentProgressCell progress={torrent.progress} torrentState={torrent.state} fluid={true} />
					<dl className="qwb-torrent-inspector-metrics">
						<div>
							<dt>Added</dt>
							<dd>
								<TorrentTimestampCell timestamp={torrent.added_on} compact={true} />
							</dd>
						</div>
						<div>
							<dt>Size</dt>
							<dd>{torrentSize(torrent.total_size)}</dd>
						</div>
						<div>
							<dt>Download</dt>
							<dd>{transferRate(torrent.dlspeed)}</dd>
						</div>
						<div>
							<dt>Upload</dt>
							<dd>{transferRate(torrent.upspeed)}</dd>
						</div>
					</dl>
					<div className="flex flex-wrap gap-1.5">
						<Button
							onPress={() => onDetails('general')}
							size="sm"
							color="primary"
							startContent={<IconArrowUpRight size={16} aria-hidden={true} />}
						>
							Open details
						</Button>
						<Button
							onPress={() => onDetails('content')}
							size="sm"
							className="qwb-torrent-control"
							startContent={<IconFiles size={16} aria-hidden={true} />}
						>
							Content
						</Button>
					</div>
				</>
			) : (
				<p className="text-small text-default-600">Select one torrent to see its details.</p>
			)}
		</aside>
	)
}

export function TorrentDetailsDialog({
	torrent,
	tab,
	torrents,
	candidates,
	tags,
	onClose,
}: {
	torrent?: QBittorrentTorrent
	tab?: TorrentDetailsTab
	torrents: Map<string, QBittorrentTorrent>
	candidates: QBittorrentTorrent[]
	tags: string[]
	onClose: () => void
}) {
	const focusTitle = useCallback((heading: HTMLHeadingElement | null) => heading?.focus({ preventScroll: true }), [])
	if (!(torrent && tab)) {
		return null
	}

	return (
		<Modal
			isOpen={true}
			onClose={onClose}
			hideCloseButton={true}
			size="4xl"
			scrollBehavior="inside"
			classNames={{
				base: 'qwb-sheet qwb-torrent-details-dialog max-sm:!m-0 max-sm:!h-dvh max-sm:!max-h-dvh max-sm:!w-full max-sm:!max-w-full max-sm:!rounded-none',
				wrapper: 'max-sm:!items-start max-sm:!justify-start',
				header: 'qwb-sheet-header',
				body: 'min-h-0 p-0',
			}}
		>
			<ModalContent>
				<ModalHeader className="items-center gap-3">
					<Button isIconOnly={true} className="qwb-torrent-control shrink-0" aria-label="Back to torrents" onPress={onClose}>
						<IconArrowLeft size={17} aria-hidden={true} />
					</Button>
					<div className="min-w-0 flex-1">
						<h2 className="text-lg font-semibold [overflow-wrap:anywhere]" ref={focusTitle} tabIndex={-1}>
							{torrent.name}
						</h2>
						<p className="text-small font-normal text-default-600">
							{torrentStatusLabel(torrent.state)} · {torrentSize(torrent.total_size)}
						</p>
					</div>
					<TorrentContextMenu torrentHashes={[torrent.hash]} torrents={torrents} tags={tags} insideDialog={true} />
				</ModalHeader>
				<ModalBody>
					<TorrentDetails
						key={`${torrent.hash}:${tab}`}
						torrentHash={torrent.hash}
						torrentComment={torrent.comment}
						torrents={candidates}
						initialTab={tab}
					/>
				</ModalBody>
			</ModalContent>
		</Modal>
	)
}
