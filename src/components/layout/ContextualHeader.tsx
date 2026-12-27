import { IconArrowLeft } from '@tabler/icons-react'
import { type ReactNode, createContext, useContext, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'

interface ContextualHeaderState {
	mobileToolbar: HTMLElement | null
	setArtworkHue: (hue: number | undefined) => void
}

export const ContextualHeaderContext = createContext<ContextualHeaderState | null>(null)

export function useHasContextualHeader() {
	return Boolean(useContext(ContextualHeaderContext)?.mobileToolbar)
}

export function useShellArtwork(hue: number | undefined) {
	const setArtworkHue = useContext(ContextualHeaderContext)?.setArtworkHue
	useLayoutEffect(() => {
		if (!setArtworkHue || hue === undefined) {
			return
		}
		setArtworkHue(hue)
		return () => setArtworkHue(undefined)
	}, [setArtworkHue, hue])
}

export function ContextualHeader({
	title,
	backTo,
	backLabel,
	actions,
}: {
	title: string
	backTo: string
	backLabel: string
	actions?: ReactNode
}) {
	const target = useContext(ContextualHeaderContext)?.mobileToolbar
	return target
		? createPortal(
				<div className="qwb-contextual-toolbar">
					<Link className="qwb-glass-control qwb-shell-icon" to={backTo} aria-label={backLabel}>
						<IconArrowLeft size={20} aria-hidden={true} />
					</Link>
					<span className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>
						{title}
					</span>
					{actions}
				</div>,
				target
			)
		: null
}
