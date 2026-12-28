import type { TrackerRelease } from '../types/library-acquisition.ts'
import trashReleaseTiers from './trashReleaseTiers.json'

const FILE_EXTENSION = /\.(?:mkv|mp4|avi|m2ts|torrent|m4v|mov|wmv|webm|mpg|mpeg|ts|iso)$/i
const TOKEN_SEPARATOR = /[^\p{L}\p{N}]+/u
const RESOLUTION = /^\d{3,4}[pi]$/
const TORRENT_EXTENSION = /\.torrent$/i
const RESOLUTION_ALIASES = new Map([
	['4k', '2160p'],
	['uhd', '2160p'],
	['8k', '4320p'],
])
const GROUP_SUFFIX = new RegExp(groupSuffixPattern(String.raw`[\p{L}\p{N}_]{1,60}`), 'u')
const LITERAL_GROUP = /^[\p{L}\p{N}_-]+$/u
const knownHyphenatedGroups = [
	...new Set([...Object.values(trashReleaseTiers.movies), ...Object.values(trashReleaseTiers.shows)].flatMap(Object.keys)),
]
	.filter((group) => group.includes('-') && LITERAL_GROUP.test(group))
	.join('|')
const KNOWN_HYPHENATED_SUFFIX = knownHyphenatedGroups ? new RegExp(groupSuffixPattern(knownHyphenatedGroups), 'iu') : undefined
const TECHNICAL_TOKEN =
	/^(?:\d+|\d{3,4}[pi]|[48]k|uhd|(?:proper|repack|rerip)\d*|s\d{1,3}(?:e\d{1,4})?|(?:bd|uhd|bluray)?remux|encoded?|web_*(?:dl|rip|dlrip)|hdtv|blu_?ray|bdmv|bdiso|bd_?(?:25|50|66|100)|(?:\d+x)?dvd_?[59]|dvd|dvdiso|video_ts|(?:full|complete)_?(?:disc|disk)|(?:dvd|bd|br)_?rip)$/i
const CODEC_SUFFIX = /^(?:[hx]_?26[45]|avc|hevc|av0?1)(?:_(?:[hx]_?26[45]|avc|hevc|av0?1))*$/i
const TECHNICAL_SUFFIX = /(?:^|[^\p{L}\p{N}])(?:blu-ray|dts-hd(?:-ma)?|h-26[45]|x-26[45])(?:\s*\))?$/iu
const WEB_SUFFIX_TOKEN = /^(?:dl|rip|dlrip)$/i
const WEB_SUFFIX_PREFIX = /(?:^|[^\p{L}\p{N}])web[^\p{L}\p{N}]*$/iu
const REMUX = / (?:bd|uhd|bluray)?remux /
const WEB_DL = / web ?dl /
const WEB_RIP = / web ?(?:rip|dlrip) /
const ENCODE = / (?:encoded?|(?:dvd|bd|br) ?rip) /
const ENCODE_CODEC = / x ?26[45] /
const H264_CODEC = / (?:[hx] ?264|avc) /
const H265_CODEC = / (?:[hx] ?265|hevc) /
const AV1_CODEC = / av0?1 /
const FULL_DISC =
	/ (?:bdmv|bdiso|bd ?(?:25|50|66|100)|(?:\d+x)?dvd ?[59]|dvdiso|video ts|(?:full|complete) (?:uhd )?(?:blu ?ray|dvd|disc|disk)|(?:blu ?ray|dvd) (?:full|complete|disc|disk)) /
const BLU_RAY = / (?:blu ?ray|bdmv|bdiso|bdremux|(?:bd|br) ?rip|bd ?(?:25|50|66|100)) /
const DVD = / (?:dvd|dvd ?rip|dvdiso|video ts|(?:\d+x)?dvd ?[59]) /
const HDTV = / hdtv /
const DISC_IMAGE_EXTENSION = /\.iso$/i
export const trackerReleaseTypeOrder = ['full-disc', 'remux', 'encode', 'web-dl', 'webrip', 'hdtv', 'other'] as const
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
export type TrackerReleaseType = (typeof trackerReleaseTypeOrder)[number]
export type TrackerReleaseCodec = 'h264' | 'h265' | 'av1'
type ReleaseNameAndMetadata = string | Pick<TrackerRelease, 'name' | 'releaseType' | 'resolution'>

function releaseName(release: ReleaseNameAndMetadata): string {
	return typeof release === 'string' ? release : release.name
}

function groupSuffixPattern(group: string) {
	return String.raw`-\s*(?:\[(${group})\]|\((${group})\)|(${group}))(?:\s*\))?$`
}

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

export function trackerReleaseExactResolution(release: ReleaseNameAndMetadata): string | undefined {
	if (typeof release !== 'string' && release.resolution) {
		const reported = exactResolution(release.resolution)
		if (reported) {
			return reported
		}
	}
	return exactResolution(releaseName(release))
}

