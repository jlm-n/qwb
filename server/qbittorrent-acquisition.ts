import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'

import { normalizeMovieTorrentFolder } from '../src/components/torrentTable/normalizeTorrentPath.ts'
import type { TrackerMediaTarget, TrackerTargetRef } from '../src/types/library-acquisition.ts'
import type { LibraryRoot } from './library-files.ts'
import { isMediaVideo, parseEpisode } from './media-matching.ts'
import { torrentTrackerHostname } from './qbittorrent-inventory.ts'

export interface TorrentManifest {
	hash: string
	files: string[]
	name?: string
	members?: TorrentManifestMember[]
}

export type TorrentDownloadTarget = TrackerMediaTarget | Extract<TrackerTargetRef, { kind: 'folder' }>

export function torrentDownloadRoot(target: TorrentDownloadTarget): LibraryRoot['id'] {
	if (target.kind === 'folder') {
		return target.root
	}
	return target.kind === 'movie' ? 'movies' : 'tvshows'
}

interface TorrentManifestMember {
	path: string
	size: number
}

interface QbittorrentAcquisitionMember extends TorrentManifestMember {
	progress: number
	priority: number
}

export interface QbittorrentAddedTorrent {
	hash: string
	savePath: string
	files?: string[]
	members?: QbittorrentAcquisitionMember[]
	atomicMembers?: boolean
	downloadPath?: string
	contentPath?: string
	rootPath?: string
	autoTmm?: boolean
	shareLimitAction?: string
	state?: string
	totalSize?: number
	amountLeft?: number
	completedBytes?: number
	progress?: number
}

interface QbittorrentTorrentEntry {
	hash: string
	name: string
	tracker?: string
	totalSize?: number
}

export interface TorrentDestination {
	savePath: string
	localDirectory: string
	contentLayout: 'Original' | 'NoSubfolder' | 'Subfolder'
	paths: string[]
	warnings: string[]
	files: string[]
	hash: string
	relativeDirectory: string
	rootIdentity: string
}

export class QbittorrentAcquisitionError extends Error {
	readonly status?: number

	constructor(message: string, status?: number) {
		super(message)
		this.name = 'QbittorrentAcquisitionError'
		this.status = status
	}
}

export class TorrentDestinationError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'TorrentDestinationError'
	}
}

const HASH = /^(?:[\da-f]{40}|[\da-f]{64})$/i
const INVALID_PATH_CHARACTER = /[\\:<>|"*?\p{Cc}]/u
const SEASON_FOLDER = /^(?:season[ ._-]*|s)(\d{1,4})$/i
const SPECIALS_FOLDER = /^specials$/i
const TRAILING_SLASHES = /\/+$/
const INCOMPLETE_SUFFIX = /\.!qb$/i
const REQUEST_TIMEOUT_MS = 15_000
const TORRENT_HASH_BATCH_SIZE = 25

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value)
}

function torrentHash(value: unknown): string | undefined {
	return typeof value === 'string' && HASH.test(value) ? value.toLowerCase() : undefined
}

function requireTorrentHash(value: unknown): string {
	const hash = torrentHash(value)
	if (hash === undefined) {
		throw new QbittorrentAcquisitionError('The qBittorrent torrent ID is invalid.')
	}
	return hash
}

function* torrentHashBatches(hashes: string[]) {
	const uniqueHashes = [...new Set(hashes.map(requireTorrentHash))]
	for (let start = 0; start < uniqueHashes.length; start += TORRENT_HASH_BATCH_SIZE) {
		yield uniqueHashes.slice(start, start + TORRENT_HASH_BATCH_SIZE)
	}
}

function readTorrentEntries(value: unknown, hashes: string[], includeTotalSize: boolean): QbittorrentTorrentEntry[] {
	const expected = new Set(hashes)
	const message = 'qBittorrent did not return valid entries for the requested torrents.'
	if (!Array.isArray(value)) {
		throw new QbittorrentAcquisitionError(message)
	}
	return value.map((row: unknown) => {
		if (!isRecord(row)) {
			throw new QbittorrentAcquisitionError(message)
		}
		const hash = torrentHash(row.hash)
		if (!(hash && expected.delete(hash) && typeof row.name === 'string' && row.name.trim())) {
			throw new QbittorrentAcquisitionError(message)
		}
		const tracker = torrentTrackerHostname(row.tracker)
		const totalSize = includeTotalSize ? nonnegativeInteger(row.total_size) || nonnegativeInteger(row.size) : undefined
		return { hash, name: row.name, ...(tracker ? { tracker } : {}), ...(totalSize ? { totalSize } : {}) }
	})
}

