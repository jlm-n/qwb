import { addDiscoverWatchlist, getDiscoverRegions, getLibraryDiscover } from '@/api/libraryDiscover'
import { LibraryTablePage } from '@/components/library/LibraryLayout'
import { MediaPoster } from '@/components/library/MediaPoster'
import { MediaError } from '@/components/library/mediaStatus'
import type {
	DiscoverCatalogItem,
	DiscoverFeed,
	DiscoverKind,
	DiscoverMembership,
	DiscoverPeriod,
	DiscoverRegionsResponse,
	DiscoverResponse,
} from '@/types/library-discover'
import { Alert, Button, Card, Chip, Link as HeroLink, Pagination, Select, SelectItem, Spinner } from '@heroui/react'
import { IconBookmarkPlus, IconExternalLink } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

const feeds = [
	{ id: 'trending', label: 'Trending' },
	{ id: 'streaming', label: 'Streaming' },
	{ id: 'on-tv', label: 'On TV' },
	{ id: 'rent', label: 'For Rent' },
] as const satisfies readonly Choice<DiscoverFeed>[]
const kinds = [
	{ id: 'movie', label: 'Movies' },
	{ id: 'show', label: 'TV Shows' },
] as const satisfies readonly Choice<DiscoverKind>[]
const periods = [
	{ id: 'day', label: '24 hours' },
	{ id: 'week', label: '7 days' },
] as const satisfies readonly Choice<DiscoverPeriod>[]
const positiveInteger = /^[1-9]\d*$/
const regionCode = /^[a-z]{2}$/i
const maxPage = 500
const compactPageWidth = 'max-md:w-7 max-md:min-w-7'

type Choice<Key extends string> = { id: Key; label: string }
type DiscoverSelection = { feed: DiscoverFeed; kind: DiscoverKind; period: DiscoverPeriod; page: number; region?: string }
type DiscoverResult = { key: string; revision: number } & ({ data: DiscoverResponse; error?: never } | { error: string; data?: never })
type WatchlistAction =
	| { status: 'pending' }
	| { status: 'failed'; error: string }
	| { status: 'saved'; membership: DiscoverMembership; revision: number }
type WatchlistActions = Partial<Record<string, WatchlistAction>>

function itemKey({ kind, id }: Pick<DiscoverCatalogItem, 'kind' | 'id'>) {
	return `${kind}:${id}`
}

function kindForFeed(feed: DiscoverFeed, kind: DiscoverKind) {
	if (feed === 'on-tv') {
		return 'show'
	}
	return feed === 'rent' ? 'movie' : kind
}

function usesRegion(feed: DiscoverFeed) {
	return feed === 'streaming' || feed === 'rent'
}

function readPage(value: string | null) {
	if (!(value && positiveInteger.test(value))) {
		return 1
	}
	const page = Number(value)
	return Number.isSafeInteger(page) ? Math.min(page, maxPage) : 1
}

function discoverParams({ feed, kind, period, page, region }: DiscoverSelection) {
	const params = new URLSearchParams({ feed, kind, period, page: String(page) })
	if (region) {
		params.set('region', region)
	}
	return params
}

function useDiscoverSelection() {
	const [params, setParams] = useSearchParams()
	const feed = feeds.find(({ id }) => id === params.get('feed'))?.id ?? 'trending'
	const kind = kindForFeed(feed, params.get('kind') === 'show' ? 'show' : 'movie')
	const period: DiscoverPeriod = params.get('period') === 'day' ? 'day' : 'week'
	const page = readPage(params.get('page'))
	const savedRegion = params.get('region')
	const region = savedRegion && regionCode.test(savedRegion) ? savedRegion.toUpperCase() : undefined

	function select(next: Partial<DiscoverSelection>) {
		const nextFeed = next.feed ?? feed
		const nextKind = kindForFeed(nextFeed, next.kind ?? kind)
		const nextPeriod = next.period ?? period
		const nextRegion = next.region ?? region
		const filterChanged = nextFeed !== feed || nextKind !== kind || nextPeriod !== period || nextRegion !== region
		const nextPage = next.page ?? (filterChanged ? 1 : page)
		if (filterChanged || nextPage !== page) {
			setParams(discoverParams({ feed: nextFeed, kind: nextKind, period: nextPeriod, page: nextPage, region: nextRegion }))
		}
	}

	return { feed, kind, period, page, region, select }
}

