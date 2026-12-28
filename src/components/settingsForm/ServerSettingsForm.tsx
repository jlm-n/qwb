import { useGetPreferences } from '@/api/useGetPreferences'
import type { QBittorrentPreferences } from '@/types/QBittorrentPreferences'
import { Form, Spinner, Tab, Tabs } from '@heroui/react'
import type { RefObject } from 'react'
import { memo, useCallback, useEffect, useState } from 'react'
import { AdvancedSettingsSection } from './AdvancedSettingsSection.tsx'
import { BehaviorSettingsSection } from './BehaviorSettingsSection.tsx'
import { BittorrentSettingsSection } from './BittorrentSettingsSection.tsx'
import { ConnectionSettingsSection } from './ConnectionSettingsSection.tsx'
import { DownloadSettingsSection } from './DownloadSettingsSection.tsx'
import { RSSSettingsSection } from './RSSSettingsSection.tsx'
import { SpeedSettingsSection } from './SpeedSettingsSection.tsx'
import { WebUISettingsSection } from './WebUISettingsSection.tsx'

export const ServerSettingsForm = memo(({ formRef }: { formRef: RefObject<HTMLFormElement> }) => {
	const [serverPreferencesState, setServerPreferencesState] = useState<QBittorrentPreferences>({} satisfies QBittorrentPreferences)
	const [getServerPreferences, isGetPreferencesLoading, getPreferencesError] = useGetPreferences()

	const getServerPreferencesCallback = useCallback(async () => {
		const preferences = await getServerPreferences()
		setServerPreferencesState(preferences)
	}, [getServerPreferences])

	useEffect(() => {
		getServerPreferencesCallback()
	}, [getServerPreferencesCallback])

	if (isGetPreferencesLoading) {
		return (
			<div className="flex flex-col m-auto">
				<Spinner />
			</div>
		)
	}

	if (getPreferencesError) {
		return null
	}

	return (
		<Form ref={formRef} validationBehavior="native" className="block">
			<Tabs
				aria-label="qBittorrent settings sections"
				destroyInactiveTabPanel={false}
				classNames={{
					base: 'w-full min-w-0',
					tabList: 'w-full flex-wrap',
					tab: 'w-auto shrink-0',
					panel: 'min-w-0 flex flex-col gap-3',
				}}
			>
				<Tab title="Behavior">
					<BehaviorSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="Download">
					<DownloadSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="Connection">
					<ConnectionSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="Speed">
					<SpeedSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="Bittorrent">
					<BittorrentSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="RSS">
					<RSSSettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="WebUI">
					<WebUISettingsSection {...serverPreferencesState} />
				</Tab>
				<Tab title="Advanced">
					<AdvancedSettingsSection {...serverPreferencesState} />
				</Tab>
			</Tabs>
		</Form>
	)
})
