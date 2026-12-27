import { useLibraryMedia } from '@/api/libraryMedia'
import { EpisodeFiles } from '@/components/library/EpisodeFilesDrawer'
import { FolderDeleteDialog } from '@/components/library/FolderDeleteDialog'
import { useLibraryCapabilities, useLibraryRefreshes } from '@/components/library/LibraryLayout'
import { MediaDetailHero, MediaDetailLayout } from '@/components/library/MediaDetailsHeader'
import { MediaPoster } from '@/components/library/MediaPoster'
import { ScopedMediaInfoProgress, useScopedMediaInfoRefresh } from '@/components/library/ScopedMediaInfoRefresh'
import { TrackerSearchButton } from '@/components/library/TrackerSearchButton'
import { formatAirDate, localDateKey } from '@/components/library/mediaDates'
import { EpisodeTorrentEvidence, episodeCode } from '@/components/library/mediaEvidence'
import { LocalFileStatus, MediaError, MediaTorrentStatusChip } from '@/components/library/mediaStatus'
import { indexedFileSize } from '@/lib/libraryFileSize'
import { episodeDetailsPath, episodeOverviewPath } from '@/lib/mediaLinks'
import type { LibraryFile } from '@/types/library-inventory'
import type { MediaEpisode, MediaTitleDetail } from '@/types/library-media'
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Spinner } from '@heroui/react'
import { IconArrowLeft, IconCalendar, IconChevronDown, IconDeviceTv, IconFileInfo } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

const episodeIdPattern = /^[1-9]\d*$/

function SeasonNavigation({ detail, episode }: { detail: MediaTitleDetail; episode: MediaEpisode }) {
	const season = detail.episodes.filter(({ season }) => season === episode.season).sort((a, b) => a.number - b.number || a.id - b.id)
	const position = season.findIndex(({ id }) => id === episode.id)
	const nearby = [season[position - 1], season[position + 1]].filter(Boolean)

	if (nearby.length === 0) {
		return null
	}
	return (
		<nav className="qwb-detail-section" aria-label="More episodes in this season">
			<h2>{episode.season === 0 ? 'Specials' : `Season ${episode.season}`}</h2>
			<ul className="qwb-episode-nearby">
				{nearby.map((item) => (
					<li className="qwb-episode-evidence" key={item.id}>
						<Link
							to={episodeOverviewPath(detail.title.key, item.id)}
							className="qwb-episode-link block"
							aria-label={`${episodeCode(item)} ${item.title}`}
						>
							<span className="block text-tiny font-medium text-default-600">{episodeCode(item)}</span>
							<span className="font-medium [overflow-wrap:anywhere]">{item.title}</span>
						</Link>
					</li>
				))}
			</ul>
		</nav>
	)
}

function EpisodeActions({
	showPath,
	calendarPath,
	scan,
	scanning,
}: { showPath: string; calendarPath: string; scan?: () => void; scanning: boolean }) {
	const navigate = useNavigate()
	const items = [
		{ key: 'season', title: 'View season', icon: IconDeviceTv, action: () => navigate(showPath) },
		{ key: 'calendar', title: 'Open calendar', icon: IconCalendar, action: () => navigate(calendarPath) },
	]
	if (scan) {
		items.push({ key: 'scan', title: scanning ? 'Scanning MediaInfo…' : 'Scan MediaInfo', icon: IconFileInfo, action: scan })
	}
	return (
		<Dropdown placement="bottom-start" classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					size="sm"
					variant="flat"
					className="qwb-glass-control max-sm:min-h-11"
					aria-label="More episode actions"
					endContent={<IconChevronDown size={16} aria-hidden={true} />}
				>
					Actions
				</Button>
			</DropdownTrigger>
			<DropdownMenu aria-label="More episode actions" items={items} disabledKeys={scanning ? ['scan'] : []}>
				{({ key, title, icon: Icon, action }) => (
					<DropdownItem key={key} startContent={<Icon size={16} aria-hidden={true} />} onPress={action}>
						{title}
					</DropdownItem>
				)}
			</DropdownMenu>
		</Dropdown>
	)
}

