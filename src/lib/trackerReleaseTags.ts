import type { TrackerRelease } from '../types/library-acquisition.ts'

const FILE_EXTENSION = /\.(?:mkv|mp4|avi|m2ts|torrent|m4v|mov|wmv|webm|mpg|mpeg|ts|iso)$/i
const TOKEN_SEPARATOR = /[^\p{L}\p{N}]+/u
const RESOLUTION = /^\d{3,4}[pi]$/
const RESOLUTION_ALIASES = new Map([
	['4k', '2160p'],
	['uhd', '2160p'],
	['8k', '4320p'],
])
const GROUP_SUFFIX = /-\s*(?:\[([\p{L}\p{N}_]{1,60})\]|\(([\p{L}\p{N}_]{1,60})\)|([\p{L}\p{N}_]{1,60}))(?:\s*\))?$/u
const TECHNICAL_TOKEN =
	/^(?:\d+|\d{3,4}[pi]|[48]k|uhd|(?:proper|repack|rerip)\d*|s\d{1,3}(?:e\d{1,4})?|(?:bd|uhd|bluray)?remux|encoded?|web_*(?:dl|rip|dlrip)|bdmv|bdiso|bd_?(?:25|50|66|100))$/i
const CODEC_SUFFIX = /^(?:[hx]_?26[45]|avc|hevc|av0?1)(?:_(?:[hx]_?26[45]|avc|hevc|av0?1))*$/i
const TECHNICAL_SUFFIX = /(?:^|[^\p{L}\p{N}])(?:blu-ray|dts-hd(?:-ma)?|h-26[45]|x-26[45])(?:\s*\))?$/iu
const WEB_SUFFIX_TOKEN = /^(?:dl|rip|dlrip)$/i
const WEB_SUFFIX_PREFIX = /(?:^|[^\p{L}\p{N}])web[^\p{L}\p{N}]*$/iu
const REMUX = / (?:bd|uhd|bluray)?remux /
const WEB_DL = / web ?dl /
const WEB_RIP = / web ?(?:rip|dlrip) /
const ENCODE = / encoded? /
const ENCODE_CODEC = / x ?26[45] /
const H264_CODEC = / (?:[hx] ?264|avc) /
const H265_CODEC = / (?:[hx] ?265|hevc) /
const AV1_CODEC = / av0?1 /
const FULL_DISC =
	/ (?:bdmv|bdiso|bd ?(?:25|50|66|100)|(?:full|complete) (?:uhd )?(?:blu ?ray|disc|disk)|blu ?ray (?:full|complete|disc|disk)) /
const DISC_IMAGE_EXTENSION = /\.iso$/i
const VIDEO_FORMATS = ['dolby-vision', 'hdr'] as const
const VIDEO_FORMAT_BY_TOKEN = new Map<string, TrackerReleaseVideoFormat>([
	['dv', 'dolby-vision'],
	['dvi', 'dolby-vision'],
	['dovi', 'dolby-vision'],
	['dvp8', 'dolby-vision'],
	['hdr', 'hdr'],
	['hdr10', 'hdr'],
	['hdr10p', 'hdr'],
])

export type TrackerReleaseResolution = '2160p' | '1080p' | '720p' | 'other'
export type TrackerReleaseVideoFormat = (typeof VIDEO_FORMATS)[number]
export type TrackerReleaseType = 'encode' | 'web-dl' | 'webrip' | 'remux'
export type TrackerReleaseCodec = 'h264' | 'h265' | 'av1'

function exactResolution(name: string): string | undefined {
	const tokens = name.toLowerCase().split(TOKEN_SEPARATOR)
	const resolutions = new Set(tokens.filter((token) => RESOLUTION.test(token)))
	if (resolutions.size === 0) {
		for (const token of tokens) {
			const alias = RESOLUTION_ALIASES.get(token)
			if (alias) {
				resolutions.add(alias)
			}
		}
	}
	return resolutions.size === 1 ? resolutions.values().next().value : undefined
}

export function trackerReleaseResolution(name: string): TrackerReleaseResolution {
	const resolution = exactResolution(name)
	return resolution === '2160p' || resolution === '1080p' || resolution === '720p' ? resolution : 'other'
}

