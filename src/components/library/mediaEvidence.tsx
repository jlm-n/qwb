import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { LibraryFile, LibraryTorrentLink } from '@/types/library-inventory'
import type { MediaEpisode } from '@/types/library-media'
import { Button } from '@heroui/react'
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

function LocalEvidence({ files }: { files: LibraryFile[] }) {
	return (
		<ul aria-label="Episode files" className="mt-1 flex min-w-0 flex-col gap-1 text-tiny text-default-600">
			{files.map((file) => (
				<li key={`${file.root}/${file.path}`} className="break-all">
					/{file.root}/{file.path}
					{file.stale ? ' (stale scan)' : ''}
				</li>
			))}
		</ul>
	)
}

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

export function TorrentEvidence({ torrents }: { torrents: LibraryTorrentLink[] }) {
	const { sharedClient } = useLibraryCapabilities()
	return (
		<ul className="mt-1 flex min-w-0 flex-col gap-1 text-tiny text-default-600">
			{torrents.map((torrent) => (
				<li key={`${torrent.hash}:${torrent.index}`} className="break-all">
					<TorrentEvidenceName torrent={torrent} sharedClient={sharedClient} />
					{' · '}
					{torrentEvidenceProgress(torrent)}
				</li>
			))}
		</ul>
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

export function EpisodeTorrentEvidence({ torrents }: { torrents: LibraryTorrentLink[] }) {
	const { sharedClient } = useLibraryCapabilities()
	return (
		<ul aria-label="Episode torrents" className="divide-y divide-divider">
			{[...groupEpisodeTorrents(torrents)].map(([hash, members]) => {
				const tracker = members.find((member) => member.tracker)?.tracker
				const progress = [...new Set(members.map(torrentEvidenceProgress))].join(' · ')
				return (
					<li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-small" key={hash}>
						<p className="min-w-0 flex-1 basis-full font-medium [overflow-wrap:anywhere] sm:basis-auto">
							<TorrentEvidenceName torrent={members[0]} sharedClient={sharedClient} />
						</p>
						{tracker && <TrackerChip tracker={tracker} />}
						<span className="tabular-nums text-default-600">{progress}</span>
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
	today = localDateKey(),
	onViewEvidence?: (episode: Row, tab: EpisodeEvidenceTab) => void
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
					/>
				)
				if (episode.files.length === 0) {
					return badge
				}
				if (onViewEvidence) {
					return (
						<div className="flex items-center gap-2">
							{badge}
							<EpisodeEvidenceButton
								count={episode.files.length}
								noun="file"
								episode={episode}
								onPress={() => onViewEvidence(episode, 'files')}
							/>
						</div>
					)
				}
				return (
					<details className="max-w-72">
						<summary className="cursor-pointer">{badge}</summary>
						<LocalEvidence files={episode.files} />
					</details>
				)
			},
		},
		{
			key: 'torrent',
			label: 'Torrent',
			sort: (episode) => episode.torrentStatus,
			cell: (episode) => {
				const badge = <MediaTorrentStatusChip status={episode.torrentStatus} stale={episode.torrentEvidenceStale} />
				if (episode.torrents.length === 0) {
					return badge
				}
				if (onViewEvidence) {
					return (
						<div className="flex items-center gap-2">
							{badge}
							<EpisodeEvidenceButton
								count={groupEpisodeTorrents(episode.torrents).size}
								noun="torrent"
								episode={episode}
								onPress={() => onViewEvidence(episode, 'torrents')}
							/>
						</div>
					)
				}
				return (
					<details className="max-w-72">
						<summary className="cursor-pointer">{badge}</summary>
						<TorrentEvidence torrents={episode.torrents} />
					</details>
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
