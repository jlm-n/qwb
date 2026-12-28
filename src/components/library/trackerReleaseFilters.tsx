import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import {
	type TrackerReleaseCodec,
	type TrackerReleaseType,
	type TrackerReleaseVideoFormat,
	trackerReleaseCodecs,
	trackerReleaseGroup,
	trackerReleaseResolution,
	trackerReleaseType,
	trackerReleaseVideoFormats,
} from '@/lib/trackerReleaseTags'
import type { TrackerRelease } from '@/types/library-acquisition'
import {
	Button,
	Checkbox,
	Dropdown,
	DropdownItem,
	DropdownMenu,
	DropdownTrigger,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	type Selection,
} from '@heroui/react'
import { IconCaretDownFilled, IconFilter } from '@tabler/icons-react'
import { useState } from 'react'
import { ReleaseTagChip, type ReleaseTagFilter } from './ReleaseTagChip.tsx'

const tmdbIdPattern = /^\d+$/

const resolutionOptions = [
	{ key: '2160p', label: '2160p' },
	{ key: '1080p', label: '1080p' },
	{ key: '720p', label: '720p' },
	{ key: 'other', label: 'Other' },
]

export const videoFormatLabels: Record<TrackerReleaseVideoFormat, string> = { 'dolby-vision': 'DV', hdr: 'HDR' }
const formatOptions = Object.entries(videoFormatLabels).map(([key, label]) => ({ key, label }))

export const codecLabels: Record<TrackerReleaseCodec, string> = { h264: 'H264', h265: 'H265', av1: 'AV1' }
const codecOptions = Object.entries(codecLabels).map(([key, label]) => ({ key, label }))

export const releaseTypeLabels: Record<TrackerReleaseType, string> = {
	'full-disc': 'Full Disc',
	remux: 'Remux',
	encode: 'Encode',
	'web-dl': 'WEB-DL',
	webrip: 'WEBRip',
	hdtv: 'HDTV',
	other: 'Other',
}
function isFilterSelection(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((key) => typeof key === 'string')
}

function matchesVideoFormats(name: string, selected: string[]) {
	if (selected.length === 0) {
		return true
	}
	const detected = new Set<string>(trackerReleaseVideoFormats(name))
	return selected.every((format) => detected.has(format))
}

function groupOptions(releases: readonly TrackerRelease[], selected: string[]) {
	const groups = new Map<string, string>()
	for (const { name } of releases) {
		const group = trackerReleaseGroup(name)
		if (group) {
			const key = group.toLowerCase()
			groups.set(key, groups.get(key) ?? group)
		}
	}
	for (const key of selected) {
		groups.set(key, groups.get(key) ?? key)
	}
	return [...groups].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label))
}

function ReleaseFilter({
	filter,
	label,
	options,
	selected,
	onChange,
}: {
	filter: ReleaseTagFilter
	label: string
	options: { key: string; label: string }[]
	selected: string[]
	onChange: (selection: string[]) => void
}) {
	function select(selection: Selection) {
		onChange(selection === 'all' ? options.map(({ key }) => key) : Array.from(selection, String))
	}

	return (
		<Dropdown>
			<DropdownTrigger>
				<Button
					aria-label={label}
					size="sm"
					variant="flat"
					color={selected.length > 0 ? 'primary' : 'default'}
					isDisabled={options.length === 0}
					endContent={<IconCaretDownFilled width={12} aria-hidden="true" />}
				>
					{selected.length > 0 ? `${label} (${selected.length})` : label}
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label={label}
				selectionMode="multiple"
				closeOnSelect={false}
				selectedKeys={selected}
				onSelectionChange={select}
				className="max-h-64 overflow-y-auto"
			>
				{options.map(({ key, label }) => (
					<DropdownItem key={key} textValue={label}>
						<ReleaseTagChip tag={{ filter, key, label }} selected={selected.includes(key)} />
					</DropdownItem>
				))}
			</DropdownMenu>
		</Dropdown>
	)
}

