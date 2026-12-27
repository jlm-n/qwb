import type { TrackerAlertCounts, TrackerAlertFilter } from '@/components/torrentTable/trackerAlerts'
import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger } from '@heroui/react'
import { IconAlertCircleFilled, IconAlertTriangleFilled, IconCaretDownFilled } from '@tabler/icons-react'

const options = [
	{ key: 'all', label: 'All torrents' },
	{ key: 'any', label: 'Any tracker alert' },
	{ key: 'error', label: 'Tracker errors' },
	{ key: 'warning', label: 'Tracker warnings' },
] as const

export function TrackerAlertsDropdown({
	counts,
	filter,
	onFilterChange,
}: {
	counts: TrackerAlertCounts
	filter: TrackerAlertFilter
	onFilterChange: (filter: TrackerAlertFilter) => void
}) {
	const errors = `${counts.error} ${counts.error === 1 ? 'error' : 'errors'}`
	const warnings = `${counts.warning} ${counts.warning === 1 ? 'warning' : 'warnings'}`
	const label = `Tracker alerts: ${errors}, ${warnings}`

	return (
		<Dropdown classNames={{ content: 'qwb-glass-menu' }}>
			<DropdownTrigger>
				<Button
					aria-label={label}
					title={label}
					color={filter === 'all' ? 'default' : 'primary'}
					variant={filter === 'all' ? 'solid' : 'bordered'}
					endContent={<IconCaretDownFilled aria-hidden="true" width={16} />}
				>
					<span className="inline-flex items-center gap-1 tabular-nums">
						<IconAlertCircleFilled aria-hidden="true" className="text-danger" size={16} />
						{counts.error}
					</span>
					<span className="inline-flex items-center gap-1 tabular-nums">
						<IconAlertTriangleFilled aria-hidden="true" className="text-warning" size={16} />
						{counts.warning}
					</span>
				</Button>
			</DropdownTrigger>
			<DropdownMenu
				aria-label="Tracker alert filter"
				disallowEmptySelection={true}
				selectedKeys={[filter]}
				selectionMode="single"
				onAction={(key) => {
					const option = options.find((option) => option.key === key)
					if (option) {
						onFilterChange(option.key)
					}
				}}
			>
				{options.map(({ key, label }) => (
					<DropdownItem key={key}>{key === 'all' ? label : `${label} (${counts[key]})`}</DropdownItem>
				))}
			</DropdownMenu>
		</Dropdown>
	)
}
