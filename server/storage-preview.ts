import type { LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { StoragePreview, StoragePreviewItem, StoragePreviewReason, StoragePreviewVolume } from '../src/types/storage-preview.ts'
import { isLibraryFolderPath } from './library-folder-path.ts'
import type { TorrentInventory } from './qbittorrent-inventory.ts'

export type PreviewVolume = StoragePreviewVolume & { capacityId: string | null }

export interface PreviewFile {
	torrentPath: string
	identity: string
	size: number
	stale: boolean
	incomplete: boolean
	torrents: readonly LibraryTorrentLink[]
}

interface PreviewInput {
	volumes: readonly PreviewVolume[]
	inventory: TorrentInventory | null
	torrentsAt: string | null
	filesystemAt: string | null
	torrentsStale: boolean
	files: readonly PreviewFile[]
	unraidLocations?: ReadonlyMap<string, { volumeId: string; verified: boolean; identity?: string }>
}

type TorrentMember = TorrentInventory['members'][number]
type SourceMember = ScopedMember & { volume: PreviewVolume }

interface ScopedMember extends TorrentMember {
	ordinal: number
	volume: PreviewVolume | undefined
	unraidLocationUnverified: boolean
	physicalIdentity?: string
	complete: boolean
	verified: boolean
	stale: boolean
	shared: boolean
}

interface TargetGroup {
	volume: PreviewVolume
	remaining: number
}

function isTorrentPath(path: string | null): path is string {
	return path?.startsWith('/') === true && isLibraryFolderPath(path.slice(1))
}

type VolumeWithTorrentPath = PreviewVolume & { torrentPath: string }

function hasTorrentPath(volume: PreviewVolume): volume is VolumeWithTorrentPath {
	return isTorrentPath(volume.torrentPath)
}

function findVolume(path: string, volumes: readonly VolumeWithTorrentPath[]) {
	if (!isTorrentPath(path)) {
		return
	}
	return volumes.find(({ torrentPath }) => path === torrentPath || path.startsWith(torrentPath === '/' ? '/' : `${torrentPath}/`))
}

function memberKey({ hash, index }: Pick<TorrentMember, 'hash' | 'index'>) {
	return `${hash.toLowerCase()}:${index}`
}

function unionFind<Key extends string | number>() {
	const parent = new Map<Key, Key>()

	function root(key: Key): Key {
		let head = key
		for (let next = parent.get(head); next !== undefined; next = parent.get(head)) {
			head = next
		}
		let child = key
		for (let next = parent.get(child); next !== undefined && child !== head; next = parent.get(child)) {
			parent.set(child, head)
			child = next
		}
		return head
	}

	function join(first: Key, second: Key) {
		const left = root(first)
		const right = root(second)
		if (left !== right) {
			parent.set(right, left)
		}
	}

	return { root, join }
}

function isByteCount(bytes: number | null): bytes is number {
	return bytes !== null && Number.isSafeInteger(bytes) && bytes >= 0
}

function compareText(left: string, right: string) {
	if (left < right) {
		return -1
	}
	return left === right ? 0 : 1
}

function indexFileOwners(
	file: PreviewFile,
	byKey: ReadonlyMap<string, ScopedMember>,
	connectIdentity: (identity: string, member: ScopedMember) => void
) {
	if (!isTorrentPath(file.torrentPath)) {
		return
	}
	const matching = file.torrents.flatMap((link) => {
		const member = byKey.get(memberKey(link))
		return member ? [{ link, member }] : []
	})
	const direct = matching.filter(({ link, member }) => link.evidence === 'path' && member.path === file.torrentPath)
	for (const { link, member } of direct) {
		member.stale ||= file.stale
		member.verified ||= file.size === member.size && !file.incomplete && link.progress === 1 && link.priority > 0
		member.shared ||= Boolean(file.identity)
	}
	for (const { link, member } of matching) {
		member.shared ||= link.evidence === 'hardlink'
	}
	if (file.identity && !file.incomplete && direct.some(({ member }) => member.size === file.size)) {
		for (const { link, member } of matching) {
			if (member.size === file.size && (link.evidence === 'hardlink' || member.path === file.torrentPath)) {
				connectIdentity(file.identity, member)
			}
		}
	}
}

function indexOwners(members: ScopedMember[], files: PreviewInput['files']) {
	const payloads = unionFind<number>()
	const owners = unionFind<string>()
	const paths = new Map<string, ScopedMember>()
	const identities = new Map<string, ScopedMember>()
	const byKey = new Map(members.map((member) => [memberKey(member), member]))

	function connect(first: ScopedMember | undefined, second: ScopedMember) {
		if (first) {
			payloads.join(first.ordinal, second.ordinal)
			owners.join(first.hash, second.hash)
		}
	}
	function connectIdentity(identity: string, member: ScopedMember) {
		connect(identities.get(identity), member)
		identities.set(identity, member)
	}

	for (const member of members) {
		if (isTorrentPath(member.path)) {
			connect(paths.get(member.path), member)
			paths.set(member.path, member)
		}
		if (member.physicalIdentity) {
			connectIdentity(member.physicalIdentity, member)
		}
	}
	for (const file of files) {
		indexFileOwners(file, byKey, connectIdentity)
	}

	const groups = new Map<string, ScopedMember[]>()
	for (const member of members) {
		const root = owners.root(member.hash)
		const group = groups.get(root)
		if (group) {
			group.push(member)
		} else {
			groups.set(root, [member])
		}
	}
	return { groups: groups.values(), payloadId: payloads.root }
}

function isSource(member: ScopedMember): member is SourceMember {
	return member.volume?.role === 'source'
}

function sourceBytes(members: readonly SourceMember[], payloadId: (ordinal: number) => number) {
	const unique = new Map<number, { size: number; known: boolean }>()
	for (const member of members) {
		const id = payloadId(member.ordinal)
		const old = unique.get(id)
		const size = isByteCount(member.size) ? member.size : 0
		const known = member.complete && member.verified && !member.unraidLocationUnverified && isByteCount(member.size)
		unique.set(id, old ? { size: Math.max(old.size, size), known: old.known && known && old.size === size } : { size, known })
	}
	let bytes = 0
	let unknownBytes = 0
	for (const payload of unique.values()) {
		bytes += payload.size
		if (!payload.known) {
			unknownBytes += payload.size
		}
	}
	return { bytes, unknownBytes }
}

function hasCapacity(volume: PreviewVolume): volume is PreviewVolume & { availableBytes: number; capacityId: string } {
	return Boolean(volume.capacityId) && isByteCount(volume.availableBytes) && isByteCount(volume.reserveBytes)
}

function sourceItem(
	group: ScopedMember[],
	payloadId: (ordinal: number) => number,
	inventoryReasons: readonly StoragePreviewReason[]
): StoragePreviewItem | undefined {
	const sources = group.filter(isSource).sort((a, b) => compareText(a.hash, b.hash) || a.index - b.index)
	const representative = sources[0]
	if (!representative) {
		return
	}
	const source = representative.volume
	const { bytes, unknownBytes } = sourceBytes(sources, payloadId)
	const torrentCount = new Set(group.map(({ hash }) => hash)).size
	const reasons = [...inventoryReasons]
	if (sources.some(({ stale }) => stale)) {
		reasons.push('stale-files')
	}
	const unraidLocationUnverified = sources.some((member) => member.unraidLocationUnverified)
	if (sources.some(({ verified }) => !verified) || (unknownBytes > 0 && !unraidLocationUnverified)) {
		reasons.push('unverified-files')
	}
	if (unraidLocationUnverified) {
		reasons.push('unraid-location-unverified')
	}
	if (group.some(({ complete }) => !complete)) {
		reasons.push('partial-torrent')
	}
	if (!hasCapacity(source)) {
		reasons.push('source-unavailable')
	}
	if (group.some(({ volume }) => volume?.id !== source.id)) {
		reasons.push('mixed-source')
	}
	if (torrentCount > 1 || group.some(({ shared }) => shared)) {
		reasons.push('shared-payload')
	}
	return {
		id: representative.hash,
		name: representative.name,
		torrentCount,
		sourceId: source.id,
		targetId: null,
		bytes,
		unknownBytes,
		reasons,
	}
}

function targetGroups(volumes: PreviewInput['volumes']) {
	const groups = new Map<string, { volume: PreviewVolume; available: number; reserve: number }>()
	for (const volume of volumes) {
		if (volume.role !== 'target' || !hasCapacity(volume) || !isTorrentPath(volume.torrentPath)) {
			continue
		}
		const group = groups.get(volume.capacityId)
		if (group) {
			group.available = Math.min(group.available, volume.availableBytes)
			group.reserve = Math.max(group.reserve, volume.reserveBytes)
		} else {
			groups.set(volume.capacityId, { volume, available: volume.availableBytes, reserve: volume.reserveBytes })
		}
	}
	return Array.from(groups.values(), ({ volume, available, reserve }): TargetGroup => ({ volume, remaining: available - reserve }))
}

function placeItems(items: StoragePreviewItem[], volumes: PreviewInput['volumes']) {
	const targets = targetGroups(volumes)
	const capacities = new Map(volumes.map(({ id, capacityId }) => [id, capacityId]))
	for (const item of items) {
		if (item.reasons.length > 0) {
			continue
		}
		const possible = targets.filter(({ volume }) => volume.capacityId !== capacities.get(item.sourceId))
		const target = possible.reduce<TargetGroup | undefined>((best, next) => {
			if (next.remaining >= item.bytes && (!best || next.remaining > best.remaining)) {
				return next
			}
			return best
		}, undefined)
		if (target) {
			item.targetId = target.volume.id
			target.remaining -= item.bytes
		} else {
			item.reasons.push(possible.length > 0 ? 'insufficient-space' : 'target-unavailable')
		}
	}
}

export function planStoragePreview({
	volumes,
	inventory,
	torrentsAt,
	filesystemAt,
	torrentsStale,
	files,
	unraidLocations,
}: PreviewInput): StoragePreview {
	const totals = { reclaimableBytes: 0, blockedBytes: 0, unknownBytes: 0 }
	const result: StoragePreview = {
		status: volumes.length === 0 ? 'unconfigured' : inventory ? 'ready' : 'inventory-unavailable',
		inventory: { torrentsAt, filesystemAt },
		volumes: volumes.map(({ capacityId: _capacityId, ...volume }) => volume),
		totals,
		items: [],
	}
	if (!inventory || volumes.length === 0) {
		return result
	}
	const roots = volumes.filter(hasTorrentPath).sort((a, b) => b.torrentPath.length - a.torrentPath.length)
	const sources = new Map(volumes.filter(({ role }) => role === 'source').map((volume) => [volume.id, volume]))
	const members = inventory.members.map((member, ordinal): ScopedMember => {
		const location = unraidLocations?.get(member.path)
		return {
			...member,
			hash: member.hash.toLowerCase(),
			ordinal,
			volume: location ? sources.get(location.volumeId) : findVolume(member.path, roots),
			unraidLocationUnverified: location?.verified === false,
			physicalIdentity: location?.identity,
			complete: member.progress === 1 && member.priority > 0,
			verified: false,
			stale: false,
			shared: Boolean(location?.identity),
		}
	})
	const inventoryReasons: StoragePreviewReason[] = []
	if (torrentsStale) {
		inventoryReasons.push('stale-torrents')
	}
	if (!inventory.complete) {
		inventoryReasons.push('incomplete-inventory')
	}
	const { groups, payloadId } = indexOwners(members, files)
	for (const group of groups) {
		const item = sourceItem(group, payloadId, inventoryReasons)
		if (item) {
			result.items.push(item)
		}
	}
	result.items.sort((a, b) => b.bytes - a.bytes || compareText(a.name, b.name) || compareText(a.id, b.id))
	placeItems(result.items, volumes)
	for (const item of result.items) {
		totals.unknownBytes += item.unknownBytes
		totals[item.targetId === null ? 'blockedBytes' : 'reclaimableBytes'] += item.bytes - item.unknownBytes
	}
	return result
}
