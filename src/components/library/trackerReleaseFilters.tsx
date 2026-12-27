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
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, type Selection } from '@heroui/react'
import { IconCaretDownFilled } from '@tabler/icons-react'
import { ReleaseTagChip, type ReleaseTagFilter } from './ReleaseTagChip.tsx'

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
	encode: 'Encode',
	'web-dl': 'WEB-DL',
	webrip: 'WEBRip',
	remux: 'Remux',
}
const typeOptions = Object.entries(releaseTypeLabels).map(([key, label]) => ({ key, label }))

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
	const selected = { resolution: resolutions, group: groups, format: formats, type: types, codec: codecs }
	const setSelection = { resolution: setResolutions, group: setGroups, format: setFormats, type: setTypes, codec: setCodecs }
	const active = Object.values(selected).some((values) => values.length > 0)
	const groupFilterOptions = groupOptions(releases, groups)

	function toggle(filter: ReleaseTagFilter, key: string) {
		const values = selected[filter]
		setSelection[filter](values.includes(key) ? values.filter((value) => value !== key) : [...values, key])
	}

	function matches({ name }: TrackerRelease) {
		if (resolutions.length > 0 && !resolutions.includes(trackerReleaseResolution(name))) {
			return false
		}
		if (groups.length > 0 && !groups.includes(trackerReleaseGroup(name)?.toLowerCase() ?? '')) {
			return false
		}
		if (types.length > 0 && !types.includes(trackerReleaseType(name) ?? '')) {
			return false
		}
		return (
			(codecs.length === 0 || trackerReleaseCodecs(name).some((codec) => codecs.includes(codec))) &&
			matchesVideoFormats(name, formats)
		)
	}

	function clear() {
		setResolutions([])
		setGroups([])
		setFormats([])
		setTypes([])
		setCodecs([])
	}

	return {
		active,
		matches,
		selected,
		toggle,
		clear,
		groups: [
			{ filter: 'resolution', label: 'Resolution', options: resolutionOptions },
			{ filter: 'codec', label: 'Codec', options: codecOptions },
			{ filter: 'format', label: 'Video formats', options: formatOptions },
			{ filter: 'type', label: 'Release type', options: typeOptions },
			{ filter: 'group', label: 'Release group', options: groupFilterOptions },
		] as const,
		controls: (
			<>
				<ReleaseFilter
					filter="resolution"
					label="Resolution"
					options={resolutionOptions}
					selected={resolutions}
					onChange={setResolutions}
				/>
				<ReleaseFilter filter="group" label="Release group" options={groupFilterOptions} selected={groups} onChange={setGroups} />
				<ReleaseFilter filter="type" label="Release type" options={typeOptions} selected={types} onChange={setTypes} />
				<ReleaseFilter filter="codec" label="Codec" options={codecOptions} selected={codecs} onChange={setCodecs} />
				<ReleaseFilter filter="format" label="Video formats" options={formatOptions} selected={formats} onChange={setFormats} />
				{active && (
					<Button size="sm" variant="light" onPress={clear}>
						Clear tag filters
					</Button>
				)}
			</>
		),
	}
}
