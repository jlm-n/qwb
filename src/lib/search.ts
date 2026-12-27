import { trackerReleaseGroup } from './trackerReleaseTags.ts'

const REGEX_FLAGS = /^[dgimsuvy]*$/
const TORRENT_FILE_SUFFIX = /\.(?:mkv|mp4|avi|m2ts|torrent|m4v|mov|wmv|webm|mpg|mpeg|ts|iso)(?:\.!qb)?$/i
const RELEASE_TAG =
	/(?<![\p{L}\p{N}])(?:\d{3,4}[pi]|[48]k|uhd|ultra[ ._-]?hd|web[ ._-]?(?:dl(?:rip)?|rip)|blu[ ._-]?ray|(?:bd|br|dvd|hd|tv|vhs)[ ._-]?rip|bdmv|bdiso|bd[._]?(?:25|50|66|100)|hdtv|pdtv|(?:bd|uhd|bluray)?remux|encoded?|[hx][ ._-]?26[45]|avc|hevc|av0?1|hdr(?:10(?:p|plus)?)?|dv(?:i|p8)?|dovi|sdr|(?:repack|proper|rerip)\d*|true[ ._-]?hd|dts(?:[ ._-]?hd)?|e?ac[ ._-]?3|ddp\d?(?:\.\d)?|flac|aac)(?![\p{L}\p{N}])/iu
const YEAR_OR_EPISODE =
	/(?<![\p{L}\p{N}])(?:(?:18|19|20)\d{2}|(?:s\d{1,4}(?:[ ._-]*e\d{1,4})?(?:e\d{1,4})*|e\d{1,4}|\d{1,2}x\d{1,4})(?:v\d{1,3})?)(?![\p{L}\p{N}])/giu
const EPISODE_RANGE_END = /^(?:e\d{1,4}|\d{1,2}x\d{1,4})(?:v\d{1,3})?$/i
const RELEASE_QUALIFIERS =
	/^(?:(?:multi(?:lang)?|dual(?: audio)?|true ?french|french|english|chinese|japanese|korean|german|spanish|italian|vff|vfq|vof|vostfr|dubbed|subbed|director['’]?s cut|(?:extended|theatrical|unrated|uncut|remastered|restored)(?: cut| edition| version)?|(?:special|collectors?|anniversary) edition)(?: |$))+$/i
const TORRENT_NAME_SEPARATOR = /[.()\[\]_\s-]+/g
const LITERAL_SLASH_NAME_SEPARATOR = /[.()_\s-]+/g

interface SearchMatcher {
	matches: (text: string) => boolean
	error?: string
}

function torrentSearchIdentity(stem: string): string {
	const group = trackerReleaseGroup(stem)
	const heading = group ? stem.slice(0, stem.lastIndexOf('-')) : stem
	let identityEnd = 0
	for (const match of heading.matchAll(YEAR_OR_EPISODE)) {
		identityEnd = match.index + match[0].length
	}
	const details = heading.slice(identityEnd)
	const release = RELEASE_TAG.exec(details)
	const releaseIndex = release && identityEnd + release.index
	const beforeRelease = details.slice(0, release?.index).replace(TORRENT_NAME_SEPARATOR, ' ').trim()
	const onlyQualifiers = identityEnd > 0 && RELEASE_QUALIFIERS.test(beforeRelease)
	if (releaseIndex) {
		return heading.slice(0, onlyQualifiers ? identityEnd : releaseIndex)
	}
	// A bare dash also appears in ordinary titles. Require a year or episode before a group with no release tags.
	if (group && identityEnd > 0 && (!beforeRelease || onlyQualifiers) && !EPISODE_RANGE_END.test(group)) {
		return heading.slice(0, identityEnd)
	}
	return stem
}

export function normalizeTorrentSearchPrefill(name: string): string {
	const stem = name.trim().replace(TORRENT_FILE_SUFFIX, '')
	const separators = stem.startsWith('/') ? LITERAL_SLASH_NAME_SEPARATOR : TORRENT_NAME_SEPARATOR
	const identity = torrentSearchIdentity(stem).replace(separators, ' ').trim()
	return identity || stem.replace(separators, ' ').trim()
}

function isEscaped(query: string, index: number) {
	let first = index
	while (query[first - 1] === '\\') {
		first -= 1
	}
	return (index - first) % 2 !== 0
}

export function parseSearchPattern(query: string): { source: string; flags: string } | undefined {
	if (!query.startsWith('/')) {
		return
	}
	const end = query.lastIndexOf('/')
	const flags = query.slice(end + 1)
	if (end > 0 && REGEX_FLAGS.test(flags) && !isEscaped(query, end)) {
		return { source: query.slice(1, end), flags: flags || 'i' }
	}
	return { source: query.slice(1), flags: 'i' }
}

const foldCase = (text: string) => text.toLowerCase()

export function compileSearchPattern(query: string): SearchMatcher | undefined {
	const pattern = parseSearchPattern(query)
	if (!pattern) {
		return
	}
	try {
		const expression = new RegExp(pattern.source, pattern.flags)
		return {
			matches: (text) => {
				expression.lastIndex = 0
				return expression.test(text)
			},
		}
	} catch {
		return { matches: () => false, error: 'Enter a valid regular expression.' }
	}
}

export function compileSearch(query: string, normalize = foldCase): SearchMatcher {
	const regex = compileSearchPattern(query)
	if (regex) {
		return regex
	}
	const needle = normalize(query)
	return { matches: (text) => normalize(text).includes(needle) }
}
