import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryTorrentLink } from '@/types/library-inventory'
import type { MediaEpisode } from '@/types/library-media'
import { Button, Progress } from '@heroui/react'
import { Link } from 'react-router-dom'
import { useLibraryCapabilities } from './LibraryLayout.tsx'
import type { MediaColumn } from './MediaTable.tsx'
import { TrackerSearchButton } from './TrackerSearchButton.tsx'
import { formatAirDate, localDateKey } from './mediaDates.ts'
import { LocalFileStatus, MediaTorrentStatusChip } from './mediaStatus.tsx'

export function episodeCode(episode: Pick<MediaEpisode, 'season' | 'number'>): string {
	return `S${String(episode.season).padStart(2, '0')}E${String(episode.number).padStart(2, '0')}`
}

export type EpisodeEvidenceTab = 'files' | 'torrents'

function TorrentEvidenceName({ torrent, sharedClient }: { torrent: LibraryTorrentLink; sharedClient: boolean }) {
	return sharedClient ? (
		<Link to={torrentDetailsPath(torrent.hash)} className="text-primary hover:underline">
			{torrent.name}
		</Link>
	) : (
		torrent.name
	)
}

function torrentEvidenceProgress(torrent: LibraryTorrentLink) {
	return torrent.priority === 0 ? 'Skipped' : `${Math.floor(torrent.progress * 100)}%`
}

function torrentLinkStatus({ priority, progress }: LibraryTorrentLink) {
	if (priority === 0) {
		return 'skipped'
	}
	if (progress === 1) {
		return 'complete'
	}
	return progress > 0 ? 'downloading' : 'queued'
}

export function TorrentLinkProgress({ torrent, stale }: { torrent: LibraryTorrentLink; stale?: boolean }) {
	const status = torrentLinkStatus(torrent)
	return (
		<span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
			<MediaTorrentStatusChip status={status} compact={true} stale={stale} />
			{status !== 'skipped' && <span>{torrentEvidenceProgress(torrent)}</span>}
		</span>
	)
}

function groupEpisodeTorrents(torrents: LibraryTorrentLink[]) {
	const groups = new Map<string, [LibraryTorrentLink, ...LibraryTorrentLink[]]>()
	for (const torrent of torrents) {
		const hash = torrent.hash.toLowerCase()
		const group = groups.get(hash)
		if (group) {
			group.push(torrent)
		} else {
			groups.set(hash, [torrent])
		}
	}
	return groups
}

export function EpisodeTorrentEvidence({
	torrents,
	stale,
	showProgress = false,
	label = 'Episode torrents',
}: { torrents: LibraryTorrentLink[]; stale?: boolean; showProgress?: boolean; label?: string }) {
	const { sharedClient } = useLibraryCapabilities()
	return (
		<ul aria-label={label} className="divide-y divide-divider">
			{[...groupEpisodeTorrents(torrents)].map(([hash, members]) => {
				const tracker = members.find((member) => member.tracker)?.tracker
				const stages = new Map(members.map((member) => [`${torrentLinkStatus(member)}:${torrentEvidenceProgress(member)}`, member]))
				return (
					<li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-small sm:flex-nowrap" key={hash}>
						<p
							className="min-w-0 flex-1 basis-full font-medium [overflow-wrap:anywhere] sm:basis-auto sm:truncate"
							title={members[0].name}
						>
							<TorrentEvidenceName torrent={members[0]} sharedClient={sharedClient} />
						</p>
						{tracker && <TrackerChip tracker={tracker} />}
						<div className="flex max-w-full items-center gap-2 overflow-x-auto text-default-600 sm:max-w-40 sm:shrink-0">
							{[...stages].map(([stage, member]) => (
								<div className="space-y-1" key={stage}>
									<TorrentLinkProgress torrent={member} stale={stale} />
									{showProgress && torrentLinkStatus(member) === 'downloading' && (
										<Progress
											aria-label={`${stale ? 'Last known file completion' : 'File completion'} for ${member.name}`}
											className="min-w-16"
											color={stale ? 'warning' : 'primary'}
											size="sm"
											value={Math.floor(member.progress * 100)}
										/>
									)}
								</div>
							))}
						</div>
					</li>
				)
			})}
		</ul>
	)
}

