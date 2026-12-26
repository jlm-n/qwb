import type { BigIntStats, Dirent } from 'node:fs'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'

import type { LibraryFile, LibraryRootId, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import { isLibraryFolderPath } from './library-folder-path.ts'
import type { TorrentInventory } from './qbittorrent-inventory.ts'

export interface PathMapping {
	localPath: string
	torrentPath: string
}

export interface LibraryRoot extends PathMapping {
	id: LibraryRootId
	marker?: string
}

export interface ObservedFile {
	path: string
	size: number
	modifiedAt: string
	identity: string
}

export interface RootSnapshot {
	identity: string
	files: ObservedFile[]
	unreadablePaths?: string[]
}

type ReadRootSamples = () => readonly ObservedFile[]

interface ScannedRoot {
	root: LibraryRoot
	snapshot: RootSnapshot
	stale: boolean
}

interface InventoryEntry {
	file: LibraryFile
	identity: string
	unverified: boolean
}

interface FileIndexes {
	byPath: Map<string, InventoryEntry[]>
	byIdentity: Map<string, InventoryEntry[]>
}

type TorrentMember = TorrentInventory['members'][number]

const MEMBER_BATCH_SIZE = 256
// Each root streams at most eight branches and each branch queues four sibling stats.
const DIRECTORY_WORKERS = 8
const STAT_BATCH_SIZE = 4

function identity(stats: BigIntStats): string {
	return `${stats.dev}:${stats.ino}`
}

function hardlinkIdentity(stats: BigIntStats): string {
	return stats.ino > 0n && stats.nlink > 1n ? identity(stats) : ''
}

function isChild(path: string, separator: string, absolute: (value: string) => boolean): boolean {
	return path !== '' && path !== '..' && !path.startsWith(`..${separator}`) && !absolute(path)
}

interface ScanState {
	rootPath: string
	markerPath?: string
	files: ObservedFile[]
	unreadablePaths: Set<string>
	scoped: boolean
	onFileFound?: () => void
}

interface ScannedDirectory {
	path: string
	identity: string
}

function relativeLibraryPath(root: string, localPath: string): string {
	return relative(root, localPath).split(sep).join('/')
}

async function observeEntry(scan: ScanState, directory: string, entry: Dirent): Promise<ScannedDirectory | undefined> {
	const path = join(directory, entry.name)
	if (path === scan.markerPath) {
		return undefined
	}
	const localPath = relativeLibraryPath(scan.rootPath, path)
	if (entry.isSymbolicLink()) {
		if (scan.scoped) {
			scan.unreadablePaths.add(localPath)
		}
		return undefined
	}
	const stats = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
		if (!error.code) {
			throw error
		}
		scan.unreadablePaths.add(localPath)
		return undefined
	})
	if (scan.scoped && stats?.isSymbolicLink()) {
		scan.unreadablePaths.add(localPath)
	}
	if (stats?.isDirectory()) {
		return { path, identity: identity(stats) }
	}
	if (stats?.isFile()) {
		scan.files.push({
			path: localPath,
			size: Number(stats.size),
			modifiedAt: stats.mtime.toISOString(),
			identity: hardlinkIdentity(stats),
		})
		scan.onFileFound?.()
	}
	return undefined
}

async function readEntryBatch(scan: ScanState, path: string, entries: Dirent[], ancestors: Set<string>) {
	const directories = await Promise.all(entries.map((entry) => observeEntry(scan, path, entry)))
	for (const directory of directories) {
		if (directory) {
			await scanDirectory(scan, directory, ancestors)
		}
	}
}

async function directoryIsCurrent({ path, identity: originalIdentity }: ScannedDirectory): Promise<boolean> {
	const stats = await lstat(path, { bigint: true })
	return stats.isDirectory() && identity(stats) === originalIdentity && (await realpath(path)) === path
}

