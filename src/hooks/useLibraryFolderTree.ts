import { getLibraryFolderChildren } from '@/api/libraryInventory'
import type { LibraryFolder, LibraryFolderChild } from '@/types/library-inventory'
import { useCallback, useEffect, useMemo, useState } from 'react'

const childrenPageSize = 50
const emptyBranches: ReadonlyMap<string, FolderBranch> = new Map()

interface FolderBranch {
	entries: LibraryFolderChild[]
	total: number
	pending?: boolean
	error?: string
}

type FolderRequests = Map<string, AbortController>

export type FolderTreeRow =
	| { kind: 'folder'; folder: LibraryFolder; depth: number; expanded: boolean }
	| (Extract<LibraryFolderChild, { kind: 'file' }> & { depth: number })
	| { kind: 'children'; folder: LibraryFolder; depth: number; branch?: FolderBranch }

function folderKey({ root, path }: LibraryFolder) {
	return `${root}/${path}`
}

export function folderTreeRowKey(row: FolderTreeRow) {
	return row.kind === 'file' ? `file:${row.file.root}/${row.file.path}` : `${row.kind}:${folderKey(row.folder)}`
}

function branchNeedsControls(branch: FolderBranch | undefined) {
	return !branch || branch.pending || branch.error || branch.total === 0 || branch.entries.length < branch.total
}

function visibleRows(roots: LibraryFolder[], expanded: ReadonlySet<string>, cache: ReadonlyMap<string, FolderBranch>) {
	const rows: FolderTreeRow[] = []

	function addFolder(folder: LibraryFolder, depth: number) {
		const key = folderKey(folder)
		const open = expanded.has(key)
		rows.push({ kind: 'folder', folder, depth, expanded: open })
		if (!open) {
			return
		}
		const branch = cache.get(key)
		for (const entry of branch?.entries ?? []) {
			if (entry.kind === 'folder') {
				addFolder(entry.folder, depth + 1)
			} else {
				rows.push({ ...entry, depth: depth + 1 })
			}
		}
		if (branchNeedsControls(branch)) {
			rows.push({ kind: 'children', folder, depth: depth + 1, branch })
		}
	}

	for (const folder of roots) {
		addFolder(folder, 0)
	}
	return rows
}

export function useLibraryFolderTree(roots: LibraryFolder[], revision: number, deletionRevision: number) {
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
	const [cache, setCache] = useState<{ requests: FolderRequests; branches: ReadonlyMap<string, FolderBranch> }>()
	// Each published inventory owns its branch cache and outstanding requests.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a refresh retires this cache
	const requests = useMemo<FolderRequests>(() => new Map(), [revision, deletionRevision])
	const branches = cache?.requests === requests ? cache.branches : emptyBranches
	const rows = useMemo(() => visibleRows(roots, expanded, branches), [roots, expanded, branches])

	useEffect(() => {
		return () => {
			for (const controller of requests.values()) {
				controller.abort()
			}
			requests.clear()
		}
	}, [requests])

	const toggle = useCallback((folder: LibraryFolder) => {
		const key = folderKey(folder)
		setExpanded((current) => {
			const next = new Set(current)
			if (next.has(key)) {
				next.delete(key)
			} else {
				next.add(key)
			}
			return next
		})
	}, [])

	const loadChildren = useCallback(
		(folder: LibraryFolder, previous?: FolderBranch) => {
			const key = folderKey(folder)
			if (requests.has(key)) {
				return
			}
			const controller = new AbortController()
			requests.set(key, controller)
			const entries = previous?.entries ?? []
			const total = previous?.total ?? 0
			function save(branch: FolderBranch) {
				setCache((current) => {
					const source = current?.requests === requests ? current.branches : emptyBranches
					return { requests, branches: new Map(source).set(key, branch) }
				})
			}
			function finish(branch: FolderBranch) {
				if (!controller.signal.aborted) {
					requests.delete(key)
					save(branch)
				}
			}
			save({ entries, total, pending: true })
			getLibraryFolderChildren(folder, entries.length, childrenPageSize, controller.signal).then(
				(page) => finish({ entries: [...entries, ...page.entries], total: page.total }),
				(reason: unknown) =>
					finish({ entries, total, error: reason instanceof Error ? reason.message : 'Could not load folder contents.' })
			)
		},
		[requests]
	)

	useEffect(() => {
		for (const row of rows) {
			if (row.kind === 'children' && !row.branch) {
				loadChildren(row.folder)
			}
		}
	}, [rows, loadChildren])

	return { rows, toggle, loadChildren }
}