function pathSegments(path: string): string[] {
	const segments = path.split('/')
	if (segments.some((part) => part.trim() === '' || part === '.' || part === '..' || INVALID_PATH_CHARACTER.test(part))) {
		throw new TorrentDestinationError('The torrent or library folder contains an unsafe path.')
	}
	return segments
}

function absoluteTorrentPath(value: unknown): string | undefined {
	if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) {
		return
	}
	const path = value.replace(TRAILING_SLASHES, '') || '/'
	if (path !== '/') {
		pathSegments(path.slice(1))
	}
	return path
}

function defaultTorrentDirectory(value: unknown, label: string): string {
	try {
		const path = absoluteTorrentPath(value)
		if (path !== undefined) {
			return path
		}
	} catch (error) {
		if (!(error instanceof TorrentDestinationError)) {
			throw error
		}
	}
	throw new QbittorrentAcquisitionError(`qBittorrent did not return a valid ${label} folder.`)
}

export function libraryTorrentFolder(root: LibraryRoot, relativeFolder: string): string {
	const rootPath = absoluteTorrentPath(root.torrentPath)
	if (rootPath === undefined || rootPath.trim() !== rootPath) {
		throw new TorrentDestinationError('The configured qBittorrent root is invalid.')
	}
	const location = relativeFolder ? posix.join(rootPath, ...pathSegments(relativeFolder)) : rootPath
	if (location.trim() !== location) {
		throw new TorrentDestinationError('The qBittorrent save path has unsupported surrounding whitespace.')
	}
	return location
}

function foldedPath(path: string): string {
	return path.normalize('NFC').toLowerCase()
}

function checkedFiles(value: unknown, key: 'name' | 'path'): string[] | undefined {
	if (!Array.isArray(value) || value.length === 0) {
		return
	}
	const files = value.map((file: unknown) => (isRecord(file) ? file[key] : undefined))
	if (files.every((file): file is string => typeof file === 'string')) {
		validateFileNames(files)
		return files
	}
}

