import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'

import { useDecreaseTorrentPrio } from '@/api/useDecreaseTorrentPrio'
import { useForceStartTorrents } from '@/api/useForceStartTorrent'
import { useIncreaseTorrentPrio } from '@/api/useIncreaseTorrentPrio'
import { useReannounceTorrents } from '@/api/useReannounceTorrents'
import { useRecheckTorrents } from '@/api/useRecheckTorrent'
import { useSetTorrentBottomPrio } from '@/api/useSetTorrentBottomPrio'
import { useSetTorrentTopPrio } from '@/api/useSetTorrentTopPrio'
import { useStartTorrents } from '@/api/useStartTorrent'
import { useStopTorrents } from '@/api/useStopTorrent'
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownSection, DropdownTrigger, Spinner } from '@heroui/react'
import {
	IconArrowBarToDown,
	IconArrowBarToUp,
	IconArrowDown,
	IconArrowUp,
	IconDotsVertical,
	IconFileDownload,
	IconPencil,
	IconPlayerPlay,
	IconPlayerPlayFilled,
	IconPlayerStop,
	IconRecycle,
	IconSpeakerphone,
	IconTags,
	IconTrash,
	IconTrashX,
	IconTruckDelivery,
} from '@tabler/icons-react'
import { type RefObject, memo, useMemo, useState } from 'react'
import { TorrentChangeLocationModal } from './TorrentChangeLocationModal.tsx'
import { TorrentChangeTagsModal } from './TorrentChangeTagsModal.tsx'
import { TorrentRemoveConfirmationModal } from './TorrentRemoveConfirmationModal.tsx'
import { TorrentRenameModal } from './TorrentRenameModal.tsx'

const DEFAULT_TORRENT_HASHES: string[] = []

function renderLoadingIndicator(isLoading: boolean) {
	return isLoading ? <Spinner size="sm" /> : undefined
}

