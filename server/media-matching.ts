import { posix } from 'node:path'

import type { TrackerMetadataMatch } from '../src/types/library-acquisition.ts'
import type { LibraryFile, LibraryRootId, LibraryTorrentLink } from '../src/types/library-inventory.ts'
import type { MediaCandidate, MediaEpisode, MediaLocalStatus, MediaTorrentStatus, ProviderEpisode } from '../src/types/library-media.ts'

export interface MediaGroup {
	key: string
	kind: 'movie' | 'show'
	title: string
	year: number | null
	folder: string
	folders?: string[]
	knownTitles?: string[]
	legacyMovieKeys?: string[]
	files: LibraryFile[]
}

export interface MediaTorrentFile {
	root: LibraryRootId | null
	path: string
	size?: number
	torrent: LibraryTorrentLink
}

export interface MediaHealth {
	filesystemHealthy: boolean
	torrentHealthy: boolean
}

interface ParsedTitle {
	title: string
	year: number | null
}

interface EpisodeCoordinate {
	season: number
	number: number
}

interface ParsedEpisode {
	coordinates: EpisodeCoordinate[]
	taggedTitle?: ParsedTitle
	seasonlessEpisode?: number
}

const VIDEO_EXTENSION = /\.(?:mkv|mp4|m4v|avi|mov|wmv|webm|mpg|mpeg|ts|m2ts|mts|vob|ogm|flv|iso)(?:\.!qb)?$/i
const EXTRAS_FOLDER = /^(?:extras?|samples?|trailers?|featurettes?|bonus(?:[ ._-]features)?|deleted[ ._-]scenes)$/i
const SAMPLE_NAME = /(?:^sample(?:[._-]|$)|[ ._-]sample$|^(?:trailer|featurette)(?:[._-]\d+)?$)/i
const MOVIE_BONUS_SUFFIX = /-other$/i
const GENERIC_VIDEO_NAME = /^(?:\d{1,5}|(?:movie|video|title|disc|cd|part)[ ._-]*\d*)$/i
const RELEASE_TAG =
	/(?:^|[\W_])(?:480p|576p|720p|1080[pi]|2160p|4320p|web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|bd[ ._-]?rip|dvd[ ._-]?rip|x26[45]|h[ ._-]?26[45]|hevc|remux|hdr10)(?=$|[\W_])/i
const SEASON_MARKER = /(?<![\p{L}\p{N}])(?:season|s)[ ._-]*(\d+)(?![\p{L}\p{N}])/iu
const FILE_SEASON = /(?<![\p{L}\p{N}])s(\d+)(?![\p{L}\p{N}])/giu
const STANDALONE_EPISODE = /(?<![\p{L}\p{N}])e(\d+)(?:v\d{1,3})?(?![\p{L}\p{N}])/giu
const EPISODE_MARKER =
	/(?<![\p{L}\p{N}])(?:(?:season|s)[ ._-]*(\d+)(?:[^\p{L}\p{N}]*(?:episode|ep|e)[ ._-]*|[ ._]+-[ ._]+)|(\d{1,2})x)(\d+)(?:v\d{1,3})?(?=$|[^\p{L}\p{N}]|[ex][ ._-]*\d)/giu
const TRAILING_EPISODE =
	/^(?:([ ._]*-[ ._]*)(?:[ex][ ._-]*)?|[ ._]*(?:e|x(?!26[456](?=$|[^\p{L}\p{N}])))[ ._-]*)(\d{1,4})(?:v\d{1,3})?(?=$|[^\p{L}\p{N}]|[ex][ ._-]*\d)/iu
