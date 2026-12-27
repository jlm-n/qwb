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
import { useLibraryCapabilities } from '@/components/library/LibraryLayout'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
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
	IconSearch,
	IconSpeakerphone,
	IconTags,
	IconTrash,
	IconTrashX,
	IconTruckDelivery,
} from '@tabler/icons-react'
import { type RefObject, memo, useState } from 'react'
import { TorrentChangeLocationModal } from './TorrentChangeLocationModal.tsx'
import { TorrentChangeTagsModal } from './TorrentChangeTagsModal.tsx'
import { TorrentRemoveConfirmationModal } from './TorrentRemoveConfirmationModal.tsx'
import { TorrentRenameModal } from './TorrentRenameModal.tsx'

type ConfirmAction = 'remove' | 'remove-files' | 'location' | 'rename' | 'tags'

interface TorrentConfirmation {
	kind: ConfirmAction
	hashes: string[]
	names: string[]
	location: string
	tags?: string
}

function TorrentConfirmationDialog({
	confirmation,
	tags,
	onClose,
}: {
	confirmation: TorrentConfirmation
	tags: string[]
	onClose: () => void
}) {
	const { kind, hashes, names, location } = confirmation
	switch (kind) {
		case 'remove':
		case 'remove-files':
			return (
				<TorrentRemoveConfirmationModal
					isOpen={true}
					withFiles={kind === 'remove-files'}
					torrentHashes={hashes}
					torrentNames={names}
					onClose={onClose}
				/>
			)
		case 'location':
			return (
				<TorrentChangeLocationModal
					isOpen={true}
					currentLocation={location}
					currentName={names.length > 1 ? `${names.length} torrents` : names[0]}
					torrentHashes={hashes}
					onClose={onClose}
				/>
			)
		case 'rename':
			return <TorrentRenameModal isOpen={true} currentName={names[0]} torrentHash={hashes[0]} onClose={onClose} />
		case 'tags':
			return (
				<TorrentChangeTagsModal
					isOpen={true}
					tags={tags}
					currentTags={confirmation.tags}
					torrentHashes={hashes}
					onClose={onClose}
				/>
			)
		default:
			return null
	}
}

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
		crossOffset,
		triggerRef,
		insideDialog = false,
	}: {
		torrentHashes?: string[]
		torrents?: Map<string, QBittorrentTorrent>
		tags: string[]
		isOpen?: boolean
		onClose?: () => void
		crossOffset?: number
		triggerRef?: RefObject<HTMLElement>
		insideDialog?: boolean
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

		const [pending, setPending] = useState<TorrentConfirmation>()
		const [alternativeSearch, setAlternativeSearch] = useState<{ target: { kind: 'torrent'; hash: string }; label: string }>()
		const selectedTorrent = torrents?.get(torrentHashes[0])
		const singleTorrent = torrentHashes.length === 1 ? selectedTorrent : undefined
		const { sharedClient, trackers } = useLibraryCapabilities()
		const alternativesAvailable = sharedClient && trackers

		function prepare(kind: ConfirmAction) {
			if (torrentHashes.length === 0) {
				return
			}
			setPending({
				kind,
				hashes: [...torrentHashes],
				names: torrentHashes.map((hash) => torrents?.get(hash)?.name ?? hash),
				location: selectedTorrent?.save_path ?? '',
				tags: selectedTorrent?.tags,
			})
			onClose?.()
		}

		function closeConfirmation() {
			setPending(undefined)
		}

		return (
			<>
				<Dropdown
					isOpen={isOpen}
					classNames={{ content: 'qwb-glass-menu' }}
					closeOnSelect={false}
					onClose={onClose}
					crossOffset={crossOffset}
					// A menu opened from focused details must sit above its modal.
					style={{ zIndex: insideDialog ? 60 : 40 }}
					triggerRef={triggerRef}
				>
					<DropdownTrigger>
						{onClose ? (
							<></>
						) : (
							<Button
								aria-label="Torrent actions"
								className="qwb-glass-control"
								isDisabled={torrentHashes.length === 0}
								isIconOnly={true}
							>
								<IconDotsVertical aria-hidden={true} />
							</Button>
						)}
					</DropdownTrigger>
					<DropdownMenu aria-label="Torrent actions" disabledKeys={torrentHashes.length > 1 ? ['export', 'rename'] : undefined}>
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
								closeOnSelect={true}
								color="danger"
								startContent={<IconTrash width={16} />}
								onPress={() => prepare('remove')}
							>
								Remove
							</DropdownItem>

							<DropdownItem
								key="remove-files"
								closeOnSelect={true}
								color="danger"
								startContent={<IconTrashX width={16} />}
								onPress={() => prepare('remove-files')}
							>
								Remove w. Files
							</DropdownItem>
						</DropdownSection>
						<DropdownSection showDivider={true}>
							<DropdownItem
								key="change-location"
								closeOnSelect={true}
								color="primary"
								startContent={<IconTruckDelivery width={16} />}
								onPress={() => prepare('location')}
							>
								Set location
							</DropdownItem>
							<DropdownItem
								key="rename"
								closeOnSelect={true}
								startContent={<IconPencil width={16} />}
								onPress={() => prepare('rename')}
							>
								Rename
							</DropdownItem>
							<DropdownItem
								key="set-tags"
								closeOnSelect={true}
								startContent={<IconTags width={16} />}
								onPress={() => prepare('tags')}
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
							{alternativesAvailable && singleTorrent ? (
								<DropdownItem
									key="find-alternatives"
									closeOnSelect={true}
									startContent={<IconSearch aria-hidden={true} width={16} />}
									onPress={() =>
										setAlternativeSearch({
											target: { kind: 'torrent', hash: singleTorrent.hash },
											label: singleTorrent.name,
										})
									}
								>
									Find alternatives
								</DropdownItem>
							) : null}
						</DropdownSection>
						<DropdownItem
							key="export"
							download={`${selectedTorrent?.name}.torrent`}
							href={`/api/v2/torrents/export?${new URLSearchParams({ hash: torrentHashes[0] ?? '' })}`}
							startContent={<IconFileDownload width={16} />}
						>
							Export
						</DropdownItem>
					</DropdownMenu>
				</Dropdown>
				{pending && <TorrentConfirmationDialog confirmation={pending} tags={tags} onClose={closeConfirmation} />}
				{alternativesAvailable && alternativeSearch && (
					<TrackerSearchDialog {...alternativeSearch} onClose={() => setAlternativeSearch(undefined)} />
				)}
			</>
		)
	}
)
