const REGEX_FLAGS = /^[dgimsuvy]*$/

interface SearchMatcher {
	matches: (text: string) => boolean
	error?: string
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