const SEASON_FOLDER = /^(?:season|s)[ ._-]*\d{1,4}$/i
const BRACKETED_SEASON_FOLDER = /^(?:season|s)[ ._-]*\p{Ps}\s*(\d+)\s*\p{Pe}$/iu
const SPECIALS_FOLDER = /^specials$/i
const SHOW_CONTAINER = /^(?:tv(?:[ ._-]*shows?)?|series|shows|television|downloads|collections?)$/i
const FOLDER_PROVIDER_ID = /\s*\[(?:tvdb|tmdb)[ ._-]*\d+\]\s*$/i
const COUNTRY_SUFFIX = /\s+\([A-Z]{2}\)$/
const LEADING_EPISODE = /^(?:e(?:p(?:isode)?)?[ ._-]*)?(\d{1,3})(?:v\d{1,3})?(?![\p{L}\p{N}])/iu
const SEASON_EPISODE = /(?<![\p{L}\p{N}])(?:episode|ep|e)[ ._-]*(\d{1,3})(?:v\d{1,3})?(?![\p{L}\p{N}])/iu
const DASH_EPISODE = /[ ._]+-[ ._]+(\d{1,3})(?:v\d{1,3})?(?=$|[\W_])/i
const PACK_EPISODE = /[ ._]+(\d{1,3})(?:v\d{1,3})?(?=$|[ ._]*[[(])/i
const PACK_RANGE = /[ ._]+(\d{1,3})[ ._]*-[ ._]*(\d{1,3})(?=$|[\W_])/
const COMPACT_SEASON_EPISODE = /(?:^|[\W_])s(\d{2})(\d{2})(?:v\d{1,3})?(?=$|[\W_])/i
const LEADING_RELEASE_GROUP = /^\[[a-z][a-z\d ._-]{1,39}\][ ._]*/i
const BRACKETED_RELEASE_EPISODE = /[ ._]+(\d{1,3})(?:v\d{1,3})?[ ._]*(?=(?:\[[^\[\]]+\][ ._]*)+$)/i
const TITLE_CONTENT = /[\p{L}\p{N}]/u
const NON_EPISODE_REFERENCE = /(?:^|[\W_])(?:creditless|textless)(?=$|[\W_])/i
const TRAILING_YEAR = /(?:[ ._-]+|\s*[[\(])((?:18|19|20)\d{2})[\])]?$/
const MOVIE_ALIAS_SEPARATOR = /(?<![\p{L}\p{N}])[[(]?(?:aka|a\.[ ._]*k\.[ ._]*a\.?)(?![\p{L}\p{N}])[\])]?/iu
const MOVIE_YEAR_BEFORE_QUALIFIERS = /(?:[ ._-]+|\s*[[\(])((?:18|19|20)\d{2})[\])]?(?![\p{L}\p{N}])/gu
const MOVIE_RELEASE_FORMATS = /uhd|4k|hybrid|imax(?: enhanced)?|hdr|dv|dovi|internal|(?:repack|proper)(?: ?\d{1,3})?/
const MOVIE_RELEASE_EDITIONS =
	/dc|(?:the )?(?:(?:directors?|extended|theatrical|international|unrated|uncut)(?: cut| edition| version)?|(?:final|bootleg|ultimate) cut|(?:special|collectors?|deluxe|ultimate|anniversary) edition|(?:limited|remastered|restored)(?: edition)?|criterion(?: collection)?)/
const MOVIE_RELEASE_LANGUAGES =
	/multi|dual(?: audio)?|french|true ?french|vff|vfq|vof|vostfr|english|german|spanish|italian|japanese|chinese|mandarin|cantonese|korean|macedonian|russian|norwegian|portuguese|dubbed|subbed/
const MOVIE_RELEASE_QUALIFIERS = new RegExp(
	`^(?:(?:${MOVIE_RELEASE_FORMATS.source}|${MOVIE_RELEASE_EDITIONS.source}|${MOVIE_RELEASE_LANGUAGES.source})(?: |$))+$`
)
const TRAILING_SEPARATOR = /[._-]+$/
const TRAILING_TAG_SEPARATOR = /[^\p{L}\p{N}\p{Pe}\p{Pf}+]+$/u
const INCOMPLETE_SUFFIX = /\.!qb$/i
const RANGE_SEPARATOR = /^\s*-\s*$/
const RELEASE_LABEL_REVISION = /[ ._-]+(?:REPACK\d*|PROPER)[ ._-]*$/

export function normalizedTitle(title: string): string {
	return title
		.normalize('NFKD')
		.toLowerCase()
		.replace(/\p{M}/gu, '')
		.replace(/[’']/g, '')
		.replace(/&/g, ' and ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
}

function comparableTitle(a: ParsedTitle, b: ParsedTitle): boolean {
	return normalizedTitle(a.title) === normalizedTitle(b.title) && (a.year === null || b.year === null || a.year === b.year)
}

function withoutCountry(title: string): string {
	return normalizedTitle(title.replace(COUNTRY_SUFFIX, ''))
}

function videoStem(path: string): string {
	return posix.basename(path).replace(VIDEO_EXTENSION, '')
}

export function isMediaVideo(path: string): boolean {
	return (
		VIDEO_EXTENSION.test(path) &&
		!SAMPLE_NAME.test(videoStem(path)) &&
		!path
			.split('/')
			.slice(0, -1)
			.some((folder) => EXTRAS_FOLDER.test(folder))
	)
}

function parseTitle(name: string, kind: MediaGroup['kind']): ParsedTitle {
	const release = RELEASE_TAG.exec(name)?.index ?? name.length
	const episode = kind === 'show' ? name.matchAll(EPISODE_MARKER).next().value?.index : undefined
	const standalone = kind === 'show' ? name.matchAll(STANDALONE_EPISODE).next().value?.index : undefined
	const season = kind === 'show' ? SEASON_MARKER.exec(name)?.index : undefined
	const cutoff = Math.min(release === 0 ? name.length : release, episode ?? name.length, standalone ?? name.length, season ?? name.length)
	const separator = kind === 'show' && cutoff < name.length ? TRAILING_TAG_SEPARATOR : TRAILING_SEPARATOR
	const titleWithYear = name.slice(0, cutoff).trim().replace(separator, '').trimEnd()
	const foundYear = TRAILING_YEAR.exec(titleWithYear)
	const year = foundYear && foundYear.index > 0 ? foundYear : null
	const title = (year ? titleWithYear.slice(0, year.index) : titleWithYear).replace(/[._]+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '')
	return { title, year: year ? Number(year[1]) : null }
}

type MovieRelease = ParsedTitle & { knownTitles?: string[] }

function movieAliasPart(part: string) {
	const title = part.trimEnd().replace(TRAILING_SEPARATOR, '').trimEnd()
	for (const [open, close] of [
		['(', ')'],
		['[', ']'],
	]) {
		if (title.endsWith(close) && title.split(close).length > title.split(open).length) {
			return title.slice(0, -1)
		}
	}
	return title
}

function stripMovieReleaseQualifiers(name: string) {
	for (const match of name.matchAll(MOVIE_YEAR_BEFORE_QUALIFIERS)) {
		const end = (match.index ?? 0) + match[0].length
		const qualifiers = normalizedTitle(name.slice(end))
		if (match.index && MOVIE_RELEASE_QUALIFIERS.test(qualifiers)) {
			return name.slice(0, end)
		}
	}
	return name
}

function correctedMovieRelease(stem: string): MovieRelease | undefined {
	const release = RELEASE_TAG.exec(stem)?.index ?? stem.length
	const name = stem.slice(0, release === 0 ? stem.length : release).trimEnd()
	const parts = name.split(MOVIE_ALIAS_SEPARATOR)
	if (parts.length === 1) {
		const title = stripMovieReleaseQualifiers(name)
		if (title !== name) {
			return parseTitle(title, 'movie')
		}
		return
	}

	const [primary, ...alternates] = parts.map((part) => parseTitle(stripMovieReleaseQualifiers(movieAliasPart(part)), 'movie'))
	const title = normalizedTitle(primary.title)
	const aliases = new Map(alternates.map(({ title }) => [normalizedTitle(title), title] as const).filter(([key]) => key && key !== title))
	if (!title || aliases.size === 0) {
		return
	}
	const year = primary.year ?? alternates.find((alternate) => alternate.year !== null)?.year ?? null
	return { title: primary.title, year, knownTitles: [...aliases.values()] }
}

export function parseMovieRelease(name: string): MovieRelease {
	const stem = name.trim().replace(VIDEO_EXTENSION, '')
	return correctedMovieRelease(stem) ?? parseTitle(stem, 'movie')
}

type MediaObservation = Omit<MediaGroup, 'key' | 'files'>
type DescribedMedia = MediaObservation & { releaseYear?: number }

function showFolderName(folder: string) {
	return parseTitle(folder.replace(FOLDER_PROVIDER_ID, ''), 'show')
}

function matchingShowFolder(name: ParsedTitle, release: ParsedTitle) {
	return (
		comparableTitle(name, release) ||
		(release.year !== null &&
			(name.year === null || name.year === release.year) &&
			withoutCountry(name.title) === normalizedTitle(release.title))
	)
}

function describeShow(folders: string[], stem: string): DescribedMedia {
	const grouped = groupedReleaseEpisode(stem)
	const fromFile = grouped?.taggedTitle ?? parseTitle(stem, 'show')
	const namedEpisode = Boolean(
		fromFile.title && (grouped ?? stem.matchAll(EPISODE_MARKER).next().value ?? stem.matchAll(STANDALONE_EPISODE).next().value)
	)
	const names = folders.map(showFolderName)
	const taggedFolder = namedEpisode ? names.findIndex((name) => matchingShowFolder(name, fromFile)) : -1
	const top = folders[0]
	const sharedTop = SHOW_CONTAINER.test(top ?? '')
	const useTop = top && !SEASON_FOLDER.test(top) && !BRACKETED_SEASON_FOLDER.test(top) && !SPECIALS_FOLDER.test(top) && !sharedTop
	const nestedFolder =
		sharedTop && !namedEpisode
			? names.reduce((last, { title }, index) => (index > 0 && title && !SPECIALS_FOLDER.test(folders[index]) ? index : last), -1)
			: -1
	const folderIndex = taggedFolder >= 0 ? taggedFolder : useTop ? 0 : nestedFolder
	if (folderIndex < 0) {
		return { kind: 'show', folder: '', ...fromFile }
	}
	const name = names[folderIndex]
	const releaseYear = namedEpisode && matchingShowFolder(name, fromFile) ? (fromFile.year ?? undefined) : undefined
	return { kind: 'show', folder: folders.slice(0, folderIndex + 1).join('/'), ...name, releaseYear }
}

function previousMovieObservationKey(folders: string[], stem: string) {
	const fromFile = parseTitle(stem, 'movie')
	const matchingFolder = folders.reduce((lastMatch, folder, index) => {
		const named = parseTitle(folder, 'movie')
		const matches =
			named.title && (comparableTitle(named, fromFile) || GENERIC_VIDEO_NAME.test(stem)) && !GENERIC_VIDEO_NAME.test(folder)
		return matches ? index : lastMatch
	}, -1)
	const fromFolder = matchingFolder === -1 ? undefined : parseTitle(folders[matchingFolder], 'movie')
	return observationKey({
		kind: 'movie',
		folder: folders.slice(0, matchingFolder === -1 ? folders.length : matchingFolder + 1).join('/'),
		title: fromFolder?.title ?? fromFile.title,
		year: fromFolder?.year ?? fromFile.year,
	})
}

function addMediaFile(groups: Map<string, MediaGroup>, key: string, group: MediaObservation, file: LibraryFile) {
	const existing = groups.get(key)
	if (existing) {
		existing.files.push(file)
		existing.folder ||= group.folder
		existing.folders = [...new Set([...(existing.folders ?? []), group.folder].filter(Boolean))]
		if (group.knownTitles) {
			existing.knownTitles = [...new Set([...(existing.knownTitles ?? []), group.title, ...group.knownTitles])]
		}
		return existing
	}
	const created = { key, ...group, folders: group.folder ? [group.folder] : [], files: [file] }
	groups.set(key, created)
	return created
}

function observationKey({ kind, folder, title, year }: MediaObservation, normalized = normalizedTitle(title)) {
	const keyParts = [kind, kind === 'movie' ? folder : '', normalized, year]
	return Buffer.from(JSON.stringify(keyParts)).toString('base64url')
}

export function movieFolderObservationKey(folder: string): string {
	// Keep the published key format for folder-based observations, including older release qualifiers.
	return observationKey({ kind: 'movie', folder, ...parseTitle(folder, 'movie') })
}

function addMovieFile(groups: Map<string, MediaGroup>, file: LibraryFile, folders: string[], stem: string) {
	const [folder] = folders
	if (!folder) {
		return
	}
	const release = parseMovieRelease(folder)
	if (!normalizedTitle(release.title)) {
		return
	}
	const key = movieFolderObservationKey(folder)
	const group = addMediaFile(groups, key, { kind: 'movie', folder, ...release }, file)
	// Filename and subfolder titles are used only to locate matches saved under the former grouping rules.
	const previousKey = previousMovieObservationKey(folders, stem)
	if (previousKey !== key && !group.legacyMovieKeys?.includes(previousKey)) {
		group.legacyMovieKeys = [...(group.legacyMovieKeys ?? []), previousKey]
	}
}

export function legacyShowFolder(path: string): Omit<MediaGroup, 'files'> | undefined {
	const separator = path.indexOf('/')
	const folder = path.slice(0, separator)
	if (separator <= 0 || SHOW_CONTAINER.test(folder) || SEASON_FOLDER.test(folder) || SPECIALS_FOLDER.test(folder)) {
		return
	}
	const group = { kind: 'show' as const, folder, ...parseTitle(folder, 'show') }
	return { ...group, key: observationKey(group), folders: [folder] }
}

function movieFoldersWithBonusFeatures(files: LibraryFile[]) {
	const folders = new Map<string, ParsedTitle>()
	for (const { root, path } of files) {
		const folder = posix.dirname(path)
		if (root === 'movies' && folder !== '.' && MOVIE_BONUS_SUFFIX.test(videoStem(path)) && !folders.has(folder)) {
			folders.set(folder, parseMovieRelease(posix.basename(folder)))
		}
	}

	const featured = new Map<string, ParsedTitle>()
	for (const { root, path } of files) {
		const folder = posix.dirname(path)
		const title = folders.get(folder)
		if (root === 'movies' && title?.title && !featured.has(folder)) {
			const stem = videoStem(path)
			if (!MOVIE_BONUS_SUFFIX.test(stem) && comparableTitle(title, parseMovieRelease(stem))) {
				featured.set(folder, title)
			}
		}
	}
	return featured
}

function catalogVideos(files: LibraryFile[]) {
	const videos = files.filter(({ path }) => isMediaVideo(path))
	const movieFolders = movieFoldersWithBonusFeatures(videos)
	return videos.filter(({ root, path }) => {
		const movie = root === 'movies' && movieFolders.get(posix.dirname(path))
		if (!movie) {
			return true
		}
		const stem = videoStem(path)
		return !MOVIE_BONUS_SUFFIX.test(stem) || comparableTitle(movie, parseMovieRelease(stem))
	})
}

export function collectMediaGroups(files: LibraryFile[]): MediaGroup[] {
	const groups = new Map<string, MediaGroup>()
	const releaseYears = new Map<string, number | null>()
	for (const file of catalogVideos(files)) {
		const folders = file.path.split('/').slice(0, -1)
		const stem = videoStem(file.path)
		if (file.root === 'movies') {
			addMovieFile(groups, file, folders, stem)
			continue
		}
		const { releaseYear, ...group } = describeShow(folders, stem)
		const title = normalizedTitle(group.title)
		if (!title) {
			continue
		}
		// A series can contain release or season directories and flat episode files.
		const key = observationKey(group, title)
		if (group.year === null && releaseYear !== undefined) {
			const previous = releaseYears.get(key)
			releaseYears.set(key, previous === undefined || previous === releaseYear ? releaseYear : null)
		}
		addMediaFile(groups, key, group, file)
	}
	// Prefer a year agreed on by episode filenames without changing the saved folder observation key.
	return [...groups.values()].map((group) => ({ ...group, year: releaseYears.get(group.key) ?? group.year }))
}

function exactMovieCandidates(movie: MovieRelease, candidates: MediaCandidate[]) {
	const titles = new Set([movie.title, ...(movie.knownTitles ?? [])].map(normalizedTitle).filter(Boolean))
	return candidates.filter((candidate) => candidateNames(candidate).some((name) => titles.has(name)))
}

function distinctMovieCandidates(candidates: MediaCandidate[]) {
	return [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()]
}

export function rankMovieCandidates(movie: MovieRelease, candidates: MediaCandidate[]) {
	const unique = distinctMovieCandidates(candidates)
	const exact = new Set(exactMovieCandidates(movie, unique))
	const year = movie.year
	const distance = (candidate: MediaCandidate) =>
		year === null ? 0 : candidate.year === null ? Number.MAX_SAFE_INTEGER : Math.abs(candidate.year - year)
	return unique.sort((a, b) => distance(a) - distance(b) || Number(exact.has(b)) - Number(exact.has(a)))
}

export function movieMatchCandidates(movie: MovieRelease, candidates: MediaCandidate[]) {
	const dated = distinctMovieCandidates(candidates.filter(({ year }) => year !== null && year === movie.year))
	const exact = exactMovieCandidates(movie, dated)
	return exact.length > 0 ? exact : dated
}

export function chooseMatch(group: MediaGroup, candidates: MediaCandidate[]): MediaCandidate | undefined {
	if (group.kind === 'movie') {
		const matching = movieMatchCandidates(group, candidates)
		return matching.length === 1 ? matching[0] : undefined
	}
	const title = normalizedTitle(group.title)
	const dated = candidates.filter(({ year }) => group.year === null || year === group.year)
	const exact = dated.filter((candidate) => candidateNames(candidate).includes(title))
	const regional =
		exact.length === 0 && group.year !== null
			? dated.filter(({ title: name, aliases }) => [name, ...aliases].some((alias) => withoutCountry(alias) === title))
			: []
	const matches = new Map([...exact, ...regional].map((candidate) => [candidate.id, candidate]))
	return matches.size === 1 ? matches.values().next().value : undefined
}

function matchesObservedFolder(path: string, folders: Set<string>) {
	for (const folder of folders) {
		if (path.startsWith(`${folder}/`)) {
			return true
		}
	}
	return false
}

function addEpisodeRange(episodes: EpisodeCoordinate[], season: number, from: number, to: number) {
	// Avoid expanding release tags such as 1080 into an episode range.
	if (to < from || to - from >= 50) {
		return
	}
	for (let number = from; number <= to; number += 1) {
		episodes.push({ season, number })
	}
}

function explicitEpisodes(stem: string, tags: RegExpMatchArray[]): EpisodeCoordinate[] {
	const episodes: EpisodeCoordinate[] = []
	for (const [index, tag] of tags.entries()) {
		const season = Number(tag[1] ?? tag[2])
		let number = Number(tag[3])
		episodes.push({ season, number })
		const next = tags[index + 1]
		let tail = stem.slice((tag.index ?? 0) + tag[0].length, next?.index)
		let suffix = TRAILING_EPISODE.exec(tail)
		while (suffix) {
			const end = Number(suffix[2])
			addEpisodeRange(episodes, season, suffix[1] ? number + 1 : end, end)
			number = end
			tail = tail.slice(suffix[0].length)
			suffix = TRAILING_EPISODE.exec(tail)
		}
		if (next && RANGE_SEPARATOR.test(tail) && Number(next[1] ?? next[2]) === season) {
			addEpisodeRange(episodes, season, number + 1, Number(next[3]) - 1)
		}
	}
	return episodes
}

function episodeTitle(stem: string, marker: number | undefined): ParsedTitle | undefined {
	const prefix = stem.slice(0, marker).trim().replace(TRAILING_TAG_SEPARATOR, '').trimEnd()
	const withoutGroup = prefix.replace(LEADING_RELEASE_GROUP, '')
	const parsed = parseTitle(TITLE_CONTENT.test(withoutGroup) ? withoutGroup : prefix, 'show')
	return parsed.title ? parsed : undefined
}

function groupedReleaseEpisode(stem: string) {
	const group = LEADING_RELEASE_GROUP.exec(stem)
	if (!group || NON_EPISODE_REFERENCE.test(stem)) {
		return
	}
	const marker = BRACKETED_RELEASE_EPISODE.exec(stem)
	if (!marker || marker.index <= group[0].length) {
		return
	}
	const detailsStart = marker.index + marker[0].length
	if (DASH_EPISODE.test(stem.slice(0, detailsStart))) {
		return
	}
	const taggedTitle = RELEASE_TAG.test(stem.slice(detailsStart)) ? episodeTitle(stem, marker.index) : undefined
	if (taggedTitle) {
		return { number: Number(marker[1]), taggedTitle, detailsStart }
	}
}

function parentSeason(path: string): number | undefined {
	for (const folder of path.split('/').slice(0, -1).reverse()) {
		if (SPECIALS_FOLDER.test(folder)) {
			return 0
		}
		const season =
			SEASON_MARKER.exec(folder)?.[1] ??
			BRACKETED_SEASON_FOLDER.exec(folder)?.[1] ??
			explicitEpisodeTags(folder).find((tag) => tag[1] !== undefined)?.[1]
		if (season !== undefined && Number.isSafeInteger(Number(season))) {
			return Number(season)
		}
	}
}

function seasonEpisode(stem: string, season: number): ParsedEpisode {
	if (NON_EPISODE_REFERENCE.test(stem)) {
		return { coordinates: [] }
	}
	const compact = COMPACT_SEASON_EPISODE.exec(stem)
	if (compact) {
		return Number(compact[1]) === season
			? { coordinates: [{ season, number: Number(compact[2]) }], taggedTitle: episodeTitle(stem, compact.index) }
			: { coordinates: [] }
	}
	const marker = LEADING_EPISODE.exec(stem) ?? SEASON_EPISODE.exec(stem) ?? DASH_EPISODE.exec(stem)
	if (marker) {
		return { coordinates: [{ season, number: Number(marker[1]) }], taggedTitle: episodeTitle(stem, marker.index) }
	}
	return { coordinates: [] }
}

function packEpisodeMarker(path: string, stem: string) {
	const folder = posix.basename(posix.dirname(path))
	const range = PACK_RANGE.exec(folder)
	const marker = PACK_EPISODE.exec(stem)
	if (!(range && marker && Number(range[1]) <= Number(marker[1]) && Number(marker[1]) <= Number(range[2]))) {
		return null
	}
	const packTitle = episodeTitle(folder, range.index)
	const fileTitle = episodeTitle(stem, marker.index)
	return packTitle && fileTitle && comparableTitle(packTitle, fileTitle) ? marker : null
}

function episodeWithoutSeason(path: string, stem: string): ParsedEpisode {
	if (NON_EPISODE_REFERENCE.test(stem)) {
		return { coordinates: [] }
	}
	const marker = DASH_EPISODE.exec(stem) ?? packEpisodeMarker(path, stem)
	const taggedTitle = marker && episodeTitle(stem, marker.index)
	return marker && taggedTitle ? { coordinates: [], taggedTitle, seasonlessEpisode: Number(marker[1]) } : { coordinates: [] }
}

function explicitEpisodeTags(stem: string) {
	return [...stem.matchAll(EPISODE_MARKER)].filter(
		(tag) => Number.isSafeInteger(Number(tag[1] ?? tag[2])) && Number.isSafeInteger(Number(tag[3]))
	)
}

function standaloneEpisodeTags(stem: string, explicit: RegExpMatchArray[]) {
	const standalone = [...stem.matchAll(STANDALONE_EPISODE)].filter((tag) => {
		const index = tag.index ?? 0
		return (
			Number.isSafeInteger(Number(tag[1])) &&
			!explicit.some((marker) => index >= (marker.index ?? 0) && index < (marker.index ?? 0) + marker[0].length)
		)
	})
	// Supplemental tokens stop at the release details, where E-prefixed checksums can occur.
	const release = RELEASE_TAG.exec(stem)?.index ?? stem.length
	const beforeRelease = (tag: RegExpMatchArray) => (tag.index ?? 0) < release
	return explicit.some(beforeRelease) || standalone.some(beforeRelease) ? standalone.filter(beforeRelease) : standalone
}

function filenameSeasons(stem: string, explicit: RegExpMatchArray[]) {
	const standalone = [...stem.matchAll(FILE_SEASON)].filter((tag) => Number.isSafeInteger(Number(tag[1])))
	return [...standalone, ...explicit]
		.map((tag) => ({ index: tag.index ?? 0, season: Number(tag[1] ?? tag[2]) }))
		.sort((a, b) => b.index - a.index)
}

function parseStandaloneEpisodes(path: string, stem: string, explicit: RegExpMatchArray[], tags: RegExpMatchArray[]) {
	const seasons = filenameSeasons(stem, explicit)
	const fallback = parentSeason(path) ?? 1
	return tags.map((tag) => {
		const index = tag.index ?? 0
		const nearest = seasons.find((marker) => marker.index < index) ?? seasons.at(-1)
		return { season: nearest?.season ?? fallback, number: Number(tag[1]) }
	})
}

export function parseEpisode(path: string): ParsedEpisode {
	const stem = videoStem(path)
	const grouped = groupedReleaseEpisode(stem)
	// Once the bare number identifies the episode, bracketed technical tags can contain checksum text that resembles an episode.
	const episodeName = stem.slice(0, grouped?.detailsStart)
	const tags = explicitEpisodeTags(episodeName)
	const standalone = NON_EPISODE_REFERENCE.test(stem) ? [] : standaloneEpisodeTags(episodeName, tags)
	if (standalone.length > 0) {
		const coordinates = [...explicitEpisodes(episodeName, tags), ...parseStandaloneEpisodes(path, episodeName, tags, standalone)]
		const unique = [...new Map(coordinates.map((episode) => [coordinateKey(episode), episode])).values()]
		const first = Math.min(tags[0]?.index ?? stem.length, standalone[0]?.index ?? stem.length)
		return { coordinates: unique, taggedTitle: episodeTitle(stem, first) }
	}
	if (tags.length > 0) {
		return { coordinates: explicitEpisodes(episodeName, tags), taggedTitle: episodeTitle(stem, tags[0].index) }
	}
	const season = parentSeason(path)
	if (grouped) {
		const fileSeason = Number(SEASON_MARKER.exec(episodeName)?.[1])
		const resolvedSeason = Number.isSafeInteger(fileSeason) ? fileSeason : (season ?? 1)
		return { coordinates: [{ season: resolvedSeason, number: grouped.number }], taggedTitle: grouped.taggedTitle }
	}
	return season === undefined ? episodeWithoutSeason(path, stem) : seasonEpisode(stem, season)
}

export function labeledEpisodeRelease(path: string) {
	const stem = videoStem(path)
	const tags = explicitEpisodeTags(stem)
	const [tag] = tags
	if (tags.length !== 1 || tag[1] === undefined || NON_EPISODE_REFERENCE.test(stem)) {
		return
	}
	const episodes = explicitEpisodes(stem, tags)
	const named = episodeTitle(stem, tag.index)
	if (episodes.length !== 1 || !named || standaloneEpisodeTags(stem, tags).length > 0) {
		return
	}
	const tail = stem.slice((tag.index ?? 0) + tag[0].length)
	const label = normalizedTitle(tail.slice(0, RELEASE_TAG.exec(tail)?.index ?? tail.length).replace(RELEASE_LABEL_REVISION, ''))
	if (label) {
		return { show: normalizedTitle(named.title), year: named.year, coordinate: coordinateKey(episodes[0]), label }
	}
}

function isCompleteLocalFile(file: LibraryFile): boolean {
	return (
		file.size > 0 &&
		!file.incompleteEvidence &&
		!INCOMPLETE_SUFFIX.test(file.path) &&
		(file.torrents.length === 0 || file.torrents.some(({ progress }) => progress === 1))
	)
}

export function getLocalStatus(files: LibraryFile[], filesystemHealthy: boolean): MediaLocalStatus {
	const observed = files.filter(({ stale }) => !stale)
	if (observed.some(isCompleteLocalFile)) {
		return 'present'
	}
	if (observed.length > 0) {
		return 'partial'
	}
	return filesystemHealthy && files.length === 0 ? 'absent' : 'unknown'
}

export function localFileEvidence(files: LibraryFile[], filesystemHealthy: boolean) {
	const localStatus = getLocalStatus(files, filesystemHealthy)
	if (localStatus !== 'present') {
		const retained = files.filter(({ stale }) => stale)
		if (retained.some(isCompleteLocalFile)) {
			return { localStatus: 'present' as const, localEvidenceStale: true }
		}
		if (localStatus === 'unknown' && retained.length > 0) {
			return { localStatus: 'partial' as const, localEvidenceStale: true }
		}
	}
	return { localStatus }
}

export function getTorrentStatus(links: LibraryTorrentLink[], torrentHealthy: boolean): MediaTorrentStatus {
	const selected = links.filter(({ priority }) => priority > 0)
	if (selected.some(({ progress }) => progress === 1)) {
		return 'complete'
	}
	if (selected.some(({ progress }) => progress > 0)) {
		return 'downloading'
	}
	if (selected.length > 0) {
		return 'queued'
	}
	if (links.length > 0) {
		return 'skipped'
	}
	return torrentHealthy ? 'none' : 'unknown'
}

function candidateNames({ title, aliases }: MediaCandidate) {
	return [title, ...aliases].map(normalizedTitle)
}

export function indexMediaCandidates(candidates: readonly MediaCandidate[]) {
	const byName = new Map<string, Map<number, number | null>>()
	const byId = new Map<number, Set<string>>()
	for (const candidate of candidates) {
		const { id, year } = candidate
		const names = byId.get(id) ?? new Set<string>()
		for (const name of candidateNames(candidate)) {
			const matches = byName.get(name) ?? new Map()
			matches.set(id, year)
			byName.set(name, matches)
			names.add(name)
		}
		byId.set(id, names)
	}
	return { byName, byId }
}

function movieMemberTitles(member: MediaTorrentFile) {
	const labels = [videoStem(member.path), ...member.path.split('/').slice(0, -1).reverse(), member.torrent.name]
	return labels.flatMap((label) => {
		const { title, year, knownTitles = [] } = parseMovieRelease(label)
		return [title, ...knownTitles].map((name) => ({ title: normalizedTitle(name), year }))
	})
}

function identifyMovieMember(
	movie: MediaCandidate,
	candidatesForName: (name: string) => Map<number, number | null> | undefined,
	member: MediaTorrentFile
) {
	let ambiguous = false
	for (const { title, year } of movieMemberTitles(member)) {
		const candidates = candidatesForName(title)
		if (!candidates) {
			continue
		}
		const ids = [...candidates].filter(([, candidateYear]) => year === null || candidateYear === null || year === candidateYear)
		if (ids.length === 1 && (year !== null || movie.year === null)) {
			return ids[0][0] === movie.id ? 'match' : undefined
		}
		ambiguous ||= ids.some(([id]) => id === movie.id)
	}
	return ambiguous ? 'ambiguous' : undefined
}

export function movieTorrentEvidence(movie: MediaCandidate, members: MediaTorrentFile[], peers?: ReturnType<typeof indexMediaCandidates>) {
	// The requested edition takes precedence over any watchlist entry with the same ID.
	const byName = new Map<string, Map<number, number | null>>()
	for (const name of candidateNames(movie)) {
		const matches = new Map(peers?.byName.get(name))
		matches.set(movie.id, movie.year)
		byName.set(name, matches)
	}
	const candidatesForName = (name: string) => byName.get(name) ?? peers?.byName.get(name)
	const links: LibraryTorrentLink[] = []
	let ambiguous = false
	for (const member of members) {
		if (member.root === 'tvshows' || !isMediaVideo(member.path)) {
			continue
		}
		const match = identifyMovieMember(movie, candidatesForName, member)
		if (match === 'match') {
			links.push(member.torrent)
		}
		ambiguous ||= match === 'ambiguous'
	}
	return { links, ambiguous }
}

export function movieMembers(movie: MediaCandidate, members: MediaTorrentFile[]): LibraryTorrentLink[] {
	return movieTorrentEvidence(movie, members).links
}

function coordinateKey({ season, number }: EpisodeCoordinate): string {
	return `${season}:${number}`
}

function setEpisodeFiles(
	group: MediaGroup,
	episodeFiles: Map<string, LibraryFile[]>,
	singleSeason: number | undefined,
	matchesTitle: (file: LibraryFile, named: ParsedTitle, coordinates: EpisodeCoordinate[]) => boolean
): boolean {
	let unresolved = false
	const folders = showFolders(group)
	for (const file of group.files) {
		const { coordinates, taggedTitle, seasonlessEpisode } = parseEpisode(file.path)
		if (seasonlessEpisode !== undefined && singleSeason !== undefined && matchesObservedFolder(file.path, folders)) {
			coordinates.push({ season: singleSeason, number: seasonlessEpisode })
		}
		if (coordinates.length === 0 || (taggedTitle && !matchesTitle(file, taggedTitle, coordinates))) {
			unresolved = true
			continue
		}
		for (const key of new Set(coordinates.map(coordinateKey))) {
			const files = episodeFiles.get(key)
			if (files) {
				files.push(file)
			} else {
				unresolved = true
			}
		}
	}
	return unresolved
}

function memberBelongsToShow(
	member: MediaTorrentFile,
	taggedTitle: ParsedTitle | undefined,
	folders: Set<string>,
	matchesTitle: (named: ParsedTitle) => boolean
): boolean {
	const torrentTitle = parseTitle(member.torrent.name, 'show')
	if (!taggedTitle) {
		return (member.root === 'tvshows' && matchesObservedFolder(member.path, folders)) || matchesTitle(torrentTitle)
	}
	if (taggedTitle.year !== null) {
		return matchesTitle(taggedTitle)
	}
	const folderTitles = member.root === 'tvshows' ? member.path.split('/').slice(0, -1).map(showFolderName) : []
	const label = normalizedTitle(taggedTitle.title)
	const context = [...folderTitles, torrentTitle].find((named) => named.year !== null && normalizedTitle(named.title) === label)
	return matchesTitle({ ...taggedTitle, year: context?.year ?? null })
}

function memberEpisodes(
	member: MediaTorrentFile,
	folders: Set<string>,
	matchesTitle: (named: ParsedTitle) => boolean,
	options?: EpisodeTorrentOptions
) {
	const explicit = options?.identity(member)
	if (explicit === false || (explicit !== true && member.root === 'movies') || !isMediaVideo(member.path)) {
		return
	}
	const { coordinates, taggedTitle } = parseEpisode(member.path)
	if (coordinates.length === 0 || (explicit !== true && !memberBelongsToShow(member, taggedTitle, folders, matchesTitle))) {
		return
	}
	const observed = member.root === 'tvshows' && matchesObservedFolder(member.path, folders)
	const eligible = (named: ParsedTitle) => matchesTitle(named) && !options?.ambiguousTitle(named)
	return {
		keys: new Set(coordinates.map(coordinateKey)),
		ambiguous: explicit !== true && !observed && !memberBelongsToShow(member, taggedTitle, folders, eligible),
	}
}

function episodeTorrentFiles(
	group: MediaGroup,
	torrentFiles: MediaTorrentFile[],
	matchesTitle: (named: ParsedTitle) => boolean,
	options?: EpisodeTorrentOptions
) {
	const links = new Map<string, LibraryTorrentLink[]>()
	const ambiguous = new Set<string>()
	const folders = showFolders(group)
	for (const member of torrentFiles) {
		const coverage = memberEpisodes(member, folders, matchesTitle, options)
		if (!coverage) {
			continue
		}
		if (coverage.ambiguous) {
			for (const key of coverage.keys) {
				ambiguous.add(key)
			}
			continue
		}
		for (const key of coverage.keys) {
			const selected = links.get(key) ?? []
			selected.push(member.torrent)
			links.set(key, selected)
		}
	}
	return { links, ambiguous }
}

interface EpisodeTorrentOptions {
	identity: (member: MediaTorrentFile) => boolean | undefined
	ambiguousTitle: (title: ParsedTitle) => boolean
}

export function episodeNameAmbiguity(candidate: MediaCandidate, peers: ReturnType<typeof indexMediaCandidates>) {
	return ({ title, year }: ParsedTitle) => {
		for (const [id, peerYear] of peers.byName.get(normalizedTitle(title)) ?? []) {
			if (id !== candidate.id && (year === null || peerYear === null || year === peerYear)) {
				return true
			}
		}
		return false
	}
}

function showFolders(group: MediaGroup) {
	return new Set(group.folders ?? (group.folder ? [group.folder] : []))
}

function showNames(group: MediaGroup, candidate: MediaCandidate) {
	return new Set([group.title, ...(group.knownTitles ?? []), candidate.title, ...candidate.aliases].map(normalizedTitle))
}

const ALTERNATE_RELEASE_TITLE = /[ ._-]+aka[ ._-]+/i
const PARENTHESIZED_PLURAL = /\(s\)$/i
const TRANSLATED_RELEASE_TITLE = /^(.+?) \(([^()]+)\)$/
const RELEASE_REGION = / (?:us|uk|au|ca|fr)$/
const TITLE_APOSTROPHE = /[’']/g

function localShowNames(group: MediaGroup, candidate: MediaCandidate) {
	const names = showNames(group, candidate)
	for (const name of [group.title, ...(group.knownTitles ?? []), candidate.title, ...candidate.aliases]) {
		names.add(normalizedTitle(name.replace(TITLE_APOSTROPHE, ' ')))
		if (PARENTHESIZED_PLURAL.test(name)) {
			names.add(normalizedTitle(name.replace(PARENTHESIZED_PLURAL, 's')))
		}
		const alternateTitles = name.split(ALTERNATE_RELEASE_TITLE)
		if (alternateTitles.length > 1) {
			for (const title of alternateTitles) {
				names.add(normalizedTitle(parseTitle(title, 'show').title))
			}
		}
	}
	return names
}

function matchesReleaseTranslation(title: string, names: Set<string>) {
	const translated = TRANSLATED_RELEASE_TITLE.exec(title)
	return Boolean(translated?.slice(1).every((part) => names.has(normalizedTitle(part))))
}

function matchesEpisodeLabel(path: string, title: string) {
	const label = normalizedTitle(title)
	if (label.split(' ').length < 3) {
		return false
	}
	const stem = videoStem(path)
	const marker = stem.matchAll(EPISODE_MARKER).next().value
	return Boolean(marker && ` ${normalizedTitle(stem.slice((marker.index ?? 0) + marker[0].length))} `.includes(` ${label} `))
}

function oneTitleEdit(first: string, second: string) {
	const [shorter, longer] = first.length <= second.length ? [first, second] : [second, first]
	if (shorter.length < 8 || longer.length - shorter.length > 1) {
		return false
	}
	const mismatch = shorter.split('').findIndex((character, index) => character !== longer[index])
	if (mismatch < 0) {
		return shorter.length !== longer.length
	}
	const shorterRemainder = shorter.slice(mismatch + Number(shorter.length === longer.length))
	return shorterRemainder === longer.slice(mismatch + 1)
}

function localEpisodeMatcher(group: MediaGroup, candidate: MediaCandidate, catalog: ProviderEpisode[], options?: EpisodeTorrentOptions) {
	const names = localShowNames(group, candidate)
	const year = group.year ?? candidate.year
	const regionalNames = new Set([candidate.title, ...candidate.aliases].map(withoutCountry))
	const datedAliases = new Set(candidateNames(candidate))
	const episodeTitles = new Map(catalog.map((episode) => [coordinateKey(episode), [episode.title, ...(episode.aliases ?? [])]]))
	const folders = showFolders(group)
	return (file: LibraryFile, named: ParsedTitle, coordinates: EpisodeCoordinate[]) => {
		const name = normalizedTitle(named.title)
		const datedAlias = named.year !== null && datedAliases.has(`${name} ${named.year}`)
		const knownName =
			names.has(name) ||
			names.has(normalizedTitle(named.title.replace(TITLE_APOSTROPHE, ' '))) ||
			matchesReleaseTranslation(named.title, names)
		const regionalName = named.year !== null && named.year === year && regionalNames.has(name)
		if (datedAlias || regionalName || (knownName && (named.year === null || year === null || named.year === year))) {
			return true
		}
		return matchesScopedEpisode(file.path, named, coordinates, { folders, year, names, episodeTitles, options })
	}
}

function matchesScopedEpisode(
	path: string,
	named: ParsedTitle,
	coordinates: EpisodeCoordinate[],
	context: {
		folders: Set<string>
		year: number | null
		names: Set<string>
		episodeTitles: Map<string, string[]>
		options?: EpisodeTorrentOptions
	}
) {
	const { folders, year, names, episodeTitles, options } = context
	const [episode] = coordinates
	if (coordinates.length !== 1 || !matchesObservedFolder(path, folders) || options?.ambiguousTitle(named)) {
		return false
	}
	const name = normalizedTitle(named.title)
	const titles = episodeTitles.get(coordinateKey(episode))
	if (!titles || parentSeason(path) !== episode.season || (named.year !== null && named.year !== year)) {
		return false
	}
	if (titles.some((title) => matchesEpisodeLabel(path, title))) {
		return true
	}
	const base = name.replace(RELEASE_REGION, '')
	if (base !== name && names.has(base) && !options?.ambiguousTitle({ title: base, year })) {
		return true
	}
	return (
		named.year !== null &&
		[...folders].some((folder) => {
			const folderName = showFolderName(posix.basename(folder))
			return path.startsWith(`${folder}/`) && folderName.year === named.year && oneTitleEdit(name, normalizedTitle(folderName.title))
		})
	)
}

export function buildEpisodes(
	group: MediaGroup,
	candidate: MediaCandidate,
	catalog: ProviderEpisode[],
	torrentFiles: MediaTorrentFile[],
	health: MediaHealth,
	options?: EpisodeTorrentOptions
): MediaEpisode[] {
	const names = showNames(group, candidate)
	const year = group.year ?? candidate.year
	const matchesTitle = (named: ParsedTitle) =>
		names.has(normalizedTitle(named.title)) && (named.year === null || year === null || named.year === year)
	const episodeFiles = new Map<string, LibraryFile[]>(catalog.map((episode) => [coordinateKey(episode), []]))
	const seasons = new Set(catalog.filter(({ season }) => season > 0).map(({ season }) => season))
	const hasUnresolvedFiles = setEpisodeFiles(
		group,
		episodeFiles,
		seasons.size === 1 ? seasons.values().next().value : undefined,
		localEpisodeMatcher(group, candidate, catalog, options)
	)
	const extraTorrents = episodeTorrentFiles(group, torrentFiles, matchesTitle, options)
	return catalog.map((episode) => {
		const key = coordinateKey(episode)
		const files = episodeFiles.get(key) ?? []
		const localTorrentLinks = files
			.filter(({ stale }) => !stale)
			.flatMap(({ path, root, torrents }) => torrents.filter((torrent) => options?.identity({ path, root, torrent }) !== false))
		const links = [...(extraTorrents.links.get(key) ?? []), ...localTorrentLinks]
		const torrents = [...new Map(links.map((link) => [`${link.hash}:${link.index}`, link])).values()]
		return {
			...episode,
			files,
			torrents,
			...localFileEvidence(files, health.filesystemHealthy && !hasUnresolvedFiles),
			torrentStatus: getTorrentStatus(
				torrents,
				health.torrentHealthy && !extraTorrents.ambiguous.has(key) && !files.some(({ association }) => association === 'unknown')
			),
		}
	})
}

function addToIndex<Key, Value>(index: Map<Key, Value[]>, key: Key, value: Value) {
	const matches = index.get(key)
	if (matches) {
		matches.push(value)
	} else {
		index.set(key, [value])
	}
}

function orderedMembers(postings: Iterable<number[] | undefined>, members: MediaTorrentFile[]) {
	const positions = new Set<number>()
	for (const entries of postings) {
		for (const position of entries ?? []) {
			positions.add(position)
		}
	}
	return [...positions].sort((a, b) => a - b).map((position) => members[position])
}

function showTorrentKeys(member: MediaTorrentFile) {
	if (member.root === 'movies') {
		return
	}
	const { coordinates, taggedTitle } = parseEpisode(member.path)
	if (coordinates.length === 0) {
		return
	}
	const { title } = taggedTitle ?? parseTitle(member.torrent.name, 'show')
	const folders: string[] = []
	if (!taggedTitle && member.root === 'tvshows') {
		for (let parent = posix.dirname(member.path); parent !== '.' && parent !== '/'; parent = posix.dirname(parent)) {
			folders.push(parent)
		}
	}
	return { title: normalizedTitle(title), folders }
}

export function indexMediaTorrentFiles(members: MediaTorrentFile[], explicitMatch: (hash: string) => TrackerMetadataMatch | undefined) {
	const movieNames = new Map<string, number[]>()
	const showTitles = new Map<string, number[]>()
	const showPaths = new Map<string, number[]>()
	const movieIds = new Map<number, LibraryTorrentLink[]>()
	const showIds = new Map<number, number[]>()
	members.forEach((member, position) => {
		if (!isMediaVideo(member.path)) {
			return
		}
		const explicit = explicitMatch(member.torrent.hash)
		if (explicit?.kind === 'movie') {
			addToIndex(movieIds, explicit.tmdbId, member.torrent)
			return
		}
		if (explicit?.kind === 'episode') {
			addToIndex(showIds, explicit.tvdbId, position)
			return
		}
		const movieTitles = member.root === 'tvshows' ? [] : movieMemberTitles(member)
		for (const { title } of movieTitles) {
			addToIndex(movieNames, title, position)
		}
		const show = showTorrentKeys(member)
		if (!show) {
			return
		}
		addToIndex(showTitles, show.title, position)
		for (const folder of show.folders) {
			addToIndex(showPaths, folder, position)
		}
	})
	return {
		movie(movie: MediaCandidate, peers: ReturnType<typeof indexMediaCandidates>) {
			const names = new Set([...candidateNames(movie), ...(peers.byId.get(movie.id) ?? [])])
			return {
				explicit: movieIds.get(movie.id) ?? [],
				members: orderedMembers(
					[...names].map((name) => movieNames.get(name)),
					members
				),
			}
		},
		show(group: MediaGroup, candidate: MediaCandidate) {
			return orderedMembers(
				[
					showIds.get(candidate.id),
					...[...showNames(group, candidate)].map((title) => showTitles.get(title)),
					...[...showFolders(group)].map((folder) => showPaths.get(folder)),
				],
				members
			)
		},
	}
}