export const TorrentContextMenu = memo(
	({
		torrentHashes = DEFAULT_TORRENT_HASHES,
		torrents,
		tags,
		isOpen,
		onClose,
		position,
		triggerRef,
	}: {
		torrentHashes?: string[]
		torrents?: Map<string, QBittorrentTorrent>
		tags: string[]
		isOpen?: boolean
		onClose?: () => void
		position?: { x: number; y: number }
		triggerRef?: RefObject<HTMLElement>
	}) => {
		const [startTorrent, isStartTorrentLoading] = useStartTorrents()
		const [forceStartTorrent, isForceStartTorrentLoading] = useForceStartTorrents()
		const [stopTorrent, isStopTorrentLoading] = useStopTorrents()
		const [recheckTorrents, recheckTorrentsLoading] = useRecheckTorrents()
		const [reannounceTorrents, reannounceTorrentsLoading] = useReannounceTorrents()
		const [setTorrentTopPrio, isSetTorrentTopPrioLoading] = useSetTorrentTopPrio()
		const [setTorrentBottomPrio, isSetTorrentBottomPrioLoading] = useSetTorrentBottomPrio()
		const [increaseTorrentPrio, isIncreaseTorrentPrioLoading] = useIncreaseTorrentPrio()
		const [decreaseTorrentPrio, isDecreaseTorrentPrioLoading] = useDecreaseTorrentPrio()

		const [deleteTorrentModalIsOpen, setDeleteTorrentModalIsOpen] = useState(false)
		const [deleteTorrentFilesModalIsOpen, setDeleteTorrentFilesModalIsOpen] = useState(false)
		const [changeTorrentLocationModalIsOpen, setChangeTorrentLocationModalIsOpen] = useState(false)
		const [renameTorrentModalIsOpen, setRenameTorrentModalIsOpen] = useState(false)
		const [changeTagsModalIsOpen, setChangeTagsModalIsOpen] = useState(false)

		const selectedTorrents = useMemo(() => torrentHashes.map((hash) => torrents?.get(hash)), [torrentHashes, torrents])
		const selectedTorrent = useMemo(() => selectedTorrents.at(0), [selectedTorrents])

		return (
			<>
				<Dropdown
					isOpen={isOpen}
					closeOnSelect={false}
					onClose={onClose}
					style={{
						zIndex: '21',
						translate: (position?.x || 0) - (triggerRef?.current?.getBoundingClientRect().width || 0) / 2,
					}}
					triggerRef={triggerRef}
				>
					<DropdownTrigger>
						{onClose ? (
							<></>
						) : (
							<Button isDisabled={torrentHashes.length === 0} isIconOnly={true}>
								<IconDotsVertical />
							</Button>
						)}
					</DropdownTrigger>
					<DropdownMenu disabledKeys={torrentHashes && torrentHashes.length > 1 ? ['export', 'rename'] : undefined}>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="start"
								endContent={renderLoadingIndicator(isStartTorrentLoading)}
								startContent={<IconPlayerPlay width={16} />}
								onPress={async () => await startTorrent(torrentHashes)}
							>
								Start
							</DropdownItem>
							<DropdownItem
								key="force-start"
								endContent={renderLoadingIndicator(isForceStartTorrentLoading)}
								startContent={<IconPlayerPlayFilled width={16} />}
								onPress={async () => await forceStartTorrent(torrentHashes)}
							>
								Force start
							</DropdownItem>
							<DropdownItem
								key="stop"
								endContent={renderLoadingIndicator(isStopTorrentLoading)}
								startContent={<IconPlayerStop width={16} />}
								onPress={async () => await stopTorrent(torrentHashes)}
							>
								Stop
							</DropdownItem>
						</DropdownSection>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="remove"
								color="danger"
								startContent={<IconTrash width={16} />}
								onPress={() => setDeleteTorrentModalIsOpen(true)}
							>
								Remove
							</DropdownItem>

							<DropdownItem
								key="remove-files"
								color="danger"
								startContent={<IconTrashX width={16} />}
								onPress={() => setDeleteTorrentFilesModalIsOpen(true)}
							>
								Remove w. Files
							</DropdownItem>
						</DropdownSection>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="change-location"
								color="primary"
								startContent={<IconTruckDelivery width={16} />}
								onPress={() => setChangeTorrentLocationModalIsOpen(true)}
							>
								Set location
							</DropdownItem>
							<DropdownItem
								key="rename"
								startContent={<IconPencil width={16} />}
								onPress={() => setRenameTorrentModalIsOpen(true)}
							>
								Rename
							</DropdownItem>
							<DropdownItem
								key="set-tags"
								startContent={<IconTags width={16} />}
								onPress={() => setChangeTagsModalIsOpen(true)}
							>
								Set tags
							</DropdownItem>
						</DropdownSection>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="move-to-top"
								startContent={<IconArrowBarToUp width={16} />}
								endContent={renderLoadingIndicator(isSetTorrentTopPrioLoading)}
								onPress={async () => await setTorrentTopPrio(torrentHashes)}
							>
								Move to top
							</DropdownItem>
							<DropdownItem
								key="move-up"
								startContent={<IconArrowUp width={16} />}
								endContent={renderLoadingIndicator(isIncreaseTorrentPrioLoading)}
								onPress={async () => await increaseTorrentPrio(torrentHashes)}
							>
								Move up
							</DropdownItem>
							<DropdownItem
								key="move-down"
								startContent={<IconArrowDown width={16} />}
								endContent={renderLoadingIndicator(isDecreaseTorrentPrioLoading)}
								onPress={async () => await decreaseTorrentPrio(torrentHashes)}
							>
								Move down
							</DropdownItem>
							<DropdownItem
								key="move-to-bottom"
								startContent={<IconArrowBarToDown width={16} />}
								endContent={renderLoadingIndicator(isSetTorrentBottomPrioLoading)}
								onPress={async () => await setTorrentBottomPrio(torrentHashes)}
							>
								Move to bottom
							</DropdownItem>
						</DropdownSection>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="recheck"
								endContent={renderLoadingIndicator(recheckTorrentsLoading)}
								startContent={<IconRecycle width={16} />}
								onPress={async () => await recheckTorrents(torrentHashes)}
							>
								Re-check
							</DropdownItem>
							<DropdownItem
								key="reannounce"
								endContent={renderLoadingIndicator(reannounceTorrentsLoading)}
								startContent={<IconSpeakerphone width={16} />}
								onPress={async () => await reannounceTorrents(torrentHashes)}
							>
								Re-announce
							</DropdownItem>
						</DropdownSection>
						<DropdownItem
							key="export"
							download={`${selectedTorrent?.name}.torrent`}
							href={`/api/v2/torrents/export?hash=${torrentHashes[0]}`}
							startContent={<IconFileDownload width={16} />}
						>
							Export
						</DropdownItem>
					</DropdownMenu>
				</Dropdown>
				<TorrentRemoveConfirmationModal
					isOpen={deleteTorrentModalIsOpen}
					torrentHashes={torrentHashes}
					onClose={() => setDeleteTorrentModalIsOpen(false)}
				/>
				<TorrentRemoveConfirmationModal
					withFiles={true}
					isOpen={deleteTorrentFilesModalIsOpen}
					torrentHashes={torrentHashes}
					onClose={() => setDeleteTorrentFilesModalIsOpen(false)}
				/>
				<TorrentChangeLocationModal
					currentLocation={selectedTorrent?.save_path ?? ''}
					currentName={selectedTorrent?.name ?? ''}
					isOpen={changeTorrentLocationModalIsOpen}
					torrentHashes={torrentHashes}
					onClose={() => setChangeTorrentLocationModalIsOpen(false)}
				/>
				<TorrentRenameModal
					currentName={selectedTorrent?.name ?? ''}
					isOpen={renameTorrentModalIsOpen}
					torrentHash={torrentHashes[0]}
					onClose={() => setRenameTorrentModalIsOpen(false)}
				/>
				<TorrentChangeTagsModal
					tags={tags}
					currentTags={selectedTorrent?.tags}
					isOpen={changeTagsModalIsOpen}
					torrentHashes={torrentHashes}
					onClose={() => setChangeTagsModalIsOpen(false)}
				/>
			</>
		)
	}
)