async function scanDirectory(scan: ScanState, directory: ScannedDirectory, ancestors: Set<string>): Promise<void> {
	const { path, identity: originalIdentity } = directory
	const localPath = relativeLibraryPath(scan.rootPath, path)
	if (ancestors.has(originalIdentity)) {
		scan.unreadablePaths.add(localPath)
		return
	}
	ancestors.add(originalIdentity)
	try {
		if ((await realpath(path)) !== path) {
			scan.unreadablePaths.add(localPath)
			return
		}
		let entries: Dirent[] = []
		for await (const entry of await opendir(path)) {
			entries.push(entry)
			if (entries.length === STAT_BATCH_SIZE) {
				await readEntryBatch(scan, path, entries, ancestors)
				entries = []
			}
		}
		await readEntryBatch(scan, path, entries, ancestors)
		if (!(await directoryIsCurrent(directory))) {
			scan.unreadablePaths.add(localPath)
		}
	} catch (error) {
		if (!(error as NodeJS.ErrnoException).code) {
			throw error
		}
		scan.unreadablePaths.add(localPath)
	} finally {
		ancestors.delete(originalIdentity)
	}
}

async function scanRootEntries(scan: ScanState, rootIdentity: string): Promise<void> {
	const running = new Set<Promise<void>>()
	let failure: { error: unknown } | undefined
	let resume: (() => void) | undefined
	try {
		for await (const entry of await opendir(scan.rootPath)) {
			if (failure) {
				throw failure.error
			}
			const task = observeEntry(scan, scan.rootPath, entry)
				.then((directory) => (directory ? scanDirectory(scan, directory, new Set([rootIdentity])) : undefined))
				.catch((error: unknown) => {
					failure ??= { error }
				})
				.finally(() => {
					running.delete(task)
					resume?.()
					resume = undefined
				})
			running.add(task)
			if (running.size === DIRECTORY_WORKERS) {
				await new Promise<void>((resolveSlot) => {
					resume = resolveSlot
				})
			}
		}
	} finally {
		await Promise.all(running)
	}
	if (failure) {
		throw failure.error
	}
}

async function locateSubfolder(scan: ScanState, folder: string, parents: ScannedDirectory[]) {
	let path = scan.rootPath
	for (const segment of folder.split('/')) {
		path = join(path, segment)
		const stats = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') {
				throw error
			}
		})
		if (!stats) {
			return undefined
		}
		if (!stats.isDirectory() || (await realpath(path)) !== path) {
			scan.unreadablePaths.add(folder)
			return undefined
		}
		parents.push({ path, identity: identity(stats) })
	}
	return parents.pop()
}

async function scanSubfolder(scan: ScanState, folder: string, rootIdentity: string) {
	const parents: ScannedDirectory[] = [{ path: scan.rootPath, identity: rootIdentity }]
	try {
		const directory = await locateSubfolder(scan, folder, parents)
		if (directory) {
			await scanDirectory(scan, directory, new Set(parents.map(({ identity }) => identity)))
		}
		for (const parent of parents) {
			if (!(await directoryIsCurrent(parent))) {
				scan.unreadablePaths.add(folder)
				break
			}
		}
	} catch (error) {
		if (!(error as NodeJS.ErrnoException).code) {
			throw error
		}
		scan.unreadablePaths.add(folder)
	}
}

export function isUnreadablePath(path: string, unreadablePaths: ReadonlySet<string>): boolean {
	for (let parent = path; parent !== '.'; parent = posix.dirname(parent)) {
		if (unreadablePaths.has(parent)) {
			return true
		}
	}
	return false
}

async function checkMarker(path: string) {
	if (!(await lstat(path)).isFile() || (await realpath(path)) !== path) {
		throw new Error('Library root marker is not a regular file')
	}
}

