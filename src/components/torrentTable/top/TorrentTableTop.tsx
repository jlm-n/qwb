import { TorrentAddButton } from '@/components/TorrentAddButton'
import { TorrentStatusDropdown } from '@/components/TorrentStatusDropdown'
import { PageSearch } from '@/components/library/LibraryLayout'
import { TorrentContextMenu } from '@/components/torrentContextMenu/TorrentContextMenu'
import type { TorrentStatusCounts } from '@/components/torrentTable/torrentStatus'
import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { ButtonGroup, type Selection } from '@heroui/react'
import { IconArrowNarrowDown, IconArrowNarrowUp } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { memo } from 'react'
import { AppAndServerSettingsButton } from './AppAndServerSettingsButton.tsx'
import { CategoriesDropdown } from './CategoriesDropdown.tsx'
import { ShowBottomPanelButton } from './ShowBottomPanelButton.tsx'
import { TagsDropdown } from './TagsDropdown.tsx'
import { TorrentRefreshButtons } from './TorrentRefreshButtons.tsx'
import { TorrentSearchInput } from './TorrentSearchInput.tsx'
import { TrackerAlertsDropdown } from './TrackerAlertsDropdown.tsx'
import { TrackersDropdown } from './TrackersDropdown.tsx'

const SpeedDisplay = memo(({ speed, total, type }: { speed: number; total: number; type: 'download' | 'upload' }) => (
	<span className="flex text-default-400 text-small min-w-15">
		{type === 'download' ? <IconArrowNarrowDown /> : <IconArrowNarrowUp />}
		{`${prettyBytes(speed || 0)}/s (${prettyBytes(total || 0)})`}
	</span>
))

export function TorrentTableTop({
	autoRefreshEnabled,
	isRefreshing,
	onAutoRefreshChange,
	onIncrementalTorrentRefresh,
	onSearchFilterChange,
	onShowBottomPanelChange,
	onStatusFilterChange,
	onTrackerAlertFilterChange,
	onTrackerFilterChange,
	onTagFilterChange,
	onCategoryFilterChange,
	searchFilter,
	selectedTorrentHashes,
	serverDownloadSessionTotal,
	serverDownloadSpeed,
	serverUploadSessionTotal,
	serverUploadSpeed,
	showBottomPanel,
	statusCounts,
	statusFilter,
	trackerAlertCounts,
	trackerAlertFilter,
	trackerFilter,
	tagFilter,
	categoryFilter,
	trackers,
	categories,
	tags,
	torrents,
}: {
	autoRefreshEnabled: boolean
	isRefreshing: boolean
	onAutoRefreshChange: (autoRefreshEnabled: boolean) => void
	onIncrementalTorrentRefresh: () => void
	onSearchFilterChange: (searchFilter?: string) => void
	onShowBottomPanelChange: (showBottomPanel: boolean) => void
	onStatusFilterChange: (statusFilter: Selection) => void
	onTrackerAlertFilterChange: (filter: TrackerAlertFilter) => void
	onTrackerFilterChange: (trackerFilter: Selection) => void
	onTagFilterChange: (tagFilter: Selection) => void
	onCategoryFilterChange: (categoryFilter: Selection) => void
	searchFilter: string
	selectedTorrentHashes: string[]
	serverDownloadSessionTotal: number
	serverDownloadSpeed: number
	serverUploadSessionTotal: number
	serverUploadSpeed: number
	showBottomPanel: boolean
	statusCounts: TorrentStatusCounts
	statusFilter: Selection
	trackerAlertCounts: TrackerAlertCounts
	trackerAlertFilter: TrackerAlertFilter
	trackerFilter: Selection
	tagFilter: Selection
	categoryFilter: Selection
	trackers: Record<string, { total: number }>
	categories: Record<string, { total: number }>
	tags: Record<string, { total: number }>
	torrents: Map<string, QBittorrentTorrent>
}) {
	return (
		<div className="flex flex-col gap-4 p-3">
			<PageSearch>
				<div className="flex min-w-0 w-full flex-wrap items-center gap-2">
					<div className="min-w-0 flex-1 basis-40">
						<TorrentSearchInput searchFilter={searchFilter} onSearchFilterChange={onSearchFilterChange} />
					</div>
					<div className="flex max-w-full flex-wrap items-center gap-2">
						<AppAndServerSettingsButton />
						<ButtonGroup>
							<ShowBottomPanelButton showBottomPanel={showBottomPanel} onShowBottomPanelChange={onShowBottomPanelChange} />
							<TorrentRefreshButtons
								isRefreshing={isRefreshing}
								autoRefreshEnabled={autoRefreshEnabled}
								onIncrementalTorrentRefresh={onIncrementalTorrentRefresh}
								onAutoRefreshChange={onAutoRefreshChange}
							/>
						</ButtonGroup>
						<TorrentAddButton />
					</div>
				</div>
			</PageSearch>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="flex gap-2">
					<SpeedDisplay speed={serverDownloadSpeed} total={serverDownloadSessionTotal} type="download" />
					<SpeedDisplay speed={serverUploadSpeed} total={serverUploadSessionTotal} type="upload" />
				</span>
				<span className="flex gap-2 w-fit items-center">
					<TorrentContextMenu torrentHashes={selectedTorrentHashes} torrents={torrents} tags={Object.keys(tags)} />
					<ButtonGroup>
						<TorrentStatusDropdown counts={statusCounts} statusFilter={statusFilter} setStatusFilter={onStatusFilterChange} />
						<TrackersDropdown trackers={trackers} trackerFilter={trackerFilter} onTrackerFilterChange={onTrackerFilterChange} />
						<TrackerAlertsDropdown
							counts={trackerAlertCounts}
							filter={trackerAlertFilter}
							onFilterChange={onTrackerAlertFilterChange}
						/>
						<TagsDropdown tags={tags} tagsFilter={tagFilter} onTagsFilterChange={onTagFilterChange} />
						<CategoriesDropdown
							categories={categories}
							categoriesFilter={categoryFilter}
							onCategoriesFilterChange={onCategoryFilterChange}
						/>
					</ButtonGroup>
				</span>
			</div>
		</div>
	)
}