function useDiscover(query: string) {
	const [attempt, setAttempt] = useState(0)
	const [result, setResult] = useState<DiscoverResult>()
	const [watchlistActions, setWatchlistActions] = useState<WatchlistActions>({})
	const activeAdds = useRef(new Set<string>()).current
	const watchlistRevision = useRef(0)
	const key = `${query}:${attempt}`

	useEffect(() => {
		const controller = new AbortController()
		const revision = watchlistRevision.current
		getLibraryDiscover(query, controller.signal).then(
			(data) => {
				if (!controller.signal.aborted) {
					setResult({ key, revision, data })
				}
			},
			(error: unknown) => {
				if (!controller.signal.aborted) {
					setResult({ key, revision, error: error instanceof Error ? error.message : 'Could not load TMDB results.' })
				}
			}
		)
		return () => controller.abort()
	}, [key, query])

	async function addToWatchlist(item: DiscoverCatalogItem) {
		const key = itemKey(item)
		if (activeAdds.has(key)) {
			return
		}
		activeAdds.add(key)
		setWatchlistActions((current) => ({ ...current, [key]: { status: 'pending' } }))
		try {
			const { membership } = await addDiscoverWatchlist(item.kind, item.id)
			const revision = ++watchlistRevision.current
			setWatchlistActions((current) => ({ ...current, [key]: { status: 'saved', membership, revision } }))
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Could not add this title to the watchlist.'
			setWatchlistActions((current) => ({ ...current, [key]: { status: 'failed', error: message } }))
		} finally {
			activeAdds.delete(key)
		}
	}

	const current = result?.key === key ? result : undefined
	const data = current?.data
	const loadedRevision = current?.revision ?? 0
	// An in-flight feed request can predate an add. Let newer reads provide fresh status.
	const items = data?.items.map((item) => {
		const action = watchlistActions[itemKey(item)]
		return data.watchlistAvailable && action?.status === 'saved' && (!item.membership || action.revision > loadedRevision)
			? { ...item, membership: action.membership }
			: item
	})
	return {
		data: data && items ? { ...data, items } : undefined,
		error: current?.error,
		loading: current === undefined,
		retry: () => setAttempt((value) => value + 1),
		addToWatchlist,
		watchlistActions,
	}
}

function DiscoverChoices<Key extends string>({
	label,
	choices,
	value,
	onChange,
}: {
	label: string
	choices: readonly Choice<Key>[]
	value: Key
	onChange: (choice: Key) => void
}) {
	return (
		<fieldset className="qwb-discover-choices flex min-w-0 flex-wrap gap-2">
			<legend className="sr-only">{label}</legend>
			{choices.map(({ id, label }) => (
				<Button
					key={id}
					size="sm"
					className="qwb-collection-control min-w-0 px-2.5 sm:px-3"
					color={value === id ? 'primary' : 'default'}
					variant={value === id ? 'flat' : 'light'}
					aria-pressed={value === id}
					onPress={() => onChange(id)}
				>
					{label}
				</Button>
			))}
		</fieldset>
	)
}

