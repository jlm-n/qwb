import type { TrackerMetadataMatch, TrackerSearchTarget } from '../src/types/library-acquisition.ts'
import type { AnimeZItem } from './animez.ts'
import { normalizedTitle, parseEpisode } from './media-matching.ts'
import { showPackScope, showPackTitleMatches } from './show-pack-matching.ts'

const releaseGroup = /^\[[^\]\r\n]{1,60}\]\s*/
const releaseExtension = /\.(?:mkv|mp4|m4v|avi|webm|m2ts|torrent)$/i
const releaseTag =
	/^(?:(?:480|540|576|720|1080|1440|2160|4320)[pi]|4k|blu ?ray|b[dr]rip|b[dr]|web(?: ?dl| ?rip)?|dvd|remux|[xh]26[45]|hevc|av1|10 ?bit|dual audio|multi audio|proper|repack)(?: |$)/
const seasonLabel =
	/(?<![\p{L}\p{N}])(?:(?:season[ ._-]+|s)(\d{1,3})(?=e\d|[^\p{L}\p{N}]|$)|(\d{1,3})(?:st|nd|rd|th)[ ._-]+season\b|(\d{1,3})x(?=\d))/giu
const seasonSuffix = / (?:season \d{1,3}|\d{1,3}(?:st|nd|rd|th) season|s\d{1,3})$/
const seasonPrefix = /^(?:season \d{1,3}|\d{1,3}(?:st|nd|rd|th) season|s\d{1,3}(?:e\d+)?|\d{1,3}x\d+)(?: |$)/
const episodeLabel = /(?<![\p{L}\p{N}])(?:(?:season[ ._-]+|s)\d{1,3}[ ._-]*(?:episode|ep|e)[ ._-]*\d|(?:\d{1,3})x\d)/iu
const absoluteRange = /[ ._]+-[ ._]+(\d{1,4})(?:v\d+)?(?:[ ._]*[-–][ ._]*(\d{1,4})(?:v\d+)?)?(?![\p{L}\p{N}])/iu
const titleYear = /^((?:18|19|20)\d{2})(?: |$)/

type AnimeZTarget = TrackerSearchTarget | TrackerMetadataMatch
type AnimeZTvTarget = Exclude<AnimeZTarget, { kind: 'movie' }>

function releaseNames(item: AnimeZItem) {
	return [item.name, item.releaseTitle ?? ''].filter(Boolean).map((name) => name.replace(releaseExtension, ''))
}

function searchTermsMatch(words: string[], names: string[]) {
	return (
		words.length === 0 ||
		names.some((name) => {
			const tokens = new Set(normalizedTitle(name).split(' '))
			return words.every((word) => tokens.has(word))
		})
	)
}

