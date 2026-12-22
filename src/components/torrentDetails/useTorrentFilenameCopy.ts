import { fetchTorrentFiles } from '@/api/useGetTorrentFiles'
import { withRequestTimeout } from '@/api/withRequestTimeout'
import { type TorrentFileMatchMethod, matchTorrentFiles } from '@/lib/torrentFileMapping'
import { planCopiedFileNames } from '@/lib/torrentFileRename'
import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { useEffect, useMemo, useState } from 'react'

type ManualMappings = ReadonlyMap<number, number | undefined>
type SourceFileList = { hash: string; files: QBittorrentTorrentFile[] } | { hash: string; error: string }

const noFiles: readonly QBittorrentTorrentFile[] = []

function copyMapping(
	targets: readonly QBittorrentTorrentFile[],
	sources: readonly QBittorrentTorrentFile[],
	method: TorrentFileMatchMethod,
	manual: ManualMappings
) {
	if (sources.length === 0) {
		return new Map<number, number>()
	}
	const mapping = matchTorrentFiles(targets, sources, method)
	const usedSources = new Set(manual.values())
	for (const [target, source] of mapping) {
		if (manual.has(target) || usedSources.has(source)) {
			mapping.delete(target)
		}
	}
	const sourceIndexes = new Set(sources.map(({ index }) => index))
	for (const { index } of targets) {
		const source = manual.get(index)
		if (source !== undefined && sourceIndexes.has(source)) {
			mapping.set(index, source)
		}
	}
	return mapping
}

function readSourceFiles(hash: string, signal: AbortSignal) {
	return withRequestTimeout(signal, (requestSignal) => fetchTorrentFiles(hash, { signal: requestSignal }))
}

export function useTorrentFilenameCopy(files: readonly QBittorrentTorrentFile[], indexes: readonly number[]) {
	const [sourceRequest, setSourceRequest] = useState<{ hash: string }>()
	const [source, setSource] = useState<SourceFileList>()
	const [method, setMethod] = useState<TorrentFileMatchMethod>('size')
	const [manual, setManual] = useState<ManualMappings>(new Map())
	const sourceHash = sourceRequest?.hash
	const current = source?.hash === sourceHash ? source : undefined
	const sourceFiles = current && 'files' in current ? current.files : noFiles
	const selected = useMemo(() => new Set(indexes), [indexes])
	const targets = useMemo(() => files.filter(({ index }) => selected.has(index)), [files, selected])
	const mapping = useMemo(() => copyMapping(targets, sourceFiles, method, manual), [targets, sourceFiles, method, manual])
	const plan = useMemo(() => planCopiedFileNames(files, sourceFiles, mapping), [files, sourceFiles, mapping])

	useEffect(() => {
		if (!sourceRequest) {
			return
		}
		const { hash } = sourceRequest
		const controller = new AbortController()
		readSourceFiles(hash, controller.signal)
			.then((files) => {
				if (!controller.signal.aborted) {
					setSource({ hash, files })
				}
			})
			.catch((error: unknown) => {
				if (!controller.signal.aborted) {
					setSource({
						hash,
						error: error instanceof Error ? error.message : 'Could not load the source torrent files.',
					})
				}
			})
		return () => controller.abort()
	}, [sourceRequest])

	return {
		sourceHash,
		sourceFiles,
		targets,
		mapping,
		plan,
		method,
		loading: Boolean(sourceHash && !current),
		error: current && 'error' in current ? current.error : undefined,
		selectSource(hash: string | undefined) {
			if (hash !== sourceHash) {
				setSource(undefined)
				setManual(new Map())
				setSourceRequest(hash ? { hash } : undefined)
			}
		},
		retry() {
			setSource(undefined)
			setSourceRequest((previous) => previous && { ...previous })
		},
		selectMethod(next: TorrentFileMatchMethod) {
			setMethod(next)
			setManual(new Map())
		},
		assignSource(target: number, source: number | undefined) {
			setManual((previous) => new Map(previous).set(target, source))
		},
		async replan(latest: readonly QBittorrentTorrentFile[], signal: AbortSignal) {
			if (!sourceHash) {
				throw new Error('Select a source torrent first.')
			}
			const freshSource = await readSourceFiles(sourceHash, signal)
			signal.throwIfAborted()
			setSource({ hash: sourceHash, files: freshSource })
			const chosen = latest.filter(({ index }) => selected.has(index))
			return planCopiedFileNames(latest, freshSource, copyMapping(chosen, freshSource, method, manual))
		},
	}
}
