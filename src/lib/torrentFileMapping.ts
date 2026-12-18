import type { QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { normalizeTorrentSearchPrefill } from './search.ts'

export type TorrentFileMatchMethod = 'index' | 'size' | 'name' | 'manual'

const SEPARATORS = /[^\p{L}\p{N}]+/gu
const EXTENSION = /\.([a-z0-9]{1,10})$/i
const VIDEO_EXTENSION = /^(?:mkv|mp4|avi|m2ts|m4v|mov|wmv|webm|mpg|mpeg|ts)$/i
const EPISODE = /(?<![\p{L}\p{N}])(?:s(\d{1,3})[ ._-]*e(\d{1,4})|(\d{1,3})x(\d{1,4}))(?![\p{L}\p{N}])/iu
const EPISODE_RANGE = /^(?:[ ._-]*(?:e\d|s\d{1,3}[ ._-]*e\d|\d{1,3}x\d)|[ ._]*[-–—][ ._]*\d{1,4}(?![\p{L}\p{N}]))/iu
const EXTRAS = /(?<![\p{L}\p{N}])(?:samples?|trailers?|bonus|extras?|commentary|deleted[ ._-]+scenes?)(?![\p{L}\p{N}])/giu

type MatchKey = string | number | undefined

function uniqueFiles<File extends { index: number }>(
	files: readonly File[],
	keyOf: (file: File) => MatchKey,
	excluded: { has: (index: number) => boolean }
) {
	const unique = new Map<string | number, number | null>()
	for (const file of files) {
		const key = keyOf(file)
		if (key !== undefined && !excluded.has(file.index)) {
			unique.set(key, unique.has(key) ? null : file.index)
		}
	}
	return unique
}

function matchByKey<File extends { index: number }>(
	targets: readonly File[],
	sources: readonly File[],
	keyOf: (file: File) => MatchKey,
	mapping: Map<number, number>
) {
	const targetKeys = uniqueFiles(targets, keyOf, mapping)
	const sourceKeys = uniqueFiles(sources, keyOf, new Set(mapping.values()))
	for (const [key, targetIndex] of targetKeys) {
		const sourceIndex = sourceKeys.get(key)
		if (targetIndex !== null && sourceIndex !== undefined && sourceIndex !== null) {
			mapping.set(targetIndex, sourceIndex)
		}
	}
}

function normalizedName(name: string) {
	return name.normalize('NFKC').toLowerCase().replace(SEPARATORS, ' ').trim()
}

function episodeIdentity(stem: string) {
	const episode = EPISODE.exec(stem)
	if (!episode || EPISODE_RANGE.test(stem.slice(episode.index + episode[0].length))) {
		return
	}
	const series = normalizedName(stem.slice(0, episode.index))
	if (series) {
		return `${series} ${Number(episode[1] ?? episode[3])}x${Number(episode[2] ?? episode[4])}`
	}
}

function fileNames({ name, index }: QBittorrentTorrentFile) {
	const basename = name.slice(name.lastIndexOf('/') + 1).normalize('NFKC')
	const extensionMatch = EXTENSION.exec(basename)
	const extension = extensionMatch?.[1].toLowerCase() ?? ''
	const stem = basename.slice(0, extensionMatch?.index)
	const extraLabels = [...new Set((name.match(EXTRAS) ?? []).map(normalizedName))].sort().join(' ')
	const key = (identity: string | undefined) => (identity ? `${identity}\0${extension}\0${extraLabels}` : undefined)
	const video = VIDEO_EXTENSION.test(extension)
	return {
		index,
		basename: key(normalizedName(stem)),
		release: key(video ? normalizedName(normalizeTorrentSearchPrefill(basename)) : undefined),
		episode: key(video ? episodeIdentity(stem) : undefined),
	}
}

export function matchTorrentFiles(
	targets: readonly QBittorrentTorrentFile[],
	sources: readonly QBittorrentTorrentFile[],
	method: TorrentFileMatchMethod
): Map<number, number> {
	const mapping = new Map<number, number>()
	switch (method) {
		case 'index':
			matchByKey(targets, sources, ({ index }) => index, mapping)
			break
		case 'size':
			matchByKey(targets, sources, ({ size }) => (Number.isSafeInteger(size) && size > 0 ? size : undefined), mapping)
			break
		case 'name': {
			const targetNames = targets.map(fileNames)
			const sourceNames = sources.map(fileNames)
			matchByKey(targetNames, sourceNames, ({ basename }) => basename, mapping)
			matchByKey(targetNames, sourceNames, ({ release }) => release, mapping)
			matchByKey(targetNames, sourceNames, ({ episode }) => episode, mapping)
			break
		}
		default:
			break
	}
	return mapping
}
