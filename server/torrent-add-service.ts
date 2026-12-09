import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

import { normalizeTorrentFolder } from '../src/components/torrentTable/normalizeTorrentPath.ts'
import type {
	TorrentAddJob,
	TorrentAddJobAction,
	TorrentAddOutcome,
	TorrentAddPreview,
	TrackerMetadataMatch,
	TrackerRelease,
} from '../src/types/library-acquisition.ts'
import type { LibraryFolderRef } from '../src/types/library-folder-actions.ts'
import { type CrossSeedDestination, type TorrentAddPlan, crossSeedState, planCrossSeed, verifyCrossSeedSource } from './cross-seed-add.ts'
import type { LibraryRoot } from './library-files.ts'
import { MediaCatalogError } from './media-catalog.ts'
import {
	QbittorrentAcquisitionError,
	type QbittorrentAddedTorrent,
	type TorrentDestination,
	TorrentDestinationError,
	type TorrentDownloadTarget,
	type TorrentManifest,
	type createQbittorrentAcquisition,
	libraryTorrentFolder,
	movieTorrentFolder,
	planManualTorrentDestination,
	planTorrentDestination,
	torrentDownloadRoot,
	verifyTorrentDestination,
} from './qbittorrent-acquisition.ts'
import { logTrackerSearch } from './tracker-search.ts'

const PREVIEW_TTL = 15 * 60 * 1000
const MAX_PREVIEWS = 20
const JOB_POLL_MS = 3_000
const ADD_SETTLE_MS = 2 * 60_000
const RECHECK_TIMEOUT_MS = 12 * 60 * 60_000
const RECHECK_STATE_GRACE_MS = 15_000
const STOPPED_STATES = new Set(['stoppedDL', 'stoppedUP', 'pausedDL', 'pausedUP'])
const STARTUP_STATES = new Set(['checkingResumeData', 'checkingDL', 'checkingUP', 'unknown', ''])
const LOCATION_WAIT_STATES = new Set([...STARTUP_STATES, 'moving'])
const STARTED_STATES = new Set(['downloading', 'stalledDL', 'queuedDL', 'forcedDL', 'uploading', 'stalledUP', 'queuedUP', 'forcedUP'])
const CROSS_SEED_SHARE_ACTION = 'Stop'

interface PreparedAdd {
	expiresAt: number
	destination: Destination
	bytes: Uint8Array
	releaseName: string
	traceId?: string
}

type PreviewEntry = PreparedAdd | { expiresAt: number; torrent: QbittorrentAddedTorrent }
type DefaultDownloadFolder = Pick<LibraryFolderRef, 'root' | 'path'> | 'normalize'

type MappedDestination = {
	plan: TorrentDestination
	rootId: LibraryRoot['id']
	clientDefaults?: undefined
	metadata?: TrackerMetadataMatch
	manual?: true
	start?: boolean
}
type ClientDestination = {
	plan: TorrentAddPlan
	rootId?: undefined
	clientDefaults: true
	setLocation?: true
	downloadPath?: string
	metadata?: TrackerMetadataMatch
	manual?: undefined
	start: false
}
type LinkedDestination = ClientDestination & { setLocation: true }
type CrossSeed = { plan: CrossSeedDestination; rootId?: undefined; clientDefaults?: undefined }
type MediaDestination = MappedDestination | ClientDestination
type Destination = MediaDestination | CrossSeed

interface ActiveRecheck {
	phase: 'checking'
	startedAt: number
	observed: boolean
}

type AddStatus = Destination & {
	acknowledged: boolean
	createdAt?: number
	updatedAt?: number
	waitSince?: number
	startSent?: number
	locationSet?: true
	traceId?: string
	outcome?: TorrentAddOutcome
	recheck?: { phase: 'requested' } | ActiveRecheck
}

function isCrossSeed(destination: Destination): destination is CrossSeed {
	return !destination.clientDefaults && destination.rootId === undefined
}

function isStoppedDownload(destination: Destination) {
	if (isCrossSeed(destination)) {
		return false
	}
	return destination.start === false && destination.manual !== true
}

function storagePaths(destination: Destination) {
	const { plan } = destination
	const downloadPath = destination.clientDefaults ? destination.downloadPath : undefined
	return downloadPath ? [...plan.paths, ...plan.files.map((file) => posix.join(downloadPath, file))] : plan.paths
}

function canSharePayload(destination: Destination, other: Destination) {
	if (destination.clientDefaults) {
		return true
	}
	return isCrossSeed(destination) && (isCrossSeed(other) || destination.plan.sourceHash === other.plan.hash)
}

function matchesDestination(torrent: QbittorrentAddedTorrent, destination: MediaDestination) {
	const { plan } = destination
	const paths = new Set(torrent.files)
	return matchesBasicDestination(torrent, destination) && paths.size === plan.files.length && plan.files.every((path) => paths.has(path))
}

function isLinkedDownload(destination: Destination): destination is LinkedDestination {
	return destination.clientDefaults === true && destination.setLocation === true
}

function matchesBasicDestination(torrent: QbittorrentAddedTorrent, destination: MediaDestination) {
	const useDefaults = destination.clientDefaults && !isLinkedDownload(destination)
	return torrent.savePath === destination.plan.savePath && (useDefaults || (torrent.autoTmm === false && torrent.downloadPath === ''))
}

