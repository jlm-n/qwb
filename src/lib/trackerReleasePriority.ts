import type { TrackerRelease, TrackerTargetRef } from '../types/library-acquisition.ts'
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
import trashReleaseTiers from './trashReleaseTiers.json'

export const TRACKER_PRIORITY_MAX = 100

type TierSource = 'web' | 'hd-bluray' | 'uhd-bluray' | 'remux'
type TierCategory = TierSource | `french-${TierSource}`
type TierProfile = 'movies' | 'shows'
type GroupPriority = { points: number; name?: string; tier?: number; category?: string; profile?: TierProfile | 'common' }
type SourcePriority = { points: number; label: string }
type VideoPriority = { points: number; codecs: TrackerReleaseCodec[]; formats: TrackerReleaseVideoFormat[] }
type CrossSeedPriority = { points: number; count: number }
type SubtitlePriority = { points: number; french: boolean; english: boolean; known: boolean }

export interface TrackerReleasePriority {
	total: number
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

const tiers: Record<TierProfile, Partial<Record<TierCategory, Readonly<Record<string, number>>>>> = trashReleaseTiers
const tierPoints = [36, 28, 20]
const tierLabels: Record<TierCategory, string> = {
	web: 'WEB',
	'hd-bluray': 'HD Blu-ray',
	'uhd-bluray': 'UHD Blu-ray',
	remux: 'Remux',
	'french-web': 'FR WEB',
	'french-hd-bluray': 'FR HD Blu-ray',
	'french-uhd-bluray': 'FR UHD Blu-ray',
	'french-remux': 'FR Remux',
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
const sdrTag = /(?:^|[^\p{L}\p{N}])sdr(?:$|[^\p{L}\p{N}])/iu

function categoryForRelease(
	type: TrackerReleaseType | undefined,
	medium: ReturnType<typeof trackerReleaseMedium>,
	resolution: string | undefined
): TierSource | undefined {
	if (type === 'web-dl' || type === 'webrip') {
		return 'web'
	}
	if (type === 'remux' && (medium === 'Blu-ray' || medium === undefined)) {
		return 'remux'
	}
	if ((type === 'encode' || type === undefined) && medium === 'Blu-ray') {
		if (resolution === '2160p') {
			return 'uhd-bluray'
		}
		if (resolution === '1080p' || resolution === '1080i' || resolution === '720p') {
			return 'hd-bluray'
		}
	}
}

function profileForTarget(kind: TrackerPriorityOptions['kind']): TierProfile | undefined {
	if (kind === 'movie') {
		return 'movies'
	}
	if (kind === 'show' || kind === 'episode' || kind === 'season') {
		return 'shows'
	}
}

function lookupTier(profile: TierProfile, source: TierSource, name: string, isSDR: boolean) {
	const french: TierCategory = `french-${source}`
	const categories = isSDR && french === 'french-uhd-bluray' ? [source] : [source, french]
	for (const category of categories) {
		const tier = tiers[profile][category]?.[name]
		if (typeof tier === 'number' && tierPoints[tier - 1] !== undefined) {
			return { tier, category }
		}
	}
}

function groupPriority(release: TrackerRelease, category: TierSource | undefined, profile: TierProfile | undefined): GroupPriority {
	const name = trackerReleaseGroup(release.name)
	if (!(name && category)) {
		return { points: 0, name }
	}
	const normalizedName = name.toLowerCase()
	const isSDR = sdrTag.test(release.name)
	if (profile) {
		const matched = lookupTier(profile, category, normalizedName, isSDR)
		if (matched) {
			return { points: tierPoints[matched.tier - 1], name, tier: matched.tier, category: tierLabels[matched.category], profile }
		}
	} else {
		const movie = lookupTier('movies', category, normalizedName, isSDR)
		const show = lookupTier('shows', category, normalizedName, isSDR)
		if (movie && show && movie.tier === show.tier && movie.category === show.category) {
			return { points: tierPoints[movie.tier - 1], name, tier: movie.tier, category: tierLabels[movie.category], profile: 'common' }
		}
	}
	return { points: 0, name }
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
			const group = groupPriority(release, categoryForRelease(type, medium, resolution), profile)
			const source = sourcePriority(type, medium)
			const video = videoPriority(release.name)
			const count = opportunities.get(release.id) ?? 0
			const crossSeed = { points: Math.min(count * 4, 12), count }
			const subtitles = subtitlePriority(subtitleLanguages?.(release) ?? release.subtitleLanguages)
			const total = group.points + source.points + video.points + crossSeed.points + subtitles.points
			return [release.id, { total, group, source, video, crossSeed, subtitles }]
		})
	)
}
