import { TorrentAddButton } from '@/components/TorrentAddButton'
import { TorrentStatusDropdown } from '@/components/TorrentStatusDropdown'
import { TorrentContextMenu } from '@/components/torrentContextMenu/TorrentContextMenu'
import type { TorrentStatusCounts } from '@/components/torrentTable/torrentStatus'
import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { ButtonGroup, type Selection } from '@heroui/react'
import type { ReactNode } from 'react'
import { CategoriesDropdown } from './CategoriesDropdown.tsx'
import { ShowBottomPanelButton } from './ShowBottomPanelButton.tsx'
import { TagsDropdown } from './TagsDropdown.tsx'
import { TorrentRefreshButtons } from './TorrentRefreshButtons.tsx'
import { TorrentSearchInput } from './TorrentSearchInput.tsx'
import { TrackerAlertsDropdown } from './TrackerAlertsDropdown.tsx'
import { TrackersDropdown } from './TrackersDropdown.tsx'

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
	mobileControls,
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
	mobileControls?: ReactNode
}) {
	return (
		<div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 p-3">
			<div className="min-w-0 flex-1 basis-40 max-sm:basis-full">
				<TorrentSearchInput searchFilter={searchFilter} onSearchFilterChange={onSearchFilterChange} />
			</div>
			<div className="flex min-w-0 max-w-full items-start gap-2">
				<TorrentContextMenu torrentHashes={selectedTorrentHashes} torrents={torrents} tags={Object.keys(tags)} />
				<ButtonGroup className="qwb-control-group min-w-0 flex-wrap gap-y-1.5 max-sm:gap-1.5">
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
			</div>
			<div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
				{mobileControls}
				<ButtonGroup className="qwb-control-group">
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
	)
}
