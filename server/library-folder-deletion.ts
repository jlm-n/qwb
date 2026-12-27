import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type {
	LibraryFolderBatchDeletePreview,
	LibraryFolderDeletePreview,
	LibraryFolderDeleteResult,
	LibraryFolderRef,
	LibraryShowDeletePreview,
} from '../src/types/library-folder-actions.ts'
import type { LibraryAssociation } from '../src/types/library-inventory.ts'
import type { LibraryRoot, ObservedFile } from './library-files.ts'
import { isLibraryFolderPath, libraryFileDirectory, libraryFolderContainsFile } from './library-folder-path.ts'
import { MediaCatalogError } from './media-catalog.ts'

export const DELETION_PREVIEW_TTL = 5 * 60_000
const MAX_PREVIEWS = 20
const FILE_CHECK_BATCH = 16
const MAX_BATCH_DELETION_FILES = 20_000

export interface IndexedFolderFile extends ObservedFile {
	association: LibraryAssociation
	stale: boolean
}

interface IndexedFolder {
	root: LibraryRoot
	rootIdentity: string
	files: IndexedFolderFile[]
}

interface FolderLocation {
	rootPath: string
	directory: string
	directoryIdentity: string
}

interface CheckedFile {
	path: string
	fingerprint: string
}

interface CheckedTarget {
	location: FolderLocation
	files: CheckedFile[]
}

interface DeletionPreview extends CheckedTarget {
	folder: LibraryFolderRef
	expiresAt: number
}

interface BatchDeletionPreview {
	expiresAt: number
	targets: (CheckedTarget & { ref: LibraryFolderRef })[]
}

interface CheckedDirectory {
	path: string
	identity: string
}

interface CheckedTitleTarget extends CheckedTarget {
	ref: LibraryFolderRef
	directories: CheckedDirectory[]
	previewFiles: LibraryShowDeletePreview['files']
}

interface TitleDeletionPreview {
	key: string
	expiresAt: number
	targets: CheckedTitleTarget[]
}

function identity(stats: BigIntStats) {
	return `${stats.dev}:${stats.ino}`
}

function fingerprint(stats: BigIntStats) {
	return `${identity(stats)}:${stats.size}:${stats.mtimeNs}`
}

function changed() {
	return new MediaCatalogError(409, 'The folder or its indexed files changed. Review the current files before deleting.')
}

async function safeDirectory(path: string) {
	const stats = await lstat(path, { bigint: true })
	if (!stats.isDirectory() || (await realpath(path)) !== path) {
		throw changed()
	}
	return identity(stats)
}

async function checkMarker(root: string, marker: string) {
	const path = join(root, marker)
	if (!(isLibraryFolderPath(marker) && (await lstat(path)).isFile()) || (await realpath(path)) !== path) {
		throw changed()
	}
}

async function readLocation({ root, rootIdentity }: IndexedFolder, path: string): Promise<FolderLocation> {
	try {
		const stats = await lstat(root.localPath, { bigint: true })
		if (!(stats.isDirectory() && isLibraryFolderPath(path)) || identity(stats) !== rootIdentity) {
			throw changed()
		}
		const rootPath = await realpath(root.localPath)
		if ((await safeDirectory(rootPath)) !== rootIdentity) {
			throw changed()
		}
		if (root.marker) {
			await checkMarker(rootPath, root.marker)
		}
		const directory = join(rootPath, path)
		return { rootPath, directory, directoryIdentity: await safeDirectory(directory) }
	} catch {
		throw changed()
	}
}

async function inspectFile(ref: LibraryFolderRef, location: FolderLocation, file: IndexedFolderFile): Promise<CheckedFile> {
	try {
		const selected = ref.kind === 'file' ? file.path === ref.path : libraryFolderContainsFile(ref.path, file.path)
		if (!(file.path && isLibraryFolderPath(file.path) && selected)) {
			throw changed()
		}
		const path = join(location.rootPath, file.path)
		const stats = await lstat(path, { bigint: true })
		if (
			!stats.isFile() ||
			Number(stats.size) !== file.size ||
			stats.mtime.toISOString() !== file.modifiedAt ||
			(file.identity && identity(stats) !== file.identity) ||
			(await realpath(path)) !== path
		) {
			throw changed()
		}
		return { path: file.path, fingerprint: fingerprint(stats) }
	} catch {
		throw changed()
	}
}

async function inspectFolder(ref: LibraryFolderRef, folder: IndexedFolder) {
	const directory = ref.kind === 'file' ? libraryFileDirectory(ref.path) : ref.path
	const location = await readLocation(folder, directory)
	const files: CheckedFile[] = []
	for (let start = 0; start < folder.files.length; start += FILE_CHECK_BATCH) {
		const batch = folder.files.slice(start, start + FILE_CHECK_BATCH)
		files.push(...(await Promise.all(batch.map((file) => inspectFile(ref, location, file)))))
	}
	return { location, files }
}

