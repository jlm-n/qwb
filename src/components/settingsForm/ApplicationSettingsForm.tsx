import { useSettings } from '@/hooks/useSettings'
import { Input } from '@heroui/input'
import type { Selection } from '@heroui/react'
import { Accordion, AccordionItem, Select, SelectItem, Switch } from '@heroui/react'
import { useCallback } from 'react'
import { TORRENT_TABLE_COLUMNS } from '../torrentTable/torrentColumns.ts'

export function ApplicationSettingsForm() {
	const {
		torrentListRefreshRate,
		setTorrentListRefreshRate,
		torrentPropertiesRefreshRate,
		setTorrentPropertiesRefreshRate,
		torrentPiecesRefreshRate,
		setTorrentPiecesRefreshRate,
		torrentTrackersRefreshRate,
		setTorrentTrackersRefreshRate,
		torrentPeersRefreshRate,
		setTorrentPeersRefreshRate,
		torrentFilesRefreshRate,
		setTorrentFilesRefreshRate,
		visibleColumns,
		setVisibleColumns,
		groupCopies,
		setGroupCopies,
		theme,
		setTheme,
	} = useSettings()

	const onThemeChanged = useCallback(
		(newTheme: Selection) => {
			if (newTheme === 'all') {
				return
			}
			const selectedTheme = Array.from(newTheme)[0] as string
			setTheme(selectedTheme)
		},
		[setTheme]
	)

	const refreshFields = [
		['Torrent list refresh rate', torrentListRefreshRate, setTorrentListRefreshRate],
		['Torrent properties refresh rate', torrentPropertiesRefreshRate, setTorrentPropertiesRefreshRate],
		['Torrent pieces refresh rate', torrentPiecesRefreshRate, setTorrentPiecesRefreshRate],
		['Torrent trackers refresh rate', torrentTrackersRefreshRate, setTorrentTrackersRefreshRate],
		['Torrent peers refresh rate', torrentPeersRefreshRate, setTorrentPeersRefreshRate],
		['Torrent files refresh rate', torrentFilesRefreshRate, setTorrentFilesRefreshRate],
	] as const

	return (
		<div className="flex min-w-0 flex-col gap-5">
			<section className="space-y-2.5">
				<h3 className="text-medium font-semibold">Appearance</h3>
				<div className="qwb-content-card border border-divider p-3 sm:p-4">
					<Select
						label="Theme"
						labelPlacement="outside"
						classNames={{ trigger: 'qwb-glass-control', popoverContent: 'qwb-glass-menu' }}
						items={[
							{ name: 'Light', uid: 'light' },
							{ name: 'Dark', uid: 'dark' },
							{ name: 'Use system theme', uid: 'system' },
						]}
						selectedKeys={new Set([theme])}
						onSelectionChange={onThemeChanged}
						disallowEmptySelection={true}
					>
						{({ name, uid }) => (
							<SelectItem key={uid} textValue={name}>
								{name}
							</SelectItem>
						)}
					</Select>
				</div>
			</section>
			<section className="space-y-2.5">
				<h3 className="text-medium font-semibold">Torrent list</h3>
				<div className="qwb-content-card space-y-3 border border-divider p-3 sm:p-4">
					<div className="space-y-1">
						<Switch
							size="sm"
							isSelected={groupCopies}
							onValueChange={setGroupCopies}
							classNames={{ base: 'flex-row-reverse justify-between max-w-none w-full', label: 'm-0 font-semibold' }}
						>
							Group copies
						</Switch>
						<p className="text-small text-default-600">
							Group completed torrents by exact name and reported size. Click the copy count to reveal each torrent.
						</p>
					</div>
					<Select
						label="Visible columns"
						aria-label="Torrent list visible columns"
						classNames={{ trigger: 'qwb-glass-control', popoverContent: 'qwb-glass-menu' }}
						items={TORRENT_TABLE_COLUMNS}
						selectedKeys={visibleColumns}
						onSelectionChange={setVisibleColumns}
						selectionMode="multiple"
						disallowEmptySelection={true}
						renderValue={(items) => `${items.length} selected`}
					>
						{({ name, uid, description }) => (
							<SelectItem key={uid} textValue={name}>
								<div className="flex flex-col">
									<span className="text-small">{name}</span>
									<span className="text-tiny text-default-600">{description}</span>
								</div>
							</SelectItem>
						)}
					</Select>
				</div>
			</section>
			<Accordion variant="splitted" className="px-0" itemClasses={{ base: 'qwb-content-card border border-divider shadow-none' }}>
				<AccordionItem key="refresh" title="Refresh intervals">
					<div className="grid gap-3 pb-3 sm:grid-cols-2">
						{refreshFields.map(([label, rate, setRate]) => (
							<Input
								key={label}
								label={label}
								type="number"
								min={200}
								value={rate.toString()}
								classNames={{ inputWrapper: 'qwb-glass-control' }}
								onValueChange={(value) => setRate(Number(value))}
								endContent={<span className="text-tiny text-default-600">ms</span>}
							/>
						))}
					</div>
				</AccordionItem>
			</Accordion>
		</div>
	)
}
