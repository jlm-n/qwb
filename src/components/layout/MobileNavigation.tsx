import { MediaPoster } from '@/components/library/MediaPoster'
import { useMobileLayout } from '@/hooks/useMobileLayout'
import { IconActivity, IconBooks, IconChevronRight, IconDownload, IconLayoutGrid, IconSearch, IconTransfer } from '@tabler/icons-react'
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'

const collapseDepth = 88
const expandDepth = 24
const scrollDistance = 32
const sections = [
	{ path: '/library', name: 'Library', Icon: IconBooks },
	{ path: '/', name: 'Torrents', Icon: IconTransfer },
	{ path: '/activity', name: 'Activity', Icon: IconActivity },
] as const

export interface MobileNavigationTransfer {
	hash: string
	name: string
	progress: number
	downloadSpeed: number
	posterUrl?: string
}

function activeSection(pathname: string) {
	if (['/activity', '/monitoring', '/library/add-history'].includes(pathname)) {
		return '/activity'
	}
	if (pathname === '/library' || pathname.startsWith('/library/')) {
		return '/library'
	}
	return pathname === '/' ? '/' : undefined
}

interface DockScroll {
	viewport?: HTMLElement
	top: number
	height: number
	travel: number
}

function recordScroll(scroll: DockScroll, viewport: HTMLElement) {
	const top = Math.max(0, viewport.scrollTop)
	const height = viewport.clientHeight
	if (scroll.viewport !== viewport) {
		scroll.viewport = viewport
		scroll.top = 0
		scroll.height = height
		scroll.travel = 0
	}
	const delta = top - scroll.top
	scroll.top = top
	if (height !== scroll.height) {
		// Changing dock height can clamp the scroll position at the bottom of a list.
		scroll.height = height
		scroll.travel = 0
		return false
	}
	if (delta === 0) {
		return false
	}
	scroll.travel = Math.sign(delta) === Math.sign(scroll.travel) ? scroll.travel + delta : delta
	return true
}

function compactAfterScroll({ top, travel }: DockScroll) {
	if (top <= expandDepth || travel <= -scrollDistance) {
		return false
	}
	if (top >= collapseDepth && travel >= scrollDistance) {
		return true
	}
}

function MobileTransfer({ transfer }: { transfer: MobileNavigationTransfer }) {
	const percent = Number.isFinite(transfer.progress) ? Math.min(100, Math.max(0, Math.round(transfer.progress * 100))) : 0
	return (
		<Link
			className="qwb-mobile-transfer qwb-glass-control"
			to={{ pathname: '/', search: `?torrent=${encodeURIComponent(transfer.hash)}` }}
			title={transfer.name}
			aria-label={`Open transfer ${transfer.name}, ${percent}% downloaded`}
		>
			{transfer.posterUrl ? (
				<MediaPoster kind="show" url={transfer.posterUrl} className="qwb-mobile-transfer-art" />
			) : (
				<span className="qwb-mobile-transfer-art">
					<IconDownload aria-hidden={true} size={18} />
				</span>
			)}
			<span className="min-w-0 flex-1">
				<span className="block truncate text-small font-semibold leading-tight">{transfer.name}</span>
				<span className="block truncate text-tiny tabular-nums text-default-600">Downloading · {percent}%</span>
			</span>
			<span aria-hidden={true} className="qwb-mobile-transfer-track">
				<span style={{ width: `${percent}%` }} />
			</span>
			<IconChevronRight aria-hidden={true} size={15} className="qwb-mobile-transfer-chevron shrink-0 text-default-600" />
		</Link>
	)
}

export function MobileNavigation({
	mainRef,
	onSearch,
	searchOpen = false,
	transfer,
}: {
	mainRef: RefObject<HTMLElement>
	onSearch: (trigger: HTMLElement | null) => void
	searchOpen?: boolean
	transfer?: MobileNavigationTransfer
}) {
	const { key, pathname } = useLocation()
	const mobile = useMobileLayout()
	const active = activeSection(pathname)
	const section = sections.find(({ path }) => path === active)
	const ActiveIcon = section?.Icon ?? IconLayoutGrid
	const tabsId = useId()
	const navRef = useRef<HTMLElement>(null)
	const tabsRef = useRef<HTMLDivElement>(null)
	const restoreFocus = useRef(false)
	const scroll = useRef<DockScroll>({ top: 0, height: 0, travel: 0 })
	const [compactLocation, setCompactLocation] = useState<string>()
	const compact = compactLocation === key
	const compactVisible = compact && !searchOpen

	useEffect(() => {
		const main = mainRef.current
		if (!(main && mobile) || searchOpen) {
			return
		}
		scroll.current = { top: 0, height: 0, travel: 0 }

		function onScroll(event: Event) {
			const target = event.target
			if (
				!(target instanceof HTMLElement) ||
				target.closest('[role="dialog"], [role="menu"], [role="listbox"]') ||
				!recordScroll(scroll.current, target)
			) {
				return
			}
			if (navRef.current?.querySelector(':focus-visible')) {
				scroll.current.travel = 0
				return
			}
			const nextCompact = compactAfterScroll(scroll.current)
			if (nextCompact !== undefined) {
				setCompactLocation(nextCompact ? key : undefined)
			}
		}

		main.addEventListener('scroll', onScroll, { capture: true, passive: true })
		return () => main.removeEventListener('scroll', onScroll, true)
	}, [key, mainRef, mobile, searchOpen])

	useLayoutEffect(() => {
		if (!compact && restoreFocus.current) {
			restoreFocus.current = false
			const tabs = tabsRef.current
			const next = tabs?.querySelector<HTMLElement>('[aria-current="page"]') ?? tabs?.querySelector<HTMLElement>('a')
			next?.focus({ preventScroll: true })
		}
	}, [compact])

	if (!mobile) {
		return null
	}

	return (
		<nav ref={navRef} aria-label="Mobile navigation" className="qwb-mobile-navigation" data-compact={compactVisible || undefined}>
			{compact && (
				<button
					type="button"
					className="qwb-glass-control qwb-mobile-navigation-icon qwb-mobile-section-toggle"
					hidden={!compactVisible}
					aria-label={section ? `Show all sections, current section ${section.name}` : 'Show all sections'}
					aria-controls={tabsId}
					aria-expanded={false}
					onClick={(event) => {
						restoreFocus.current = event.detail === 0
						scroll.current.travel = 0
						setCompactLocation(undefined)
					}}
				>
					<ActiveIcon aria-hidden={true} size={21} />
				</button>
			)}
			{transfer && !searchOpen && <MobileTransfer transfer={transfer} />}
			<div className="qwb-glass-control qwb-mobile-tabs" id={tabsId} ref={tabsRef} hidden={compactVisible}>
				{sections.map(({ path, name, Icon }) => (
					<Link key={path} to={path} aria-current={active === path && !searchOpen ? 'page' : undefined}>
						<Icon aria-hidden={true} size={21} />
						<span>{name}</span>
					</Link>
				))}
				<button type="button" aria-expanded={searchOpen} onClick={(event) => onSearch(event.currentTarget)}>
					<IconSearch aria-hidden={true} size={21} />
					<span>Search</span>
				</button>
			</div>
			{compact && (
				<button
					type="button"
					className="qwb-glass-control qwb-mobile-navigation-icon qwb-mobile-compact-search"
					hidden={!compactVisible}
					aria-label="Search"
					aria-expanded={searchOpen}
					onClick={(event) => onSearch(event.currentTarget)}
				>
					<IconSearch aria-hidden={true} size={21} />
				</button>
			)}
		</nav>
	)
}
