import { Tab, Tabs } from '@heroui/react'
import { memo } from 'react'
import type { CopyTorrentCandidate } from './CopyTorrentSource.tsx'
import { TorrentDetailsFiles } from './TorrentDetailsFiles.tsx'
import { TorrentDetailsGeneral } from './TorrentDetailsGeneral.tsx'
import { TorrentDetailsPeers } from './TorrentDetailsPeers.tsx'
import { TorrentDetailsTracker } from './TorrentDetailsTracker.tsx'

interface TorrentDetailsProps {
	torrentHash?: string
	torrentComment?: string
	torrents?: Iterable<CopyTorrentCandidate>
}

export const TorrentDetails = memo(({ torrentHash, torrentComment, torrents }: TorrentDetailsProps) => (
	<Tabs
		aria-label="Torrent details"
		classNames={{
			tabWrapper: 'h-full min-h-0 min-w-0',
			base: 'mx-4 my-2 min-w-0 shrink-0',
			tabList: 'max-w-full shadow-lg',
			panel: 'min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-0',
		}}
		radius="full"
		placement="bottom"
		destroyInactiveTabPanel={true}
	>
		<Tab key="general" title="General">
			<TorrentDetailsGeneral torrentHash={torrentHash} />
		</Tab>
		<Tab key="trackers" title="Trackers">
			<TorrentDetailsTracker torrentHash={torrentHash} torrentComment={torrentComment} />
		</Tab>
		<Tab key="peers" title="Peers">
			<TorrentDetailsPeers torrentHash={torrentHash} />
		</Tab>
		<Tab key="content" title="Content">
			<TorrentDetailsFiles torrentHash={torrentHash} torrents={torrents} />
		</Tab>
	</Tabs>
))
