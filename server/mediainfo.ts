import { spawn } from 'node:child_process'
import { type BigIntStats, constants } from 'node:fs'
import { type FileHandle, lstat, mkdtemp, open, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import type { LibraryRootId } from '../src/types/library-inventory.ts'
import type { MediaInfoResult, MediaInfoTags, MediaInfoTarget } from '../src/types/media-info.ts'
import { type LibraryRoot, type ObservedFile, type PathMapping, libraryScanLocation, mapTorrentPath } from './library-files.ts'
import { isLibraryFolderPath } from './library-folder-path.ts'
import { MediaCatalogError } from './media-catalog.ts'
import type { MediaInfoIndexedFile, MediaInfoTorrentFile } from './mediainfo-refresh.ts'
import { readMediaInfoTags } from './mediainfo-tags.ts'
import { readTorrentMember } from './qbittorrent-inventory.ts'

const TORRENT_HASH = /^(?:[\da-f]{40}|[\da-f]{64})$/i
const INCOMPLETE_FILE = /\.!qb$/i
const MAX_ACTIVE_PROBES = 2
const MAX_OUTPUT_BYTES = 256 * 1024
const TIMEOUT_MS = 15_000
const FILE_DESCRIPTOR_PATH = process.platform === 'linux' ? '/proc/self/fd/3' : '/dev/fd/3'
const SAFE_EXTENSION = /^\.[a-z\d]{1,16}$/i
const COMPLETE_NAME = /^(Complete name\s*: ).+$/m

type IndexedFile = { root: LibraryRoot; rootIdentity: string; file: ObservedFile & { incomplete: number } }
type ProbeFile = Pick<ObservedFile, 'path' | 'size'> & Partial<Pick<ObservedFile, 'identity' | 'modifiedAt'>>
type ResolvedFile = {
	root: Pick<LibraryRoot, 'localPath' | 'marker'>
	file: ProbeFile
	rootIdentity?: string
	indexed?: MediaInfoIndexedFile
}
type ReportStorage = {
	report(file: MediaInfoIndexedFile): string | undefined
	save(file: MediaInfoIndexedFile, updates: { report: string; tags?: MediaInfoTags }): boolean
	torrentReport(file: MediaInfoTorrentFile): string | undefined
	saveTorrentReport(file: MediaInfoTorrentFile, report: string): boolean
}
type ReopenFile = () => Promise<FileHandle>
type ProbeContext = { indexed?: MediaInfoIndexedFile; torrent?: MediaInfoTorrentFile; reopen: ReopenFile }

function readSelection(body: unknown): MediaInfoTarget {
	if (body && typeof body === 'object' && 'kind' in body) {
		if (
			body.kind === 'file' &&
			'root' in body &&
			(body.root === 'movies' || body.root === 'tvshows') &&
			'path' in body &&
			body.path &&
			isLibraryFolderPath(body.path)
		) {
			return { kind: 'file', root: body.root, path: body.path }
		}
		if (
			body.kind === 'torrent' &&
			'hash' in body &&
			typeof body.hash === 'string' &&
			TORRENT_HASH.test(body.hash) &&
			'index' in body &&
			typeof body.index === 'number' &&
			Number.isSafeInteger(body.index) &&
			body.index >= 0
		) {
			return { kind: 'torrent', hash: body.hash.toLowerCase(), index: body.index }
		}
	}
	throw new MediaCatalogError(400, 'Select an indexed file or a file in a torrent.')
}

function changedFile() {
	return new MediaCatalogError(409, 'The file changed or is no longer at the selected location.')
}

async function openFile(root: Pick<LibraryRoot, 'localPath' | 'marker'>, file: ProbeFile, rootIdentity?: string) {
	if (!(file.path && isLibraryFolderPath(file.path))) {
		throw changedFile()
	}
	const location = await libraryScanLocation(root).catch(() => {
		throw new MediaCatalogError(404, 'The file location is unavailable. Check the media mount and read permissions on the QWB server.')
	})
	if (rootIdentity && location.rootIdentity !== rootIdentity) {
		throw changedFile()
	}
	const path = join(location.rootPath, file.path)
	let handle: FileHandle | undefined
	try {
		const before = await lstat(path, { bigint: true })
		if (!before.isFile() || (await realpath(path)) !== path) {
			throw changedFile()
		}
		handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
		const opened = await handle.stat({ bigint: true })
		if (
			!opened.isFile() ||
			opened.dev !== before.dev ||
			opened.ino !== before.ino ||
			opened.mtimeNs !== before.mtimeNs ||
			Number(opened.size) !== file.size ||
			(file.identity && `${opened.dev}:${opened.ino}` !== file.identity) ||
			(file.modifiedAt && opened.mtime.toISOString() !== file.modifiedAt)
		) {
			throw changedFile()
		}
		return { handle, opened, location, path }
	} catch (error) {
		await handle?.close()
		if (error instanceof MediaCatalogError) {
			throw error
		}
		throw new MediaCatalogError(404, 'QWB could not open this file. Check that the file exists and the media mount is readable.')
	}
}

function mediaInfoOutput(handle: FileHandle, path: string, binaryPath: string | undefined, json: boolean) {
	return new Promise<string>((resolve, reject) => {
		const signal = AbortSignal.timeout(TIMEOUT_MS)
		const child = spawn('mediainfo', json ? ['--Output=JSON', path] : [path], {
			stdio: ['ignore', 'pipe', 'ignore', handle.fd],
			env: { PATH: binaryPath, LANG: 'C.UTF-8' },
			signal,
			killSignal: 'SIGKILL',
		})
		const output: Buffer[] = []
		let bytes = 0
		child.stdout?.on('data', (chunk: Buffer) => {
			bytes += chunk.length
			if (bytes > MAX_OUTPUT_BYTES) {
				child.kill('SIGKILL')
			} else {
				output.push(chunk)
			}
		})
		child.on('error', (error: NodeJS.ErrnoException) => {
			if (error.code === 'ENOENT') {
				reject(new MediaCatalogError(503, 'MediaInfo is not installed on the QWB server.'))
			} else if (error.name !== 'AbortError') {
				reject(new MediaCatalogError(502, 'QWB could not start MediaInfo.'))
			}
		})
		child.on('close', (code) => {
			if (signal.aborted) {
				reject(new MediaCatalogError(504, 'MediaInfo timed out while reading this file.'))
				return
			}
			if (bytes > MAX_OUTPUT_BYTES) {
				reject(new MediaCatalogError(422, 'The MediaInfo report exceeds the maximum size.'))
				return
			}
			const text = Buffer.concat(output).toString('utf8').trim()
			if (code !== 0 || !text) {
				reject(new MediaCatalogError(422, 'MediaInfo could not read this file.'))
				return
			}
			resolve(text)
		})
	})
}

export async function withMediaInput<Result>(name: string, run: (path: string) => Promise<Result>) {
	// MediaInfo uses the extension when reading some formats. The private alias resolves to its inherited descriptor.
	const directory = await mkdtemp(join(tmpdir(), 'qwb-mediainfo-'))
	try {
		const extension = posix.extname(name)
		const path = join(directory, `media${SAFE_EXTENSION.test(extension) ? extension : ''}`)
		await symlink(FILE_DESCRIPTOR_PATH, path)
		return await run(path)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

export function createMediaInfo({
	target,
	apiKey,
	mappings,
	indexedFile,
	currentIndexedFile,
	indexedTorrentFile,
	canReadTags,
	binaryPath,
}: {
	target: URL
	apiKey: string
	mappings: (PathMapping & { marker?: string })[]
	indexedFile: (root: LibraryRootId, path: string) => IndexedFile | undefined
	currentIndexedFile: (root: LibraryRootId, path: string) => MediaInfoIndexedFile | undefined
	indexedTorrentFile: (path: string) => Promise<MediaInfoIndexedFile | undefined>
	canReadTags: (path: string) => boolean
	binaryPath: string | undefined
}) {
	let active = 0

	function resolveIndexedFile({ root, path }: Extract<MediaInfoTarget, { kind: 'file' }>): ResolvedFile {
		const indexed = indexedFile(root, path)
		if (!indexed) {
			throw new MediaCatalogError(404, 'This file is no longer in the library inventory.')
		}
		if (indexed.file.incomplete || INCOMPLETE_FILE.test(path)) {
			throw new MediaCatalogError(409, 'Wait for this file to finish downloading before running MediaInfo.')
		}
		return { ...indexed, indexed: currentIndexedFile(root, path) }
	}

	async function resolveTorrentFile({ hash, index }: Extract<MediaInfoTarget, { kind: 'torrent' }>): Promise<ResolvedFile> {
		const result = await readTorrentMember(target, apiKey, hash, index).catch(() => {
			throw new MediaCatalogError(502, 'Could not load this file from qBittorrent.')
		})
		if (result.status === 'missing') {
			throw new MediaCatalogError(404, 'This file is no longer in the selected torrent.')
		}
		if (result.status === 'unresolved') {
			throw new MediaCatalogError(409, 'qBittorrent could not verify the current location of this file.')
		}
		const { member } = result
		if (member.progress < 1 || INCOMPLETE_FILE.test(member.path)) {
			throw new MediaCatalogError(409, 'Wait for this file to finish downloading before running MediaInfo.')
		}
		const mapped = mapTorrentPath(member.path, mappings)
		if (!mapped) {
			throw new MediaCatalogError(404, 'The torrent file location has no path mapping on the QWB server.')
		}
		const root = { localPath: mapped.root, marker: mappings.find(({ localPath }) => localPath === mapped.root)?.marker }
		return {
			root,
			file: { path: mapped.relativePath, size: member.size },
			indexed: await indexedTorrentFile(join(mapped.root, mapped.relativePath)),
		}
	}

	function verifiedIndex(info: BigIntStats, indexed?: MediaInfoIndexedFile) {
		if (!indexed) {
			return undefined
		}
		if (
			(!indexed.identity || `${info.dev}:${info.ino}` === indexed.identity) &&
			Number(info.size) === indexed.size &&
			info.mtime.toISOString() === indexed.modifiedAt
		) {
			return indexed
		}
	}

	function sameContents(before: BigIntStats, after: BigIntStats) {
		return before.dev === after.dev && before.ino === after.ino && before.mtimeNs === after.mtimeNs && before.size === after.size
	}

	async function withFile<Result>(
		body: unknown,
		run: (handle: FileHandle, name: string, context: ProbeContext) => Promise<Result>
	): Promise<Result> {
		const selection = readSelection(body)
		if (active >= MAX_ACTIVE_PROBES) {
			throw new MediaCatalogError(429, 'MediaInfo is busy. Try again when an analysis finishes.')
		}
		active++
		try {
			const { root, file, rootIdentity, indexed } =
				selection.kind === 'file' ? resolveIndexedFile(selection) : await resolveTorrentFile(selection)
			const { handle, opened, location, path } = await openFile(root, file, rootIdentity)
			try {
				const verified = verifiedIndex(opened, indexed)
				const torrent =
					selection.kind === 'torrent' && !verified
						? { path, fingerprint: [location.rootIdentity, opened.dev, opened.ino, opened.size, opened.mtimeNs].join(':') }
						: undefined
				const reopen = async () => (await openFile(root, file, rootIdentity)).handle
				const result = await run(handle, posix.basename(file.path), { indexed: verified, torrent, reopen })
				if (!sameContents(opened, await handle.stat({ bigint: true }))) {
					throw changedFile()
				}
				return result
			} finally {
				await handle.close()
			}
		} finally {
			active--
		}
	}

	async function readReportTags(path: string, original: FileHandle, reopen: ReopenFile) {
		// Inherited descriptors may share a cursor with the text probe. Start the JSON probe with a fresh verified handle.
		const handle = await reopen()
		try {
			const [before, reopened] = await Promise.all([original.stat({ bigint: true }), handle.stat({ bigint: true })])
			if (!sameContents(before, reopened)) {
				throw changedFile()
			}
			return await mediaInfoOutput(handle, path, binaryPath, true)
				.then(readMediaInfoTags)
				.catch(() => undefined)
		} finally {
			await handle.close()
		}
	}

	function savedReport(store: ReportStorage, { indexed, torrent }: ProbeContext) {
		if (indexed) {
			return store.report(indexed)
		}
		return torrent ? store.torrentReport(torrent) : undefined
	}

	function saveReport(
		store: ReportStorage,
		updates: { indexed?: MediaInfoIndexedFile; torrent?: MediaInfoTorrentFile; report: string; tags?: MediaInfoTags }
	) {
		if (updates.indexed) {
			return store.save(updates.indexed, updates)
		}
		return updates.torrent ? store.saveTorrentReport(updates.torrent, updates.report) : false
	}

	return {
		withFile,
		async probe(body: unknown, store: ReportStorage): Promise<MediaInfoResult> {
			const preferSaved = body && typeof body === 'object' && 'preferSaved' in body && body.preferSaved === true
			const { response, updates } = await withFile(body, async (handle, name, context) => {
				const { indexed, torrent, reopen } = context
				const saved = preferSaved ? savedReport(store, context) : undefined
				if (saved) {
					return { response: { name, text: saved }, updates: undefined }
				}
				return withMediaInput(name, async (path) => {
					const output = await mediaInfoOutput(handle, path, binaryPath, false)
					const text = output.replace(COMPLETE_NAME, (_, label: string) => label + name)
					const tags = indexed && canReadTags(indexed.path) ? await readReportTags(path, handle, reopen) : undefined
					return { response: { name, text }, updates: { indexed, torrent, report: text, tags } }
				})
			})
			if (updates && saveReport(store, updates)) {
				return { ...response, saved: true }
			}
			return response
		},
		tags(target: Extract<MediaInfoTarget, { kind: 'file' }>) {
			return withFile(target, async (handle, name) => {
				const output = await withMediaInput(name, (path) => mediaInfoOutput(handle, path, binaryPath, true))
				return readMediaInfoTags(output)
			})
		},
	}
}