async function unlinkChecked(location: FolderLocation, file: CheckedFile) {
	if ((await safeDirectory(location.directory)) !== location.directoryIdentity) {
		throw changed()
	}
	const path = join(location.rootPath, file.path)
	const stats = await lstat(path, { bigint: true })
	if (!stats.isFile() || fingerprint(stats) !== file.fingerprint || (await realpath(path)) !== path) {
		throw changed()
	}
	await unlink(path)
}

function matchesPreview(current: CheckedTarget, preview: CheckedTarget) {
	return (
		current.location.rootPath === preview.location.rootPath &&
		current.location.directory === preview.location.directory &&
		current.location.directoryIdentity === preview.location.directoryIdentity &&
		current.files.length === preview.files.length &&
		current.files.every(({ path, fingerprint }, index) => {
			const expected = preview.files[index]
			return expected.path === path && expected.fingerprint === fingerprint
		})
	)
}

async function deleteCheckedFiles({ location, files }: CheckedTarget, locationForFile = (_file: CheckedFile) => location) {
	const deleted: string[] = []
	const errors: LibraryFolderDeleteResult['errors'] = []
	for (const file of files) {
		try {
			await unlinkChecked(locationForFile(file), file)
			deleted.push(file.path)
		} catch (error) {
			const message = error instanceof MediaCatalogError ? error.message : 'Could not remove this file.'
			errors.push({ path: file.path, message })
		}
	}
	return { deleted, errors }
}

export function retainPreview<T extends { expiresAt: number }>(previews: Map<string, T>, id: string, preview: T) {
	const now = Date.now()
	for (const [key, value] of previews) {
		if (value.expiresAt <= now || previews.size >= MAX_PREVIEWS) {
			previews.delete(key)
		}
	}
	previews.set(id, preview)
}

function titleTargets(refs: LibraryFolderRef[]) {
	const byPath = new Map<string, LibraryFolderRef>()
	const folders = new Set<string>()
	const root = refs[0]?.root
	for (const ref of refs) {
		if (!(ref.root === root && ref.path && isLibraryFolderPath(ref.path))) {
			throw new MediaCatalogError(400, 'Choose specific files or folders within one library root.')
		}
		const previous = byPath.get(ref.path)
		if (previous && previous.kind !== ref.kind) {
			throw changed()
		}
		if (ref.kind !== 'file') {
			folders.add(ref.path)
		}
		byPath.set(ref.path, ref)
	}
	return [...byPath.keys()].sort().flatMap((path) => {
		for (let parent = libraryFileDirectory(path); parent; parent = libraryFileDirectory(parent)) {
			if (folders.has(parent)) {
				return []
			}
		}
		const ref = byPath.get(path)
		return ref ? [ref] : []
	})
}

function device(fingerprint: string) {
	return fingerprint.split(':', 1)[0]
}

async function inspectTitleDirectories(
	path: string,
	{ location, files }: CheckedTarget,
	rootIdentity: string
): Promise<CheckedDirectory[]> {
	const unvisitedFiles = new Set(files.map((file) => file.path))
	const seenDirectories = new Set([rootIdentity])
	const directories: CheckedDirectory[] = []

	async function visit(relativePath: string): Promise<string> {
		const absolutePath = join(location.rootPath, relativePath)
		const directoryIdentity = await safeDirectory(absolutePath)
		if (device(directoryIdentity) !== device(rootIdentity) || seenDirectories.has(directoryIdentity)) {
			throw changed()
		}
		seenDirectories.add(directoryIdentity)
		const entries = await readdir(absolutePath, { withFileTypes: true })
		for (const entry of entries.sort((first, second) => first.name.localeCompare(second.name))) {
			const child = `${relativePath}/${entry.name}`
			if (entry.isDirectory() && isLibraryFolderPath(child)) {
				await visit(child)
			} else if (!(entry.isFile() && unvisitedFiles.delete(child))) {
				throw new MediaCatalogError(
					409,
					'The folder changed or contains unindexed entries. Review the current files before deleting.'
				)
			}
		}
		if ((await safeDirectory(absolutePath)) !== directoryIdentity) {
			throw changed()
		}
		directories.push({ path: relativePath, identity: directoryIdentity })
		return directoryIdentity
	}

	try {
		const confirmed = await visit(path)
		if (confirmed !== location.directoryIdentity || unvisitedFiles.size > 0) {
			throw changed()
		}
		return directories
	} catch (error) {
		throw error instanceof MediaCatalogError ? error : changed()
	}
}

