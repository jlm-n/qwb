import { SearchInput } from '@/components/layout/SearchInput'
import { compileSearchPattern } from '@/lib/search'
import { memo } from 'react'

export const TorrentSearchInput = memo(
	({ searchFilter, onSearchFilterChange }: { searchFilter: string; onSearchFilterChange: (searchFilter?: string) => void }) => (
		<SearchInput
			label="Search torrents"
			placeholder="Filter by name or hash"
			className="min-w-0 w-full"
			value={searchFilter}
			onChange={onSearchFilterChange}
			error={compileSearchPattern(searchFilter)?.error}
		/>
	)
)
