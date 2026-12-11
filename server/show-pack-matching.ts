import type { TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import { normalizedTitle, parseEpisode } from './media-matching.ts'

type ShowTarget = Extract<TrackerSearchTarget, { kind: 'show' }>
const releaseGroup = /^\[[^\]\r\n]{1,60}\]\s*/
const seasonLabel = /(?<![\p{L}\p{N}])s(?:easons?|aisons?)?[ ._-]*(\d{1,3})(?![\p{L}\p{N}])/giu
const seasonRange =
	/(?<![\p{L}\p{N}])(s(?:easons?|aisons?)?)[ ._-]*(\d{1,3})([ ._]*[-–—][ ._]*|[ ._]+(?:to|à|a)[ ._]+)(s(?:easons?|aisons?)?[ ._-]*)?(\d{1,3})(?![\p{L}\p{N}])/giu
const spacedDash = /^(?:[ ._]+[-–—][ ._]*|[ ._]*[-–—][ ._]+)$/
const completeLabel = /\b(?:complet(?:e|s|es)?|integrale?|all seasons?|full series|series pack)\b/
const singleSeasonLabel = /\b(?:(?:the )?complete season|season complete|saison complete|integrale de la saison)\b/
const releaseSuffix =
	/^(?:(?:s\d{1,3}(?:e\d{1,4})*|s \d{1,3}|saisons? \d{1,3}|seasons? \d{1,3}|\d{1,3}x\d{1,4})(?: |$)|(?:the )?(?:complet(?:e|s|es)?|integrale?|all seasons?|full series|series (?:pack|complete)|serie complete)(?: |$)|(?:480p|576p|720p|1080[pi]|2160p|4k|uhd|blu ?ray|web|dvd|remux|french|multi)(?: |$)|\d{1,4} \d{1,4}(?: |$))/
const titleYear = /^((?:18|19|20)\d{2})(?: |$)/

function releaseTitleSuffix(name: string, title: string) {
	const normalized = normalizedTitle(name.replace(releaseGroup, ''))
	if (normalized === title) {
		return ''
	}
	return normalized.startsWith(`${title} `) ? normalized.slice(title.length + 1) : undefined
}

export function showPackTitleMatches(name: string, title: string, year: number | null): boolean {
	const suffix = releaseTitleSuffix(name, title)
	if (suffix === undefined) {
		return false
	}
	const reportedYear = titleYear.exec(suffix)
	if (reportedYear && year !== null && Number(reportedYear[1]) !== year) {
		return false
	}
	const tags = reportedYear ? suffix.slice(reportedYear[0].length) : suffix
	return !tags || releaseSuffix.test(tags)
}

function coversSeasons(available: Set<number>, expected: number[]) {
	return expected.length > 0
		? expected.every((season) => available.has(season))
		: available.size > 1 && Math.max(...available) === available.size
}

// Undefined leaves room for provider evidence. False means the release name explicitly identifies a narrower scope.
export function showPackScope(name: string, target: ShowTarget): boolean | undefined {
	const seasons = new Set<number>()
	const withoutRanges = name.replace(
		seasonRange,
		(range, marker: string, first: string, separator: string, endMarker: string, last: string) => {
			const start = Number(first)
			const end = Number(last)
			// A spaced bare number after S01 can identify an episode, as in S01 - 04.
			if (start >= end || (marker.toLowerCase() === 's' && !endMarker && spacedDash.test(separator))) {
				return range
			}
			for (let season = Math.max(start, 1); season <= end; season++) {
				seasons.add(season)
			}
			return ' '
		}
	)
	const { coordinates, seasonlessEpisode } = parseEpisode(withoutRanges)
	if (coordinates.length > 0) {
		return false
	}
	const labels = [...withoutRanges.matchAll(seasonLabel)]
	for (const [, season] of labels) {
		if (Number(season) > 0) {
			seasons.add(Number(season))
		}
	}
	if (seasons.size > 0 || labels.length > 0) {
		return coversSeasons(seasons, target.seasons)
	}
	const titles = [target.title, ...(target.aliases ?? [])].map(normalizedTitle).sort((a, b) => b.length - a.length)
	const suffix = titles.map((title) => releaseTitleSuffix(name, title)).find((value) => value !== undefined)
	const tags = suffix ?? normalizedTitle(name)
	if (seasonlessEpisode === undefined && completeLabel.test(tags)) {
		return !singleSeasonLabel.test(tags) || target.seasons.length === 1
	}
}
