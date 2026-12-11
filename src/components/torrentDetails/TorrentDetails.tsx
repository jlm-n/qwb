import { Tab, Tabs } from '@heroui/react'
import { memo } from 'react'
import { TorrentDetailsFiles } from './TorrentDetailsFiles.tsx'
import { TorrentDetailsGeneral } from './TorrentDetailsGeneral.tsx'
import { TorrentDetailsPeers } from './TorrentDetailsPeers.tsx'
import { TorrentDetailsTracker } from './TorrentDetailsTracker.tsx'

export const TorrentDetails = memo(({ torrentHash, torrentComment }: { torrentHash?: string; torrentComment?: string }) => (
	<Tabs
		aria-label="Torrent details"
		classNames={{
			tabWrapper: 'h-full min-h-0 min-w-0',
			base: 'm-4 min-w-0 shrink-0',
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
			<TorrentDetailsFiles torrentHash={torrentHash} />
		</Tab>
	</Tabs>
))
