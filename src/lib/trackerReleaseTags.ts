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
const LITERAL_GROUP = /^[\p{L}\p{N}_ -]+$/u
const knownGroups = new Set([...Object.values(trashReleaseTiers.movies), ...Object.values(trashReleaseTiers.shows)].flatMap(Object.keys))
const longGroups = [...knownGroups].filter((group) => (group.includes('-') || group.includes(' ')) && LITERAL_GROUP.test(group)).join('|')
const KNOWN_LONG_SUFFIX = longGroups ? new RegExp(groupSuffixPattern(longGroups), 'iu') : undefined
const BRACKETED_GROUPS = [/\[([^\[\]\r\n]{1,60})\](?:\s*\))?$/u, /^\[([^\[\]\r\n]{1,60})\]/u] as const
const TECHNICAL_TOKEN =
	/^(?:\d+|\d{3,4}[pi]|[48]k|uhd|(?:proper|repack|rerip)\d*|s\d{1,3}(?:e\d{1,4})?|(?:bd|uhd|bluray)?remux|encoded?|web_*(?:dl(?:_?(?:mux|rip))?|rip|mux|hd)|hdtv|blu_?ray|bdmv|bdiso|br_?disk|(?:bd|uhd)_?(?:25|50|66|100)|(?:\d+x)?dvd_?[59]|dvd|dvdiso|video_ts|(?:full|complete)_?(?:disc|disk)|(?:dvd|bd|br)_?rip)$/i
const CODEC_SUFFIX = /^(?:[hx]_?26[45]|avc\d*|hevc\d*|av0?1)(?:_(?:[hx]_?26[45]|avc\d*|hevc\d*|av0?1))*$/i
const TECHNICAL_SUFFIX = /(?:^|[^\p{L}\p{N}])(?:blu-ray|br-disk|dts-hd(?:-ma)?|h-26[45]|x-26[45])(?:\s*\))?$/iu
const WEB_SUFFIX_TOKEN = /^(?:dl(?:_?(?:mux|rip))?|rip|mux)$/i
const WEB_SUFFIX_PREFIX = /(?:^|[^\p{L}\p{N}])web[^\p{L}\p{N}]*$/iu
// TRaSH WEB tiers use the source parsed by Sonarr/Radarr. Test explicit sources before the bare WEB aliases.
const WEB_DL = / web ?dl(?: ?mux)? (?!rip )/
const WEB_RIP = / web ?(?:rip|dl ?rip|mux) /
const WEB_SERVICE = / (?:amazon(?:hd|sd)|ituneshd|maxdomehd|netflixu?hd|webhd|hbomaxhd|disneyhd) /
const WEB_CONTEXT = / (?:(?:\d{3,4}[pi](?: hybrid)?|amzn|atvp|dp|nf|dsnp) web|web (?:\d{3,4}[pi]|[xh] ?26[45]|avc|hevc|eac3)) /
const REMUX = / (?:(?:bd|uhd|blu ?ray) ?)?remux /
const ENCODE = / (?:encoded?|(?:dvd|bd|br|uhdbd) ?rip|bdlight) /
const ENCODE_CODEC = / x ?26[45] /
// TRaSH Guides title rules (MIT), revision 51ee0123f6375f2fcf4d2eaf87441bcce6cf08ae.
// Adapted for QWB's normalized title tokens. Keep the existing AV01, DVi and DVP8 aliases.
// docs/json/radarr/cf/{x264,x265,av1,dv-boost,hdr,hdr10plus-boost,br-disk}.json
const H264_CODEC = / (?:[hx] ?264|avc\d*) /
const H265_CODEC = / (?:[hx] ?265|hevc\d*) /
const AV1_CODEC = / av0?1 /
const DOLBY_VISION = / (?:dv|dovi|dvi|dvp8|dolby ?v(?:ision)?) /
const HDR = / (?:hdr(?:10(?:p(?:lus)?)?)?|hlg|pq) /
const FORMAT_SUFFIX = /^(?:dv|dovi|dvi|dvp8|dolby_?v(?:ision)?|hdr(?:10(?:p(?:lus)?)?)?|hlg|pq)$/i
const FULL_DISC =
	/ (?:bdmv|bdiso|br ?disk|3d ?bd|(?:bd|uhd) ?(?:25|50|66|100|iso)|(?:\d+x)?dvd ?[59]|dvdiso|video ts|(?:full|complete) (?:uhd )?(?:blu ?ray|hd ?dvd|dvd|disc|disk)|(?:blu ?ray|dvd) (?:full|complete|disc|disk)) /
const DISC_SOURCE = / (?:blu ?ray|bd|hd ?dvd) /
const DISC_CODEC = / (?:avc|hevc|vc ?1|mvc|mpeg ?2) /
const DISC_EXCLUSION = / (?:[hx] ?26[45]|xvid|wmv|d3g) |^(?=.* 1080p )(?=.* hevc )/
const BLU_RAY = / (?:blu ?ray|bdmv|bdiso|br ?disk|3d ?bd|bdremux|(?:bd|br) ?rip|(?:bd|uhd) ?(?:25|50|66|100)) /
const DVD = / (?:dvd|dvd ?rip|dvdiso|video ts|(?:\d+x)?dvd ?[59]) /
const HDTV = / hdtv /
const DISC_IMAGE_EXTENSION = /\.iso$/i
export const trackerReleaseTypeOrder = ['full-disc', 'remux', 'encode', 'web-dl', 'webrip', 'hdtv', 'other'] as const
const VIDEO_FORMATS = [
	['dolby-vision', DOLBY_VISION],
	['hdr', HDR],
] as const