function fileTitleMatch(name: string, title: string, target: TrackerSearchTarget): boolean {
	if (target.kind === 'show') {
		return showPackTitleMatches(name, title, target.year)
	}
	const key = normalizedTitle(name)
	if (key === title) {
		return true
	}
	if (!key.startsWith(`${title} `)) {
		return false
	}

	const suffix = key.slice(title.length + 1)
	const year = titleYear.exec(suffix)
	if (year && target.kind === 'movie' && target.year !== null && Number(year[1]) !== target.year) {
		return false
	}
	const tail = year ? suffix.slice(year[0].length).trimStart() : suffix
	if (!tail || releaseTag.test(tail)) {
		return true
	}
	if (target.kind !== 'movie') {
		const { taggedTitle } = parseEpisode(name.replace(/\//g, ' '))
		return (taggedTitle && normalizedTitle(taggedTitle.title) === title) || seasonPrefix.test(tail)
	}
	return false
}

function matchesTitle(item: AnimeZItem, names: string[], titles: string[], target: TrackerSearchTarget) {
	const linked = item.animeTitles.map(normalizedTitle)
	const releaseTitles = names.flatMap((name) => [name, name.replace(releaseGroup, '')])
	return titles.some(
		(title) =>
			releaseTitles.some((name) => fileTitleMatch(name, title, target)) ||
			(linked.some((name) => name === title || (target.kind !== 'movie' && name.replace(seasonSuffix, '') === title)) &&
				matchesLinkedYear(title, releaseTitles, target))
	)
}

function matchesLinkedYear(title: string, names: string[], target: TrackerSearchTarget): boolean {
	if ((target.kind !== 'movie' && target.kind !== 'show') || target.year === null) {
		return true
	}
	const prefix = `${title} `
	const years = names.map(normalizedTitle).flatMap((name) => {
		const year = name.startsWith(prefix) && titleYear.exec(name.slice(prefix.length))
		return year ? [Number(year[1])] : []
	})
	return years.length === 0 || years.includes(target.year)
}

function episodeRange(item: AnimeZItem, names: string[]): [number, number] | undefined {
	if (item.episodeStart !== undefined) {
		return [item.episodeStart, item.episodeEnd ?? item.episodeStart]
	}
	for (const name of names) {
		const range = absoluteRange.exec(name)
		if (range) {
			return [Number(range[1]), Number(range[2] ?? range[1])]
		}
	}
}

function episodeEvidence(item: AnimeZItem, names: string[], target: AnimeZTvTarget, taggedSeason: boolean) {
	const { season, episode } = target
	const range = episodeRange(item, names)
	if (range) {
		const numbers =
			('absoluteEpisodes' in target ? target.absoluteEpisodes : undefined) ??
			((season === 0 || season === 1) && episode !== undefined ? [episode] : [])
		if (numbers.some((number) => number >= range[0] && number <= range[1])) {
			return true
		}
		// AnimeZ can list standalone seasons or specials under their own numbering.
		return taggedSeason && episode !== undefined && episode >= range[0] && episode <= range[1]
	}
	return item.collectionType === 'complete' && (taggedSeason || season === 1)
}

function matchesShowPack(item: AnimeZItem, names: string[], target: Extract<TrackerSearchTarget, { kind: 'show' }>) {
	const range = episodeRange(item, names)
	if (range && range[0] > 0 && range[0] === range[1]) {
		return false
	}
	const scopes = names.map((name) => showPackScope(name, target))
	if (scopes.some((scope) => scope !== undefined)) {
		return scopes.includes(true) && !scopes.includes(false)
	}
	if (range && range[1] > 0) {
		const episodes = target.absoluteEpisodes ?? []
		return episodes.length > 1 && episodes.every((number) => number >= range[0] && number <= range[1])
	}
	return item.collectionType === 'complete' && target.seasons.length === 1
}

function matchesTvScope(item: AnimeZItem, names: string[], target: AnimeZTvTarget): boolean {
	if (target.kind === 'show') {
		return matchesShowPack(item, names, target)
	}
	const { season, episode } = target
	const labels = [...names, ...item.animeTitles]
	const seasons = labels.flatMap((name) => [...name.matchAll(seasonLabel)].map((match) => Number(match[1] ?? match[2] ?? match[3])))
	if (season !== undefined && seasons.length > 0 && !seasons.includes(season)) {
		return false
	}
	if (season === undefined || (episode === undefined && seasons.includes(season))) {
		return true
	}
	const coordinates = names
		.filter((name) => season === 1 || episodeLabel.test(name))
		.flatMap((name) => parseEpisode(name.replace(/\//g, ' ')).coordinates)
	if (coordinates.length > 0) {
		return coordinates.some((entry) => entry.season === season && entry.number === episode)
	}
	if (season === 0 && seasons.length === 0 && item.format !== 'SPECIAL' && item.format !== 'OVA') {
		return false
	}
	return episodeEvidence(item, names, target, seasons.includes(season))
}

export function animeZReleaseFilter(query: string, target?: AnimeZTarget, refinement?: string) {
	const media = target && 'title' in target ? target : undefined
	const titles = media ? [media.title, ...(media.aliases ?? [])].map(normalizedTitle).filter(Boolean) : []
	const terms = normalizedTitle(media ? (refinement ?? '') : query)
		.split(' ')
		.filter(Boolean)

	return (item: AnimeZItem) => {
		const names = releaseNames(item)
		if (!searchTermsMatch(terms, [...names, ...item.animeTitles]) || (media && !matchesTitle(item, names, titles, media))) {
			return false
		}
		return (
			!target || target.kind === 'movie' || (!['MOVIE', 'MUSIC'].includes(item.format ?? '') && matchesTvScope(item, names, target))
		)
	}
}
