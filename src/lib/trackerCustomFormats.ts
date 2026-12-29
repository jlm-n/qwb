import type { TrackerReleaseType, TrackerReleaseVideoFormat } from './trackerReleaseTags.ts'
import trashReleaseFormats from './trashReleaseFormats.json'

export type TierProfile = 'movies' | 'shows'
export type GroupPriority = {
	points: number
	name?: string
	tier?: number
	category?: string
	format?: string
	profile?: TierProfile | 'common'
}
type AdjustmentCategory = 'unwanted' | 'golden-rule' | 'repack'
export type CustomFormatAdjustment = { name: string; category: AdjustmentCategory; points: number; score: number }

interface Specification {
	implementation: string
	negate: boolean
	required: boolean
	fields: { value: string | number }
}

interface Format {
	key: string
	name: string
	scores: { default?: number }
	specifications: Specification[]
	category?: string
	tier?: number
}

interface ReleaseEvidence {
	title: string
	group?: string
	type?: TrackerReleaseType
	medium?: 'Blu-ray' | 'DVD' | 'Web' | 'HDTV'
	resolution?: number
	videoFormats: readonly TrackerReleaseVideoFormat[]
}

type Match = (release: ReleaseEvidence) => boolean | undefined

const tierPoints = [36, 28, 20]
const tierLabels: Record<string, string> = {
	web: 'WEB',
	'hd-bluray': 'HD Blu-ray',
	'uhd-bluray': 'UHD Blu-ray',
	remux: 'Remux',
	'french-web': 'FR WEB',
	'french-hd-bluray': 'FR HD Blu-ray',
	'french-uhd-bluray': 'FR UHD Blu-ray',
	'french-remux': 'FR Remux',
}

// Custom Formats store the quality source using each application's own enum.
const webSources = { movies: { dl: 7, rip: 8 }, shows: { dl: 3, rip: 4 } }
const mediumSources = {
	movies: { 'Blu-ray': 9, DVD: 5, HDTV: 6 },
	shows: { 'Blu-ray': 6, DVD: 5, HDTV: 1 },
}

function qualitySource(release: ReleaseEvidence, profile: TierProfile): number | undefined {
	if (release.type === 'web-dl') {
		return webSources[profile].dl
	}
	if (release.type === 'webrip') {
		return webSources[profile].rip
	}
	if (release.type === 'remux' && (release.medium === 'Blu-ray' || release.medium === undefined)) {
		return profile === 'shows' ? 7 : 9
	}
	return release.medium && release.medium !== 'Web' ? mediumSources[profile][release.medium] : undefined
}

function compileCondition({ implementation, fields: { value } }: Specification, profile: TierProfile): Match {
	switch (implementation) {
		case 'ReleaseGroupSpecification': {
			const pattern = new RegExp(String(value), 'i')
			return ({ group }) => pattern.test(group ?? '')
		}
		case 'ReleaseTitleSpecification': {
			const pattern = new RegExp(String(value), 'i')
			return ({ title }) => pattern.test(title)
		}
		case 'SourceSpecification':
			return (release) => {
				const source = qualitySource(release, profile)
				return source === undefined ? undefined : source === value
			}
		case 'QualityModifierSpecification':
			return ({ type, medium }) => (type || medium ? type === 'remux' && value === 5 : undefined)
		case 'ResolutionSpecification':
			return ({ resolution }) => (resolution === undefined ? undefined : resolution === value)
		default:
			throw new Error(`Unsupported TRaSH Custom Format condition: ${implementation}`)
	}
}

function compileFormat(format: Format, profile: TierProfile) {
	const conditions = new Map<string, { negate: boolean; required: boolean; match: Match }[]>()
	for (const specification of format.specifications) {
		const { implementation, negate, required } = specification
		const group = conditions.get(implementation) ?? []
		group.push({ negate, required, match: compileCondition(specification, profile) })
		conditions.set(implementation, group)
	}
	const groups = [...conditions.values()]
	// Servarr ORs conditions of the same type, with every required condition also needing to match.
	function matches(release: ReleaseEvidence) {
		return groups.every((group) => {
			let anyMatch = false
			for (const { required, negate, match } of group) {
				const result = match(release)
				const matched = result !== undefined && result !== negate
				if (required && !matched) {
					return false
				}
				anyMatch ||= matched
			}
			return anyMatch
		})
	}
	return { ...format, matches }
}

