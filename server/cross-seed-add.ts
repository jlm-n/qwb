import { posix } from 'node:path'

import {
	type QbittorrentAddedTorrent,
	type TorrentDestination,
	TorrentDestinationError,
	type TorrentManifest,
	type createQbittorrentAcquisition,
} from './qbittorrent-acquisition.ts'

type QBittorrent = ReturnType<typeof createQbittorrentAcquisition>
type TorrentFile = { path: string; size: number }
export type TorrentAddPlan = Pick<TorrentDestination, 'hash' | 'savePath' | 'contentLayout' | 'paths' | 'files' | 'warnings'>

export interface CrossSeedDestination extends TorrentAddPlan {
	sourceHash: string
	tracker: string
	members: TorrentFile[]
}

const SOURCE_STATES = new Set(['uploading', 'stalledUP', 'queuedUP', 'forcedUP', 'stoppedUP', 'pausedUP'])
const STOPPED_STATES = new Set(['stoppedDL', 'stoppedUP', 'pausedDL', 'pausedUP'])
const CHECKING_STATES = new Set(['checkingDL', 'checkingUP', 'checkingResumeData'])

function rootFolder(paths: string[]): string {
	const root = paths[0]?.split('/')[0] ?? ''
	return root && paths.every((path) => path.startsWith(`${root}/`)) ? root : ''
}

function accountForStorage(torrent: QbittorrentAddedTorrent, files: string[]) {
	const root = rootFolder(files)
	const relative = files.length === 1 ? files[0] : root
	return (
		torrent.contentPath === posix.join(torrent.savePath, relative) &&
		(torrent.rootPath === undefined || torrent.rootPath === (root ? posix.join(torrent.savePath, root) : ''))
	)
}

function sameFiles(expected: TorrentFile[], actual: TorrentFile[]) {
	if (expected.length !== actual.length) {
		return false
	}
	const sizes = new Map(actual.map(({ path, size }) => [path, size]))
	return sizes.size === expected.length && expected.every(({ path, size }) => sizes.get(path) === size)
}

function fullPayload(torrent: QbittorrentAddedTorrent) {
	return (
		torrent.atomicMembers === true &&
		torrent.progress === 1 &&
		torrent.amountLeft === 0 &&
		torrent.members !== undefined &&
		torrent.members.every(({ priority, progress, size }) => priority > 0 && progress === 1 && size > 0) &&
		torrent.completedBytes === torrent.members.reduce((bytes, { size }) => bytes + size, 0)
	)
}

function layoutMembers(members: TorrentFile[], layout: TorrentAddPlan['contentLayout']): TorrentFile[] {
	const root = rootFolder(members.map(({ path }) => path))
	if (layout === 'NoSubfolder' && root) {
		return members.map(({ path, size }) => ({ path: path.slice(root.length + 1), size }))
	}
	if (layout === 'Subfolder' && !root) {
		const first = members[0].path
		const dot = first.length > 1 ? first.lastIndexOf('.', first.length - 2) : -1
		const base = dot > first.lastIndexOf('/') ? first.slice(0, dot) : first
		if (base) {
			return members.map(({ path, size }) => ({ path: posix.join(base, path), size }))
		}
	}
	return members
}

async function sourceTorrent(qb: QBittorrent, hash: string) {
	const source = await qb.find(hash)
	if (!(source?.members && SOURCE_STATES.has(source.state ?? '') && fullPayload(source))) {
		throw new TorrentDestinationError('qBittorrent must report the original torrent and all of its files as complete.')
	}
	if (
		!accountForStorage(
			source,
			source.members.map(({ path }) => path)
		)
	) {
		throw new TorrentDestinationError('The original torrent’s files are outside its reported save path.')
	}
	return { torrent: source, members: source.members }
}

export async function planCrossSeed(
	qb: QBittorrent,
	sourceHash: string,
	tracker: string,
	manifest: TorrentManifest
): Promise<CrossSeedDestination> {
	const candidate = manifest.members
	if (!candidate || candidate.length === 0 || candidate.some(({ size }) => size <= 0)) {
		throw new TorrentDestinationError('The tracker torrent must contain regular files with known, nonzero lengths.')
	}
	const { torrent, members: original } = await sourceTorrent(qb, sourceHash)
	for (const contentLayout of ['Original', 'NoSubfolder', 'Subfolder'] as const) {
		const members = layoutMembers(candidate, contentLayout)
		if (sameFiles(members, original)) {
			const files = members.map(({ path }) => path)
			return {
				hash: manifest.hash,
				sourceHash,
				tracker,
				savePath: torrent.savePath,
				contentLayout,
				files,
				paths: files.map((path) => posix.join(torrent.savePath, path)),
				members,
				warnings: [],
			}
		}
	}
	throw new TorrentDestinationError('The release’s file paths and sizes must match the original torrent.')
}

export async function verifyCrossSeedSource(qb: QBittorrent, plan: CrossSeedDestination) {
	const { torrent, members } = await sourceTorrent(qb, plan.sourceHash)
	if (torrent.savePath !== plan.savePath || !sameFiles(plan.members, members)) {
		throw new TorrentDestinationError('The original torrent’s save path or files changed after the preview.')
	}
}

export function crossSeedState(torrent: QbittorrentAddedTorrent, plan: CrossSeedDestination) {
	if (torrent.savePath !== plan.savePath || torrent.autoTmm !== false || torrent.downloadPath !== '') {
		return 'mismatch'
	}
	const state = torrent.state ?? ''
	if (CHECKING_STATES.has(state)) {
		return 'checking'
	}
	if (!torrent.members || torrent.atomicMembers !== true || state === '' || state === 'unknown') {
		return 'waiting'
	}
	if (!(sameFiles(plan.members, torrent.members) && accountForStorage(torrent, plan.files))) {
		return 'mismatch'
	}
	if (torrent.members.some(({ priority }) => priority === 0)) {
		return 'mismatch'
	}
	if (!STOPPED_STATES.has(state)) {
		return 'unexpected'
	}
	return (state === 'stoppedUP' || state === 'pausedUP') && fullPayload(torrent) ? 'complete' : 'incomplete'
}
