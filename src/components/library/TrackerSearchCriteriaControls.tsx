import type { TrackerSearchCriteria, TrackerSearchCriteriaByTracker, TrackerTargetRef } from '@/types/library-acquisition'
import { Button, Chip, Input } from '@heroui/react'
import { IconChevronDown } from '@tabler/icons-react'
import { type ReactNode, useId, useState } from 'react'

const fields = [
	{ key: 'tmdbId', label: 'TMDB ID', numeric: true },
	{ key: 'imdbId', label: 'IMDb ID', placeholder: 'tt1234567', numeric: false },
	{ key: 'tvdbId', label: 'TVDB ID', numeric: true },
	{ key: 'season', label: 'Season', numeric: true },
	{ key: 'episode', label: 'Episode', numeric: true },
] as const
const digits = /^\d+$/
const imdb = /^(?:tt)?(\d{1,15})$/i

export type TrackerCriteriaDraft = Partial<Record<keyof TrackerSearchCriteria, string>>

export function initialTrackerCriteria(target: TrackerTargetRef): TrackerSearchCriteria {
	if (target.kind === 'movie') {
		return { tmdbId: target.tmdbId }
	}
	return target.kind === 'season' ? { season: target.season } : {}
}

function draftFromCriteria(criteria: TrackerSearchCriteria): TrackerCriteriaDraft {
	return Object.fromEntries(fields.flatMap(({ key }) => (criteria[key] === undefined ? [] : [[key, String(criteria[key])]])))
}

function fieldError(key: keyof TrackerSearchCriteria, input: string): string | undefined {
	const value = input.trim()
	if (!value) {
		return
	}
	if (key === 'imdbId') {
		return Number(imdb.exec(value)?.[1]) > 0 ? undefined : 'Enter an IMDb title ID.'
	}
	const min = key === 'season' || key === 'episode' ? 0 : 1
	const number = Number(value)
	if (!(digits.test(value) && Number.isSafeInteger(number) && number >= min)) {
		return min === 0 ? 'Enter a whole number of 0 or more.' : 'Enter a positive whole number.'
	}
}

export function readTrackerCriteria(draft: TrackerCriteriaDraft | null): { invalid: boolean; criteria?: TrackerSearchCriteria } {
	if (!draft) {
		return { invalid: false }
	}
	const criteria: TrackerSearchCriteria = {}
	for (const { key } of fields) {
		const value = draft[key]?.trim()
		if (!value) {
			continue
		}
		if (fieldError(key, value)) {
			return { invalid: true }
		}
		if (key === 'imdbId') {
			criteria.imdbId = value.toLowerCase()
		} else {
			criteria[key] = Number(value)
		}
	}
	return { invalid: false, criteria }
}

function criteriaLabels(criteria: TrackerSearchCriteria | TrackerCriteriaDraft) {
	return fields.flatMap(({ key, label }) => {
		const value = criteria[key]
		return value === undefined || value === '' ? [] : [{ key, text: `${label} ${value}` }]
	})
}

export function TrackerSearchCriteriaControls({
	detected,
	draft,
	onChange,
	trackerCriteria,
	pendingDetection,
	status,
}: {
	detected: TrackerSearchCriteria
	draft: TrackerCriteriaDraft | null
	onChange: (draft: TrackerCriteriaDraft | null) => void
	trackerCriteria?: TrackerSearchCriteriaByTracker[]
	pendingDetection: boolean
	status: ReactNode
}) {
	const [expanded, setExpanded] = useState(false)
	const panelId = useId()
	const values = draft ?? draftFromCriteria(detected)
	const summary = criteriaLabels(values)

	return (
		<div className="flex min-w-0 flex-col gap-2">
			<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
				{status ?? <span />}
				<Button
					type="button"
					size="sm"
					variant="light"
					color="primary"
					className="col-start-2 row-start-1 min-w-0 gap-1 px-2"
					aria-expanded={expanded}
					aria-controls={panelId}
					endContent={<IconChevronDown size={14} aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />}
					onPress={() => setExpanded((open) => !open)}
				>
					Advanced search
				</Button>
			</div>
			{expanded && (
				<div id={panelId} className="max-h-[36dvh] space-y-3 overflow-y-auto rounded-medium border border-divider p-2 sm:p-3">
					<div className="flex flex-wrap items-center gap-1.5">
						{summary.length > 0 ? (
							<>
								<span className="text-tiny text-default-600">{draft ? 'Custom' : 'Detected'}</span>
								{summary.map(({ key, text }) => (
									<Chip key={key} size="sm" variant="flat">
										{text}
									</Chip>
								))}
							</>
						) : (
							<span className="text-tiny text-default-600">
								{pendingDetection && !draft ? 'Checking for IDs…' : 'Title only'}
							</span>
						)}
					</div>
					<div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
						{fields.map(({ key, label, numeric, ...options }) => {
							const value = values[key] ?? ''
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
									onValueChange={(next) => onChange({ ...values, [key]: next })}
								/>
							)
						})}
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button type="button" size="sm" variant="flat" onPress={() => onChange(null)} isDisabled={draft === null}>
							Use detected criteria
						</Button>
						<Button type="button" size="sm" variant="light" onPress={() => onChange({})}>
							Use title only
						</Button>
						{draft && summary.length > 0 && (
							<span className="text-tiny text-default-600">Clear the release name to search using only these criteria.</span>
						)}
					</div>
					{trackerCriteria && trackerCriteria.length > 0 && (
						<dl aria-label="Criteria by tracker" className="flex flex-wrap gap-x-4 gap-y-1 text-tiny text-default-600">
							{trackerCriteria.map(({ tracker, criteria, unsupported }) => (
								<div key={tracker} className="flex flex-wrap gap-1">
									<dt className="font-medium">{tracker}</dt>
									<dd>
										{(unsupported?.length ?? 0) > 0
											? 'Skipped'
											: criteriaLabels(criteria)
													.map(({ text }) => text)
													.join(' · ') || 'Title search'}
									</dd>
									{(unsupported?.length ?? 0) > 0 && (
										<dd>
											(Unsupported:{' '}
											{fields
												.filter(({ key }) => unsupported?.includes(key))
												.map(({ label }) => label)
												.join(', ')}
											)
										</dd>
									)}
								</div>
							))}
						</dl>
					)}
				</div>
			)}
		</div>
	)
}
