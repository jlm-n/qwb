import { normalizeForSearch } from '@/components/torrentTable/normalizeTorrentName'
import { TrackerChip } from '@/components/trackerChips/TrackerChip'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { Autocomplete, AutocompleteItem } from '@heroui/react'
import { useMemo } from 'react'

export type CopyTorrentCandidate = Pick<QBittorrentTorrent, 'hash' | 'name'> &
	Partial<Pick<QBittorrentTorrent, 'tracker' | 'save_path' | 'has_metadata'>>

interface CopyTorrentSourceProps {
	torrents?: Iterable<CopyTorrentCandidate>
	torrentHash?: string
	sourceHash?: string
	onSourceChange: (hash: string | undefined) => void
	isDisabled?: boolean
}

const torrentNameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function trackerHostname(tracker: string | undefined) {
	try {
		return tracker ? new URL(tracker).hostname : undefined
	} catch {
		return undefined
	}
}

function matchesSearch(label: string, search: string) {
	return normalizeForSearch(label).includes(normalizeForSearch(search.trim()))
}

export function CopyTorrentSource({ torrents, torrentHash, sourceHash, onSourceChange, isDisabled }: CopyTorrentSourceProps) {
	const options = useMemo(
		() =>
			Array.from(torrents ?? [])
				.filter(({ hash, has_metadata }) => hash !== torrentHash && has_metadata !== false)
				.map(({ hash, name, tracker, save_path }) => ({ hash, name, tracker: trackerHostname(tracker), path: save_path }))
				.sort((left, right) => torrentNameOrder.compare(left.name, right.name) || left.hash.localeCompare(right.hash)),
		[torrents, torrentHash]
	)

	return (
		<Autocomplete
			label="Source torrent"
			placeholder="Search torrents"
			defaultItems={options}
			defaultFilter={matchesSearch}
			selectedKey={sourceHash ?? null}
			onSelectionChange={(key) => onSourceChange(key === null ? undefined : String(key))}
			isDisabled={isDisabled}
			itemHeight={48}
			inputProps={{ classNames: { inputWrapper: 'qwb-glass-control' } }}
			popoverProps={{ classNames: { content: 'qwb-glass-menu' } }}
			listboxProps={{ emptyContent: options.length > 0 ? 'No matching torrents.' : 'No other torrents with files.' }}
		>
			{({ hash, name, tracker, path }) => (
				<AutocompleteItem
					key={hash}
					textValue={tracker ? `${name} (${tracker})` : name}
					description={path}
					endContent={tracker && <TrackerChip tracker={tracker} />}
					classNames={{ wrapper: 'min-w-0', title: 'w-full truncate', description: 'w-full truncate' }}
				>
					<span title={name}>{name}</span>
				</AutocompleteItem>
			)}
		</Autocomplete>
	)
}
