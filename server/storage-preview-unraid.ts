import { execFile } from 'node:child_process'
import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { isLibraryFolderPath } from './library-folder-path.ts'

export interface UnraidPreviewEntry {
	torrentPath: string
	localPath: string
	share: 'movies' | 'tvshows'
	relativePath: string
	size: number
}

export interface UnraidPreviewSource {
	id: string
	path: string
	unraidDevice: string
}

interface Location {
	volumeId: string
	verified: boolean
	identity?: string
}

interface Result {
	locations: Map<string, Location>
	checkedPaths: number
	totalPaths: number
	complete: boolean
}

type Observation =
	| { kind: 'absent' }
	| { kind: 'unreadable' }
	| { kind: 'present'; source: UnraidPreviewSource; path: string; stats?: BigIntStats }

const CONCURRENCY = 8
const PREVIEW_TIMEOUT_MS = 8_000
const ATTRIBUTE_TIMEOUT_MS = 800
const runAttribute = promisify(execFile)

function validPath(path: string) {
	return isAbsolute(path) && resolve(path) === path && !path.includes('\0')
}

function validEntry(entry: UnraidPreviewEntry) {
	return (
		entry.relativePath &&
		isLibraryFolderPath(entry.relativePath) &&
		(entry.share === 'movies' || entry.share === 'tvshows') &&
		validPath(entry.localPath) &&
		entry.localPath.endsWith(`${sep}${entry.relativePath.split('/').join(sep)}`) &&
		Number.isSafeInteger(entry.size) &&
		entry.size >= 0
	)
}

function sameEntry(a: UnraidPreviewEntry, b: UnraidPreviewEntry) {
	return (
		a.torrentPath === b.torrentPath &&
		a.localPath === b.localPath &&
		a.share === b.share &&
		a.relativePath === b.relativePath &&
		a.size === b.size
	)
}

function sameSource(a: UnraidPreviewSource, b: UnraidPreviewSource) {
	return a.id === b.id && a.path === b.path && a.unraidDevice === b.unraidDevice
}

function sameList<T>(a: readonly T[], b: readonly T[], equal: (a: T, b: T) => boolean) {
	return a === b || (a.length === b.length && a.every((value, index) => equal(value, b[index])))
}

function uniqueEntries(entries: readonly UnraidPreviewEntry[]) {
	const byPath = new Map<string, UnraidPreviewEntry | null>()
	for (const entry of entries) {
		const previous = byPath.get(entry.torrentPath)
		if (previous === undefined) {
			byPath.set(entry.torrentPath, entry)
		} else if (previous && !sameEntry(previous, entry)) {
			byPath.set(entry.torrentPath, null)
		}
	}
	return { entries: [...byPath.values()].filter((entry) => entry !== null), totalPaths: byPath.size }
}

async function observePhysical(entry: UnraidPreviewEntry, source: UnraidPreviewSource, signal: AbortSignal): Promise<Observation> {
	const path = join(source.path, entry.share, entry.relativePath)
	let stats: BigIntStats
	try {
		stats = await lstat(path, { bigint: true })
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable' }
	}
	try {
		if (stats.isFile() && stats.size === BigInt(entry.size) && !signal.aborted && (await realpath(path)) === path) {
			return { kind: 'present', source, path, stats }
		}
	} catch {
		// A path which vanished or changed after lstat is still an unresolved candidate.
	}
	return { kind: 'present', source, path }
}

function sameFile(a: BigIntStats, b: BigIntStats) {
	return (
		a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink
	)
}

