import type { TrackerSearchCriteria, TrackerSearchCriteriaByTracker, TrackerTargetRef } from '@/types/library-acquisition'
import { Button, Input, Select, SelectItem } from '@heroui/react'

const fields = [
	{ key: 'tmdbId', label: 'TMDB ID', numeric: true },
	{ key: 'imdbId', label: 'IMDb ID', placeholder: 'tt1234567', numeric: false },
	{ key: 'tvdbId', label: 'TVDB ID', numeric: true },
	{ key: 'season', label: 'Season', numeric: true },
	{ key: 'episode', label: 'Episode', numeric: true },
] as const
const mediaTypes = [
	{ key: 'all', label: 'Any type' },
	{ key: 'movie', label: 'Movie' },
	{ key: 'tv', label: 'TV' },
] as const
const digits = /^\d+$/
const imdb = /^(?:tt)?(\d{1,15})$/i

type TrackerField = (typeof fields)[number]['key']
export type TrackerCriteriaDraft = Partial<Record<TrackerField, string>> & { mediaType?: '' | TrackerSearchCriteria['mediaType'] }

export function initialTrackerCriteria(target: TrackerTargetRef): TrackerSearchCriteria {
	switch (target.kind) {
		case 'movie':
			return { mediaType: 'movie', tmdbId: target.tmdbId }
		case 'season':
			return { mediaType: 'tv', season: target.season }
		case 'show':
		case 'episode':
			return { mediaType: 'tv' }
		case 'file':
		case 'folder':
			return { mediaType: target.root === 'movies' ? 'movie' : 'tv' }
		default:
			return {}
	}
}

export function draftFromCriteria(criteria: TrackerSearchCriteria): TrackerCriteriaDraft {
	return {
		...Object.fromEntries(fields.flatMap(({ key }) => (criteria[key] === undefined ? [] : [[key, String(criteria[key])]]))),
		mediaType: criteria.mediaType,
	}
}

function fieldError(key: TrackerField, input: string): string | undefined {
	const value = input.trim()
	if (!value) {
		return
	}
	if (key === 'imdbId') {
		return Number(imdb.exec(value)?.[1]) > 0 ? undefined : 'Enter an IMDb title ID.'
	}
	const number = Number(value)
	if (key === 'season' || key === 'episode') {
		return digits.test(value) && number <= 9999 ? undefined : 'Enter a whole number from 0 to 9999.'
	}
	if (!(digits.test(value) && Number.isSafeInteger(number) && number >= 1)) {
		return 'Enter a positive whole number.'
	}
}

function mediaTypeError(draft: TrackerCriteriaDraft): string | undefined {
	if (draft.mediaType === 'movie' && (draft.tvdbId?.trim() || draft.season?.trim() || draft.episode?.trim())) {
		return 'TVDB IDs, seasons and episodes apply to TV searches.'
	}
}

export function readTrackerCriteria(draft: TrackerCriteriaDraft): TrackerSearchCriteria | undefined {
	if (mediaTypeError(draft)) {
		return
	}
	const criteria: TrackerSearchCriteria = draft.mediaType ? { mediaType: draft.mediaType } : {}
	for (const { key } of fields) {
		const value = draft[key]?.trim()
		if (!value) {
			continue
		}
		if (fieldError(key, value)) {
			return
		}
		if (key === 'imdbId') {
			criteria.imdbId = value.toLowerCase()
		} else {
			criteria[key] = Number(value)
		}
	}
	return criteria
}

function criteriaLabels(criteria: TrackerSearchCriteria) {
	const values = fields.flatMap(({ key, label }) => (criteria[key] === undefined ? [] : [`${label} ${criteria[key]}`]))
	const mediaType = mediaTypes.find(({ key }) => key === criteria.mediaType)
	return mediaType ? [mediaType.label, ...values] : values
}

const blankCriteria: TrackerCriteriaDraft = {
	...Object.fromEntries(fields.map(({ key }) => [key, ''])),
	mediaType: '',
}

export function TrackerSearchCriteriaControls({
	draft,
	onChange,
	trackerCriteria,
	loading,
}: {
	draft: TrackerCriteriaDraft
	onChange: (changes: TrackerCriteriaDraft) => void
	trackerCriteria?: TrackerSearchCriteriaByTracker[]
	loading: boolean
}) {
	const typeError = mediaTypeError(draft)
	const hasCriteria = Object.values(draft).some(Boolean)

	return (
		<div className="min-w-0 space-y-2">
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
				<Select
					label="Media type"
					size="sm"
					selectedKeys={[draft.mediaType || 'all']}
					disallowEmptySelection={true}
					isInvalid={Boolean(typeError)}
					errorMessage={typeError}
					onSelectionChange={(selection) => {
						const value = selection === 'all' ? undefined : selection.values().next().value
						onChange({ mediaType: value === 'movie' || value === 'tv' ? value : '' })
					}}
				>
					{mediaTypes.map(({ key, label }) => (
						<SelectItem key={key}>{label}</SelectItem>
					))}
				</Select>
				{fields.map(({ key, label, numeric, ...options }) => {
					const value = draft[key] ?? ''
					const error = fieldError(key, value)
					return (
						<Input
							key={key}
							label={label}
							size="sm"
							isClearable={true}
							value={value}
							placeholder={'placeholder' in options ? options.placeholder : undefined}
							inputMode={numeric ? 'numeric' : 'text'}
							classNames={{ input: 'max-md:text-base' }}
							isInvalid={Boolean(error)}
							errorMessage={error}
							onValueChange={(next) => onChange({ [key]: next })}
						/>
					)
				})}
			</div>
			{(loading || hasCriteria) && (
				<div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
					{loading && <output className="text-tiny text-default-600">Loading search fields…</output>}
					{hasCriteria && (
						<Button type="button" size="sm" variant="light" className="min-w-0 px-2" onPress={() => onChange(blankCriteria)}>
							Clear criteria
						</Button>
					)}
				</div>
			)}
			{trackerCriteria && trackerCriteria.length > 0 && (
				<dl aria-label="Criteria by tracker" className="flex flex-wrap gap-x-4 gap-y-1 text-tiny text-default-600">
					{trackerCriteria.map(({ tracker, criteria, unsupported }) => (
						<div key={tracker} className="flex flex-wrap gap-1">
							<dt className="font-medium">{tracker}</dt>
							<dd>
								{unsupported && unsupported.length > 0
									? `Skipped (Unsupported: ${fields
											.filter(({ key }) => unsupported.includes(key))
											.map(({ label }) => label)
											.join(', ')})`
									: criteriaLabels(criteria).join(' · ') || 'Title search'}
							</dd>
						</div>
					))}
				</dl>
			)}
		</div>
	)
}
