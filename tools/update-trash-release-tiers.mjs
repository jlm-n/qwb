// biome-ignore lint/correctness/noNodejsModules: This maintenance script writes files from Node.js.
import { mkdir, writeFile } from 'node:fs/promises'

const repository = 'TRaSH-Guides/Guides'
const github = `https://api.github.com/repos/${repository}`
const profiles = { radarr: 'movies', sonarr: 'shows' }
const categories = [
	'web',
	'hd-bluray',
	'uhd-bluray',
	'remux',
	'french-web',
	'french-hd-bluray',
	'french-uhd-bluray',
	'french-remux',
	'web-scene',
	'french-scene',
]
const tierFileName = /^((?:french-)?(?:web|hd-bluray|uhd-bluray|remux))-tier-(\d{2})$/
const customFormatPath = /^docs\/json\/(radarr|sonarr)\/cf\/([a-z0-9-]+)\.json$/
const sceneTiers = { radarr: ['french-scene'], sonarr: ['web-scene', 'french-scene'] }
// The collections' Unwanted sections plus FR LQ from the French profiles.
const unwanted = {
	radarr: [
		'3d',
		'av1',
		'bad-dual-groups',
		'black-and-white-editions',
		'br-disk',
		'extras',
		'french-lq',
		'generated-dynamic-hdr',
		'line-mic-dubbed',
		'lq',
		'lq-release-title',
		'no-rlsgroup',
		'obfuscated',
		'retags',
		'scene',
		'sing-along-versions',
		'upscaled',
	],
	sonarr: [
		'av1',
		'bad-dual-groups',
		'br-disk',
		'br-disk-btn',
		'bw',
		'extras',
		'french-lq',
		'lq',
		'lq-release-title',
		'no-rlsgroup',
		'obfuscated',
		'retags',
		'scene',
		'upscaled',
	],
}
const repacks = ['repack-proper', 'repack2', 'repack3']
const goldenRule = ['x265-no-hdrdv', 'x265-hd']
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
	if (names.length === 0) {
		throw new Error(`Unsupported TRaSH release group rule: ${expression}`)
	}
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

function requiredFormatFiles(available, upstream, profile) {
	const sections = { unwanted: unwanted[upstream], repacks, goldenRule, tiers: sceneTiers[upstream] }
	return Object.entries(sections).flatMap(([section, keys]) =>
		keys.map((key) => {
			const path = `docs/json/${upstream}/cf/${key}.json`
			if (!available.has(path)) {
				throw new Error(`TRaSH Guides is missing ${path}. Review the official collection before updating the snapshot.`)
			}
			// These formats are unnumbered upstream. QWB ranks them below the numbered tiers.
			const tier = section === 'tiers' ? { category: key, tier: 4 } : {}
			return { path, key, profile, section, ...tier }
		})
	)
}

function findCustomFormats(tree) {
	const available = new Set(tree.map(({ path }) => path))
	const tierFiles = tree.flatMap(({ path }) => {
		const file = customFormatPath.exec(path)
		if (!file) {
			return []
		}
		const [, upstream, key] = file
		const [, category, tier] = tierFileName.exec(key) ?? []
		return category ? [{ path, key, profile: profiles[upstream], section: 'tiers', category, tier: Number(tier) }] : []
	})
	return [
		...tierFiles,
		...Object.entries(profiles).flatMap(([upstream, profile]) => {
			if (!tierFiles.some((file) => file.profile === profile)) {
				throw new Error(`No numbered release group tiers were found for ${upstream}.`)
			}
			return requiredFormatFiles(available, upstream, profile)
		}),
	]
}

function emptyCategories() {
	return Object.fromEntries(categories.map((category) => [category, Object.create(null)]))
}

function emptyCustomFormats() {
	return { unwanted: [], repacks: [], goldenRule: [], tiers: [] }
}

async function fetchCustomFormats(raw, files) {
	const formats = []
	const batchSize = 8
	for (let offset = 0; offset < files.length; offset += batchSize) {
		const batch = files.slice(offset, offset + batchSize)
		formats.push(
			...(await Promise.all(
				batch.map(async ({ path, ...file }) => {
					const { name, trash_scores, specifications } = await (await get(`${raw}/${path}`)).json()
					return {
						...file,
						name,
						scores: trash_scores ?? {},
						specifications: specifications.map(({ implementation, negate, required, fields }) => ({
							implementation,
							negate,
							required,
							fields,
						})),
					}
				})
			))
		)
	}
	return formats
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

const tiers = { revision, movies: emptyCategories(), shows: emptyCategories() }
const customFormats = { revision, movies: emptyCustomFormats(), shows: emptyCustomFormats() }
const [license, formats] = await Promise.all([
	get(`${raw}/LICENSE`).then((response) => response.text()),
	fetchCustomFormats(raw, findCustomFormats(tree.tree)),
])
if (!license.startsWith('MIT License')) {
	throw new Error('The upstream TRaSH Guides license changed. Review it before updating the snapshot.')
}

for (const { profile, section, ...format } of formats) {
	customFormats[profile][section].push(format)
	if (section !== 'tiers') {
		continue
	}
	const { category, tier, specifications } = format
	const groups = tiers[profile][category]
	for (const specification of specifications) {
		if (specification.implementation !== 'ReleaseGroupSpecification' || specification.negate) {
			continue
		}
		for (const name of exactGroupAliases(specification.fields.value)) {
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
	writeFile(new URL('../src/lib/trashReleaseFormats.json', import.meta.url), `${JSON.stringify(customFormats, null, '\t')}\n`),
	writeFile(
		new URL('trash-guides.txt', licenseDirectory),
		`TRaSH Guides release group tiers and custom format rules, adapted for QWB.\nhttps://github.com/${repository}/tree/${revision}\n\n${license.trimEnd()}\n`
	),
])
