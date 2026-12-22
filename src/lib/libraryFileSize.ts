import type { LibraryFile } from '../types/library-inventory.ts'

export function indexedFileSize(files: readonly LibraryFile[]): number {
	const sizes = new Map<string, number>()
	for (const { root, path, size } of files) {
		sizes.set(`${root}/${path}`, size)
	}
	let total = 0
	for (const size of sizes.values()) {
		total += size
	}
	return total
}