function releaseGroupSuffix(stem: string) {
	const match = GROUP_SUFFIX.exec(stem)
	const group = match?.slice(1).find(Boolean)
	if (!(match && group)) {
		return
	}
	const { index } = match
	const isWebMarker = WEB_SUFFIX_TOKEN.test(group) && WEB_SUFFIX_PREFIX.test(stem.slice(0, index))
	if (
		!(
			isWebMarker ||
			VIDEO_FORMAT_BY_TOKEN.has(group.toLowerCase()) ||
			TECHNICAL_TOKEN.test(group) ||
			CODEC_SUFFIX.test(group) ||
			TECHNICAL_SUFFIX.test(stem)
		)
	) {
		return { group, index }
	}
}

export function trackerReleaseGroup(name: string): string | undefined {
	return releaseGroupSuffix(name.trim().replace(FILE_EXTENSION, ''))?.group
}

function releaseTagTokens(stem: string) {
	const suffix = releaseGroupSuffix(stem)
	return ` ${stem.slice(0, suffix?.index).toLowerCase().split(TOKEN_SEPARATOR).filter(Boolean).join(' ')} `
}

export function trackerReleaseType(name: string): TrackerReleaseType | undefined {
	const trimmed = name.trim()
	const tokens = releaseTagTokens(trimmed.replace(FILE_EXTENSION, ''))
	if (REMUX.test(tokens)) {
		return 'remux'
	}
	if (WEB_DL.test(tokens)) {
		return 'web-dl'
	}
	if (WEB_RIP.test(tokens)) {
		return 'webrip'
	}
	if (ENCODE.test(tokens) || (ENCODE_CODEC.test(tokens) && !FULL_DISC.test(tokens) && !DISC_IMAGE_EXTENSION.test(trimmed))) {
		return 'encode'
	}
}

export function trackerReleaseCodecs(name: string): TrackerReleaseCodec[] {
	const tokens = releaseTagTokens(name.trim().replace(FILE_EXTENSION, ''))
	const codecs: TrackerReleaseCodec[] = []
	if (H264_CODEC.test(tokens)) {
		codecs.push('h264')
	}
	if (H265_CODEC.test(tokens)) {
		codecs.push('h265')
	}
	if (AV1_CODEC.test(tokens)) {
		codecs.push('av1')
	}
	return codecs
}

export function trackerReleaseVideoFormats(name: string): TrackerReleaseVideoFormat[] {
	const found = new Set<TrackerReleaseVideoFormat>()
	for (const token of name.toLowerCase().split(TOKEN_SEPARATOR)) {
		const format = VIDEO_FORMAT_BY_TOKEN.get(token)
		if (format) {
			found.add(format)
		}
	}
	return VIDEO_FORMATS.filter((format) => found.has(format))
}

function validSize(size: number | null): size is number {
	return size !== null && Number.isSafeInteger(size) && size > 0
}

function matchesSource(releases: readonly TrackerRelease[], sourceName: string): Set<string> {
	const resolution = exactResolution(sourceName)
	if (!resolution) {
		return new Set()
	}
	return new Set(
		releases
			.filter((release) => release.sizeDifference === 0 && validSize(release.size) && exactResolution(release.name) === resolution)
			.map(({ id }) => id)
	)
}

export function crossSeedOpportunityIds(releases: readonly TrackerRelease[], sourceName?: string): Set<string> {
	if (sourceName !== undefined) {
		return matchesSource(releases, sourceName)
	}

	const byResolutionAndSize = new Map<string, { ids: string[]; trackers: Set<string> }>()
	for (const release of releases) {
		const resolution = exactResolution(release.name)
		const tracker = release.tracker.trim().toLowerCase()
		if (!(resolution && tracker && validSize(release.size))) {
			continue
		}
		const key = `${resolution}:${release.size}`
		const group = byResolutionAndSize.get(key) ?? { ids: [], trackers: new Set<string>() }
		group.ids.push(release.id)
		group.trackers.add(tracker)
		byResolutionAndSize.set(key, group)
	}
	return new Set([...byResolutionAndSize.values()].flatMap(({ ids, trackers }) => (trackers.size > 1 ? ids : [])))
}