export async function libraryScanLocation(root: Pick<LibraryRoot, 'localPath' | 'marker'>) {
	const localPath = resolve(root.localPath)
	const stats = await lstat(localPath, { bigint: true })
	if (!stats.isDirectory()) {
		throw new Error('Library root is not a directory')
	}
	const rootPath = await realpath(localPath)
	const rootIdentity = identity(stats)
	const markerPath = root.marker ? resolve(rootPath, root.marker) : undefined
	if (markerPath && root.marker) {
		if (isAbsolute(root.marker) || !isChild(relative(rootPath, markerPath), sep, isAbsolute)) {
			throw new Error('Library root marker must be a relative file inside the root')
		}
		await checkMarker(markerPath)
	}
	return { localPath, rootPath, rootIdentity, markerPath }
}

async function matchesRootSample(file: ObservedFile, rootPath: string, previousDevice: string, currentDevice: string) {
	if (!isLibraryFolderPath(file.path) || file.size <= 0) {
		return false
	}
	const path = join(rootPath, file.path)
	try {
		const stats = await lstat(path, { bigint: true })
		return (
			stats.isFile() &&
			String(stats.dev) === currentDevice &&
			Number(stats.size) === file.size &&
			stats.mtime.toISOString() === file.modifiedAt &&
			(!file.identity || file.identity === `${previousDevice}:${stats.ino}`) &&
			(await realpath(path)) === path
		)
	} catch (error) {
		if (!(error as NodeJS.ErrnoException).code) {
			throw error
		}
		return false
	}
}

async function canRevalidateMount(
	{ rootPath, rootIdentity, markerPath }: Awaited<ReturnType<typeof libraryScanLocation>>,
	previousIdentity: string,
	readSamples?: ReadRootSamples
) {
	const [previousDevice, previousInode] = previousIdentity.split(':')
	const [currentDevice, currentInode] = rootIdentity.split(':')
	if (previousDevice === currentDevice || previousInode !== currentInode || currentInode === '0') {
		return false
	}
	if (markerPath) {
		return true
	}
	const samples = readSamples?.() ?? []
	if (samples.length === 0) {
		return false
	}
	// Linux can allocate a new device number for the same FUSE tree. Check saved
	// file observations before accepting it, since different roots can share an inode number.
	const checks = await Promise.all(samples.map((file) => matchesRootSample(file, rootPath, previousDevice, currentDevice)))
	return checks.filter(Boolean).length >= Math.min(samples.length, 2)
}

async function scanLibraryPaths(
	root: LibraryRoot,
	previousIdentity: string | undefined,
	onFileFound: (() => void) | undefined,
	subfolders: readonly string[] | undefined,
	readSamples?: ReadRootSamples
): Promise<RootSnapshot> {
	const location = await libraryScanLocation(root)
	const { localPath, rootPath, rootIdentity, markerPath } = location
	if (
		previousIdentity &&
		rootIdentity !== previousIdentity &&
		(subfolders || !markerPath) &&
		!(await canRevalidateMount(location, previousIdentity, readSamples))
	) {
		throw new Error('Library root identity changed')
	}

	const scan: ScanState = { rootPath, markerPath, files: [], unreadablePaths: new Set(), onFileFound, scoped: Boolean(subfolders) }
	if (subfolders) {
		for (const folder of subfolders) {
			await scanSubfolder(scan, folder, rootIdentity)
		}
	} else {
		await scanRootEntries(scan, rootIdentity)
	}
	const current = await lstat(localPath, { bigint: true })
	if (!current.isDirectory() || identity(current) !== rootIdentity || (await realpath(localPath)) !== rootPath) {
		throw new Error('Library root was replaced during the scan')
	}
	if (markerPath) {
		await checkMarker(markerPath)
	}
	const files = scan.files.sort((a, b) => a.path.localeCompare(b.path))
	if (scan.unreadablePaths.size === 0) {
		return { identity: rootIdentity, files }
	}
	return {
		identity: rootIdentity,
		files: files.filter(({ path }) => !isUnreadablePath(path, scan.unreadablePaths)),
		unreadablePaths: [...scan.unreadablePaths].filter((path) => !isUnreadablePath(posix.dirname(path), scan.unreadablePaths)).sort(),
	}
}