export type TrackerReleaseResolution = '2160p' | '1080p' | '720p' | 'other'
export type TrackerReleaseVideoFormat = (typeof VIDEO_FORMATS)[number][0]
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
	const match = KNOWN_LONG_SUFFIX?.exec(stem) ?? GROUP_SUFFIX.exec(stem)
	const group = match?.slice(1).find(Boolean)
	if (!(match && group)) {
		return
	}
	const { index } = match
	const isWebMarker =
		(WEB_SUFFIX_TOKEN.test(group) && WEB_SUFFIX_PREFIX.test(stem.slice(0, index))) ||
		WEB_SERVICE.test(` ${group.toLowerCase()} `) ||
		(group.toLowerCase() === 'web' && WEB_CONTEXT.test(normalizedTitle(stem)))
	const isDiscMarker = group.toLowerCase() === 'bd' && normalizedTitle(stem.slice(0, index)).endsWith(' 3d ')
	if (
		!(
			isWebMarker ||
			isDiscMarker ||
			FORMAT_SUFFIX.test(group) ||
			TECHNICAL_TOKEN.test(group) ||
			CODEC_SUFFIX.test(group) ||
			TECHNICAL_SUFFIX.test(stem)
		)
	) {
		return { group, index }
	}
}

function hasTechnicalContext(title: string): boolean {
	const tokens = normalizedTitle(title)
	return (
		exactResolution(title) !== undefined ||
		webReleaseType(tokens) !== undefined ||
		DISC_SOURCE.test(tokens) ||
		FULL_DISC.test(tokens) ||
		REMUX.test(tokens) ||
		HDTV.test(tokens) ||
		H264_CODEC.test(tokens) ||
		H265_CODEC.test(tokens) ||
		AV1_CODEC.test(tokens)
	)
}

function releaseGroupMatch(stem: string) {
	const suffix = releaseGroupSuffix(stem)
	if (suffix) {
		return { group: suffix.group, title: stem.slice(0, suffix.index) }
	}

	for (const pattern of BRACKETED_GROUPS) {
		const match = pattern.exec(stem)
		const group = match?.[1].trim()
		if (!(match && group && knownGroups.has(group.toLowerCase()))) {
			continue
		}
		const title = stem.slice(0, match.index) + stem.slice(match.index + match[0].length)
		if (hasTechnicalContext(title)) {
			return { group, title }
		}
	}
}

export function trackerReleaseGroup(name: string): string | undefined {
	return releaseGroupMatch(name.trim().replace(FILE_EXTENSION, ''))?.group
}

function releaseTagTokens(stem: string) {
	return normalizedTitle(releaseGroupMatch(stem)?.title ?? stem)
}

function normalizedTitle(title: string) {
	return ` ${title.toLowerCase().split(TOKEN_SEPARATOR).filter(Boolean).join(' ')} `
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
	['webdlmux', 'web-dl'],
	['webrip', 'webrip'],
	['webdlrip', 'webrip'],
	['webmux', 'webrip'],
	['hdtv', 'hdtv'],
])

export function trackerReleaseType(release: ReleaseNameAndMetadata): TrackerReleaseType | undefined {
	const reported =
		typeof release === 'string'
			? undefined
			: reportedReleaseTypes.get(release.releaseType?.toLowerCase().split(TOKEN_SEPARATOR).join('') ?? '')
	if (reported && reported !== 'encode') {
		return reported
	}
	const filename = releaseName(release).trim().replace(TORRENT_EXTENSION, '')
	const tokens = releaseTagTokens(filename.replace(FILE_EXTENSION, ''))
	if (reported === 'encode') {
		return webReleaseType(tokens) ?? reported
	}
	if (FULL_DISC.test(tokens) || DISC_IMAGE_EXTENSION.test(filename)) {
		return 'full-disc'
	}
	if (REMUX.test(tokens)) {
		return 'remux'
	}
	const web = webReleaseType(tokens)
	if (web) {
		return web
	}
	if (HDTV.test(tokens)) {
		return 'hdtv'
	}
	if (ENCODE.test(tokens) || ENCODE_CODEC.test(tokens)) {
		return 'encode'
	}
	if (DISC_SOURCE.test(tokens) && DISC_CODEC.test(tokens) && !DISC_EXCLUSION.test(tokens) && !FILE_EXTENSION.test(filename)) {
		return 'full-disc'
	}
}

function webReleaseType(tokens: string): 'web-dl' | 'webrip' | undefined {
	if (WEB_DL.test(tokens)) {
		return 'web-dl'
	}
	if (WEB_RIP.test(tokens)) {
		return 'webrip'
	}
	if (WEB_CONTEXT.test(tokens) || WEB_SERVICE.test(tokens)) {
		return 'web-dl'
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
		['Web', metadata === ' web ' || webReleaseType(tokens) !== undefined],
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
	const tokens = releaseTagTokens(name.trim().replace(FILE_EXTENSION, ''))
	return VIDEO_FORMATS.flatMap(([format, expression]) => (expression.test(tokens) ? [format] : []))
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
