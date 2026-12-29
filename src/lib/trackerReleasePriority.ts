import type { TrackerRelease, TrackerTargetRef } from '../types/library-acquisition.ts'
import {
	type CustomFormatAdjustment,
	type GroupPriority,
	type TierProfile,
	matchTrackerCustomFormats,
	matchTrackerReleaseGroup,
} from './trackerCustomFormats.ts'
import {
	type TrackerReleaseCodec,
	type TrackerReleaseType,
	type TrackerReleaseVideoFormat,
	crossSeedOpportunityCounts,
	trackerReleaseCodecs,
	trackerReleaseExactResolution,
	trackerReleaseGroup,
	trackerReleaseMedium,
	trackerReleaseType,
	trackerReleaseVideoFormats,
} from './trackerReleaseTags.ts'

export const TRACKER_PRIORITY_MAX = 100

type SourcePriority = { points: number; label: string }
type VideoPriority = { points: number; codecs: TrackerReleaseCodec[]; formats: TrackerReleaseVideoFormat[] }
type CrossSeedPriority = { points: number; count: number }
type SubtitlePriority = { points: number; french: boolean; english: boolean; known: boolean }

export interface TrackerReleasePriority {
	total: number
	rawTotal: number
	customFormats: CustomFormatAdjustment[]
	group: GroupPriority
	source: SourcePriority
	video: VideoPriority
	crossSeed: CrossSeedPriority
	subtitles: SubtitlePriority
}

interface TrackerPriorityOptions {
	kind: TrackerTargetRef['kind']
	subtitleLanguages?: (release: TrackerRelease) => readonly string[] | undefined
}

const sourcePoints: Record<TrackerReleaseType, SourcePriority> = {
	'full-disc': { label: 'Full disc', points: 10 },
	remux: { label: 'Remux', points: 20 },
	encode: { label: 'Encode', points: 0 },
	'web-dl': { label: 'WEB-DL', points: 14 },
	webrip: { label: 'WEBRip', points: 9 },
	hdtv: { label: 'HDTV', points: 5 },
	other: { label: 'Unknown source', points: 0 },
}
const codecPoints: Record<TrackerReleaseCodec, number> = { h264: 3, h265: 6, av1: 6 }
const frenchCodes = new Set(['fr', 'fra', 'fre', 'french', 'français'])
const englishCodes = new Set(['en', 'eng', 'english', 'anglais'])
const languageSeparator = /[-_]/
const torrentExtension = /\.torrent$/i
const seasonMarker = /(?:^|[^\p{L}\p{N}])s\d{1,3}(?:e\d{1,4})?(?=$|[^\p{L}\p{N}])/iu

function profileForTarget(kind: TrackerPriorityOptions['kind']): TierProfile | undefined {
	if (kind === 'movie') {
		return 'movies'
	}
	if (kind === 'show' || kind === 'episode' || kind === 'season') {
		return 'shows'
	}
}

function sourcePriority(type: TrackerReleaseType | undefined, medium: ReturnType<typeof trackerReleaseMedium>): SourcePriority {
	if (type === 'remux' && (medium === 'DVD' || medium === 'Web' || medium === 'HDTV')) {
		return { label: `${medium} remux`, points: medium === 'Web' ? 14 : 6 }
	}
	if (type === 'full-disc' && medium === 'Blu-ray') {
		return { label: 'Full Blu-ray disc', points: 19 }
	}
	if ((type === 'encode' || type === undefined) && medium === 'Blu-ray') {
		return { label: 'Blu-ray encode', points: 17 }
	}
	if (medium === 'DVD') {
		return { label: type === 'full-disc' ? 'Full DVD' : 'DVD', points: 6 }
	}
	if (medium === 'HDTV') {
		return sourcePoints.hdtv
	}
	return sourcePoints[type ?? 'other']
}

function videoPriority(name: string): VideoPriority {
	const codecs = trackerReleaseCodecs(name)
	const formats = trackerReleaseVideoFormats(name)
	const codecScore = Math.max(0, ...codecs.map((codec) => codecPoints[codec]))
	const formatScore = Number(formats.includes('dolby-vision')) * 10 + Number(formats.includes('hdr')) * 8
	return { points: codecScore + Math.min(formatScore, 14), codecs, formats }
}

function subtitlePriority(languages: readonly string[] | undefined): SubtitlePriority {
	let french = false
	let english = false
	for (const language of languages ?? []) {
		const code = language.trim().toLowerCase().split(languageSeparator, 1)[0]
		french ||= frenchCodes.has(code)
		english ||= englishCodes.has(code)
	}
	return { points: (Number(french) + Number(english)) * 6, french, english, known: languages !== undefined }
}

export function calculateTrackerReleasePriorities(
	releases: readonly TrackerRelease[],
	{ kind, subtitleLanguages }: TrackerPriorityOptions
): Map<string, TrackerReleasePriority> {
	const opportunities = crossSeedOpportunityCounts(releases)
	const profile = profileForTarget(kind)
	return new Map(
		releases.map((release) => {
			const type = trackerReleaseType(release)
			const medium = trackerReleaseMedium(release)
			const resolution = trackerReleaseExactResolution(release)
			const video = videoPriority(release.name)
			const evidence = {
				title: release.name.trim().replace(torrentExtension, ''),
				group: trackerReleaseGroup(release.name),
				type,
				medium,
				resolution: resolution === undefined ? undefined : Number.parseInt(resolution, 10),
				videoFormats: video.formats,
			}
			const releaseProfile = profile ?? (seasonMarker.test(evidence.title) ? 'shows' : undefined)
			const group = matchTrackerReleaseGroup(evidence, releaseProfile)
			const customFormats = matchTrackerCustomFormats(evidence, releaseProfile)
			const source = sourcePriority(type, medium)
			const count = opportunities.get(release.id) ?? 0
			const crossSeed = { points: Math.min(count * 4, 12), count }
			const subtitles = subtitlePriority(subtitleLanguages?.(release) ?? release.subtitleLanguages)
			const base = group.points + source.points + video.points + crossSeed.points + subtitles.points
			const rawTotal = customFormats.reduce((total, { points }) => total + points, base)
			const total = Math.min(TRACKER_PRIORITY_MAX, Math.max(0, rawTotal))
			return [release.id, { total, rawTotal, customFormats, group, source, video, crossSeed, subtitles }]
		})
	)
}