export function scanRoot(
	root: LibraryRoot,
	previousIdentity?: string,
	onFileFound?: () => void,
	readSamples?: ReadRootSamples
): Promise<RootSnapshot> {
	return scanLibraryPaths(root, previousIdentity, onFileFound, undefined, readSamples)
}

export async function scanLibrarySubfolders(
	root: LibraryRoot,
	folders: readonly string[],
	previousIdentity?: string,
	onFileFound?: () => void,
	readSamples?: ReadRootSamples
): Promise<RootSnapshot> {
	if (folders.length === 0 || folders.some((folder) => !(folder && isLibraryFolderPath(folder)))) {
		throw new Error('Select a folder inside the library root')
	}
	const selected = new Set(folders)
	// Scan each subtree once when a selection contains both a folder and a descendant.
	const subfolders = [...selected].filter((folder) => !isUnreadablePath(posix.dirname(folder), selected))
	return scanLibraryPaths(root, previousIdentity, onFileFound, subfolders, readSamples)
}

interface MappedPath {
	root: string
	relativePath: string
}

export function mapTorrentPath(torrentPath: string, mappings: PathMapping[]): MappedPath | undefined {
	if (!posix.isAbsolute(torrentPath) || posix.normalize(torrentPath) !== torrentPath || torrentPath.includes('\\')) {
		return undefined
	}
	for (const mapping of mappings) {
		const relativePath = posix.relative(mapping.torrentPath, torrentPath)
		if (isChild(relativePath, '/', posix.isAbsolute)) {
			return { root: resolve(mapping.localPath), relativePath }
		}
	}
	return undefined
}

function isAbsent(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException | undefined)?.code
	return code === 'ENOENT' || code === 'ENOTDIR'
}

export type MappedPathObservation = Omit<ObservedFile, 'path'>
type ObserveMappedPath = (root: string, path: string) => Promise<MappedPathObservation | undefined>

export async function inspectMappedPath(root: string, path: string): Promise<MappedPathObservation | undefined> {
	// A vanished mapping leaves hardlink membership unresolved even when the member path also returns ENOENT.
	const canonicalRoot = await realpath(root)
	try {
		const stats = await lstat(path, { bigint: true })
		if (!stats.isFile()) {
			return undefined
		}
		const canonicalPath = join(canonicalRoot, relative(root, path))
		if ((await realpath(path)) === canonicalPath) {
			return { identity: hardlinkIdentity(stats), size: Number(stats.size), modifiedAt: stats.mtime.toISOString() }
		}
	} catch (error) {
		if (!isAbsent(error)) {
			throw error
		}
	}
	return undefined
}

function expectedSize(member: TorrentMember, size: number, hasIncompleteSuffix: boolean): boolean {
	return size === member.size || (member.progress < 1 && (member.progress > 0 || hasIncompleteSuffix) && size < member.size)
}

function addToIndex(index: Map<string, InventoryEntry[]>, key: string, entry: InventoryEntry): void {
	const entries = index.get(key)
	if (entries) {
		entries.push(entry)
	} else {
		index.set(key, [entry])
	}
}

function addHardlinks(
	observed: Pick<ObservedFile, 'identity' | 'size' | 'modifiedAt'>,
	byIdentity: Map<string, InventoryEntry[]>,
	candidates: Map<InventoryEntry, LibraryTorrentLink['evidence']>
): void {
	for (const entry of byIdentity.get(observed.identity) ?? []) {
		if (entry.file.size === observed.size && entry.file.modifiedAt === observed.modifiedAt && !candidates.has(entry)) {
			candidates.set(entry, 'hardlink')
		}
	}
}

