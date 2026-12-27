import { useSetPreferences } from '@/api/useSetPreferences'
import { ApplicationSettingsForm } from '@/components/settingsForm/ApplicationSettingsForm'
import { ServerSettingsForm } from '@/components/settingsForm/ServerSettingsForm'
import { assembleQBittorrentPreferences } from '@/components/settingsForm/assembleQBittorrentPreferences'
import { Button, Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader, Tab, Tabs, useDisclosure } from '@heroui/react'
import { IconSettings, IconX } from '@tabler/icons-react'
import { memo, useCallback, useRef, useState } from 'react'

export const AppAndServerSettingsButton = memo(
	({ className, appSettingsOnly = false }: { className?: string; appSettingsOnly?: boolean }) => {
		const { isOpen, onOpen: open, onClose: close } = useDisclosure()
		const [currentTab, setCurrentTab] = useState<string | number>('appSettings')
		const serverSettingsFormRef = useRef<HTMLFormElement>(null)

		const [setServerPreferences, isSetPreferencesLoading] = useSetPreferences()
		const handleSubmit = useCallback(async () => {
			if (serverSettingsFormRef.current) {
				const payload = assembleQBittorrentPreferences(serverSettingsFormRef.current)
				await setServerPreferences(payload)
			}
		}, [setServerPreferences])

		return (
			<>
				<Button aria-label="Settings" isIconOnly={true} className={className} onPress={open}>
					<IconSettings />
				</Button>
				<Drawer
					isOpen={isOpen}
					onClose={close}
					size="2xl"
					radius="lg"
					hideCloseButton={true}
					classNames={{
						base: 'qwb-sheet md:m-3 sm:rounded-none md:rounded-lg',
						body: 'min-h-0 gap-0 overflow-y-auto px-4 py-4 sm:px-6',
					}}
				>
					<DrawerContent>
						<DrawerHeader className="qwb-sheet-header flex-col gap-3 px-4 sm:px-6">
							<div className="flex items-center justify-between gap-3">
								<h2 className="text-2xl font-semibold tracking-tight">Settings</h2>
								<Button
									className="qwb-glass-control"
									variant="flat"
									size="sm"
									startContent={<IconX size={16} aria-hidden={true} />}
									onPress={close}
								>
									Close
								</Button>
							</div>
							{!appSettingsOnly && (
								<Tabs
									aria-label="Settings section"
									fullWidth={true}
									color="primary"
									size="sm"
									classNames={{ tabList: 'qwb-control-group w-full gap-1', tab: 'min-h-9 w-full font-semibold' }}
									selectedKey={currentTab}
									onSelectionChange={setCurrentTab}
								>
									<Tab title="App" key="appSettings" />
									<Tab title="qBittorrent" key="qbittorrentSettings" />
								</Tabs>
							)}
						</DrawerHeader>
						<DrawerBody>
							{appSettingsOnly || currentTab === 'appSettings' ? (
								<ApplicationSettingsForm />
							) : (
								<ServerSettingsForm formRef={serverSettingsFormRef} />
							)}
						</DrawerBody>
						{!appSettingsOnly && currentTab === 'qbittorrentSettings' && (
							<DrawerFooter>
								<Button className="qwb-glass-control" variant="flat" onPress={close}>
									Cancel
								</Button>
								<Button color="primary" radius="full" onPress={handleSubmit} isLoading={isSetPreferencesLoading}>
									Save preferences
								</Button>
							</DrawerFooter>
						)}
					</DrawerContent>
				</Drawer>
			</>
		)
	}
)
