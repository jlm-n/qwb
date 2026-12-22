export type StoragePreviewReason =
	| 'stale-torrents'
	| 'incomplete-inventory'
	| 'stale-files'
	| 'unverified-files'
	| 'unraid-location-unverified'
	| 'partial-torrent'
	| 'source-unavailable'
	| 'mixed-source'
	| 'shared-payload'
	| 'target-unavailable'
	| 'insufficient-space'

export interface StoragePreviewVolume {
	id: string
	label: string
	role: 'source' | 'target'
	torrentPath: string | null
	availableBytes: number | null
	reserveBytes: number
}

export interface StoragePreviewItem {
	id: string
	name: string
	torrentCount: number
	sourceId: string
	targetId: string | null
	bytes: number
	unknownBytes: number
	reasons: StoragePreviewReason[]
}

export interface StoragePreview {
	status: 'unconfigured' | 'configuration-error' | 'inventory-unavailable' | 'ready'
	inventory: { torrentsAt: string | null; filesystemAt: string | null }
	unraid?: { checkedPaths: number; totalPaths: number; complete: boolean }
	volumes: StoragePreviewVolume[]
	totals: { reclaimableBytes: number; blockedBytes: number; unknownBytes: number }
	items: StoragePreviewItem[]
}