function nonnegativeInteger(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function readProgress(value: unknown): number | undefined {
	return typeof value === 'number' && value >= 0 && value <= 1 ? value : undefined
}

function manifestMembers(rawFiles: unknown, files: string[]): TorrentManifestMember[] | undefined {
	if (!Array.isArray(rawFiles)) {
		return
	}
	const members: TorrentManifestMember[] = []
	for (const [index, raw] of rawFiles.entries()) {
		const size = nonnegativeInteger(isRecord(raw) ? raw.length : undefined)
		if (size === undefined) {
			return
		}
		members.push({ path: files[index], size })
	}
	return members
}

function acquisitionMembers(rawFiles: unknown, paths: string[] | undefined): QbittorrentAcquisitionMember[] | undefined {
	if (!(Array.isArray(rawFiles) && paths)) {
		return
	}
	const members: QbittorrentAcquisitionMember[] = []
	for (const [index, raw] of rawFiles.entries()) {
		if (!isRecord(raw)) {
			return
		}
		const size = nonnegativeInteger(raw.size)
		const priority = nonnegativeInteger(raw.priority)
		const progress = readProgress(raw.progress)
		if (size === undefined || priority === undefined || progress === undefined) {
			return
		}
		members.push({ path: paths[index], size, priority, progress })
	}
	return members
}

function validateFileNames(files: string[]): void {
	const pathNodes = new Map<string, { path: string; directory: boolean }>()
	for (const file of files) {
		const segments = pathSegments(file)
		let path = ''
		for (const [index, segment] of segments.entries()) {
			path = path ? `${path}/${segment}` : segment
			const key = foldedPath(path)
			const directory = index !== segments.length - 1
			const prior = pathNodes.get(key)
			if (prior && (!(prior.directory && directory) || prior.path !== path)) {
				throw new TorrentDestinationError('The torrent contains overlapping file paths.')
			}
			pathNodes.set(key, { path, directory })
		}
		if (INCOMPLETE_SUFFIX.test(file)) {
			throw new TorrentDestinationError('The torrent contains a file named like a partial download.')
		}
	}
}

function uploadForm(bytes: Uint8Array): FormData {
	const form = new FormData()
	form.set('torrents', new Blob([new Uint8Array(bytes)], { type: 'application/x-bittorrent' }), 'release.torrent')
	return form
}

function describeAddedTorrent(row: Record<string, unknown>, hash: string): QbittorrentAddedTorrent {
	const savePath = absoluteTorrentPath(row.save_path)
	if (torrentHash(row.hash) !== hash || savePath === undefined) {
		throw new QbittorrentAcquisitionError('qBittorrent did not return the requested torrent with a valid save path.')
	}
	const downloadPath = row.download_path === '' ? '' : absoluteTorrentPath(row.download_path)
	if (row.download_path !== undefined && downloadPath === undefined) {
		throw new QbittorrentAcquisitionError('qBittorrent returned an invalid incomplete-download path.')
	}
	const files = checkedFiles(row.files, 'name')
	const members = acquisitionMembers(row.files, files)
	return {
		hash,
		savePath,
		files,
		members,
		atomicMembers: members !== undefined,
		downloadPath,
		contentPath: absoluteTorrentPath(row.content_path),
		rootPath: row.root_path === '' ? '' : absoluteTorrentPath(row.root_path),
		autoTmm: typeof row.auto_tmm === 'boolean' ? row.auto_tmm : undefined,
		...(typeof row.share_limit_action === 'string' ? { shareLimitAction: row.share_limit_action } : {}),
		state: typeof row.state === 'string' ? row.state : undefined,
		totalSize: nonnegativeInteger(row.total_size),
		amountLeft: nonnegativeInteger(row.amount_left),
		completedBytes: nonnegativeInteger(row.completed),
		progress: readProgress(row.progress),
	}
}

function verifyCrossSeedPreferences(value: unknown): void {
	if (!isRecord(value)) {
		throw new QbittorrentAcquisitionError('Could not verify the qBittorrent cross-seed preferences.')
	}
	if (value.preallocate_all !== false) {
		throw new TorrentDestinationError('Disable qBittorrent disk preallocation before cross-seeding shared files.')
	}
	if (value.use_unwanted_folder === true && value.excluded_file_names_enabled !== false) {
		throw new TorrentDestinationError('Disable the qBittorrent unwanted folder or filename filter before cross-seeding shared files.')
	}
}

export function createQbittorrentAcquisition(target: URL, apiKey: string) {
	const base = new URL(target)
	base.pathname = `${base.pathname.replace(TRAILING_SLASHES, '')}/api/v2/`
	base.search = ''
	base.hash = ''

	async function request(endpoint: string, body?: FormData | URLSearchParams): Promise<Response> {
		const action = posix.basename(endpoint.split('?')[0])
		const response = await fetch(new URL(endpoint, base), {
			method: body ? 'POST' : 'GET',
			body,
			headers: { Authorization: `Bearer ${apiKey}` },
			redirect: 'error',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		}).catch(() => {
			throw new QbittorrentAcquisitionError(`The qBittorrent ${action} request failed or timed out.`)
		})
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined)
			throw new QbittorrentAcquisitionError(`qBittorrent rejected ${action} (HTTP ${response.status}).`, response.status)
		}
		return response
	}

	async function readJson(response: Response): Promise<unknown> {
		return response.json().catch(() => {
			throw new QbittorrentAcquisitionError('qBittorrent returned an unreadable response.')
		})
	}

	return {
		async parse(bytes: Uint8Array): Promise<TorrentManifest> {
			const value = await readJson(await request('torrents/parseMetadata', uploadForm(bytes)))
			const row: unknown = Array.isArray(value) && value.length === 1 ? value[0] : undefined
			if (isRecord(row) && isRecord(row.info)) {
				const hash = torrentHash(row.hash)
				const files = checkedFiles(row.info.files, 'path')
				if (hash && files) {
					const name = typeof row.info.name === 'string' && row.info.name.trim() ? row.info.name : undefined
					return { hash, files, name, members: manifestMembers(row.info.files, files) }
				}
			}
			throw new QbittorrentAcquisitionError('qBittorrent did not return valid torrent metadata.')
		},

		async find(id: string): Promise<QbittorrentAddedTorrent | undefined> {
			const hash = requireTorrentHash(id)
			const value = await readJson(await request(`torrents/info?${new URLSearchParams({ hashes: hash, includeFiles: 'true' })}`))
			if (Array.isArray(value) && value.length === 0) {
				return
			}
			const row: unknown = Array.isArray(value) && value.length === 1 ? value[0] : undefined
			if (!isRecord(row)) {
				throw new QbittorrentAcquisitionError('qBittorrent did not return the requested torrent.')
			}
			const result = describeAddedTorrent(row, hash)
			if (result.files === undefined && row.has_metadata === true) {
				const files = await readJson(await request(`torrents/files?${new URLSearchParams({ hash })}`))
				result.files = checkedFiles(files, 'name')
				result.members = acquisitionMembers(files, result.files)
			}
			return result
		},

		async listTorrentEntries(hashes: string[], { includeTotalSize = false } = {}): Promise<QbittorrentTorrentEntry[]> {
			const entries: QbittorrentTorrentEntry[] = []
			for (const batch of torrentHashBatches(hashes)) {
				const params = new URLSearchParams({ hashes: batch.join('|') })
				const value = await readJson(await request(`torrents/info?${params}`))
				entries.push(...readTorrentEntries(value, batch, includeTotalSize))
			}
			return entries
		},

		async removeTorrents(hashes: string[]): Promise<void> {
			for (const batch of torrentHashBatches(hashes)) {
				const response = await request('torrents/delete', new URLSearchParams({ hashes: batch.join('|'), deleteFiles: 'false' }))
				await response.body?.cancel().catch(() => undefined)
			}
		},

		async checkCrossSeedPreferences(): Promise<void> {
			verifyCrossSeedPreferences(await readJson(await request('app/preferences')))
		},

		async defaultDirectories(): Promise<{ savePath: string; downloadPath?: string }> {
			const preferences = await readJson(await request('app/preferences'))
			if (!isRecord(preferences)) {
				throw new QbittorrentAcquisitionError('Could not read the qBittorrent download folders.')
			}
			const savePath = defaultTorrentDirectory(preferences.save_path, 'default save')
			if (preferences.temp_path_enabled === true) {
				return { savePath, downloadPath: defaultTorrentDirectory(preferences.temp_path, 'incomplete download') }
			}
			return { savePath }
		},

		async addStopped(
			bytes: Uint8Array,
			plan: Pick<TorrentDestination, 'hash' | 'contentLayout'> & { savePath?: string },
			shareLimitAction?: 'Stop'
		): Promise<void> {
			const body = uploadForm(bytes)
			body.set('stopped', 'true')
			body.set('skip_checking', 'false')
			if (plan.savePath !== undefined) {
				body.set('savepath', plan.savePath)
				body.set('autoTMM', 'false')
				body.set('useDownloadPath', 'false')
			}
			body.set('contentLayout', plan.contentLayout)
			if (shareLimitAction) {
				body.set('shareLimitAction', shareLimitAction)
			}
			const value = await readJson(await request('torrents/add', body))
			if (
				!isRecord(value) ||
				value.success_count !== 1 ||
				!Array.isArray(value.added_torrent_ids) ||
				value.added_torrent_ids.length !== 1 ||
				torrentHash(value.added_torrent_ids[0]) !== plan.hash
			) {
				throw new QbittorrentAcquisitionError('qBittorrent did not confirm that it added the requested torrent.')
			}
		},

		async setLocation(hash: string, location: string): Promise<void> {
			const id = requireTorrentHash(hash)
			const path = absoluteTorrentPath(location)
			if (path === undefined || path.trim() !== path) {
				throw new TorrentDestinationError('The qBittorrent save path is invalid.')
			}
			const response = await request('torrents/setLocation', new URLSearchParams({ hashes: id, location: path }))
			await response.body?.cancel().catch(() => undefined)
		},

		async recheck(hash: string): Promise<void> {
			const id = requireTorrentHash(hash)
			const response = await request('torrents/recheck', new URLSearchParams({ hashes: id }))
			await response.body?.cancel().catch(() => undefined)
		},

		async start(hash: string): Promise<void> {
			const id = requireTorrentHash(hash)
			const response = await request('torrents/start', new URLSearchParams({ hashes: id }))
			await response.body?.cancel().catch(() => undefined)
		},
	}
}