function outcome(status: TorrentAddOutcome['status'], hash: string, savePath: string, message: string): TorrentAddOutcome {
	return { status, hash, savePath, message }
}

function existing(torrent: QbittorrentAddedTorrent): TorrentAddOutcome {
	return outcome('existing', torrent.hash, torrent.savePath, 'This torrent is already in qBittorrent.')
}

function pathsOverlap(first: string, second: string) {
	return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`)
}

function clientError(error: unknown) {
	if (error instanceof TorrentDestinationError) {
		return new MediaCatalogError(409, error.message)
	}
	if (error instanceof QbittorrentAcquisitionError) {
		return new MediaCatalogError(502, error.message)
	}
	return error
}

function normalizedTorrentFolder(manifest: TorrentManifest, releaseName: string) {
	try {
		return normalizeTorrentFolder(manifest.name ?? releaseName, manifest.files[0])
	} catch {
		throw new TorrentDestinationError('Could not determine a library folder from the selected torrent name.')
	}
}

function dateLabel(value?: number) {
	return value === undefined ? null : new Date(value).toISOString()
}

function jobKind(request: AddStatus): TorrentAddJob['kind'] {
	if (isCrossSeed(request)) {
		return 'cross-seed'
	}
	return !request.clientDefaults && request.manual ? 'manual' : 'media'
}

function pendingMessage(request: AddStatus) {
	if (request.startSent !== undefined) {
		return 'Waiting for qBittorrent to confirm the start.'
	}
	if (request.locationSet) {
		return 'Waiting for qBittorrent to confirm the download location.'
	}
	if (request.recheck) {
		return 'qBittorrent is verifying the existing files.'
	}
	return request.acknowledged ? 'Waiting for qBittorrent to finish adding the torrent.' : 'Waiting to confirm the upload.'
}

function jobLog(id: string, request: AddStatus, event: string, fields: Record<string, unknown> = {}) {
	if (request.traceId) {
		logTrackerSearch(request.traceId, event, { jobId: id, kind: jobKind(request), ...fields })
	}
}

export function createTorrentAddService(
	database: DatabaseSync,
	qb: ReturnType<typeof createQbittorrentAcquisition>,
	roots: LibraryRoot[],
	onAdded: (plan: TorrentAddPlan, releaseName: string, verified?: boolean) => void,
	isOccupied: (plan: Pick<TorrentAddPlan, 'hash' | 'paths'>) => boolean | Promise<boolean>,
	verifySourceTracker: (sourceHash: string, tracker: string) => Promise<void>,
	options: { onMediaAdded?: (hash: string, metadata: TrackerMetadataMatch) => void } = {}
) {
	database.exec(`
		CREATE TABLE IF NOT EXISTS torrent_add_requests (
			id TEXT PRIMARY KEY,
			hash TEXT NOT NULL,
			release_name TEXT NOT NULL,
			record TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS torrent_add_requests_by_hash ON torrent_add_requests(hash);
	`)
	const readRequest = database.prepare('SELECT record, release_name FROM torrent_add_requests WHERE id = ?')
	const requestsByHash = database.prepare('SELECT id, record FROM torrent_add_requests WHERE hash = ?')
	const insertRequest = database.prepare('INSERT INTO torrent_add_requests (id, hash, release_name, record) VALUES (?, ?, ?, ?)')
	const updateRequest = database.prepare('UPDATE torrent_add_requests SET record = ? WHERE id = ?')
	const readRequests = database.prepare('SELECT id, record FROM torrent_add_requests')
	const history = database.prepare('SELECT id, record, release_name FROM torrent_add_requests ORDER BY rowid DESC')
	const previews = new Map<string, PreviewEntry>()
	const active = new Map<string, Promise<TorrentAddOutcome>>()
	const scheduled = new Map<string, ReturnType<typeof setTimeout>>()
	let closed = false

	function rootFor(id: LibraryRoot['id']) {
		const root = roots.find((root) => root.id === id)
		if (!root) {
			throw new MediaCatalogError(409, 'The library destination is no longer configured.')
		}
		return root
	}

	function rootForPath(savePath: string) {
		return roots
			.filter(({ torrentPath }) => torrentPath === '/' || savePath === torrentPath || savePath.startsWith(`${torrentPath}/`))
			.sort((a, b) => b.torrentPath.length - a.torrentPath.length)[0]
	}

	function cachePreview(preview: PreviewEntry, id: string = randomUUID()) {
		for (const [key, value] of previews) {
			if (value.expiresAt <= Date.now() || previews.size >= MAX_PREVIEWS) {
				previews.delete(key)
			}
		}
		previews.set(id, preview)
		return id
	}

	function plannedPreview(
		release: TrackerRelease,
		destination: Destination,
		bytes: Uint8Array,
		traceId?: string,
		confirmationId?: string
	): TorrentAddPreview {
		const { plan } = destination
		const id = cachePreview(
			{ expiresAt: Date.now() + PREVIEW_TTL, bytes, destination, releaseName: release.name, traceId },
			confirmationId
		)
		return { id, release, savePath: plan.savePath, paths: plan.paths, warnings: plan.warnings, existing: false }
	}

	function existingPreview(release: TrackerRelease, torrent: QbittorrentAddedTorrent, confirmationId?: string): TorrentAddPreview {
		const id = cachePreview({ expiresAt: Date.now() + PREVIEW_TTL, torrent }, confirmationId)
		return { id, release, savePath: torrent.savePath, paths: [], warnings: [], existing: true }
	}

	function confirmedPreview(release: TrackerRelease, id: string, plan: TorrentAddPlan): TorrentAddPreview {
		return { id, release, savePath: plan.savePath, paths: plan.paths, warnings: plan.warnings, existing: false, confirmed: true }
	}

	function confirmed(hash: string, sourceHash?: string) {
		for (const { id, record } of requestsByHash.all(hash)) {
			const request = JSON.parse(String(record)) as AddStatus
			const { plan, outcome } = request
			const original = 'sourceHash' in plan ? plan.sourceHash : undefined
			if (original === sourceHash && (!outcome || outcome.status === 'needs-review')) {
				return { id: String(id), plan, stoppedMedia: isStoppedDownload(request), clientDefaults: request.clientDefaults === true }
			}
		}
	}

	function confirmedDownload(release: TrackerRelease, hash: string, savePath?: string, clientDefaults = false) {
		const pending = confirmed(hash)
		if (!pending) {
			return
		}
		if (
			!pending.stoppedMedia ||
			pending.clientDefaults !== clientDefaults ||
			(savePath !== undefined && pending.plan.savePath !== savePath)
		) {
			throw new MediaCatalogError(409, 'An earlier confirmation already uses this torrent. Check Add history.')
		}
		return confirmedPreview(release, pending.id, pending.plan)
	}

	async function prepare(
		release: TrackerRelease,
		target: TorrentDownloadTarget,
		bytes: Uint8Array,
		traceId?: string,
		confirmationId?: string
	): Promise<TorrentAddPreview> {
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		try {
			const root = rootFor(torrentDownloadRoot(target))
			const manifest = await qb.parse(bytes)
			const selectedPath =
				target.kind === 'movie'
					? libraryTorrentFolder(root, movieTorrentFolder(manifest))
					: target.kind === 'folder'
						? posix.join(root.torrentPath, target.path)
						: undefined
			const pending = confirmedDownload(release, manifest.hash, selectedPath)
			if (pending) {
				return pending
			}
			const torrent = await qb.find(manifest.hash)
			if (torrent) {
				return existingPreview(release, torrent, confirmationId)
			}
			const plan = await planTorrentDestination(root, target, manifest)
			return plannedPreview(
				release,
				{ plan, rootId: root.id, metadata: target.kind === 'folder' ? undefined : target.metadata, start: false },
				bytes,
				traceId,
				confirmationId
			)
		} catch (error) {
			throw clientError(error)
		}
	}

	function defaultDownloadLocation(
		manifest: TorrentManifest,
		releaseName: string,
		folder?: DefaultDownloadFolder,
		metadata?: TrackerMetadataMatch
	) {
		if (folder === 'normalize') {
			try {
				const { root, path } = normalizedTorrentFolder(manifest, releaseName)
				return libraryTorrentFolder(rootFor(root), path)
			} catch (error) {
				throw clientError(error)
			}
		}
		const mappedFolder =
			folder ?? (metadata?.kind === 'movie' ? { root: 'movies' as const, path: movieTorrentFolder(manifest) } : undefined)
		return mappedFolder ? libraryTorrentFolder(rootFor(mappedFolder.root), mappedFolder.path) : undefined
	}

	async function prepareDefault(
		release: TrackerRelease,
		bytes: Uint8Array,
		traceId: string,
		confirmationId: string,
		metadata?: TrackerMetadataMatch,
		folder?: DefaultDownloadFolder
	): Promise<TorrentAddPreview> {
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		const manifest = await qb.parse(bytes)
		const { hash, files } = manifest
		const location = defaultDownloadLocation(manifest, release.name, folder, metadata)
		const pending = confirmedDownload(release, hash, location, true)
		if (pending) {
			return pending
		}
		const torrent = await qb.find(hash)
		if (torrent) {
			return existingPreview(release, torrent, confirmationId)
		}
		const { savePath, downloadPath } = location ? { savePath: location, downloadPath: undefined } : await qb.defaultDirectories()
		const plan: TorrentAddPlan = {
			hash,
			savePath,
			files,
			paths: files.map((file) => posix.join(savePath, file)),
			contentLayout: 'Original',
			warnings: [],
		}
		const destination: ClientDestination = {
			plan,
			clientDefaults: true,
			setLocation: location ? true : undefined,
			downloadPath,
			metadata,
			start: false,
		}
		return plannedPreview(release, destination, bytes, traceId, confirmationId)
	}

	async function prepareManual(
		bytes: Uint8Array,
		input: { name: string; savePath: string; layout: TorrentDestination['contentLayout']; start: boolean }
	): Promise<TorrentAddPreview> {
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		const root = rootForPath(input.savePath)
		if (!(root && posix.isAbsolute(input.savePath))) {
			throw new MediaCatalogError(409, 'Choose a save path inside a configured library mount to verify it.')
		}
		try {
			const manifest = await qb.parse(bytes)
			const release: TrackerRelease = {
				id: randomUUID(),
				tracker: 'Manual upload',
				name: input.name,
				size: null,
				seeders: null,
				completed: null,
				detailsUrl: null,
			}
			const pending = confirmed(manifest.hash)
			if (pending) {
				return confirmedPreview(release, pending.id, pending.plan)
			}
			const torrent = await qb.find(manifest.hash)
			if (torrent) {
				return existingPreview(release, torrent)
			}
			const plan = await planManualTorrentDestination(root, input.savePath, input.layout, manifest)
			if (await isOccupied(plan)) {
				throw new MediaCatalogError(409, 'Another torrent in qBittorrent uses part of this destination.')
			}
			return plannedPreview(release, { plan, rootId: root.id, manual: true, start: input.start }, bytes)
		} catch (error) {
			throw clientError(error)
		}
	}

	async function prepareCrossSeed(
		release: TrackerRelease,
		sourceHash: string,
		bytes: Uint8Array,
		traceId?: string
	): Promise<TorrentAddPreview> {
		if (closed) {
			throw new MediaCatalogError(503, 'The library server is shutting down.')
		}
		try {
			const manifest = await qb.parse(bytes)
			const pending = confirmed(manifest.hash, sourceHash)
			if (pending) {
				return confirmedPreview(release, pending.id, pending.plan)
			}
			const torrent = await qb.find(manifest.hash)
			if (torrent) {
				return existingPreview(release, torrent)
			}
			await verifySourceTracker(sourceHash, release.tracker)
			await qb.checkCrossSeedPreferences()
			const plan = await planCrossSeed(qb, sourceHash, release.tracker, manifest)
			return plannedPreview(release, { plan }, bytes, traceId)
		} catch (error) {
			throw clientError(error)
		}
	}

	function overlaps(destination: Destination) {
		const plannedPaths = storagePaths(destination).map((path) => path.normalize('NFC').toLowerCase())
		return readRequests.all().flatMap(({ id, record }) => {
			const other = JSON.parse(String(record)) as AddStatus
			const paths = storagePaths(other).map((path) => path.normalize('NFC').toLowerCase())
			return other.plan.hash === destination.plan.hash ||
				(!canSharePayload(destination, other) &&
					plannedPaths.some((path) => paths.some((reserved) => pathsOverlap(path, reserved))))
				? [{ id: String(id), other }]
				: []
		})
	}

	async function releasedReservations(destination: Destination) {
		const released = new Set<string>()
		const known = new Map<string, QbittorrentAddedTorrent | undefined>()
		for (const { id, other } of overlaps(destination)) {
			if (other.outcome) {
				const hash = other.plan.hash
				if (!known.has(hash)) {
					known.set(hash, await qb.find(hash))
				}
				if (!known.get(hash)) {
					released.add(id)
				}
			}
		}
		return released
	}

	function reserve(id: string, request: AddStatus, releaseName: string, released: Set<string>) {
		database.exec('BEGIN IMMEDIATE')
		try {
			if (overlaps(request).some(({ id }) => !released.has(id))) {
				throw new MediaCatalogError(
					409,
					'Another torrent or pending add uses part of this destination. Check qBittorrent and any earlier confirmation.'
				)
			}
			insertRequest.run(id, request.plan.hash, releaseName, JSON.stringify(request))
			database.exec('COMMIT')
		} catch (error) {
			database.exec('ROLLBACK')
			throw error
		}
	}

	function store(id: string, request: AddStatus, result?: TorrentAddOutcome) {
		request.outcome = result
		request.updatedAt = Date.now()
		updateRequest.run(JSON.stringify(request), id)
	}

	function finish(
		id: string,
		request: AddStatus,
		status: TorrentAddOutcome['status'],
		message: string,
		savePath = request.plan.savePath
	) {
		const result = { ...outcome(status, request.plan.hash, savePath, message), id }
		store(id, request, result)
		jobLog(id, request, 'torrent add status updated', { status })
		return result
	}

	function waiting(
		id: string,
		request: AddStatus,
		message: string,
		startedAt = request.waitSince ?? request.createdAt ?? request.updatedAt,
		timeout = ADD_SETTLE_MS
	) {
		if (startedAt !== undefined && Date.now() - startedAt >= timeout) {
			return finish(id, request, 'needs-review', `${message} Check the current qBittorrent state in Add history.`)
		}
		return { ...outcome('pending', request.plan.hash, request.plan.savePath, message), id }
	}

	function publishAdded(request: AddStatus, releaseName: string) {
		try {
			onAdded(request.plan, releaseName, isCrossSeed(request))
			if (!isCrossSeed(request) && request.metadata) {
				options.onMediaAdded?.(request.plan.hash, request.metadata)
			}
		} catch {
			process.stderr.write('[library acquisition] Could not update inventory after confirming a torrent add.\n')
		}
	}

	async function startTorrent(id: string, request: AddStatus, releaseName: string) {
		request.startSent = Date.now()
		store(id, request)
		jobLog(id, request, 'requesting qBittorrent start')
		try {
			await qb.start(request.plan.hash)
		} catch {
			return finish(id, request, 'needs-review', 'qBittorrent did not acknowledge start. Check its current state before retrying.')
		}
		publishAdded(request, releaseName)
		const message = isCrossSeed(request)
			? 'Existing files verified and seeding started in qBittorrent.'
			: 'Torrent added and started in qBittorrent.'
		return finish(id, request, 'added', message)
	}

	async function reconcileStart(id: string, request: AddStatus, releaseName: string) {
		const torrent = await qb.find(request.plan.hash).catch(() => undefined)
		if (torrent && matchesInstalled(request, torrent) && STARTED_STATES.has(torrent.state ?? '')) {
			publishAdded(request, releaseName)
			return finish(id, request, 'added', 'qBittorrent reports that the torrent has started.')
		}
		return waiting(id, request, 'Waiting for qBittorrent to confirm the start.', request.startSent)
	}

	async function startMapped(id: string, request: AddStatus & MappedDestination, releaseName: string) {
		try {
			await verifyPreview(request)
		} catch (error) {
			const safeMessage =
				error instanceof TorrentDestinationError || error instanceof MediaCatalogError
					? error.message
					: 'The destination could not be verified.'
			return finish(id, request, 'stopped', safeMessage)
		}
		return startTorrent(id, request, releaseName)
	}

	async function reconcileMedia(id: string, request: AddStatus & MediaDestination, releaseName: string): Promise<TorrentAddOutcome> {
		const plan = request.plan
		const torrent = await qb.find(plan.hash).catch(() => undefined)
		if (!torrent || (torrent.files === undefined && matchesBasicDestination(torrent, request))) {
			return waiting(id, request, 'Waiting for qBittorrent to confirm the add.')
		}
		if (!matchesDestination(torrent, request)) {
			return finish(
				id,
				request,
				'stopped',
				'qBittorrent reports a different destination, file list, or storage settings.',
				torrent.savePath
			)
		}
		if (!request.acknowledged) {
			return finish(id, request, 'needs-review', 'qBittorrent lists this torrent, but the original upload was not acknowledged.')
		}
		publishAdded(request, releaseName)
		const state = torrent.state ?? ''
		if (STARTUP_STATES.has(state)) {
			return waiting(id, request, 'Waiting for qBittorrent to finish checking resume data.')
		}
		if (!STOPPED_STATES.has(state)) {
			return finish(id, request, 'needs-review', 'The torrent is no longer stopped in qBittorrent. Check its current state.')
		}
		if (request.start === false) {
			return finish(id, request, 'added', 'Torrent added to qBittorrent and left stopped as requested.')
		}
		return startMapped(id, request, releaseName)
	}

	async function setLinkedLocation(id: string, request: AddStatus & LinkedDestination, releaseName: string): Promise<TorrentAddOutcome> {
		const { hash, savePath } = request.plan
		jobLog(id, request, 'setting qBittorrent download location')
		try {
			await qb.setLocation(hash, savePath)
		} catch {
			return finish(id, request, 'needs-review', 'qBittorrent could not confirm the download location. You can retry in Add history.')
		}
		request.locationSet = true
		store(id, request)
		return reconcileLinkedDownload(id, request, releaseName)
	}

	async function reconcileLinkedDownload(
		id: string,
		request: AddStatus & LinkedDestination,
		releaseName: string
	): Promise<TorrentAddOutcome> {
		const torrent = await qb.find(request.plan.hash).catch(() => undefined)
		const state = torrent?.state ?? ''
		if (!torrent || LOCATION_WAIT_STATES.has(state)) {
			return waiting(id, request, pendingMessage(request))
		}
		if (!STOPPED_STATES.has(state)) {
			return finish(id, request, 'needs-review', 'The torrent is no longer stopped in qBittorrent.', torrent.savePath)
		}
		if (torrent.files === undefined) {
			return waiting(id, request, 'Waiting for qBittorrent to report the torrent files.')
		}
		if (!matchesDestination(torrent, request)) {
			return finish(
				id,
				request,
				'stopped',
				'qBittorrent reports a different destination, file list, or storage settings.',
				torrent.savePath
			)
		}
		if (!request.acknowledged) {
			return finish(id, request, 'needs-review', 'qBittorrent lists this torrent, but the original upload was not acknowledged.')
		}
		if (!request.locationSet) {
			return setLinkedLocation(id, request, releaseName)
		}
		publishAdded(request, releaseName)
		return finish(id, request, 'added', 'Torrent added to qBittorrent and left stopped at the selected download location.')
	}

	async function requestRecheck(id: string, request: AddStatus, plan: CrossSeedDestination): Promise<TorrentAddOutcome | ActiveRecheck> {
		try {
			await qb.checkCrossSeedPreferences()
			await verifyCrossSeedSource(qb, plan)
			const torrent = await qb.find(plan.hash)
			if (!(torrent && ['complete', 'incomplete'].includes(crossSeedState(torrent, plan)))) {
				return finish(id, request, 'stopped', 'The new torrent’s path, files, or stopped state changed before the recheck.')
			}
			if (torrent.shareLimitAction !== CROSS_SEED_SHARE_ACTION) {
				return finish(
					id,
					request,
					'stopped',
					'Set this torrent’s qBittorrent share-limit action to Stop before rechecking shared files.'
				)
			}
		} catch (error) {
			const message =
				error instanceof TorrentDestinationError
					? error.message
					: 'Could not verify the source and qBittorrent settings before the recheck.'
			return finish(id, request, 'stopped', message)
		}
		request.recheck = { phase: 'requested' }
		store(id, request)
		jobLog(id, request, 'requesting qBittorrent recheck')
		try {
			await qb.recheck(plan.hash)
		} catch {
			return finish(
				id,
				request,
				'needs-review',
				'qBittorrent did not acknowledge the recheck. Check its current state before retrying.'
			)
		}
		const stage: ActiveRecheck = { phase: 'checking', startedAt: Date.now(), observed: false }
		request.recheck = stage
		store(id, request)
		return stage
	}

	async function startVerifiedSeed(id: string, request: AddStatus, plan: CrossSeedDestination, releaseName: string) {
		try {
			await qb.checkCrossSeedPreferences()
			await verifyCrossSeedSource(qb, plan)
			const torrent = await qb.find(plan.hash)
			if (!torrent || crossSeedState(torrent, plan) !== 'complete') {
				return finish(id, request, 'stopped', 'qBittorrent’s verified files or destination changed. The torrent was left stopped.')
			}
			if (torrent.shareLimitAction !== CROSS_SEED_SHARE_ACTION) {
				return finish(id, request, 'stopped', 'Set this torrent’s qBittorrent share-limit action to Stop before starting it.')
			}
		} catch (error) {
			const message =
				error instanceof TorrentDestinationError
					? error.message
					: 'Could not verify the source and qBittorrent settings before start.'
			return finish(id, request, 'stopped', message)
		}
		return startTorrent(id, request, releaseName)
	}

	async function inspectRecheck(
		id: string,
		request: AddStatus,
		plan: CrossSeedDestination,
		stage: ActiveRecheck,
		releaseName: string
	): Promise<TorrentAddOutcome> {
		const pending = () =>
			waiting(id, request, 'qBittorrent has not finished verifying the existing files.', stage.startedAt, RECHECK_TIMEOUT_MS)
		let torrent: QbittorrentAddedTorrent | undefined
		try {
			torrent = await qb.find(plan.hash)
		} catch {
			return pending()
		}
		if (!torrent) {
			return finish(id, request, 'stopped', 'The cross-seed torrent was removed before verification finished.')
		}
		switch (crossSeedState(torrent, plan)) {
			case 'checking': {
				if (!stage.observed) {
					stage.observed = true
					store(id, request)
				}
				return pending()
			}
			case 'waiting':
				return pending()
			case 'complete':
				return startVerifiedSeed(id, request, plan, releaseName)
			case 'incomplete':
				return stage.observed || Date.now() - stage.startedAt >= RECHECK_STATE_GRACE_MS
					? finish(id, request, 'stopped', 'Some of the existing data failed verification. The torrent was left stopped.')
					: pending()
			default:
				return finish(id, request, 'stopped', 'The cross-seed torrent’s path, files, or state changed. Check it in qBittorrent.')
		}
	}

	async function reconcileCrossSeed(
		id: string,
		request: AddStatus,
		plan: CrossSeedDestination,
		releaseName: string
	): Promise<TorrentAddOutcome> {
		if (request.recheck?.phase === 'checking') {
			return inspectRecheck(id, request, plan, request.recheck, releaseName)
		}
		if (request.recheck?.phase === 'requested') {
			return finish(id, request, 'needs-review', 'The recheck could not be confirmed. Check the torrent before retrying.')
		}
		const pending = () => waiting(id, request, 'Waiting for qBittorrent to finish adding the stopped torrent.')
		const torrent = await qb.find(plan.hash).catch(() => undefined)
		if (!torrent) {
			return pending()
		}
		if (!request.acknowledged) {
			return finish(id, request, 'needs-review', 'qBittorrent lists this torrent, but the original upload was not acknowledged.')
		}
		switch (crossSeedState(torrent, plan)) {
			case 'complete':
			case 'incomplete': {
				const result = await requestRecheck(id, request, plan)
				return 'phase' in result ? inspectRecheck(id, request, plan, result, releaseName) : result
			}
			case 'checking':
			case 'waiting':
				return pending()
			default:
				return finish(id, request, 'stopped', 'The new torrent’s path, files, or stopped state differ from the preview.')
		}
	}

	function reconcile(id: string, request: AddStatus, releaseName: string) {
		if (request.createdAt === undefined && request.updatedAt === undefined) {
			store(id, request)
		}
		if (request.startSent !== undefined) {
			return reconcileStart(id, request, releaseName)
		}
		if (isCrossSeed(request)) {
			return reconcileCrossSeed(id, request, request.plan, releaseName)
		}
		if (isLinkedDownload(request)) {
			return reconcileLinkedDownload(id, request, releaseName)
		}
		return reconcileMedia(id, request, releaseName)
	}

	async function verifyClientDirectories({ plan, downloadPath }: ClientDestination) {
		const current = await qb.defaultDirectories()
		if (current.savePath !== plan.savePath || current.downloadPath !== downloadPath) {
			throw new MediaCatalogError(409, 'qBittorrent’s download folders changed. Try Download again.')
		}
	}

	async function verifyPreview(destination: Destination) {
		if (isCrossSeed(destination)) {
			const { plan } = destination
			await verifySourceTracker(plan.sourceHash, plan.tracker)
			await qb.checkCrossSeedPreferences()
			await verifyCrossSeedSource(qb, plan)
			return
		}
		if (destination.clientDefaults) {
			if (!isLinkedDownload(destination)) {
				await verifyClientDirectories(destination)
			}
			return
		}
		const { plan, rootId } = destination
		await verifyTorrentDestination(rootFor(rootId), plan)
		if (await isOccupied(plan)) {
			throw new MediaCatalogError(409, 'Another torrent in qBittorrent uses part of this destination.')
		}
	}

	async function submitPreview(id: string, preview: PreparedAdd): Promise<TorrentAddOutcome> {
		const { destination, bytes, releaseName, traceId } = preview
		const { plan } = destination
		const torrent = await qb.find(plan.hash)
		if (torrent) {
			previews.set(id, { expiresAt: preview.expiresAt, torrent })
			return existing(torrent)
		}
		const released = await releasedReservations(destination)
		await verifyPreview(destination)
		const now = Date.now()
		const request: AddStatus = { ...destination, acknowledged: false, createdAt: now, updatedAt: now, traceId }
		reserve(id, request, releaseName, released)
		jobLog(id, request, 'submitting stopped torrent')
		try {
			// Place linked uploads at the target to protect shared payload in the client's default folder.
			const upload =
				destination.clientDefaults && !isLinkedDownload(destination) ? { hash: plan.hash, contentLayout: plan.contentLayout } : plan
			await qb.addStopped(bytes, upload, isCrossSeed(destination) ? CROSS_SEED_SHARE_ACTION : undefined)
			request.acknowledged = true
			store(id, request)
			jobLog(id, request, 'qBittorrent acknowledged upload')
		} catch (error) {
			if (error instanceof QbittorrentAcquisitionError && [400, 401, 403, 404, 405, 415, 422].includes(error.status ?? 0)) {
				finish(id, request, 'failed', error.message)
				previews.delete(id)
				throw error
			}
		}
		previews.delete(id)
		return reconcile(id, request, releaseName)
	}

	function submit(id: string): Promise<TorrentAddOutcome> | TorrentAddOutcome {
		const row = readRequest.get(id)
		if (row) {
			const request = JSON.parse(String(row.record)) as AddStatus
			return request.outcome ? { ...request.outcome, id } : reconcile(id, request, String(row.release_name))
		}
		const preview = previews.get(id)
		if (!preview || preview.expiresAt <= Date.now()) {
			previews.delete(id)
			throw new MediaCatalogError(410, 'This preview expired. Preview the release again before adding it.')
		}
		return 'torrent' in preview ? existing(preview.torrent) : submitPreview(id, preview)
	}

	function foundJob(id: string) {
		const row = readRequest.get(id)
		if (!row) {
			throw new MediaCatalogError(404, 'This add confirmation no longer exists.')
		}
		return { request: JSON.parse(String(row.record)) as AddStatus, name: String(row.release_name) }
	}

	function jobDetails(id: string, request: AddStatus, name: string): TorrentAddJob {
		const { outcome: result, plan } = request
		const state = result?.status ?? 'pending'
		const actions: TorrentAddJobAction[] = []
		if (state === 'pending') {
			actions.push('check', 'cancel')
		} else if (state === 'needs-review' || state === 'stopped') {
			actions.push('check', 'retry', 'cancel')
		}
		return {
			id,
			name,
			hash: plan.hash,
			kind: jobKind(request),
			state,
			savePath: result?.savePath ?? plan.savePath,
			message: result?.message ?? pendingMessage(request),
			createdAt: dateLabel(request.createdAt),
			updatedAt: dateLabel(request.updatedAt),
			actions,
		}
	}

	function job(id: string) {
		const { request, name } = foundJob(id)
		return jobDetails(id, request, name)
	}

	function matchesInstalled(request: AddStatus, torrent: QbittorrentAddedTorrent) {
		return isCrossSeed(request)
			? ['complete', 'incomplete'].includes(crossSeedState({ ...torrent, state: 'stoppedUP' }, request.plan))
			: matchesDestination(torrent, request)
	}

	async function checkReviewed(id: string, request: AddStatus, name: string) {
		const torrent = await qb.find(request.plan.hash)
		if (torrent && request.startSent !== undefined && matchesInstalled(request, torrent) && STARTED_STATES.has(torrent.state ?? '')) {
			publishAdded(request, name)
			return finish(id, request, 'added', 'qBittorrent reports that the torrent has started.')
		}
		const matches = torrent && matchesInstalled(request, torrent)
		const message = torrent
			? matches
				? `qBittorrent reports the expected torrent at this path, in state ${torrent.state || 'unknown'}.`
				: 'qBittorrent reports a different destination, file list, or storage settings.'
			: 'qBittorrent does not list this torrent. Cancel this confirmation before preparing a new upload.'
		return finish(id, request, 'needs-review', message, torrent?.savePath)
	}

	async function retryJob(id: string, request: AddStatus, name: string) {
		const torrent = await qb.find(request.plan.hash)
		if (!torrent) {
			throw new MediaCatalogError(409, 'qBittorrent does not list this torrent. Cancel this confirmation and prepare a fresh upload.')
		}
		if (!(STOPPED_STATES.has(torrent.state ?? '') && matchesInstalled(request, torrent))) {
			throw new MediaCatalogError(409, 'The torrent must be stopped at the expected destination with the expected files to retry.')
		}
		if (isCrossSeed(request)) {
			await qb.checkCrossSeedPreferences()
			await verifyCrossSeedSource(qb, request.plan)
		} else {
			await verifyPreview(request)
		}
		request.acknowledged = true
		request.waitSince = Date.now()
		request.recheck = undefined
		request.startSent = undefined
		store(id, request)
		return reconcile(id, request, name)
	}

	async function cancelJob(id: string, request: AddStatus) {
		const torrent = await qb.find(request.plan.hash)
		const submittedAt = request.waitSince ?? request.createdAt ?? request.updatedAt
		if (!torrent && submittedAt !== undefined && Date.now() - submittedAt < ADD_SETTLE_MS) {
			throw new MediaCatalogError(409, 'qBittorrent may still be processing the upload. Check its status before cancelling.')
		}
		return finish(
			id,
			request,
			'cancelled',
			torrent
				? 'Confirmation cancelled. The torrent in qBittorrent was left unchanged.'
				: 'Confirmation cancelled. A new preview is required to upload again.',
			torrent?.savePath
		)
	}

	function pendingJob(record: unknown) {
		return !(JSON.parse(String(record)) as AddStatus).outcome
	}

	function scheduleCheck(id: string) {
		if (closed || scheduled.has(id)) {
			return
		}
		const timer = setTimeout(() => {
			scheduled.delete(id)
			add(id).catch(() => {
				const row = readRequest.get(id)
				if (row && pendingJob(row.record)) {
					scheduleCheck(id)
				}
			})
		}, JOB_POLL_MS).unref()
		scheduled.set(id, timer)
	}

	function runJob(id: string, task: () => TorrentAddOutcome | Promise<TorrentAddOutcome>): Promise<TorrentAddOutcome> {
		if (closed) {
			return Promise.reject(new MediaCatalogError(503, 'The library server is shutting down.'))
		}
		const operation = Promise.resolve()
			.then(task)
			.then((result) => {
				const row = result.status === 'pending' ? readRequest.get(id) : undefined
				if (row && pendingJob(row.record)) {
					scheduleCheck(id)
				} else {
					clearTimeout(scheduled.get(id))
					scheduled.delete(id)
				}
				return result
			})
			.catch((error: unknown) => {
				throw clientError(error)
			})
			.finally(() => active.delete(id))
		active.set(id, operation)
		return operation
	}

	function add(id: string) {
		return active.get(id) ?? runJob(id, () => submit(id))
	}

	function addRelease(id: string, prepareRelease: () => Promise<TorrentAddPreview>) {
		return (
			active.get(id) ??
			runJob(id, async () => {
				const row = readRequest.get(id)
				if (row) {
					const request = JSON.parse(String(row.record)) as AddStatus
					if (!isStoppedDownload(request)) {
						throw new MediaCatalogError(409, 'Use the existing confirmation for this torrent.')
					}
					return submit(id)
				}
				const preview = await prepareRelease()
				return preview.id === id ? submit(id) : add(preview.id)
			})
		)
	}

	async function recover(id: string, action: TorrentAddJobAction) {
		if (active.has(id)) {
			if (action !== 'check') {
				throw new MediaCatalogError(409, 'A request for this torrent is already running.')
			}
			await active.get(id)
			return job(id)
		}
		const { request, name } = foundJob(id)
		if (!jobDetails(id, request, name).actions.includes(action)) {
			throw new MediaCatalogError(409, 'This action is unavailable for the current add status.')
		}
		await runJob(id, () => {
			if (action === 'cancel') {
				return cancelJob(id, request)
			}
			if (action === 'retry') {
				return retryJob(id, request, name)
			}
			return request.outcome ? checkReviewed(id, request, name) : reconcile(id, request, name)
		})
		return job(id)
	}

	function resumeJobs() {
		for (const { id, record } of readRequests.all()) {
			if (pendingJob(record)) {
				scheduleCheck(String(id))
			}
		}
	}

	return {
		prepare,
		prepareDefault,
		prepareManual,
		prepareCrossSeed,
		add,
		addRelease,
		job,
		listJobs() {
			const jobs = history
				.all()
				.map(({ id, record, release_name }) =>
					jobDetails(String(id), JSON.parse(String(record)) as AddStatus, String(release_name))
				)
			return {
				jobs,
				refreshing: jobs.some(({ state }) => state === 'pending'),
			}
		},
		recover,
		resumeJobs,
		async close() {
			closed = true
			for (const timer of scheduled.values()) {
				clearTimeout(timer)
			}
			scheduled.clear()
			await Promise.allSettled(active.values())
		},
	}
}
