import { SearchInput } from '@/components/layout/SearchInput'
import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import { indexedFileSize } from '@/lib/libraryFileSize'
import type { MediaEpisode, MediaTitleDetail } from '@/types/library-media'
import { Button } from '@heroui/react'
import prettyBytes from 'pretty-bytes'
import { useMemo, useState } from 'react'
import { EpisodeFilesDrawer } from './EpisodeFilesDrawer.tsx'
import { PageSearch } from './LibraryLayout.tsx'
import { type MediaColumn, MediaTable, compileMediaSearch, filterMediaRows } from './MediaTable.tsx'
import { ScopedMediaInfoProgress, type ScopedMediaInfoRefresh } from './ScopedMediaInfoRefresh.tsx'
import { TrackerSearchButton } from './TrackerSearchButton.tsx'
import { type EpisodeEvidenceTab, episodeColumns, episodeSearchFields, episodeTrackerColumn } from './mediaEvidence.tsx'
import { type MediaAvailability, MediaAvailabilityFilter, isMediaAvailability, matchesAvailability } from './mediaStatus.tsx'

function episodeFileSize(episode: MediaEpisode) {
	return indexedFileSize(episode.files)
}

const episodeSizeColumn: MediaColumn<MediaEpisode> = {
	key: 'size',
	label: 'Size',
	sort: episodeFileSize,
	cell: (episode) => <span className="tabular-nums">{prettyBytes(episodeFileSize(episode))}</span>,
}

function SeasonFileSize({ episodes }: { episodes: MediaEpisode[] }) {
	return (
		<span className="whitespace-nowrap text-small font-normal tabular-nums text-default-600">
			<span className="sr-only">Total file size </span>
			{prettyBytes(indexedFileSize(episodes.flatMap(({ files }) => files)))}
		</span>
	)
}

export function SeasonEpisodeTables({
	detail,
	canSearch,
	mediaInfo,
	onFilesDeleted,
	onMediaInfoSaved,
}: {
	detail: MediaTitleDetail
	canSearch: boolean
	mediaInfo?: ScopedMediaInfoRefresh
	onFilesDeleted?: () => void
	onMediaInfoSaved?: () => void
}) {
	const filterId = `show-${detail.title.key}-episodes`
	const [viewed, setViewed] = useState<{ episodeId: number; tab: EpisodeEvidenceTab }>()
	const [search, setSearch] = useLibraryTablePreference(filterId, 'search', '', (value): value is string => typeof value === 'string')
	const [availability, setAvailability] = useLibraryTablePreference<MediaAvailability>(
		filterId,
		'availability',
		'all',
		isMediaAvailability
	)
	const { matches, error } = useMemo(() => compileMediaSearch(search), [search])
	if (detail.episodes.length === 0) {
		return (
			<p className="text-small text-default-600">
				{detail.title.metadata ? 'No episodes found.' : 'Match a TVDB series to list episodes.'}
			</p>
		)
	}

	const { key: showKey, title, metadata } = detail.title
	const searchEnabled = canSearch && Boolean(metadata)
	const columns = episodeColumns<MediaEpisode>(undefined, (episode, tab) => setViewed({ episodeId: episode.id, tab }))
	columns.push(episodeSizeColumn)
	if (searchEnabled) {
		columns.push(episodeTrackerColumn(() => detail.title, { includePresent: true }))
	}
	const seasons = new Map<number, MediaEpisode[]>()
	for (const episode of detail.episodes) {
		const entries = seasons.get(episode.season) ?? []
		entries.push(episode)
		seasons.set(episode.season, entries)
	}
	const regularSeasons = [...seasons].filter(([number]) => number > 0).sort(([a], [b]) => a - b)
	const specials = seasons.get(0)
	const viewedEpisode = detail.episodes.find(({ id }) => id === viewed?.episodeId)
	const episodeJobId = mediaInfo?.job?.scope.episodeId
	const drawerHasJob = episodeJobId !== undefined && episodeJobId === viewedEpisode?.id
	const jobSeason = mediaInfo?.job?.scope.season ?? detail.episodes.find(({ id }) => id === episodeJobId)?.season

	function seasonActions(season: number, label: string) {
		return (
			<div className="flex flex-wrap items-center gap-2">
				{mediaInfo && (
					<Button
						size="sm"
						variant="flat"
						aria-label={`Scan MediaInfo for ${label}`}
						isDisabled={mediaInfo.pending}
						onPress={() => mediaInfo.start({ showKey, season }, `${title} · ${label}`)}
					>
						Scan MediaInfo
					</Button>
				)}
				{searchEnabled && <TrackerSearchButton target={{ kind: 'season', showKey, season }} label={`${title} ${label}`} />}
			</div>
		)
	}

	function seasonProgress(season: number) {
		return !drawerHasJob && jobSeason === season ? <ScopedMediaInfoProgress job={mediaInfo?.job} /> : null
	}

	function seasonTable(number: number, label: string, episodes: MediaEpisode[]) {
		const tableId = `show-${showKey}-season-${number}`
		const available = episodes.filter((episode) => matchesAvailability(episode, availability))
		return (
			<MediaTable
				tableId={tableId}
				paginate={false}
				label={label}
				columns={columns}
				fillColumn="episode"
				rows={filterMediaRows(available, matches, episodeSearchFields)}
				rowKey={(episode) => episode.id}
				initialSort={{ column: 'episode', direction: 'ascending' }}
				emptyContent={error ? null : 'No episodes match the current filters.'}
			/>
		)
	}

	return (
		<section aria-label="Episodes" className="flex min-w-0 flex-col gap-5">
			<PageSearch>
				<SearchInput label="Search episodes" value={search} error={error} onChange={setSearch} />
			</PageSearch>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<MediaAvailabilityFilter value={availability} onChange={setAvailability} />
			</div>
			{regularSeasons.map(([number, episodes]) => {
				const label = `Season ${number}`
				return (
					<section className="flex min-w-0 flex-col gap-2" key={number}>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex items-baseline gap-3">
								<h2 className="text-lg font-semibold">{label}</h2>
								<SeasonFileSize episodes={episodes} />
							</div>
							{seasonActions(number, label)}
						</div>
						{seasonProgress(number)}
						{seasonTable(number, label, episodes)}
					</section>
				)
			})}
			{specials && (
				<>
					{seasonProgress(0)}
					<details className="min-w-0 rounded-medium border border-divider">
						<summary className="cursor-pointer rounded-medium px-3 py-2 text-lg font-semibold focus-visible:outline focus-visible:outline-focus">
							<h2 className="inline">Specials</h2>
							<span className="ml-3">
								<SeasonFileSize episodes={specials} />
							</span>
						</summary>
						<div className="flex flex-col gap-2 px-3 pb-3">
							{(mediaInfo || searchEnabled) && <div className="flex justify-end">{seasonActions(0, 'Specials')}</div>}
							{seasonTable(0, 'Specials', specials)}
						</div>
					</details>
				</>
			)}
			{viewedEpisode && viewed && (
				<EpisodeFilesDrawer
					key={viewedEpisode.id}
					episode={viewedEpisode}
					showTitle={title}
					initialTab={viewed.tab}
					mediaInfo={mediaInfo}
					showKey={showKey}
					onClose={() => setViewed(undefined)}
					onFilesDeleted={onFilesDeleted}
					onMediaInfoSaved={onMediaInfoSaved}
				/>
			)}
		</section>
	)
}