function titleTargetMatches(current: CheckedTitleTarget, expected: CheckedTitleTarget) {
	return (
		matchesPreview(current, expected) &&
		current.directories.length === expected.directories.length &&
		current.directories.every(({ path, identity }, index) => {
			const directory = expected.directories[index]
			return directory.path === path && directory.identity === identity
		})
	)
}

async function deleteTitleDirectories(target: CheckedTitleTarget) {
	let deleted = 0
	const errors: LibraryFolderDeleteResult['errors'] = []
	for (const { path, identity } of target.directories) {
		try {
			const directory = join(target.location.rootPath, path)
			if ((await safeDirectory(directory)) !== identity) {
				throw changed()
			}
			// The inspected list is in bottom-up order. rmdir also leaves any late, unverified entries intact.
			await rmdir(directory)
			deleted += 1
		} catch (error) {
			const message = error instanceof MediaCatalogError ? error.message : 'Could not remove this folder.'
			errors.push({ path, message })
		}
	}
	return { deleted, errors }
}

function titleFileLocations(target: CheckedTitleTarget) {
	const directories = new Map(target.directories.map(({ path, identity }) => [path, identity]))
	return ({ path }: CheckedFile) => {
		const parent = libraryFileDirectory(path)
		const directoryIdentity = directories.get(parent)
		return directoryIdentity
			? {
					rootPath: target.location.rootPath,
					directory: join(target.location.rootPath, parent),
					directoryIdentity,
				}
			: target.location
	}
}