export function useTrackerReleaseFilters(tableId: string, releases: readonly TrackerRelease[]) {
	const [resolutions, setResolutions] = useLibraryTablePreference<string[]>(tableId, 'resolutions', [], isFilterSelection)
	const [groups, setGroups] = useLibraryTablePreference<string[]>(tableId, 'releaseGroups', [], isFilterSelection)
	const [formats, setFormats] = useLibraryTablePreference<string[]>(tableId, 'videoFormats', [], isFilterSelection)
	const [types, setTypes] = useLibraryTablePreference<string[]>(tableId, 'releaseTypes', [], isFilterSelection)
	const [codecs, setCodecs] = useLibraryTablePreference<string[]>(tableId, 'codecs', [], isFilterSelection)
	const [tmdbQuery, setTmdbQuery] = useState('')
	const trimmedTmdbQuery = tmdbQuery.trim()
	const tmdbNumber = tmdbIdPattern.test(trimmedTmdbQuery) ? Number(trimmedTmdbQuery) : 0
	const tmdbId = Number.isSafeInteger(tmdbNumber) && tmdbNumber > 0 ? tmdbNumber : undefined
	const invalidTmdbId = trimmedTmdbQuery !== '' && tmdbId === undefined
	const selected = { resolution: resolutions, group: groups, format: formats, type: types, codec: codecs }
	const setSelection = { resolution: setResolutions, group: setGroups, format: setFormats, type: setTypes, codec: setCodecs }
	const technicalCount = [resolutions, groups, formats, codecs].filter((values) => values.length > 0).length
	const active = technicalCount > 0 || types.length > 0 || tmdbId !== undefined

	function toggle(filter: ReleaseTagFilter, key: string) {
		const values = selected[filter]
		setSelection[filter](values.includes(key) ? values.filter((value) => value !== key) : [...values, key])
	}

	function matchesTechnical(release: TrackerRelease) {
		const { name } = release
		if (trimmedTmdbQuery && (tmdbId === undefined || release.tmdbId !== tmdbId)) {
			return false
		}
		if (resolutions.length > 0 && !resolutions.includes(trackerReleaseResolution(release))) {
			return false
		}
		if (groups.length > 0 && !groups.includes(trackerReleaseGroup(name)?.toLowerCase() ?? '')) {
			return false
		}
		return (
			(codecs.length === 0 || trackerReleaseCodecs(name).some((codec) => codecs.includes(codec))) &&
			matchesVideoFormats(name, formats)
		)
	}

	function matchesType(release: TrackerRelease) {
		return types.length === 0 || types.includes(trackerReleaseType(release) ?? 'other')
	}

	function clearTechnical() {
		setResolutions([])
		setGroups([])
		setFormats([])
		setCodecs([])
	}

	return {
		active,
		matchesTechnical,
		matchesType,
		selected,
		toggle,
		clearTypes: () => setTypes([]),
		technicalCount,
		tmdb: { query: tmdbQuery, id: tmdbId, invalid: invalidTmdbId, setQuery: setTmdbQuery },
		controls: (
			<>
				<ReleaseFilter
					filter="resolution"
					label="Resolution"
					options={resolutionOptions}
					selected={resolutions}
					onChange={setResolutions}
				/>
				<ReleaseFilter
					filter="group"
					label="Release group"
					options={groupOptions(releases, groups)}
					selected={groups}
					onChange={setGroups}
				/>
				<ReleaseFilter filter="codec" label="Codec" options={codecOptions} selected={codecs} onChange={setCodecs} />
				<ReleaseFilter filter="format" label="Video formats" options={formatOptions} selected={formats} onChange={setFormats} />
				{technicalCount > 0 && (
					<Button size="sm" variant="light" onPress={clearTechnical}>
						Clear tag filters
					</Button>
				)}
			</>
		),
	}
}

export function TrackerReleaseFiltersPopover({
	filters,
	opportunitiesOnly,
	setOpportunitiesOnly,
	hideAlreadyAdded,
	setHideAlreadyAdded,
}: {
	filters: ReturnType<typeof useTrackerReleaseFilters>
	opportunitiesOnly: boolean
	setOpportunitiesOnly: (value: boolean) => void
	hideAlreadyAdded: boolean
	setHideAlreadyAdded: (value: boolean) => void
}) {
	const { tmdb } = filters
	const activeCount = filters.technicalCount + Number(tmdb.query.trim() !== '') + Number(opportunitiesOnly) + Number(hideAlreadyAdded)
	return (
		<Popover placement="bottom-end" offset={6}>
			<PopoverTrigger>
				<Button
					aria-label="Filters"
					size="sm"
					variant="flat"
					color={activeCount ? 'primary' : 'default'}
					className="shrink-0 gap-1.5 px-2.5 max-md:min-h-9"
					startContent={<IconFilter size={15} aria-hidden="true" />}
				>
					Filters
					{activeCount > 0 && <span className="rounded-small bg-background/70 px-1.5 text-tiny tabular-nums">{activeCount}</span>}
				</Button>
			</PopoverTrigger>
			<PopoverContent aria-label="Release filters" className="w-72 max-w-[calc(100vw-1.5rem)] items-stretch gap-3 p-3">
				<Input
					label="Filter by TMDB ID"
					size="sm"
					inputMode="numeric"
					classNames={{ input: 'max-md:text-base' }}
					isClearable={true}
					value={tmdb.query}
					onValueChange={tmdb.setQuery}
					isInvalid={tmdb.invalid}
					errorMessage={tmdb.invalid ? 'Enter a positive whole TMDB ID.' : undefined}
				/>
				<div className="flex flex-wrap gap-2">{filters.controls}</div>
				<div className="flex flex-col gap-2 border-t border-divider pt-2">
					<Checkbox size="sm" isSelected={opportunitiesOnly} onValueChange={setOpportunitiesOnly}>
						Cross-seed opportunities
					</Checkbox>
					<Checkbox size="sm" isSelected={hideAlreadyAdded} onValueChange={setHideAlreadyAdded}>
						Hide already in qBittorrent
					</Checkbox>
				</div>
			</PopoverContent>
		</Popover>
	)
}
