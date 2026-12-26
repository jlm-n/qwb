import { Button, Image } from '@heroui/react'
import { IconChevronDown, type TablerIcon } from '@tabler/icons-react'
import { type PointerEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'

const hoverCloseDelay = 150
const navigationLink =
	'group flex items-center gap-2.5 rounded-small px-3 py-1.5 hover:bg-default-100 focus-visible:outline focus-visible:outline-offset-[-2px] focus-visible:outline-focus aria-[current=page]:bg-primary-50 aria-[current=page]:text-primary'

interface NavigationGroup {
	label: string
	links: readonly { label: string; path: string; icon: TablerIcon }[]
}

export function PageNavigation({ groups }: { groups: readonly NavigationGroup[] }) {
	const { key: locationKey } = useLocation()
	const menuId = useId()
	const rootRef = useRef<HTMLDivElement>(null)
	const triggerRef = useRef<HTMLButtonElement>(null)
	const menuRef = useRef<HTMLElement>(null)
	const closeTimer = useRef<ReturnType<typeof setTimeout>>()
	const [disclosure, setDisclosure] = useState<{ locationKey: string; mode: 'hover' | 'pinned' } | null>(null)
	const mode = disclosure?.locationKey === locationKey ? disclosure.mode : null

	const cancelHoverClose = useCallback(() => {
		clearTimeout(closeTimer.current)
		closeTimer.current = undefined
	}, [])

	const close = useCallback(() => {
		cancelHoverClose()
		setDisclosure(null)
	}, [cancelHoverClose])

	useEffect(() => cancelHoverClose, [cancelHoverClose])

	useEffect(() => {
		if (disclosure && disclosure.locationKey !== locationKey) {
			close()
		}
	}, [close, disclosure, locationKey])

	useEffect(() => {
		if (!mode) {
			return
		}

		function onOutsidePointer(event: globalThis.PointerEvent) {
			if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
				close()
			}
		}

		function onEscape(event: KeyboardEvent) {
			if (event.key !== 'Escape') {
				return
			}
			if (rootRef.current?.contains(document.activeElement)) {
				event.preventDefault()
				triggerRef.current?.focus()
			}
			close()
		}

		document.addEventListener('pointerdown', onOutsidePointer)
		document.addEventListener('keydown', onEscape)
		return () => {
			document.removeEventListener('pointerdown', onOutsidePointer)
			document.removeEventListener('keydown', onEscape)
		}
	}, [close, mode])

	function enter(event: PointerEvent) {
		if (event.pointerType === 'mouse') {
			cancelHoverClose()
			setDisclosure((current) => (current?.locationKey === locationKey ? current : { locationKey, mode: 'hover' }))
		}
	}

	function leave(event: PointerEvent) {
		if (event.pointerType === 'mouse' && mode === 'hover') {
			cancelHoverClose()
			closeTimer.current = setTimeout(() => {
				if (!menuRef.current?.contains(document.activeElement)) {
					close()
				}
			}, hoverCloseDelay)
		}
	}

	function toggle() {
		cancelHoverClose()
		setDisclosure((current) =>
			current?.locationKey === locationKey && current.mode === 'pinned' ? null : { locationKey, mode: 'pinned' }
		)
	}

	return (
		<div
			ref={rootRef}
			className="relative shrink-0"
			onPointerEnter={enter}
			onPointerLeave={leave}
			onBlur={(event) => {
				if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
					close()
				}
			}}
		>
			<Button
				ref={triggerRef}
				aria-label="QWB navigation"
				aria-expanded={mode !== null}
				aria-controls={menuId}
				className="h-10 min-w-0 gap-1 border border-divider bg-content1 px-2 text-foreground hover:bg-default-100 aria-[expanded=true]:border-primary"
				type="button"
				variant="light"
				onPress={toggle}
			>
				<Image
					alt=""
					src={`${import.meta.env.BASE_URL}qwb-icon.png`}
					width={26}
					height={26}
					radius="none"
					removeWrapper={true}
					disableSkeleton={true}
				/>
				<span className="text-small font-semibold leading-none">QWB</span>
				<IconChevronDown className="size-3.5 text-default-600" aria-hidden={true} />
			</Button>
			<nav
				ref={menuRef}
				id={menuId}
				aria-label="QWB views"
				hidden={mode === null}
				className="absolute left-0 top-full z-50 min-w-52 pt-1 text-small"
			>
				<div className="max-h-[calc(100dvh-4rem)] divide-y divide-divider overflow-y-auto rounded-medium border border-divider bg-content1 px-1 shadow-medium">
					{groups.map(({ label, links }, index) => (
						<section key={label} aria-labelledby={`${menuId}-group-${index}`} className="py-1">
							<h2 id={`${menuId}-group-${index}`} className="px-3 py-1 text-tiny font-semibold text-default-600">
								{label}
							</h2>
							<ul>
								{links.map(({ label, path, icon: Icon }) => (
									<li key={path}>
										<NavLink end={path === '/'} to={path} className={navigationLink} onClick={close}>
											<Icon
												aria-hidden={true}
												stroke={1.75}
												className="size-4 shrink-0 text-default-600 group-aria-[current=page]:text-primary"
											/>
											{label}
										</NavLink>
									</li>
								))}
							</ul>
						</section>
					))}
				</div>
			</nav>
		</div>
	)
}
