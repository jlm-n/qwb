import type { LibraryRefreshSource } from '../types/library-inventory.ts'

export function libraryRefreshPath(source: LibraryRefreshSource) {
	if (source === 'movies' || source === 'tvshows') {
		return `refresh/filesystem/${source}`
	}
	if (source === 'tmdb' || source === 'tvdb') {
		return `refresh/metadata/${source}`
	}
	return `refresh/${source}`
}
