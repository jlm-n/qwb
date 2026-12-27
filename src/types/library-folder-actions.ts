import type { LibraryAssociation, LibraryRootId } from './library-inventory.ts'

export interface LibraryFolderRef {
	root: LibraryRootId
	path: string
	kind?: 'file'
}

export interface LibraryFolderDeletePreview extends LibraryFolderRef {
	id: string
	files: { path: string; size: number; association: LibraryAssociation }[]
}

export interface LibraryFolderBatchDeletePreview {
	id: string
	files: (LibraryFolderDeletePreview['files'][number] & Pick<LibraryFolderRef, 'root'>)[]
}

export interface LibraryFolderDeleteResult {
	deleted: number
	errors: { path: string; message: string }[]
}

export interface LibraryShowDeletePreview {
	id: string
	files: LibraryFolderDeletePreview['files']
	folders: string[]
	torrents?: LibraryShowDeleteTorrent[]
}

export interface LibraryShowDeleteTorrent {
	hash: string
	name: string
	tracker?: string
}

export interface LibraryShowDeleteResult {
	deleted: boolean
	deletedFiles: number
	deletedFolders: number
	errors: LibraryFolderDeleteResult['errors']
	deletedTorrents?: number
	torrentErrors?: (LibraryShowDeleteTorrent & { message: string })[]
}
