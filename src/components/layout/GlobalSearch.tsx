import { searchQwb } from '@/api/globalSearch'
import { QBittorrentStateIcon } from '@/components/icons/QBittorrentStateIcon'
import { MediaPoster } from '@/components/library/MediaPoster'
import { formatAirDate } from '@/components/library/mediaDates'
import { torrentStatusLabel } from '@/components/torrentTable/torrentStatus'
import { episodeOverviewPath } from '@/lib/mediaLinks'
import { torrentDetailsPath } from '@/lib/torrentLinks'
import type { GlobalSearchGroup, GlobalSearchResponse, GlobalSearchResult } from '@/types/global-search'
import { Button, Input, Kbd, Spinner } from '@heroui/react'
import { IconArrowLeft, IconChevronRight, IconExchange, IconMovie, IconSearch, IconX } from '@tabler/icons-react'
import prettyBytes from 'pretty-bytes'
import { type KeyboardEvent, type RefObject, forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'

const groupNames = { movie: 'Movies', show: 'TV Shows', episode: 'Episodes', torrent: 'Torrents' }
const sourceNames = { library: 'Library', torrents: 'qBittorrent' }
const maxQueryLength = 200
const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
const resultOption = { role: 'option', type: 'button', tabIndex: -1 } as const
const navigationKeys: Record<string, number | undefined> = { ArrowDown: 1, ArrowUp: -1 }
const searchScopes = [
	['all', 'All'],
	['media', 'Media'],
	['torrents', 'Torrents'],
] as const
type SearchScope = (typeof searchScopes)[number][0]
type SearchState = { query: string; data?: GlobalSearchResponse; error?: string }
type SearchSource = keyof typeof sourceNames

export interface GlobalSearchHandle {
	show: (trigger?: HTMLElement | null) => void
}

function inScope(kind: SearchSource, scope: SearchScope) {
	return scope === 'all' || (kind === 'torrents' ? scope === 'torrents' : scope === 'media')
}

function isSearchShortcut(event: globalThis.KeyboardEvent) {
	return event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
}

function resultPath(result: GlobalSearchResult, torrentSearch: string | undefined) {
	if (result.kind === 'episode') {
		return episodeOverviewPath(result.showKey, result.episodeId)
	}
	if (result.kind === 'torrent') {
		return torrentDetailsPath(result.hash, torrentSearch)
	}
	if ('watchlistId' in result) {
		return `/library/watchlist?${new URLSearchParams({ movie: String(result.watchlistId) })}`
	}
	const section = result.kind === 'movie' ? 'movies' : 'tv'
	return `/library/${section}/${encodeURIComponent(result.key)}`
}

function resultDetails(result: GlobalSearchResult) {
	if (result.kind === 'episode') {
		const code = `S${String(result.season).padStart(2, '0')}E${String(result.number).padStart(2, '0')}`
		return [result.showTitle, code, result.airDate && formatAirDate(result.airDate)].filter(Boolean).join(' · ')
	}
	if (result.kind === 'torrent') {
		return [result.state && torrentStatusLabel(result.state), result.size === null ? null : prettyBytes(result.size)]
			.filter(Boolean)
			.join(' · ')
	}
	if ('watchlistId' in result) {
		return [result.year, 'Watchlist'].filter(Boolean).join(' · ')
	}
	return result.year === null ? null : String(result.year)
}

function useGlobalSearch(query: string | null) {
	const [state, setState] = useState<SearchState>()
	useEffect(() => {
		if (!query) {
			return
		}
		const controller = new AbortController()
		const timer = window.setTimeout(async () => {
			try {
				const data = await searchQwb(query, controller.signal)
				if (!controller.signal.aborted) {
					setState({ query, data })
				}
			} catch (error) {
				if (!controller.signal.aborted) {
					setState({ query, error: error instanceof Error ? error.message : 'Search is temporarily unavailable.' })
				}
			}
		}, 200)
		return () => {
			window.clearTimeout(timer)
			controller.abort()
		}
	}, [query])
	return state?.query === query ? state : undefined
}

function ResultIcon({ result }: { result: GlobalSearchResult }) {
	if (result.kind === 'movie' || result.kind === 'show' || (result.kind === 'episode' && result.posterUrl)) {
		return (
			<MediaPoster kind={result.kind === 'movie' ? 'movie' : 'show'} url={result.posterUrl} className="qwb-search-poster !h-9 !w-6" />
		)
	}
	return (
		<span
			aria-hidden={true}
			className="grid size-8 shrink-0 place-items-center rounded-small bg-default-100 text-default-600 [&>svg]:size-4"
		>
			{result.kind === 'torrent' ? result.state ? <QBittorrentStateIcon state={result.state} /> : <IconExchange /> : <IconMovie />}
		</span>
	)
}

function SearchResults({
	groups,
	paths,
	listId,
	activeId,
	keyboardActive,
	pending,
	onSelect,
}: {
	groups: GlobalSearchGroup[]
	paths: string[]
	listId: string
	activeId: string | undefined
	keyboardActive: boolean
	pending: boolean
	onSelect: (path: string) => void
}) {
	let offset = 0
	return (
		// biome-ignore lint/a11y/useSemanticElements: The combobox controls a rich results list while keeping input focus.
		<div id={listId} role="listbox" tabIndex={-1} aria-label="Search results" aria-busy={pending} className="min-h-0 overflow-y-auto">
			{groups.map(({ kind, results, total }) => {
				const start = offset
				offset += results.length
				return (
					<fieldset
						key={kind}
						aria-label={groupNames[kind]}
						className="qwb-search-result-group min-w-0 border-b border-divider p-1.5 last:border-0"
					>
						<div
							aria-hidden={true}
							className="qwb-search-result-group-heading flex justify-between gap-2 px-2 py-1 text-tiny font-semibold text-default-600"
						>
							<span>{groupNames[kind]}</span>
							<span className="qwb-search-result-count">
								{total > results.length ? `${results.length} of ${total.toLocaleString()}` : total.toLocaleString()}
							</span>
						</div>
						{results.map((result, index) => {
							const path = paths[start + index]
							const option = `${listId}-${start + index}`
							return (
								<Button
									key={path}
									id={option}
									{...resultOption}
									aria-selected={option === activeId}
									data-keyboard-active={keyboardActive && option === activeId ? '' : undefined}
									variant="light"
									radius="sm"
									preventFocusOnPress={true}
									className="qwb-search-option h-auto w-full min-w-0 justify-start gap-2 px-2 py-1.5 text-left aria-selected:bg-primary-50"
									onPress={() => onSelect(path)}
								>
									<ResultIcon result={result} />
									<span className="min-w-0 flex-1">
										<span className="block truncate text-small font-semibold">{result.title}</span>
										<span className="block truncate text-tiny text-default-600">{resultDetails(result)}</span>
									</span>
									<IconChevronRight aria-hidden={true} className="size-4 shrink-0 text-default-500" />
								</Button>
							)
						})}
					</fieldset>
				)
			})}
		</div>
	)
}

function SearchFeedback({
	query,
	state,
	count,
	scope,
}: { query: string; state: SearchState | undefined; count: number; scope: SearchScope }) {
	const relevantSources = scope === 'all' ? 2 : 1
	const unavailable = state?.data?.unavailable.filter((source) => inScope(source, scope)) ?? []
	const fullResults = count > 0 && unavailable.length === 0
	return (
		<output className={fullResults ? 'sr-only' : 'block shrink-0 px-3 py-2 text-small text-default-600'}>
			{!query && 'Search movies, TV shows, episodes, and torrents. Try an episode code like S02E03.'}
			{query && !state && <Spinner size="sm" label="Searching QWB" classNames={{ base: 'flex-row', label: 'm-0 text-small' }} />}
			{state?.error}
			{state?.data && count === 0 && unavailable.length < relevantSources && 'No matching results.'}
			{unavailable.length > 0 && (
				<span className="block">Search unavailable for {unavailable.map((source) => sourceNames[source]).join(' and ')}.</span>
			)}
			{fullResults && `${count} results shown.`}
		</output>
	)
}

function SearchScopes({
	mobile,
	scope,
	onChange,
}: {
	mobile: boolean
	scope: SearchScope
	onChange: (scope: SearchScope) => void
}) {
	return (
		<fieldset
			aria-label="Search scope"
			className={`qwb-search-scope flex shrink-0 gap-1 ${mobile ? 'qwb-glass-control' : 'border-b border-divider p-2'}`}
		>
			{searchScopes.map(([key, label]) => (
				<Button
					key={key}
					size="sm"
					radius="full"
					variant={scope === key ? 'flat' : 'light'}
					color={scope === key ? 'primary' : 'default'}
					aria-pressed={scope === key}
					className="max-sm:min-h-11"
					onPress={() => onChange(key)}
				>
					{label}
				</Button>
			))}
		</fieldset>
	)
}

function activeSearchResult(paths: string[], choice: number, listId: string) {
	const active = Math.min(choice, Math.max(0, paths.length - 1))
	return { active, activeId: paths.length > 0 ? `${listId}-${active}` : undefined }
}

function useMobileSearchViewport(panel: RefObject<HTMLDivElement>, active: boolean) {
	useEffect(() => {
		const viewport = window.visualViewport
		const results = panel.current
		if (!(active && viewport && results)) {
			return
		}
		const fitToViewport = () => {
			const bottom = viewport.offsetTop + viewport.height
			const available = Math.max(0, bottom - results.getBoundingClientRect().top - 8)
			results.style.setProperty('--qwb-search-available-height', `${available}px`)
		}
		fitToViewport()
		viewport.addEventListener('resize', fitToViewport)
		viewport.addEventListener('scroll', fitToViewport)
		return () => {
			viewport.removeEventListener('resize', fitToViewport)
			viewport.removeEventListener('scroll', fitToViewport)
			results.style.removeProperty('--qwb-search-available-height')
		}
	}, [active, panel])
}

export const GlobalSearch = forwardRef<GlobalSearchHandle, { mobile?: boolean; onOpenChange?: (open: boolean) => void }>(
	function GlobalSearch({ mobile = false, onOpenChange }, ref) {
		const navigate = useNavigate()
		const { key: locationKey, pathname, search } = useLocation()
		const root = useRef<HTMLDivElement>(null)
		const panel = useRef<HTMLDivElement>(null)
		const input = useRef<HTMLInputElement>(null)
		const returnFocus = useRef<HTMLElement | null>(null)
		const previousLocation = useRef(locationKey)
		const listId = useId()
		const [value, setValue] = useState('')
		const [open, setOpen] = useState(false)
		const [choice, setChoice] = useState(0)
		const [scope, setScope] = useState<SearchScope>('all')
		const [keyboardActive, setKeyboardActive] = useState(false)
		const showSearchPage = mobile && open
		useMobileSearchViewport(panel, showSearchPage)
		const query = value.trim()
		const state = useGlobalSearch(open ? query : null)
		const groups = (state?.data?.groups ?? []).filter(({ kind }) => inScope(kind === 'torrent' ? 'torrents' : 'library', scope))
		const torrentSearch = pathname === '/' ? search : undefined
		const paths = groups.flatMap(({ results }) => results.map((result) => resultPath(result, torrentSearch)))
		const { active, activeId } = activeSearchResult(paths, choice, listId)
		const pending = Boolean(query && !state)

		const show = useCallback(
			(trigger?: HTMLElement | null) => {
				returnFocus.current = trigger ?? null
				if (mobile) {
					flushSync(() => {
						setOpen(true)
						onOpenChange?.(true)
					})
				} else {
					setOpen(true)
				}
				input.current?.focus()
				input.current?.select()
			},
			[mobile, onOpenChange]
		)

		useImperativeHandle(ref, () => ({ show }), [show])
		useEffect(() => onOpenChange?.(open), [onOpenChange, open])

		useEffect(() => {
			if (previousLocation.current === locationKey) {
				return
			}
			previousLocation.current = locationKey
			setOpen(false)
			setValue('')
			setChoice(0)
			setKeyboardActive(false)
		}, [locationKey])

		useEffect(() => {
			function focusSearch(event: globalThis.KeyboardEvent) {
				if (!isSearchShortcut(event)) {
					return
				}
				const target = event.target instanceof HTMLElement ? event.target : null
				const insideSearch = root.current?.contains(target)
				const dialog = target?.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
				if (dialog || (!insideSearch && target?.closest(editable))) {
					return
				}
				event.preventDefault()
				show(insideSearch ? undefined : target)
			}
			document.addEventListener('keydown', focusSearch)
			return () => document.removeEventListener('keydown', focusSearch)
		}, [show])

		useEffect(() => {
			if (!open || mobile) {
				return
			}
			function closeOnOutsidePointer(event: PointerEvent) {
				if (event.target instanceof Node && !root.current?.contains(event.target)) {
					setOpen(false)
				}
			}
			document.addEventListener('pointerdown', closeOnOutsidePointer)
			return () => document.removeEventListener('pointerdown', closeOnOutsidePointer)
		}, [mobile, open])

		useEffect(() => {
			if (open && activeId && (!mobile || keyboardActive)) {
				document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
			}
		}, [activeId, keyboardActive, mobile, open])

		function goTo(path: string) {
			returnFocus.current = null
			setOpen(false)
			setValue('')
			setChoice(0)
			input.current?.blur()
			navigate(path)
		}

		function dismiss() {
			if (mobile) {
				flushSync(() => {
					setOpen(false)
					onOpenChange?.(false)
				})
				input.current?.blur()
				const target = returnFocus.current
				returnFocus.current = null
				if (target?.isConnected) {
					target.focus({ preventScroll: true })
				}
			} else {
				setOpen(false)
			}
		}

		function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
			if (event.nativeEvent.isComposing) {
				return
			}
			if (event.key === 'Escape' && open) {
				event.preventDefault()
				event.stopPropagation()
				dismiss()
				return
			}
			const direction = navigationKeys[event.key]
			if (direction) {
				event.preventDefault()
				setOpen(true)
				setKeyboardActive(true)
				const count = Math.max(1, paths.length)
				setChoice(open ? (active + count + direction) % count : 0)
				return
			}
			if (event.key === 'Enter' && open && paths[active]) {
				event.preventDefault()
				goTo(paths[active])
			}
		}

		return (
			<div
				ref={root}
				className="qwb-global-search min-w-0 flex-1 sm:relative"
				data-search-page={showSearchPage ? '' : undefined}
				hidden={mobile && !open}
				onBlur={(event) => {
					if (!(mobile || event.currentTarget.contains(event.relatedTarget))) {
						setOpen(false)
					}
				}}
			>
				{mobile && <h1 className="qwb-page-title">Search</h1>}
				<div className="flex items-center gap-2">
					{mobile && (
						<Button
							type="button"
							aria-label="Close global search"
							isIconOnly={true}
							className="qwb-glass-control qwb-shell-icon shrink-0"
							onPress={dismiss}
						>
							<IconArrowLeft size={18} aria-hidden={true} />
						</Button>
					)}
					<Input
						ref={input}
						type="text"
						role="combobox"
						aria-label="Search QWB"
						aria-keyshortcuts="Control+K Meta+K"
						aria-autocomplete="list"
						aria-expanded={open}
						aria-controls={open ? listId : undefined}
						aria-activedescendant={open ? activeId : undefined}
						autoComplete="off"
						classNames={{
							inputWrapper: 'qwb-glass-control h-10 px-2.5',
							input: 'text-base text-foreground placeholder:text-default-600 sm:text-small',
						}}
						startContent={<IconSearch aria-hidden={true} className="size-4 shrink-0 text-default-600" />}
						endContent={
							value ? (
								<Button
									type="button"
									aria-label="Clear global search"
									size="sm"
									radius="sm"
									variant="light"
									isIconOnly={true}
									className="-mr-1 shrink-0 text-default-600"
									onPress={() => {
										setValue('')
										setChoice(0)
										input.current?.focus()
									}}
								>
									<IconX aria-hidden={true} size={16} />
								</Button>
							) : (
								<Kbd className="hidden shrink-0 rounded-small border border-divider bg-content1 px-1 text-tiny text-default-600 shadow-none sm:inline-flex">
									{navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K'}
								</Kbd>
							)
						}
						maxLength={maxQueryLength}
						placeholder="Search QWB"
						value={value}
						onFocus={() => setOpen(true)}
						onClick={() => setOpen(true)}
						onValueChange={(next) => {
							setValue(next)
							setChoice(0)
							setKeyboardActive(false)
							setOpen(true)
						}}
						onKeyDown={onKeyDown}
					/>
				</div>
				{open && (
					<div
						ref={panel}
						className="qwb-glass-menu qwb-global-search-results absolute inset-x-3 top-full z-50 mt-1 flex flex-col overflow-hidden sm:left-auto sm:right-0 sm:w-[min(34rem,90vw)]"
					>
						<SearchScopes
							mobile={mobile}
							scope={scope}
							onChange={(next) => {
								setScope(next)
								setChoice(0)
								setKeyboardActive(false)
							}}
						/>
						<SearchResults
							groups={groups}
							paths={paths}
							listId={listId}
							activeId={activeId}
							keyboardActive={keyboardActive}
							pending={pending}
							onSelect={goTo}
						/>
						<SearchFeedback query={query} state={state} count={paths.length} scope={scope} />
					</div>
				)}
			</div>
		)
	}
)
