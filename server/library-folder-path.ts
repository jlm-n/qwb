export function isLibraryFolderPath(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		path.length <= 4096 &&
		!path.includes('\\') &&
		!path.includes('\0') &&
		(path === '' || path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'))
	)
}

export function topLibraryFolder(path: string) {
	const separator = path.indexOf('/')
	return separator === -1 ? '' : path.slice(0, separator)
}

export function libraryFileDirectory(path: string) {
	return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

export function libraryFolderContainsFile(folder: string, file: string) {
	return folder ? file.startsWith(`${folder}/`) : !file.includes('/')
}
