import { TorrentAddButton } from '@/components/TorrentAddButton'
import { TorrentStatusDropdown } from '@/components/TorrentStatusDropdown'
import { TorrentContextMenu } from '@/components/torrentContextMenu/TorrentContextMenu'
import type { TorrentStatusCounts } from '@/components/torrentTable/torrentStatus'
import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import type { QBittorrentTorrentState } from '@/types/QBittorrentTorrentState'
import { Button, ButtonGroup, type Selection } from '@heroui/react'
import { IconAdjustmentsHorizontal } from '@tabler/icons-react'
import { type ReactNode, useId, useState } from 'react'
import { CategoriesDropdown } from './CategoriesDropdown.tsx'
import { TagsDropdown } from './TagsDropdown.tsx'
import { TorrentInspectorButton } from './TorrentInspectorButton.tsx'
import { TorrentRefreshButtons } from './TorrentRefreshButtons.tsx'
import { TorrentSearchInput } from './TorrentSearchInput.tsx'
import { TrackerAlertsDropdown } from './TrackerAlertsDropdown.tsx'
import { TrackersDropdown } from './TrackersDropdown.tsx'

const quickStates: { label: string; states: ('all' | QBittorrentTorrentState)[] }[] = [
	{ label: 'All', states: ['all'] },
	{ label: 'Seeding', states: ['uploading', 'stalledUP', 'forcedUP'] },
	{ label: 'Downloading', states: ['downloading', 'stalledDL', 'forcedDL', 'metaDL'] },
	{ label: 'Error', states: ['error', 'missingFiles'] },
]

function QuickTorrentFilters({
	counts,
	selected,
	onChange,
}: { counts: TorrentStatusCounts; selected: Selection; onChange: (selection: Selection) => void }) {
	const active = selected === 'all' ? new Set(['all']) : selected
	return (
		<fieldset className="qwb-torrent-facets">
			<legend className="sr-only">Quick status filters</legend>
			{quickStates.map(({ label, states }) => {
				const pressed = active.size === states.length && states.every((state) => active.has(state))
				const count = states.reduce((sum, state) => sum + (counts[state] ?? 0), 0)
				return (
					<Button
						key={label}
						size="sm"
						className="qwb-torrent-control"
						aria-pressed={pressed}
						onPress={() => onChange(new Set(states))}
					>
						{label} {count}
					</Button>
				)
			})}
		</fieldset>
	)
}

export function TorrentTableTop({
	autoRefreshEnabled,
	isRefreshing,
	onAutoRefreshChange,
	onIncrementalTorrentRefresh,
	onSearchFilterChange,
	onShowInspectorChange,
	onStatusFilterChange,
	onTrackerAlertFilterChange,
	onTrackerFilterChange,
	onTagFilterChange,
	onCategoryFilterChange,
	searchFilter,
	selectedTorrentHashes,
	showInspector,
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
	listControls,
}: {
	autoRefreshEnabled: boolean
	isRefreshing: boolean
	onAutoRefreshChange: (autoRefreshEnabled: boolean) => void
	onIncrementalTorrentRefresh: () => void
	onSearchFilterChange: (searchFilter?: string) => void
	onShowInspectorChange: (showInspector: boolean) => void
	onStatusFilterChange: (statusFilter: Selection) => void
	onTrackerAlertFilterChange: (filter: TrackerAlertFilter) => void
	onTrackerFilterChange: (trackerFilter: Selection) => void
	onTagFilterChange: (tagFilter: Selection) => void
	onCategoryFilterChange: (categoryFilter: Selection) => void
	searchFilter: string
	selectedTorrentHashes: string[]
	showInspector: boolean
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
	listControls?: ReactNode
}) {
	const [showFilters, setShowFilters] = useState(false)
	const filtersId = useId()
	return (
		<div className="qwb-torrent-top">
			<div className="qwb-torrent-heading">
				<h1>Torrents</h1>
				<TorrentAddButton />
			</div>
			<div className="qwb-torrent-toolbar">
				<TorrentSearchInput searchFilter={searchFilter} onSearchFilterChange={onSearchFilterChange} />
				<div className="qwb-torrent-actions">
					<Button
						className="qwb-torrent-control"
						aria-expanded={showFilters}
						aria-controls={filtersId}
						startContent={<IconAdjustmentsHorizontal size={17} aria-hidden={true} />}
						onPress={() => setShowFilters((visible) => !visible)}
					>
						Filters
					</Button>
					{listControls}
					<span className="hidden min-[1024px]:inline-flex">
						<TorrentInspectorButton showInspector={showInspector} onShowInspectorChange={onShowInspectorChange} />
					</span>
					{selectedTorrentHashes.length > 0 && (
						<TorrentContextMenu torrentHashes={selectedTorrentHashes} torrents={torrents} tags={Object.keys(tags)} />
					)}
				</div>
			</div>
			<div id={filtersId} hidden={!showFilters} className="qwb-torrent-filter-panel">
				<div className="flex min-w-0 flex-wrap gap-2">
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
				</div>
				<ButtonGroup className="qwb-control-group shrink-0">
					<TorrentRefreshButtons
						isRefreshing={isRefreshing}
						autoRefreshEnabled={autoRefreshEnabled}
						onIncrementalTorrentRefresh={onIncrementalTorrentRefresh}
						onAutoRefreshChange={onAutoRefreshChange}
					/>
				</ButtonGroup>
			</div>
			<QuickTorrentFilters counts={statusCounts} selected={statusFilter} onChange={onStatusFilterChange} />
		</div>
	)
}
