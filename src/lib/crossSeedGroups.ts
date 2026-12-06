interface ReleaseIdentity {
	name: string
	size: number | null
}

interface ReleaseGroup<T> {
	key?: string
	items: T[]
}

export function groupCrossSeedReleases<T>(items: T[], identity: (item: T) => ReleaseIdentity | undefined): ReleaseGroup<T>[] {
	const knownSizes = new Map<string, Set<number>>()
	const entries = items.map((item) => {
		const release = identity(item)
		if (release && release.size !== null) {
			const sizes = knownSizes.get(release.name) ?? new Set<number>()
			sizes.add(release.size)
			knownSizes.set(release.name, sizes)
		}
		return { item, release }
	})
	const groups: ReleaseGroup<T>[] = []
	const byRelease = new Map<string, ReleaseGroup<T>>()
	for (const { item, release } of entries) {
		if (!release) {
			groups.push({ items: [item] })
			continue
		}
		const sizes = knownSizes.get(release.name)
		const size = release.size ?? (sizes?.size === 1 ? sizes.values().next().value : null)
		const key = JSON.stringify([release.name, size])
		const existing = byRelease.get(key)
		if (existing) {
			existing.items.push(item)
		} else {
			const group = { key, items: [item] }
			groups.push(group)
			byRelease.set(key, group)
		}
	}
	return groups
}
