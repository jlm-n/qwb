import { useLibraryTablePreference } from '@/hooks/useLibraryTablePreference'
import type { MediaKind } from '@/types/library-media'
import { Button, ButtonGroup, Card, Link as HeroLink } from '@heroui/react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { MediaPoster } from './MediaPoster.tsx'
import { useCollectionListLayout } from './MediaTable.tsx'

export type LibraryPresentation = 'table' | 'posters'

function isPresentation(value: unknown): value is LibraryPresentation {
	return value === 'table' || value === 'posters'
}

export function useLibraryPresentation(tableId: string) {
	return useLibraryTablePreference<LibraryPresentation>(tableId, 'presentation', 'table', isPresentation)
}

export function LibraryPresentationSwitch({
	value,
	onChange,
}: { value: LibraryPresentation; onChange: (value: LibraryPresentation) => void }) {
	const compact = useCollectionListLayout()
	return (
		<ButtonGroup aria-label="Presentation" size="sm" variant="light" className="qwb-glass-control">
			<Button
				aria-pressed={value === 'table'}
				className="max-sm:min-h-11"
				color={value === 'table' ? 'primary' : 'default'}
				variant={value === 'table' ? 'flat' : 'light'}
				onPress={() => onChange('table')}
			>
				{compact ? 'List' : 'Table'}
			</Button>
			<Button
				aria-pressed={value === 'posters'}
				className="max-sm:min-h-11"
				color={value === 'posters' ? 'primary' : 'default'}
				variant={value === 'posters' ? 'flat' : 'light'}
				onPress={() => onChange('posters')}
			>
				Posters
			</Button>
		</ButtonGroup>
	)
}

export function LibraryPosterCard({
	kind,
	title,
	posterUrl,
	artwork,
	to,
	href,
	subtitle,
	children,
	actions,
}: {
	kind: MediaKind
	title: string
	posterUrl?: string | null
	artwork?: ReactNode
	to?: string
	href?: string
	subtitle?: ReactNode
	children?: ReactNode
	actions?: ReactNode
}) {
	const heading = (
		<>
			{artwork ?? <MediaPoster kind={kind} url={posterUrl} size="tile" />}
			<h2 className="px-3 pt-2 text-small font-semibold [overflow-wrap:anywhere]">{title}</h2>
		</>
	)
	const linkClass =
		'block text-foreground hover:text-primary focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-primary'

	return (
		<Card as="article" shadow="none" className="qwb-content-card h-full min-w-0 overflow-hidden">
			{to ? (
				<Link to={to} className={linkClass}>
					{heading}
				</Link>
			) : href ? (
				<HeroLink href={href} isExternal={true} color="foreground" className={linkClass}>
					{heading}
				</HeroLink>
			) : (
				heading
			)}
			<div className="flex flex-1 flex-col gap-2 px-3 pb-3 pt-1.5">
				{subtitle && <p className="text-tiny text-default-600">{subtitle}</p>}
				{children}
				{actions && <div className="mt-auto flex flex-wrap gap-1">{actions}</div>}
			</div>
		</Card>
	)
}
