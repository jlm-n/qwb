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
import { useLibraryCrossSeedAvailability } from '@/components/library/LibraryLayout'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import { useServerBaseUrl } from '@/hooks/useServerBaseUrl'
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
	client: string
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
	}: {
		torrentHashes?: string[]
		torrents?: Map<string, QBittorrentTorrent>
		tags: string[]
		isOpen?: boolean
		onClose?: () => void
		crossOffset?: number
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

		const [pending, setPending] = useState<TorrentConfirmation>()
		const [crossSeedSearch, setCrossSeedSearch] = useState<{ target: { kind: 'cross-seed'; hash: string }; label: string }>()
		const [client] = useServerBaseUrl()
		const selectedTorrent = torrents?.get(torrentHashes[0])
		const confirmed = pending?.client === client ? pending : undefined
		const crossSeedAvailable = useLibraryCrossSeedAvailability() && !client

		function prepare(kind: ConfirmAction) {
			if (torrentHashes.length === 0) {
				return
			}
			setPending({
				kind,
				client,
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

		const crossSeedSource = crossSeedAvailable && torrentHashes.length === 1 && selectedTorrent?.progress === 1 ? selectedTorrent : null

		return (
			<>
				<Dropdown
					isOpen={isOpen}
					closeOnSelect={false}
					onClose={onClose}
					crossOffset={crossOffset}
					// Layer above the page header (30) and below modal dialogs (50).
					style={{ zIndex: 40 }}
					triggerRef={triggerRef}
				>
					<DropdownTrigger>
						{onClose ? (
							<></>
						) : (
							<Button aria-label="Torrent actions" isDisabled={torrentHashes.length === 0} isIconOnly={true}>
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
							{crossSeedSource && (
								<DropdownItem
									key="cross-seed"
									closeOnSelect={true}
									startContent={<IconSearch aria-hidden={true} width={16} />}
									onPress={() =>
										setCrossSeedSearch({
											target: { kind: 'cross-seed', hash: crossSeedSource.hash },
											label: crossSeedSource.name,
										})
									}
								>
									Cross-seed search
								</DropdownItem>
							)}
						</DropdownSection>
						<DropdownItem
							key="export"
							download={`${selectedTorrent?.name}.torrent`}
							href={`${client}/api/v2/torrents/export?${new URLSearchParams({ hash: torrentHashes[0] ?? '' })}`}
							startContent={<IconFileDownload width={16} />}
						>
							Export
						</DropdownItem>
					</DropdownMenu>
				</Dropdown>
				{confirmed && <TorrentConfirmationDialog confirmation={confirmed} tags={tags} onClose={closeConfirmation} />}
				{crossSeedAvailable && crossSeedSearch && (
					<TrackerSearchDialog {...crossSeedSearch} onClose={() => setCrossSeedSearch(undefined)} />
				)}
			</>
		)
	}
)
