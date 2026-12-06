import { useLibraryMedia } from '@/api/libraryMedia'
import { LibraryTablePage, useLibraryCapabilities } from '@/components/library/LibraryLayout'
import { type MediaColumn, MediaTable } from '@/components/library/MediaTable'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import { MediaError } from '@/components/library/mediaStatus'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { CrossSeedSource, CrossSeedSourcesResponse } from '@/types/library-acquisition'
import { Button } from '@heroui/react'
import { IconSearch } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { useState } from 'react'
import { Link } from 'react-router-dom'

function SourceActions({
	source,
	canSearch,
	sharedClient,
	onSearch,
}: {
	source: CrossSeedSource
	canSearch: boolean
	sharedClient: boolean
	onSearch: (hash: string, label: string) => void
}) {
	const [selected, setSelected] = useState(source.hash)
	const copies = source.copies ?? [
		{ hash: source.hash, trackerHosts: source.trackerHosts },
		...(source.relatedHashes ?? []).map((hash) => ({ hash, trackerHosts: [] })),
	]
	const hash = copies.some(({ hash }) => hash === selected) ? selected : source.hash
	return (
		<div className="flex min-w-48 flex-col items-start gap-2">
			{copies.length > 1 && (
				<select
					aria-label={`Source copy for ${source.name}`}
					value={hash}
					className="w-full max-w-64 rounded-small border border-divider bg-content1 px-2 py-1"
					onChange={(event) => setSelected(event.target.value)}
				>
					{copies.map((copy) => (
						<option key={copy.hash} value={copy.hash}>
							{copy.trackerHosts.length > 0 ? `${copy.trackerHosts.join(', ')} · ` : ''}
							{copy.hash.slice(0, 12)}
						</option>
					))}
				</select>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{canSearch && (
					<Button
						size="sm"
						variant="flat"
						aria-label={`Find candidates for ${source.name}`}
						startContent={<IconSearch aria-hidden={true} size={16} />}
						onPress={() => onSearch(hash, source.name)}
					>
						Find candidates
					</Button>
				)}
				{sharedClient && (
					<Link className="text-primary hover:underline" to={torrentDetailsPath(hash)}>
						View in Torrents
					</Link>
				)}
			</div>
		</div>
	)
}

export function LibraryCrossSeedPage() {
	const { data, error, loading } = useLibraryMedia<CrossSeedSourcesResponse>('cross-seed-sources', 0, 45_000)
	const { sharedClient } = useLibraryCapabilities()
	const [search, setSearch] = useState<{ target: { kind: 'cross-seed'; hash: string }; label: string }>()
	const trackers = data?.trackers ?? []
	const columns: MediaColumn<CrossSeedSource>[] = [
		{
			key: 'name',
			label: 'Completed torrent',
			rowHeader: true,
			sort: (source) => source.name,
			cell: (source) => <span className="font-medium">{source.name}</span>,
		},
		{
			key: 'trackers',
			label: 'Current trackers',
			sort: (source) => source.trackerHosts.join(', '),
			cell: ({ trackerHosts }) =>
				trackerHosts.length > 0 ? (
					<div className="flex flex-wrap gap-1">
						{trackerHosts.map((tracker) => (
							<TrackerChip key={tracker} tracker={tracker} />
						))}
					</div>
				) : (
					'—'
				),
		},
		{
			key: 'copies',
			label: 'Copies',
			sort: (source) => 1 + (source.relatedHashes?.length ?? 0),
			cell: (source) => 1 + (source.relatedHashes?.length ?? 0),
		},
		{
			key: 'size',
			label: 'Size',
			sort: (source) => source.size,
			cell: (source) => (source.size === null ? '—' : prettyBytes(source.size)),
		},
		{
			key: 'source',
			label: 'Source copy',
			cell: (source) => (
				<SourceActions
					source={source}
					canSearch={trackers.length > 0}
					sharedClient={sharedClient}
					onSearch={(hash, label) => setSearch({ target: { kind: 'cross-seed', hash }, label })}
				/>
			),
		},
	]

	return (
		<LibraryTablePage label="Cross-seed search">
			{trackers.length > 0 && (
				<p className="text-small text-default-600">
					Find matching releases on {trackers.join(', ')} and seed from the files already on disk.
				</p>
			)}
			<MediaError message={error} />
			{data && trackers.length === 0 && (
				<p className="text-small text-warning-700">Configure tracker credentials on the server to find cross-seed candidates.</p>
			)}
			<MediaTable
				fillViewport={true}
				tableId="cross-seed"
				label="Completed torrents"
				columns={columns}
				rows={data?.sources ?? []}
				rowKey={(source) => source.hash}
				pageSearch={true}
				searchLabel="Search completed torrents"
				searchFields={(source) => [source.name, source.hash, ...(source.relatedHashes ?? []), ...source.trackerHosts]}
				initialSort={{ column: 'name', direction: 'ascending' }}
				loading={loading}
				emptyContent={error ? 'Completed torrents unavailable.' : 'No completed torrents found.'}
			/>
			{search && <TrackerSearchDialog {...search} onClose={() => setSearch(undefined)} />}
		</LibraryTablePage>
	)
}