function DiscoverRegion({ selected, onChange }: { selected?: string; onChange: (region: string) => void }) {
	const [result, setResult] = useState<{ attempt: number; options?: DiscoverRegionsResponse }>()
	const [attempt, setAttempt] = useState(0)
	useEffect(() => {
		const controller = new AbortController()
		getDiscoverRegions(controller.signal).then(
			(data) => {
				if (!controller.signal.aborted) {
					setResult({ attempt, options: data })
				}
			},
			() => {
				if (!controller.signal.aborted) {
					setResult({ attempt })
				}
			}
		)
		return () => controller.abort()
	}, [attempt])

	const options = result?.options
	const value = selected ?? options?.defaultRegion ?? ''
	const regions = options?.regions ?? []
	const regionChoices =
		value && !regions.some(({ code }) => code === value) ? [{ code: value, name: `Region ${value}` }, ...regions] : regions
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2">
			<Select
				aria-label="Region"
				placeholder="Region"
				size="sm"
				className="w-full max-w-52"
				classNames={{ trigger: 'qwb-glass-control max-sm:min-h-11', popoverContent: 'qwb-glass-menu' }}
				selectedKeys={value ? [value] : []}
				disallowEmptySelection={true}
				isDisabled={!options}
				items={regionChoices}
				onSelectionChange={(keys) => {
					const next = keys === 'all' ? undefined : keys.values().next().value
					if (typeof next === 'string') {
						onChange(next)
					}
				}}
			>
				{({ code, name }) => <SelectItem key={code}>{name}</SelectItem>}
			</Select>
			{result?.attempt === attempt && !options && (
				<Button size="sm" variant="flat" onPress={() => setAttempt((value) => value + 1)}>
					Retry regions
				</Button>
			)}
		</div>
	)
}

function DiscoverCard({
	item,
	watchlistAvailable,
	action,
	onAdd,
}: {
	item: DiscoverCatalogItem
	watchlistAvailable: boolean
	action?: WatchlistAction
	onAdd: (item: DiscoverCatalogItem) => void
}) {
	const { kind, title, year, posterUrl, tmdbUrl, membership } = item
	const libraryPath =
		membership?.libraryKey && `/library/${kind === 'movie' ? 'movies' : 'tv'}/${encodeURIComponent(membership.libraryKey)}`
	const canAdd = watchlistAvailable && !libraryPath && !membership?.watchlisted
	const linkClass = 'group block -outline-offset-2 focus-visible:outline focus-visible:outline-primary'
	const artwork = (
		<>
			<MediaPoster kind={kind} url={posterUrl} size="tile" className="rounded-medium" />
			<div className="qwb-discover-card-copy">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="break-words text-small font-semibold group-hover:text-primary">{title}</span>
					<span className="text-tiny text-default-600">
						{kind === 'movie' ? 'Movie' : 'TV show'}
						{year !== null && ` · ${year}`}
					</span>
				</div>
				{!libraryPath && (
					<IconExternalLink aria-hidden="true" size={14} className="mt-1 shrink-0 text-default-500 group-hover:text-primary" />
				)}
			</div>
		</>
	)

	return (
		<Card as="li" shadow="none" className="qwb-discover-card qwb-content-card min-w-0 overflow-hidden">
			{libraryPath ? (
				<Link to={libraryPath} aria-label={`Open ${title} in library`} className={linkClass}>
					{artwork}
				</Link>
			) : (
				<HeroLink href={tmdbUrl} isExternal={true} aria-label={`View ${title} on TMDB`} color="foreground" className={linkClass}>
					{artwork}
				</HeroLink>
			)}
			{(libraryPath || membership?.watchlisted || canAdd) && (
				<div className="flex flex-wrap items-center gap-1.5">
					{libraryPath && (
						<Chip size="sm" variant="flat" color="success">
							In library
						</Chip>
					)}
					{membership?.watchlisted && (
						<Chip size="sm" variant="flat" color="primary">
							On watchlist
						</Chip>
					)}
					{watchlistAvailable && membership === null && (
						<Chip size="sm" variant="flat">
							Status unavailable
						</Chip>
					)}
					{canAdd && (
						<Button
							size="sm"
							variant="flat"
							color="primary"
							className="max-sm:min-h-11"
							startContent={<IconBookmarkPlus aria-hidden={true} size={16} />}
							aria-label={`Add ${title} to watchlist`}
							isLoading={action?.status === 'pending'}
							onPress={() => onAdd(item)}
						>
							Add to watchlist
						</Button>
					)}
					{canAdd && action?.status === 'failed' && (
						<Alert
							color="danger"
							variant="flat"
							hideIcon={true}
							title={action.error}
							classNames={{ base: 'w-full p-2', title: 'break-words text-tiny' }}
						/>
					)}
				</div>
			)}
		</Card>
	)
}