function lstatIfPresent(path: string) {
	return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== 'ENOENT') {
			throw new TorrentDestinationError('The library destination could not be inspected.')
		}
		return undefined
	})
}

async function checkDirectory(path: string): Promise<boolean> {
	const stats = await lstatIfPresent(path)
	if (!stats) {
		return false
	}
	if (!stats.isDirectory() || (await realpath(path).catch(() => undefined)) !== path) {
		throw new TorrentDestinationError('A destination folder is blocked or resolves through a symbolic link.')
	}
	return true
}

async function rootSnapshot(root: LibraryRoot) {
	const path = resolve(root.localPath)
	const stats = await lstatIfPresent(path)
	if (!stats?.isDirectory()) {
		throw new TorrentDestinationError('The local library root is unavailable.')
	}
	const localPath = await realpath(path).catch(() => undefined)
	if (!localPath) {
		throw new TorrentDestinationError('The local library root is unavailable.')
	}
	const canonicalStats = await lstatIfPresent(localPath)
	if (!canonicalStats?.isDirectory() || canonicalStats.dev !== stats.dev || canonicalStats.ino !== stats.ino) {
		throw new TorrentDestinationError('The local library root changed while it was inspected.')
	}
	let identity = `${stats.dev}:${stats.ino}`
	if (root.marker) {
		const markerPath = join(localPath, ...pathSegments(root.marker))
		const marker = await lstatIfPresent(markerPath)
		if (!marker?.isFile() || (await realpath(markerPath).catch(() => undefined)) !== markerPath) {
			throw new TorrentDestinationError('The library root marker is unavailable.')
		}
		identity += `:${marker.dev}:${marker.ino}`
	}
	const torrentPath = libraryTorrentFolder(root, '')
	return { localPath, torrentPath, identity }
}