function indexFiles(roots: ScannedRoot[]): FileIndexes & { entries: InventoryEntry[] } {
	const byPath = new Map<string, InventoryEntry[]>()
	const byIdentity = new Map<string, InventoryEntry[]>()
	const entries: InventoryEntry[] = []
	for (const { root, snapshot, stale } of roots) {
		for (const { path, size, modifiedAt, identity } of snapshot.files) {
			const file: LibraryFile = { root: root.id, path, size, modifiedAt, stale, association: 'unknown', torrents: [] }
			const entry = { file, identity, unverified: false }
			entries.push(entry)
			addToIndex(byPath, resolve(root.localPath, path), entry)
			if (identity && !stale) {
				addToIndex(byIdentity, identity, entry)
			}
		}
	}
	return { entries, byPath, byIdentity }
}

async function matchMemberPath(
	member: TorrentMember,
	mappingRoot: string,
	path: string,
	hasIncompleteSuffix: boolean,
	{ byPath, byIdentity }: FileIndexes,
	candidates: Map<InventoryEntry, LibraryTorrentLink['evidence']>,
	observeMappedPath: ObserveMappedPath
): Promise<boolean> {
	const direct = byPath.get(path) ?? []
	let occupied = false
	for (const entry of direct) {
		const { file, identity } = entry
		if (!expectedSize(member, file.size, hasIncompleteSuffix)) {
			entry.unverified = true
			continue
		}
		candidates.set(entry, 'path')
		occupied = true
		if (!file.stale) {
			addHardlinks({ identity, size: file.size, modifiedAt: file.modifiedAt }, byIdentity, candidates)
		}
	}

	if (byIdentity.size === 0 || direct.some(({ file }) => !file.stale)) {
		return occupied
	}
	const observed = await observeMappedPath(mappingRoot, path)
	if (observed && expectedSize(member, observed.size, hasIncompleteSuffix)) {
		addHardlinks(observed, byIdentity, candidates)
		return true
	}
	return occupied
}

async function reconcileMember(
	member: TorrentMember,
	mapped: MappedPath,
	indexes: FileIndexes,
	observeMappedPath: ObserveMappedPath
): Promise<void> {
	const currentPath = join(mapped.root, mapped.relativePath)
	const candidates = new Map<InventoryEntry, LibraryTorrentLink['evidence']>()
	const atCurrentPath = await matchMemberPath(member, mapped.root, currentPath, false, indexes, candidates, observeMappedPath)
	const incompletePath = `${currentPath}.!qB`
	const atIncompletePath =
		(member.progress < 1 || (!atCurrentPath && indexes.byPath.has(incompletePath))) &&
		(await matchMemberPath(member, mapped.root, incompletePath, true, indexes, candidates, observeMappedPath))

	const { hash, name, tracker, index, progress, priority } = member
	for (const [entry, evidence] of candidates) {
		if (atCurrentPath && atIncompletePath) {
			entry.unverified = true
		} else {
			entry.file.torrents.push({ hash, name, tracker, index, progress, priority, evidence })
		}
	}
}

export async function reconcileFiles(
	roots: ScannedRoot[],
	mappings: PathMapping[],
	inventory: TorrentInventory,
	onMemberChecked?: () => void,
	observeMappedPath: ObserveMappedPath = inspectMappedPath
): Promise<LibraryFile[]> {
	const indexes = indexFiles(roots)
	const sortedMappings = [...mappings].sort((a, b) => b.torrentPath.length - a.torrentPath.length)
	let complete = inventory.complete
	for (const [index, member] of inventory.members.entries()) {
		const mapped = mapTorrentPath(member.path, sortedMappings)
		if (mapped) {
			try {
				await reconcileMember(member, mapped, indexes, observeMappedPath)
			} catch {
				complete = false
			}
		}
		onMemberChecked?.()
		if ((index + 1) % MEMBER_BATCH_SIZE === 0) {
			// In-memory matches can run without I/O, so let pending status requests run between batches.
			await setImmediate()
		}
	}

	return indexes.entries.map(({ file, unverified }) => {
		if (file.torrents.length > 0) {
			file.association = 'linked'
		} else if (complete && !(file.stale || unverified)) {
			file.association = 'unassociated'
		}
		return file
	})
}