function compileProfile(profile: TierProfile) {
	const formats = trashReleaseFormats[profile]
	return {
		tiers: formats.tiers
			.map((format) => {
				const compiled = compileFormat(format, profile)
				const points = tierPoints[(format.tier ?? 0) - 1]
				const priority: GroupPriority =
					points !== undefined
						? { tier: format.tier, category: tierLabels[format.category ?? ''], points, profile }
						: { format: format.name, points: format.key === 'web-scene' ? 20 : 19, profile }
				return { ...compiled, priority }
			})
			.sort((left, right) => right.priority.points - left.priority.points),
		unwanted: formats.unwanted.filter(({ key }) => key !== 'br-disk-btn').map((format) => compileFormat(format, profile)),
		repacks: formats.repacks.map((format) => compileFormat(format, profile)),
		goldenRule: formats.goldenRule.filter(({ key }) => key === 'x265-no-hdrdv').map((format) => compileFormat(format, profile)),
	}
}

const profiles = { movies: compileProfile('movies'), shows: compileProfile('shows') }

function matchGroup(release: ReleaseEvidence, profile: TierProfile): GroupPriority | undefined {
	if (!release.group) {
		return
	}
	// Disc images have their own source score. Blu-ray tiers describe encodes and remuxes.
	const match = profiles[profile].tiers.find(
		({ priority, matches }) => (release.type !== 'full-disc' || priority.tier === undefined) && matches(release)
	)
	return match ? { ...match.priority, name: release.group } : undefined
}

export function matchTrackerReleaseGroup(release: ReleaseEvidence, profile?: TierProfile): GroupPriority {
	const unranked = { points: 0, name: release.group }
	if (profile) {
		return matchGroup(release, profile) ?? unranked
	}
	const movie = matchGroup(release, 'movies')
	const show = matchGroup(release, 'shows')
	if (!(movie && show)) {
		return movie ?? show ?? unranked
	}
	if (movie.points === show.points && movie.category === show.category && movie.format === show.format) {
		return { ...movie, profile: 'common' }
	}
	return movie.points <= show.points ? movie : show
}

function adjustment(format: Format, category: AdjustmentCategory): CustomFormatAdjustment {
	const score = format.scores.default ?? 0
	// TRaSH assigns -10000 to exclusions. QWB ranks them below preferred releases and still allows manual adds.
	return { name: format.name, category, points: score < 0 ? Math.max(-100, Math.round(score / 100)) : score, score }
}

function matchAdjustments(release: ReleaseEvidence, profile: TierProfile) {
	const { unwanted, repacks, goldenRule } = profiles[profile]
	const matches = new Map<string, CustomFormatAdjustment>()
	for (const format of unwanted) {
		if (format.matches(release)) {
			matches.set(format.key, adjustment(format, 'unwanted'))
		}
	}
	const hd = release.resolution === 720 || release.resolution === 1080
	// TRaSH describes the Golden Rule for HD encodes. Retain the HDR/DV exception, including QWB's DVP8 alias.
	if (hd && release.type !== 'remux' && release.type !== 'full-disc' && release.videoFormats.length === 0) {
		for (const format of goldenRule) {
			if (format.matches(release)) {
				matches.set(format.key, adjustment(format, 'golden-rule'))
			}
		}
	}
	const repack = repacks
		.filter((format) => format.matches(release))
		.reduce<(typeof repacks)[number] | undefined>(
			(best, format) => ((format.scores.default ?? 0) > (best?.scores.default ?? 0) ? format : best),
			undefined
		)
	if (repack) {
		matches.set(repack.key, adjustment(repack, 'repack'))
	}
	return matches
}

export function matchTrackerCustomFormats(release: ReleaseEvidence, profile?: TierProfile): CustomFormatAdjustment[] {
	if (profile) {
		return [...matchAdjustments(release, profile).values()]
	}
	const movie = matchAdjustments(release, 'movies')
	const show = matchAdjustments(release, 'shows')
	return [...movie].filter(([key]) => show.has(key)).map(([, format]) => format)
}
