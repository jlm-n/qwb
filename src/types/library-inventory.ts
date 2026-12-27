import type { MediaInfoRefreshStatus, MediaInfoTags } from './media-info.ts'

export type LibraryRootId = 'tvshows' | 'movies'
export type LibraryAssociation = 'linked' | 'unassociated' | 'unknown'
export type LibraryFolderAssociation = LibraryAssociation | 'mixed'
export type LibraryFileType = 'video' | 'subtitle' | 'other'
export type LibraryFileSort = 'path' | 'size' | 'modified' | 'association'
type SharedLibraryRefreshSource = 'filesystem' | 'torrents' | 'metadata'
type ScopedLibraryRefreshSource = LibraryRootId | 'tmdb' | 'tvdb' | 'mediainfo'
export type LibraryRefreshSource = SharedLibraryRefreshSource | ScopedLibraryRefreshSource

export interface LibraryRefreshStatus {
	running: boolean
	lastRefreshedAt: string | null
	stale: boolean
	error: string | null
	progress?: LibraryScanProgress
	metadataProgress?: { processed: number; total: number; failed: number }
}

export interface LibraryFileFilters {
	association: LibraryAssociation | 'all'
	root: LibraryRootId | 'all'
	type: LibraryFileType | 'all'
	q: string
	sort: LibraryFileSort
	direction: 'asc' | 'desc'
}

export type LibraryFolderFilters = Omit<LibraryFileFilters, 'association'> & { association: LibraryFolderAssociation | 'all' }

export interface LibraryTorrentLink {
	hash: string
	name: string
	tracker?: string
	index: number
	progress: number
	priority: number
	evidence: 'path' | 'hardlink'
}

export interface LibraryFile {
	root: LibraryRootId
	path: string
	size: number
	modifiedAt: string
	association: LibraryAssociation
	stale: boolean
	torrents: LibraryTorrentLink[]
	incompleteEvidence?: boolean
	mediaInfo?: MediaInfoTags
}

export interface LibraryScanProgress {
	phase: 'discovering' | 'reading-torrents' | 'matching' | 'saving'
	filesFound: number
	torrentsRead?: number
	torrentsTotal?: number
	torrentFilesChecked: number
	torrentFilesTotal: number
	filesSaved?: number
	filesToSave?: number
}

export interface LibraryStatus {
	scanning: boolean
	mediainfo?: MediaInfoRefreshStatus
	refreshes?: Record<SharedLibraryRefreshSource, LibraryRefreshStatus> & Partial<Record<ScopedLibraryRefreshSource, LibraryRefreshStatus>>
	crossSeedAvailable?: boolean
	trackerSearchAvailable?: boolean
	providers?: { tmdb: boolean; tvdb: boolean }
	progress?: LibraryScanProgress | null
	lastScanAt: string | null
	roots: Array<{
		id: LibraryRootId
		stale: boolean
		lastScanAt: string | null
		error: string | null
		unreadablePaths?: string[]
	}>
	torrentInventory: 'ready' | 'incomplete' | 'unavailable'
}

export interface LibraryFilePage {
	files: LibraryFile[]
	total: number
}

export interface LibraryFolder {
	root: LibraryRootId
	path: string
	size: number
	modifiedAt: string
	fileCount: number
	association: LibraryFolderAssociation
	counts: Record<LibraryAssociation, number>
	stale: boolean
}

export interface LibraryFolderPage {
	folders: LibraryFolder[]
	total: number
}

export type LibraryFolderChild = { kind: 'folder'; folder: LibraryFolder } | { kind: 'file'; file: LibraryFile }

export interface LibraryFolderChildrenPage {
	entries: LibraryFolderChild[]
	total: number
}
