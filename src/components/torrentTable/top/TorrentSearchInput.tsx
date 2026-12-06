import { SearchInput } from '@/components/layout/SearchInput'
import { compileSearchPattern } from '@/lib/search'
import { memo } from 'react'

export const TorrentSearchInput = memo(
	({ searchFilter, onSearchFilterChange }: { searchFilter: string; onSearchFilterChange: (searchFilter?: string) => void }) => (
		<SearchInput
			label="Search torrents"
			placeholder="Search by name or hash"
			value={searchFilter}
			onChange={onSearchFilterChange}
			error={compileSearchPattern(searchFilter)?.error}
		/>
	)
)