async function verifyLocation(
	entry: UnraidPreviewEntry,
	{ source, path, stats }: Extract<Observation, { kind: 'present' }>,
	binaryPath: string | undefined,
	signal: AbortSignal
): Promise<{ location: Location; complete: boolean }> {
	const ambiguous = { volumeId: source.id, verified: false }
	try {
		const logical = await lstat(entry.localPath, { bigint: true })
		if (!(stats && logical.isFile() && logical.size === stats.size && (await realpath(entry.localPath)) === entry.localPath)) {
			return { location: ambiguous, complete: false }
		}
		signal.throwIfAborted()
		const { stdout } = await runAttribute(
			'getfattr',
			['--absolute-names', '--only-values', '--no-dereference', '-n', 'system.LOCATION', '--', entry.localPath],
			{
				encoding: 'utf8',
				env: { PATH: binaryPath ?? process.env.PATH, LANG: 'C' },
				maxBuffer: 4096,
				timeout: ATTRIBUTE_TIMEOUT_MS,
				signal,
			}
		)
		// Older shfs versions can include a single terminating NUL.
		const raw = stdout.trim()
		const branch = raw.endsWith('\0') ? raw.slice(0, -1) : raw
		if (branch !== source.unraidDevice) {
			return { location: ambiguous, complete: Boolean(branch) }
		}
		signal.throwIfAborted()
		const current = await lstat(path, { bigint: true })
		if (!(current.isFile() && sameFile(stats, current) && (await realpath(path)) === path)) {
			return { location: ambiguous, complete: false }
		}
		return {
			location: { volumeId: source.id, verified: true, ...(current.nlink > 1n ? { identity: `${current.dev}:${current.ino}` } : {}) },
			complete: true,
		}
	} catch {
		return { location: ambiguous, complete: false }
	}
}

async function observeEntry(
	entry: UnraidPreviewEntry,
	sources: readonly UnraidPreviewSource[],
	binaryPath: string | undefined,
	signal: AbortSignal
): Promise<{ location?: Location; complete: boolean }> {
	if (!validEntry(entry)) {
		return { complete: false }
	}
	const present: Extract<Observation, { kind: 'present' }>[] = []
	let complete = sources.length > 0
	for (const source of sources) {
		if (signal.aborted) {
			return { complete: false }
		}
		if (!validPath(source.path)) {
			complete = false
			continue
		}
		const observation = await observePhysical(entry, source, signal)
		if (observation.kind === 'present') {
			present.push(observation)
		} else if (observation.kind === 'unreadable') {
			complete = false
		}
	}
	const first = present[0]
	if (!first) {
		return { complete }
	}
	if (present.length > 1 || !complete || !first.stats) {
		return {
			location: { volumeId: first.source.id, verified: false },
			complete: complete && present.every(({ stats }) => Boolean(stats)),
		}
	}
	return verifyLocation(entry, first, binaryPath, signal)
}

export function createUnraidPreviewResolver(binaryPath?: string) {
	let active: { entries: readonly UnraidPreviewEntry[]; sources: readonly UnraidPreviewSource[]; result: Promise<Result> } | undefined
	return (entries: readonly UnraidPreviewEntry[], sources: readonly UnraidPreviewSource[]): Promise<Result> => {
		if (active && sameList(entries, active.entries, sameEntry) && sameList(sources, active.sources, sameSource)) {
			return active.result
		}
		const { entries: unique, totalPaths } = uniqueEntries(entries)
		if (active) {
			return Promise.resolve({ locations: new Map(), checkedPaths: 0, totalPaths, complete: false })
		}
		const controller = new AbortController()
		const locations = new Map<string, Location>()
		let cursor = 0
		let checkedPaths = 0
		let complete = unique.length === totalPaths
		const snapshot = (complete: boolean): Result => ({ locations: new Map(locations), checkedPaths, totalPaths, complete })
		async function worker() {
			while (!controller.signal.aborted && cursor < unique.length) {
				const entry = unique[cursor++]
				const result = await observeEntry(entry, sources, binaryPath, controller.signal)
				if (controller.signal.aborted) {
					return
				}
				if (result.location) {
					locations.set(entry.torrentPath, result.location)
				}
				checkedPaths++
				complete &&= result.complete
			}
		}
		let timer: ReturnType<typeof setTimeout>
		const deadline = new Promise<Result>((done) => {
			timer = setTimeout(() => {
				controller.abort()
				done(snapshot(false))
			}, PREVIEW_TIMEOUT_MS)
		})
		// The flight remains active until its actual filesystem operations settle, even if the request times out.
		const work = Promise.all(Array.from({ length: Math.min(unique.length, CONCURRENCY) }, worker))
			.then(() => snapshot(complete && checkedPaths === totalPaths))
			.catch(() => snapshot(false))
			.finally(() => {
				clearTimeout(timer)
				active = undefined
			})
		const result = Promise.race([work, deadline])
		active = { entries, sources, result }
		return result
	}
}