export function createLibraryFolderDeletion(
	findFolder: (folder: LibraryFolderRef) => IndexedFolder | undefined,
	removeFromInventory: (folder: LibraryFolderRef, paths: string[]) => void
) {
	const previews = new Map<string, DeletionPreview>()
	const batchPreviews = new Map<string, BatchDeletionPreview>()
	const titlePreviews = new Map<string, TitleDeletionPreview>()

	function inspectCurrent(ref: LibraryFolderRef, confirming = false) {
		const folder = findFolder(ref)
		if (!folder || folder.files.length === 0) {
			if (confirming) {
				throw changed()
			}
			throw new MediaCatalogError(
				404,
				ref.kind === 'file' ? 'This file is not in the library inventory.' : 'This folder has no files in the library inventory.'
			)
		}
		if (folder.files.some(({ stale }) => stale)) {
			throw new MediaCatalogError(409, 'Refresh the filesystem inventory before deleting stale files.')
		}
		return folder
	}

	async function preview(folder: LibraryFolderRef): Promise<LibraryFolderDeletePreview> {
		const current = inspectCurrent(folder)
		const { location, files } = await inspectFolder(folder, current)
		const id = randomUUID()
		retainPreview(previews, id, { folder, expiresAt: Date.now() + DELETION_PREVIEW_TTL, location, files })
		return { ...folder, id, files: current.files.map(({ path, size, association }) => ({ path, size, association })) }
	}

	async function confirm(id: string): Promise<LibraryFolderDeleteResult> {
		const preview = previews.get(id)
		previews.delete(id)
		if (!preview || preview.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This deletion preview expired. Review the selection again.')
		}
		const current = await inspectFolder(preview.folder, inspectCurrent(preview.folder))
		if (!matchesPreview(current, preview)) {
			throw changed()
		}
		const { deleted, errors } = await deleteCheckedFiles(current)
		if (deleted.length > 0) {
			removeFromInventory(preview.folder, deleted)
		}
		return { deleted: deleted.length, errors }
	}

	async function previewBatch(refs: LibraryFolderRef[]): Promise<LibraryFolderBatchDeletePreview> {
		const targets: BatchDeletionPreview['targets'] = []
		const files: LibraryFolderBatchDeletePreview['files'] = []
		for (const ref of refs) {
			const folder = inspectCurrent(ref)
			if (files.length + folder.files.length > MAX_BATCH_DELETION_FILES) {
				throw new MediaCatalogError(400, 'Select a smaller set of files to delete.')
			}
			targets.push({ ref, ...(await inspectFolder(ref, folder)) })
			for (const { path, size, association } of folder.files) {
				files.push({ root: ref.root, path, size, association })
			}
		}
		const id = randomUUID()
		retainPreview(batchPreviews, id, { expiresAt: Date.now() + DELETION_PREVIEW_TTL, targets })
		return { id, files }
	}

	async function confirmBatch(id: string): Promise<LibraryFolderDeleteResult> {
		const preview = batchPreviews.get(id)
		batchPreviews.delete(id)
		if (!preview || preview.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This deletion preview expired. Review the selection again.')
		}
		const targets: BatchDeletionPreview['targets'] = []
		for (const expected of preview.targets) {
			const { ref } = expected
			const checked = await inspectFolder(ref, inspectCurrent(ref, true))
			if (!matchesPreview(checked, expected)) {
				throw changed()
			}
			targets.push({ ref, ...checked })
		}
		return deleteBatchTargets(targets)
	}

	async function deleteBatchTargets(targets: BatchDeletionPreview['targets']): Promise<LibraryFolderDeleteResult> {
		const deletedByRoot = new Map<LibraryFolderRef['root'], string[]>()
		const errors: LibraryFolderDeleteResult['errors'] = []
		let deleted = 0
		for (const target of targets) {
			const result = await deleteCheckedFiles(target)
			const { root } = target.ref
			const paths = deletedByRoot.get(root) ?? []
			for (const path of result.deleted) {
				paths.push(path)
			}
			deletedByRoot.set(root, paths)
			deleted += result.deleted.length
			for (const { path, message } of result.errors) {
				errors.push({ path: `/${root}/${path}`, message })
			}
		}
		for (const [root, paths] of deletedByRoot) {
			if (paths.length > 0) {
				removeFromInventory({ root, path: '' }, paths)
			}
		}
		return { deleted, errors }
	}

	async function inspectTitleTarget(ref: LibraryFolderRef): Promise<CheckedTitleTarget> {
		const current = inspectCurrent(ref)
		const checked = await inspectFolder(ref, current)
		const rootDevice = device(current.rootIdentity)
		const onMount =
			device(checked.location.directoryIdentity) === rootDevice &&
			checked.files.every(({ fingerprint }) => device(fingerprint) === rootDevice)
		if (!onMount) {
			throw changed()
		}
		const directories = ref.kind === 'file' ? [] : await inspectTitleDirectories(ref.path, checked, current.rootIdentity)
		const previewFiles = current.files.map(({ path, size, association }) => ({ path, size, association }))
		return { ...checked, ref, directories, previewFiles }
	}

	async function inspectTitleTargets(refs: LibraryFolderRef[], expected?: CheckedTitleTarget[]) {
		const selected = titleTargets(refs)
		if (
			expected &&
			(selected.length !== expected.length ||
				selected.some((ref, index) => {
					const previous = expected[index].ref
					return ref.root !== previous.root || ref.path !== previous.path || ref.kind !== previous.kind
				}))
		) {
			throw changed()
		}
		const targets: CheckedTitleTarget[] = []
		for (const [index, ref] of selected.entries()) {
			const target = await inspectTitleTarget(ref)
			if (expected && !titleTargetMatches(target, expected[index])) {
				throw changed()
			}
			targets.push(target)
		}
		return targets
	}

	async function previewTitle(key: string, refs: LibraryFolderRef[]): Promise<LibraryShowDeletePreview> {
		const targets = await inspectTitleTargets(refs)
		const id = randomUUID()
		retainPreview(titlePreviews, id, { key, expiresAt: Date.now() + DELETION_PREVIEW_TTL, targets })
		return {
			id,
			files: targets.flatMap(({ previewFiles }) => previewFiles),
			folders: targets.flatMap(({ directories }) => directories.map(({ path }) => path)).sort(),
		}
	}

	async function prepareTitleConfirmation(key: string, id: string, refs: LibraryFolderRef[]) {
		const preview = titlePreviews.get(id)
		if (!preview || preview.key !== key || preview.expiresAt <= Date.now()) {
			throw new MediaCatalogError(410, 'This deletion preview expired. Review the selection again.')
		}
		titlePreviews.delete(id)
		const targets = await inspectTitleTargets(refs, preview.targets)
		return () => deleteTitleTargets(targets)
	}

	async function deleteTitleTargets(targets: CheckedTitleTarget[]) {
		const deletedFiles: string[] = []
		const errors: LibraryFolderDeleteResult['errors'] = []
		let deletedFolders = 0
		for (const target of targets) {
			const files = await deleteCheckedFiles(target, titleFileLocations(target))
			const folders = await deleteTitleDirectories(target)
			deletedFiles.push(...files.deleted)
			deletedFolders += folders.deleted
			errors.push(...files.errors, ...folders.errors)
		}
		const first = targets[0]
		if (first && deletedFiles.length > 0) {
			removeFromInventory(first.ref, deletedFiles)
		}
		return { deletedFiles: deletedFiles.length, deletedFolders, errors }
	}

	async function confirmTitle(key: string, id: string, refs: LibraryFolderRef[]) {
		return (await prepareTitleConfirmation(key, id, refs))()
	}

	return { preview, confirm, previewBatch, confirmBatch, previewTitle, prepareTitleConfirmation, confirmTitle }
}