export function trackerReleaseResolution(release: ReleaseNameAndMetadata): TrackerReleaseResolution {
	const resolution = trackerReleaseExactResolution(release)
	return resolution === '2160p' || resolution === '1080p' || resolution === '720p' ? resolution : 'other'
}

function releaseGroupSuffix(stem: string) {
	const match = KNOWN_HYPHENATED_SUFFIX?.exec(stem) ?? GROUP_SUFFIX.exec(stem)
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

const reportedReleaseTypes = new Map<string, TrackerReleaseType>([
	['disc', 'full-disc'],
	['disk', 'full-disc'],
	['fulldisc', 'full-disc'],
	['fulldisk', 'full-disc'],
	['completedisc', 'full-disc'],
	['completedisk', 'full-disc'],
	['bluraydisc', 'full-disc'],
	['fullbluray', 'full-disc'],
	['fulluhdbluray', 'full-disc'],
	['bdmv', 'full-disc'],
	['bdiso', 'full-disc'],
	['dvddisc', 'full-disc'],
	['fulldvd', 'full-disc'],
	['dvdiso', 'full-disc'],
	['remux', 'remux'],
	['bdremux', 'remux'],
	['blurayremux', 'remux'],
	['uhdremux', 'remux'],
	['encode', 'encode'],
	['encoded', 'encode'],
	['bdrip', 'encode'],
	['brrip', 'encode'],
	['dvdrip', 'encode'],
	['webdl', 'web-dl'],
	['webrip', 'webrip'],
	['webdlrip', 'webrip'],
	['hdtv', 'hdtv'],
])

export function trackerReleaseType(release: ReleaseNameAndMetadata): TrackerReleaseType | undefined {
	if (typeof release !== 'string' && release.releaseType) {
		const reported = reportedReleaseTypes.get(release.releaseType.toLowerCase().split(TOKEN_SEPARATOR).join(''))
		if (reported) {
			return reported
		}
	}
	const filename = releaseName(release).trim().replace(TORRENT_EXTENSION, '')
	const tokens = releaseTagTokens(filename.replace(FILE_EXTENSION, ''))
	if (FULL_DISC.test(tokens) || DISC_IMAGE_EXTENSION.test(filename)) {
		return 'full-disc'
	}
	if (REMUX.test(tokens)) {
		return 'remux'
	}
	if (WEB_DL.test(tokens)) {
		return 'web-dl'
	}
	if (WEB_RIP.test(tokens)) {
		return 'webrip'
	}
	if (HDTV.test(tokens)) {
		return 'hdtv'
	}
	if (ENCODE.test(tokens) || ENCODE_CODEC.test(tokens)) {
		return 'encode'
	}
}

export function trackerReleaseMedium(release: ReleaseNameAndMetadata): 'Blu-ray' | 'DVD' | 'Web' | 'HDTV' | undefined {
	const type = trackerReleaseType(release)
	if (type === 'web-dl' || type === 'webrip') {
		return 'Web'
	}
	if (type === 'hdtv') {
		return 'HDTV'
	}
	const filename = releaseName(release).trim().replace(TORRENT_EXTENSION, '')
	const tokens = releaseTagTokens(filename.replace(FILE_EXTENSION, ''))
	const metadata = typeof release === 'string' ? '' : ` ${release.releaseType?.toLowerCase().split(TOKEN_SEPARATOR).join(' ') ?? ''} `
	const mediums = [
		['Blu-ray', BLU_RAY.test(tokens) || BLU_RAY.test(metadata)],
		['DVD', DVD.test(tokens) || DVD.test(metadata)],
		['Web', metadata === ' web ' || WEB_DL.test(tokens) || WEB_RIP.test(tokens)],
		['HDTV', HDTV.test(tokens)],
	] as const
	const matches = mediums.filter(([, found]) => found)
	if (matches.length === 1) {
		return matches[0][0]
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
	for (const token of releaseTagTokens(name.trim().replace(FILE_EXTENSION, '')).split(' ')) {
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
	const resolution = trackerReleaseExactResolution(sourceName)
	if (!resolution) {
		return new Set()
	}
	return new Set(
		releases
			.filter(
				(release) =>
					release.sizeDifference === 0 && validSize(release.size) && trackerReleaseExactResolution(release) === resolution
			)
			.map(({ id }) => id)
	)
}

export function crossSeedOpportunityCounts(releases: readonly TrackerRelease[]): Map<string, number> {
	const byResolutionAndSize = new Map<string, { ids: string[]; trackers: Set<string> }>()
	for (const release of releases) {
		const resolution = trackerReleaseExactResolution(release)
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

	const opportunities = new Map<string, number>()
	for (const { ids, trackers } of byResolutionAndSize.values()) {
		const count = trackers.size - 1
		if (count > 0) {
			for (const id of ids) {
				opportunities.set(id, count)
			}
		}
	}
	return opportunities
}

export function crossSeedOpportunityIds(releases: readonly TrackerRelease[], sourceName?: string): Set<string> {
	return sourceName === undefined ? new Set(crossSeedOpportunityCounts(releases).keys()) : matchesSource(releases, sourceName)
}