function EpisodeEvidenceButton({
	count,
	noun,
	episode,
	onPress,
}: { count: number; noun: 'file' | 'torrent'; episode: MediaEpisode; onPress: () => void }) {
	const label = `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
	return (
		<Button
			size="sm"
			variant="flat"
			className="h-6 min-w-fit whitespace-nowrap px-2"
			aria-haspopup="dialog"
			aria-label={`View ${label} for ${episodeCode(episode)}`}
			onPress={onPress}
		>
			{label}
		</Button>
	)
}

export function episodeColumns<Row extends MediaEpisode>(
	onViewEvidence: (episode: Row, tab: EpisodeEvidenceTab) => void,
	today = localDateKey()
): MediaColumn<Row>[] {
	return [
		{
			key: 'episode',
			label: 'Episode',
			rowHeader: true,
			sort: episodeCode,
			cell: (episode) => (
				<span className="font-medium">
					<span className="mr-2 whitespace-nowrap text-default-500">{episodeCode(episode)}</span>
					{episode.title}
				</span>
			),
		},
		{
			key: 'date',
			label: 'Air date',
			sort: (episode) => episode.airDate,
			cell: (episode) => <span className="whitespace-nowrap">{formatAirDate(episode.airDate)}</span>,
		},
		{
			key: 'local',
			label: 'Local file',
			sort: (episode) => episode.localStatus,
			cell: (episode) => {
				const badge = (
					<LocalFileStatus
						status={episode.localStatus}
						past={Boolean(episode.airDate && episode.airDate < today)}
						stale={episode.localEvidenceStale}
						compact={true}
					/>
				)
				if (episode.files.length === 0) {
					return badge
				}
				return (
					<div className="inline-flex items-center gap-1.5 whitespace-nowrap">
						{badge}
						<EpisodeEvidenceButton
							count={episode.files.length}
							noun="file"
							episode={episode}
							onPress={() => onViewEvidence(episode, 'files')}
						/>
					</div>
				)
			},
		},
		{
			key: 'torrent',
			label: 'Torrent',
			sort: (episode) => episode.torrentStatus,
			cell: (episode) => {
				const badge = <MediaTorrentStatusChip status={episode.torrentStatus} stale={episode.torrentEvidenceStale} compact={true} />
				if (episode.torrents.length === 0) {
					return badge
				}
				return (
					<div className="inline-flex items-center gap-1.5 whitespace-nowrap">
						{badge}
						<EpisodeEvidenceButton
							count={groupEpisodeTorrents(episode.torrents).size}
							noun="torrent"
							episode={episode}
							onPress={() => onViewEvidence(episode, 'torrents')}
						/>
					</div>
				)
			},
		},
	]
}

export function episodeSearchFields(episode: MediaEpisode): string[] {
	return [
		episodeCode(episode),
		`${episode.season}x${String(episode.number).padStart(2, '0')}`,
		episode.title,
		...(episode.aliases ?? []),
		episode.airDate ?? '',
		episode.localStatus,
		episode.torrentStatus,
	]
}

export function episodeTrackerColumn<Row extends MediaEpisode>(
	show: (row: Row) => { key: string; title: string },
	{ includePresent = false }: { includePresent?: boolean } = {}
): MediaColumn<Row> {
	return {
		key: 'search',
		label: 'Search',
		cell: (row) => {
			if (!includePresent && row.localStatus === 'present') {
				return null
			}
			const { key, title } = show(row)
			return (
				<TrackerSearchButton target={{ kind: 'episode', showKey: key, episodeId: row.id }} label={`${title} ${episodeCode(row)}`} />
			)
		},
	}
}
