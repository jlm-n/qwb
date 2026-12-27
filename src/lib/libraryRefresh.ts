import type { LibraryRefreshSource, LibraryScanProgress } from '../types/library-inventory.ts'

export const libraryScanPhaseLabels: Record<LibraryScanProgress['phase'], string> = {
	discovering: 'Scanning library folders',
	'reading-torrents': 'Reading qBittorrent inventory',
	matching: 'Checking torrent files',
	saving: 'Saving inventory',
}

export function libraryRefreshPath(source: LibraryRefreshSource) {
	if (source === 'movies' || source === 'tvshows') {
		return `refresh/filesystem/${source}`
	}
	if (source === 'tmdb' || source === 'tvdb') {
		return `refresh/metadata/${source}`
	}
	return `refresh/${source}`
}

export function libraryScanCounts(progress: LibraryScanProgress | null | undefined) {
	const torrentsTotal = progress?.torrentsTotal ?? 0
	if (progress?.phase === 'reading-torrents' && torrentsTotal > 0) {
		return { current: progress.torrentsRead ?? 0, total: torrentsTotal, unit: 'torrents checked' }
	}
	if (progress?.phase === 'matching' && progress.torrentFilesTotal > 0) {
		return { current: progress.torrentFilesChecked, total: progress.torrentFilesTotal, unit: 'torrent files checked' }
	}
	if (progress?.phase === 'saving' && progress.filesToSave && progress.filesSaved !== undefined) {
		return { current: progress.filesSaved, total: progress.filesToSave, unit: 'files saved' }
	}
}

export function libraryScanDetail(progress: LibraryScanProgress | null | undefined, counts: ReturnType<typeof libraryScanCounts>) {
	if (counts) {
		return `${counts.current.toLocaleString()} of ${counts.total.toLocaleString()} ${counts.unit}`
	}
	if (progress && progress.phase !== 'reading-torrents') {
		return `${progress.filesFound.toLocaleString()} ${progress.filesFound === 1 ? 'file' : 'files'} found`
	}
}