function DiscoverCards({
	items,
	watchlistAvailable,
	watchlistActions,
	onAdd,
}: {
	items: DiscoverCatalogItem[]
	watchlistAvailable: boolean
	watchlistActions: WatchlistActions
	onAdd: (item: DiscoverCatalogItem) => void
}) {
	return (
		<ul
			aria-label="TMDB titles"
			className="grid grid-cols-2 items-start gap-3 p-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-9"
		>
			{items.map((item) => (
				<DiscoverCard
					item={item}
					watchlistAvailable={watchlistAvailable}
					action={watchlistActions[itemKey(item)]}
					onAdd={onAdd}
					key={itemKey(item)}
				/>
			))}
		</ul>
	)
}

function DiscoverResults({
	data,
	watchlistActions,
	onAdd,
}: {
	data: DiscoverResponse
	watchlistActions: WatchlistActions
	onAdd: (item: DiscoverCatalogItem) => void
}) {
	if (data.status === 'unconfigured') {
		return (
			<p className="rounded-medium bg-warning-50 px-3 py-2 text-small text-warning-700">
				Configure TMDB credentials on your QWB server to browse Discover.
			</p>
		)
	}
	if (data.items.length === 0) {
		return <p className="text-small text-default-600">No titles for this selection.</p>
	}
	return (
		<>
			{!data.watchlistAvailable && <p className="px-1 pb-1 text-small text-default-600">QWB watchlist is unavailable.</p>}
			<DiscoverCards
				items={data.items}
				watchlistAvailable={data.watchlistAvailable}
				watchlistActions={watchlistActions}
				onAdd={onAdd}
			/>
		</>
	)
}

export function LibraryDiscoverPage() {
	const { feed, kind, period, page, region, select } = useDiscoverSelection()
	const regional = usesRegion(feed)
	const queryKey = discoverParams({ feed, kind, period, page, region: regional ? region : undefined }).toString()
	const { data, error, loading, retry, addToWatchlist, watchlistActions } = useDiscover(queryKey)

	return (
		<LibraryTablePage
			title="Discover"
			label="Discover media"
			titleAction={
				regional ? (
					<DiscoverRegion selected={data?.region ?? region} onChange={(region) => select({ region })} />
				) : (
					<Chip size="sm" variant="flat">
						Global
					</Chip>
				)
			}
		>
			<div className="qwb-discover-controls flex shrink-0 flex-wrap items-center gap-2">
				<DiscoverChoices label="Feed" choices={feeds} value={feed} onChange={(feed) => select({ feed })} />
				{(feed === 'trending' || feed === 'streaming') && (
					<DiscoverChoices label="Media type" choices={kinds} value={kind} onChange={(kind) => select({ kind })} />
				)}
				{feed === 'trending' && (
					<DiscoverChoices label="Time period" choices={periods} value={period} onChange={(period) => select({ period })} />
				)}
			</div>
			{error && (
				<div className="flex flex-wrap items-center gap-2">
					<MediaError message={error} />
					<Button size="sm" variant="flat" onPress={retry}>
						Try again
					</Button>
				</div>
			)}
			{loading && <Spinner size="sm" aria-label="Loading Discover titles" className="self-center" />}
			<div key={queryKey} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				{data && <DiscoverResults data={data} watchlistActions={watchlistActions} onAdd={addToWatchlist} />}
			</div>
			{data?.status === 'ready' && data.totalPages > 1 && (
				<Pagination
					aria-label="Discover pages"
					className="self-center"
					classNames={{ item: compactPageWidth, prev: compactPageWidth, next: compactPageWidth, cursor: compactPageWidth }}
					isCompact={true}
					showControls={true}
					color="primary"
					page={data.page}
					total={data.totalPages}
					onChange={(page) => select({ page })}
				/>
			)}
		</LibraryTablePage>
	)
}