function EpisodeOverview({ detail, episode, onChanged }: { detail: MediaTitleDetail; episode: MediaEpisode; onChanged: () => void }) {
	const { title: show } = detail
	const capabilities = useLibraryCapabilities()
	const mediaInfo = useScopedMediaInfoRefresh(onChanged)
	const [fileToDelete, setFileToDelete] = useState<LibraryFile>()
	const code = episodeCode(episode)
	const showPath = episodeDetailsPath(show.key, episode.id)
	const poster = show.metadata?.posterUrl
	const hasFiles = episode.files.length > 0
	const canSearch = Boolean(show.metadata) && (!capabilities.status || capabilities.trackers)
	const calendarDate = episode.airDate ? `?${new URLSearchParams({ date: episode.airDate })}` : ''

	return (
		<MediaDetailLayout
			inspector={
				<MediaDetailHero
					artwork={poster}
					poster={<MediaPoster kind="show" size="large" url={poster} alt={`${show.title} poster`} />}
					breadcrumb={
						<Link className="inline-flex items-center gap-1.5 text-small hover:underline" to={showPath}>
							<IconArrowLeft size={16} aria-hidden={true} />
							{show.title}
						</Link>
					}
					title={episode.title}
					summary={
						<>
							<span className="qwb-detail-caption tabular-nums">{code}</span>
							<LocalFileStatus
								status={episode.localStatus}
								past={Boolean(episode.airDate && episode.airDate < localDateKey())}
								stale={episode.localEvidenceStale}
							/>
							<MediaTorrentStatusChip status={episode.torrentStatus} stale={episode.torrentEvidenceStale} />
						</>
					}
					facts={
						<dl className="qwb-detail-facts">
							<div>
								<dt>Air date</dt>
								<dd>
									{episode.airDate ? (
										<time dateTime={episode.airDate}>{formatAirDate(episode.airDate)}</time>
									) : (
										formatAirDate(null)
									)}
								</dd>
							</div>
							<div>
								<dt>Total file size</dt>
								<dd>{prettyBytes(indexedFileSize(episode.files))}</dd>
							</div>
						</dl>
					}
					actionLabel="Episode actions"
					actions={
						<>
							{canSearch && (
								<TrackerSearchButton
									target={{ kind: 'episode', showKey: show.key, episodeId: episode.id }}
									label={`${show.title} ${code}`}
									className="qwb-media-accent max-sm:min-h-11"
								/>
							)}
							<EpisodeActions
								showPath={showPath}
								calendarPath={`/library/calendar${calendarDate}`}
								scanning={mediaInfo.pending}
								scan={
									hasFiles
										? () => mediaInfo.start({ showKey: show.key, episodeId: episode.id }, `${show.title} · ${code}`)
										: undefined
								}
							/>
						</>
					}
				/>
			}
		>
			<div className="qwb-episode-evidence-grid">
				<ScopedMediaInfoProgress job={mediaInfo.job} />
				<section className="qwb-detail-section qwb-episode-evidence" aria-labelledby="episode-files">
					<h2 id="episode-files">Files</h2>
					<EpisodeFiles episode={episode} onDelete={setFileToDelete} onMediaInfoSaved={onChanged} />
				</section>
				<section className="qwb-detail-section qwb-episode-evidence" aria-labelledby="episode-torrents">
					<h2 id="episode-torrents">Linked torrents</h2>
					{episode.torrents.length > 0 ? (
						<EpisodeTorrentEvidence torrents={episode.torrents} stale={episode.torrentEvidenceStale} showProgress={true} />
					) : (
						<p className="py-2 text-small text-default-600">No linked torrents for this episode.</p>
					)}
				</section>
				<SeasonNavigation detail={detail} episode={episode} />
			</div>
			{fileToDelete && (
				<FolderDeleteDialog
					target={{ kind: 'file', root: fileToDelete.root, path: fileToDelete.path }}
					onClose={() => setFileToDelete(undefined)}
					onDeleted={(deleted) => {
						if (deleted > 0) {
							onChanged()
						}
					}}
				/>
			)}
		</MediaDetailLayout>
	)
}

export function LibraryEpisodePage() {
	const { key, episodeId } = useParams()
	const { revision: libraryRevision } = useLibraryRefreshes()
	const [revision, setRevision] = useState(0)
	const path = key && episodeId && episodeIdPattern.test(episodeId) ? `titles/${encodeURIComponent(key)}` : null
	const { data, error, loading } = useLibraryMedia<MediaTitleDetail>(path, revision + libraryRevision)
	const episode = data?.title.kind === 'show' ? data.episodes.find(({ id }) => String(id) === episodeId) : undefined
	return (
		<section className="qwb-detail-page" aria-label="Episode overview">
			<MediaError message={error} />
			{loading && <Spinner aria-label="Loading episode" className="self-center py-4" />}
			{data && episode && (
				<EpisodeOverview
					key={`${data.title.key}:${episode.id}`}
					detail={data}
					episode={episode}
					onChanged={() => setRevision((n) => n + 1)}
				/>
			)}
			{!(loading || episode || error) && (
				<>
					<h1 className="text-xl font-semibold">Episode unavailable</h1>
					<p className="text-small text-default-600">This episode is unavailable in the current TVDB match.</p>
					<Link
						className="text-small text-primary hover:underline"
						to={key ? `/library/tv/${encodeURIComponent(key)}` : '/library/tv'}
					>
						{key ? 'Back to TV show' : 'Back to TV Shows'}
					</Link>
				</>
			)}
		</section>
	)
}