export function safeMediaFolderName(title: string): string {
	const folder = title
		.replace(/[\/\\:<>|"*?\p{Cc}]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.replace(/^[. ]+|[. ]+$/g, '')
	if (!folder) {
		throw new TorrentDestinationError('The selected media title cannot be used as a folder name.')
	}
	return folder
}

export function movieTorrentFolder(manifest: TorrentManifest): string {
	const [firstFile] = manifest.files
	if (!firstFile) {
		throw new TorrentDestinationError('The torrent or library selection is invalid.')
	}
	const folder = normalizeMovieTorrentFolder(manifest.name ?? firstFile, firstFile)
	return folder === undefined ? '' : safeMediaFolderName(folder)
}

function seasonNumber(name: string): number | undefined {
	const match = SEASON_FOLDER.exec(name)
	if (match) {
		return Number(match[1])
	}
	return SPECIALS_FOLDER.test(name) ? 0 : undefined
}

async function seasonDirectory(
	base: string,
	showFolder: string,
	target: Extract<TrackerMediaTarget, { kind: 'episode' }>,
	internalFolder?: string
): Promise<string> {
	if (target.seasonFolder) {
		const path = pathSegments(target.seasonFolder).join('/')
		const folder = posix.relative(showFolder, path)
		if (folder && folder !== '..' && !folder.startsWith('../') && seasonNumber(posix.basename(folder)) === target.season) {
			return path
		}
	}
	const showPath = join(base, ...pathSegments(showFolder))
	if (await checkDirectory(showPath)) {
		const names = await readdir(showPath).catch(() => {
			throw new TorrentDestinationError('The existing TV show folder could not be inspected.')
		})
		const matches = names.filter((name) => seasonNumber(name) === target.season)
		if (matches.length > 1) {
			throw new TorrentDestinationError('The show has more than one folder for the selected season.')
		}
		if (matches.length === 1) {
			return posix.join(showFolder, matches[0])
		}
	}
	const name = target.season === 0 ? 'Specials' : `Season.${String(target.season).padStart(2, '0')}`
	return posix.join(showFolder, internalFolder ?? name)
}

function stripReleaseFolder(files: string[]): { contentLayout: TorrentDestination['contentLayout']; files: string[] } {
	const root = files[0].split('/')[0]
	if (files.every((file) => file.startsWith(`${root}/`))) {
		return { contentLayout: 'NoSubfolder', files: files.map((file) => file.slice(root.length + 1)) }
	}
	return { contentLayout: 'Original', files }
}

interface EpisodeVideo {
	path: string
	coordinates: ReturnType<typeof parseEpisode>['coordinates']
}

function seasonLayout(videos: EpisodeVideo[], selectedSeason: number): Map<number, string> {
	const seasonFolders = new Map<number, string>()
	for (const { path, coordinates } of videos) {
		const [head] = path.split('/')
		const folderSeason = path.includes('/') ? seasonNumber(head) : undefined
		// Season folders inside the package must agree with the files they contain.
		const season = folderSeason ?? selectedSeason
		if (!coordinates.every((coordinate) => coordinate.season === season)) {
			throw new TorrentDestinationError('The torrent has a video in a missing or incorrect season folder.')
		}
		const folder = folderSeason === undefined ? '' : head
		const previousFolder = seasonFolders.get(season)
		if (previousFolder !== undefined && previousFolder !== folder) {
			throw new TorrentDestinationError('The torrent has ambiguous season folders.')
		}
		seasonFolders.set(season, folder)
	}
	return seasonFolders
}

async function episodeDestination(
	localRoot: string,
	showFolder: string,
	target: Extract<TrackerMediaTarget, { kind: 'episode' }>,
	originalFiles: string[],
	files: string[]
) {
	const videos = originalFiles
		.map((file, index) => ({ file, index }))
		.filter(({ file }) => isMediaVideo(file))
		.map(({ file, index }) => ({ path: files[index], coordinates: parseEpisode(file).coordinates }))
	const matches = ({ season, number }: { season: number; number: number }) => season === target.season && number === target.episode
	if (!videos.some(({ coordinates }) => coordinates.some(matches))) {
		throw new TorrentDestinationError('The torrent files do not identify the selected episode.')
	}
	if (videos.some(({ coordinates }) => coordinates.length === 0)) {
		throw new TorrentDestinationError('Some video files in this release could not be assigned to an episode.')
	}
	const warnings = videos.some(({ coordinates }) => !coordinates.every(matches)) ? ['This release also downloads other episodes.'] : []
	const seasonFolders = seasonLayout(videos, target.season)
	if (seasonFolders.size === 1 && seasonFolders.get(target.season) === '') {
		return { relativeDirectory: showFolder, warnings }
	}
	for (const [season, internalFolder] of seasonFolders) {
		const seasonTarget = season === target.season ? target : { ...target, season, seasonFolder: undefined }
		const relative = await seasonDirectory(localRoot, showFolder, seasonTarget, internalFolder)
		if (!internalFolder || posix.relative(showFolder, relative) !== internalFolder) {
			throw new TorrentDestinationError('The torrent season folders do not match the library layout for this show.')
		}
	}
	return { relativeDirectory: showFolder, warnings }
}

async function checkLocalPaths(localRoot: string, relativeDirectory: string, files: string[]): Promise<void> {
	const checkedDirectories = new Map<string, boolean>([[localRoot, true]])
	const destination = relativeDirectory ? pathSegments(relativeDirectory) : []
	for (const file of files) {
		const segments = [...destination, ...pathSegments(file)]
		let directory = localRoot
		let parentExists = true
		for (const segment of segments.slice(0, -1)) {
			const next = join(directory, segment)
			parentExists = parentExists && (checkedDirectories.get(next) ?? (await checkDirectory(next)))
			checkedDirectories.set(next, parentExists)
			directory = next
		}
		if (!parentExists) {
			continue
		}
		const output = join(directory, segments[segments.length - 1])
		if ((await lstatIfPresent(output)) || (await lstatIfPresent(`${output}.!qB`))) {
			throw new TorrentDestinationError('A file or partial download already exists at the torrent destination.')
		}
	}
}

export async function planManualTorrentDestination(
	root: LibraryRoot,
	savePath: string,
	contentLayout: TorrentDestination['contentLayout'],
	manifest: TorrentManifest
): Promise<TorrentDestination> {
	const snapshot = await rootSnapshot(root)
	const absolutePath = absoluteTorrentPath(savePath)
	const hash = requireTorrentHash(manifest.hash)
	if (absolutePath === undefined || absolutePath.trim() !== absolutePath || manifest.files.length === 0) {
		throw new TorrentDestinationError('Enter an absolute save path and select a torrent with files.')
	}
	const relativeDirectory = posix.relative(snapshot.torrentPath, absolutePath)
	if (relativeDirectory === '..' || relativeDirectory.startsWith('../')) {
		throw new TorrentDestinationError('Choose a save path inside a configured library mount to verify it.')
	}
	const stripped = stripReleaseFolder(manifest.files)
	let files = manifest.files
	if (contentLayout === 'NoSubfolder') {
		files = stripped.files
	} else if (contentLayout === 'Subfolder' && stripped.contentLayout === 'Original') {
		const original = manifest.files[0]
		const folder = original.slice(0, original.length - posix.extname(original).length)
		files = manifest.files.map((file) => posix.join(folder, file))
	}
	const plan: TorrentDestination = {
		hash,
		savePath: absolutePath,
		localDirectory: join(snapshot.localPath, ...(relativeDirectory ? pathSegments(relativeDirectory) : [])),
		contentLayout,
		paths: files.map((file) => posix.join(absolutePath, file)),
		warnings: [],
		files,
		relativeDirectory,
		rootIdentity: snapshot.identity,
	}
	await verifyTorrentDestination(root, plan)
	return plan
}

export async function planTorrentDestination(
	root: LibraryRoot,
	target: TorrentDownloadTarget,
	manifest: TorrentManifest
): Promise<TorrentDestination> {
	const snapshot = await rootSnapshot(root)
	const expectedRoot = torrentDownloadRoot(target)
	const hash = torrentHash(manifest.hash)
	if (root.id !== expectedRoot || !hash || manifest.files.length === 0) {
		throw new TorrentDestinationError('The torrent or library selection is invalid.')
	}
	validateFileNames(manifest.files)
	if (!manifest.files.some(isMediaVideo)) {
		throw new TorrentDestinationError('The torrent does not contain a supported video file.')
	}
	const folder =
		target.kind === 'folder'
			? target.path
			: target.kind === 'movie'
				? movieTorrentFolder(manifest)
				: target.folder || safeMediaFolderName(target.title)
	const relativeFolder = folder ? pathSegments(folder).join('/') : ''
	const { contentLayout, files } =
		target.kind === 'movie' ? { contentLayout: 'Original' as const, files: manifest.files } : stripReleaseFolder(manifest.files)
	const { relativeDirectory, warnings } =
		target.kind === 'episode'
			? await episodeDestination(snapshot.localPath, relativeFolder, target, manifest.files, files)
			: { relativeDirectory: relativeFolder, warnings: [] }
	const savePath = posix.join(snapshot.torrentPath, relativeDirectory)
	if (savePath.trim() !== savePath) {
		throw new TorrentDestinationError('The qBittorrent save path has unsupported surrounding whitespace.')
	}
	const plan = {
		hash,
		savePath,
		localDirectory: join(snapshot.localPath, ...(relativeDirectory ? pathSegments(relativeDirectory) : [])),
		contentLayout,
		paths: files.map((file) => posix.join(savePath, file)),
		warnings,
		files,
		relativeDirectory,
		rootIdentity: snapshot.identity,
	}
	await verifyTorrentDestination(root, plan)
	return plan
}

export async function verifyTorrentDestination(root: LibraryRoot, plan: TorrentDestination): Promise<void> {
	const snapshot = await rootSnapshot(root)
	const localDirectory = join(snapshot.localPath, ...(plan.relativeDirectory ? pathSegments(plan.relativeDirectory) : []))
	const savePath = posix.join(snapshot.torrentPath, plan.relativeDirectory)
	if (snapshot.identity !== plan.rootIdentity || localDirectory !== plan.localDirectory || savePath !== plan.savePath) {
		throw new TorrentDestinationError('The library root or save path changed after the destination was prepared.')
	}
	validateFileNames(plan.files)
	if (plan.files.length !== plan.paths.length || plan.files.some((file, index) => posix.join(savePath, file) !== plan.paths[index])) {
		throw new TorrentDestinationError('The destination no longer matches the torrent files.')
	}
	await checkLocalPaths(snapshot.localPath, plan.relativeDirectory, plan.files)
}
