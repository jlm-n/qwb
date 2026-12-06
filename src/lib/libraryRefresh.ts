import type { LibraryRefreshSource } from '../types/library-inventory.ts'

export function libraryRefreshPath(source: LibraryRefreshSource) {
	return source === 'movies' || source === 'tvshows' ? `refresh/filesystem/${source}` : `refresh/${source}`
}
