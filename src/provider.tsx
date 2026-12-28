import { SettingsProvider } from '@/contexts/SettingsProvider'
import { useKeyboardViewport } from '@/hooks/useKeyboardViewport'
import { useSettings } from '@/hooks/useSettings'
import { HeroUIProvider } from '@heroui/system'
import { type ReactNode, useLayoutEffect } from 'react'
import { useNavigate } from 'react-router-dom'

function AppContent({ children }: { children: ReactNode }) {
	const navigate = useNavigate()
	const { theme } = useSettings()
	useKeyboardViewport()

	useLayoutEffect(() => {
		const root = document.documentElement
		const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
		const applyTheme = () => {
			const dark = theme === 'dark' || (theme === 'system' && systemTheme.matches)
			root.classList.toggle('dark', dark)
			root.classList.toggle('light', !dark)
		}

		applyTheme()
		if (theme === 'system') {
			systemTheme.addEventListener('change', applyTheme)
		}
		return () => {
			systemTheme.removeEventListener('change', applyTheme)
			root.classList.remove('dark', 'light')
		}
	}, [theme])

	return (
		<HeroUIProvider navigate={navigate}>
			<div data-app-shell="" className="text-foreground bg-background relative flex flex-col h-screen">
				{children}
			</div>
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
