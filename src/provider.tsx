import { SettingsProvider } from '@/contexts/SettingsProvider'
import { useSettings } from '@/hooks/useSettings'
import { HeroUIProvider } from '@heroui/system'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

function AppContent({ children }: { children: ReactNode }) {
	const navigate = useNavigate()
	const { theme } = useSettings()

	return (
		<HeroUIProvider navigate={navigate}>
			<main className={`${theme} text-foreground bg-background relative flex flex-col h-screen`}>{children}</main>
		</HeroUIProvider>
	)
}

export function Provider({ children }: { children: ReactNode }) {
	return (
		<SettingsProvider>
			<AppContent>{children}</AppContent>
		</SettingsProvider>
	)
}
