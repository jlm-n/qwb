// biome-ignore lint/correctness/noNodejsModules: This maintenance script writes files from Node.js.
import { mkdir, writeFile } from 'node:fs/promises'

const repository = 'TRaSH-Guides/Guides'
const github = `https://api.github.com/repos/${repository}`
const profiles = { radarr: 'movies', sonarr: 'shows' }
const categories = ['web', 'hd-bluray', 'uhd-bluray', 'remux', 'french-web', 'french-hd-bluray', 'french-uhd-bluray', 'french-remux']
const tierPath = /^docs\/json\/(radarr|sonarr)\/cf\/((?:french-)?(?:web|hd-bluray|uhd-bluray|remux))-tier-(\d{2})\.json$/
const anchoredGroups = /^\^\((.+)\)\$$/
const literalGroup = /^[a-z0-9_-]+$/i
const optionalGroupPart = /^([a-z0-9_-]*)\(([a-z0-9_-]+)\)\?([a-z0-9_-]*)$/i

async function get(url) {
	const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
	if (!response.ok) {
		throw new Error(`${response.status} while requesting ${url}`)
	}
	return response
}

function exactGroupAliases(expression) {
	const names = anchoredGroups.exec(expression)?.[1]?.split('|') ?? []
	return names.flatMap((name) => {
		if (literalGroup.test(name)) {
			return [name.toLowerCase()]
		}
		const optional = optionalGroupPart.exec(name)
		if (optional) {
			const [, prefix, part, suffix] = optional
			return [(prefix + suffix).toLowerCase(), (prefix + part + suffix).toLowerCase()]
		}
		throw new Error(`Unsupported TRaSH release group rule: ${expression}`)
	})
}

function emptyCategories() {
	return Object.fromEntries(categories.map((category) => [category, Object.create(null)]))
}

// Pass a commit SHA to regenerate a specific snapshot, or omit it to use the current upstream master.
const requestedRef = process.argv[2] ?? 'master'
if (requestedRef !== 'master' && !/^[a-f0-9]{40}$/i.test(requestedRef)) {
	throw new Error('Provide a 40-character GitHub commit SHA.')
}
const revision = requestedRef === 'master' ? (await (await get(`${github}/git/ref/heads/master`)).json()).object.sha : requestedRef
const raw = `https://raw.githubusercontent.com/${repository}/${revision}`
const tree = await (await get(`${github}/git/trees/${revision}?recursive=1`)).json()
if (tree.truncated) {
	throw new Error('GitHub returned an incomplete TRaSH Guides file list.')
}

const tierFiles = tree.tree.flatMap(({ path }) => {
	const match = tierPath.exec(path)
	if (!match) {
		return []
	}
	const [, profile, category, tier] = match
	return [{ path, profile: profiles[profile], category, tier: Number(tier) }]
})
if (tierFiles.length === 0) {
	throw new Error('No numbered release group tiers were found in TRaSH Guides.')
}

const tiers = { revision, movies: emptyCategories(), shows: emptyCategories() }
const [license, formats] = await Promise.all([
	get(`${raw}/LICENSE`).then((response) => response.text()),
	Promise.all(
		tierFiles.map(async (file) => ({
			...file,
			format: await (await get(`${raw}/${file.path}`)).json(),
		}))
	),
])
if (!license.startsWith('MIT License')) {
	throw new Error('The upstream TRaSH Guides license changed. Review it before updating the snapshot.')
}

for (const { profile, category, tier, format } of formats) {
	const groups = tiers[profile][category]
	for (const specification of format.specifications) {
		if (specification.implementation !== 'ReleaseGroupSpecification' || specification.negate) {
			continue
		}
		const names = exactGroupAliases(specification.fields.value)
		if (names.length === 0) {
			throw new Error(`Unsupported TRaSH release group rule: ${specification.fields.value}`)
		}
		for (const name of names) {
			groups[name] = Math.min(groups[name] ?? tier, tier)
		}
	}
}

for (const profile of Object.values(profiles)) {
	for (const category of categories) {
		const groups = tiers[profile][category]
		tiers[profile][category] = Object.fromEntries(
			Object.keys(groups)
				.sort()
				.map((name) => [name, groups[name]])
		)
	}
}

const licenseDirectory = new URL('../public/licenses/', import.meta.url)
await mkdir(licenseDirectory, { recursive: true })
await Promise.all([
	writeFile(new URL('../src/lib/trashReleaseTiers.json', import.meta.url), `${JSON.stringify(tiers, null, '\t')}\n`),
	writeFile(
		new URL('trash-guides.txt', licenseDirectory),
		`TRaSH Guides release group tiers and custom format rules, adapted for QWB.\nhttps://github.com/${repository}/tree/${revision}\n\n${license.trimEnd()}\n`
	),
])
