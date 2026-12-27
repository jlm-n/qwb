import { ContextualHeaderContext } from '@/components/layout/ContextualHeader'
import { GlobalSearch, type GlobalSearchHandle } from '@/components/layout/GlobalSearch'
import { MobileNavigation } from '@/components/layout/MobileNavigation'
import { PageNavigation } from '@/components/layout/PageNavigation'
import { AppAndServerSettingsButton } from '@/components/torrentTable/top/AppAndServerSettingsButton'
import { useMobileLayout } from '@/hooks/useMobileLayout'
import { type TransferActivityState, useTransferActivity } from '@/hooks/useTransferActivity'
import type { LibraryStatus } from '@/types/library-inventory'
import { Alert, Button, Spinner } from '@heroui/react'
import {
	IconActivity,
	IconBookmark,
	IconBooks,
	IconBrandYoutube,
	IconCalendar,
	IconCompass,
	IconDeviceTv,
	IconFolders,
	IconHistory,
	IconInfoCircle,
	IconMovie,
	IconTransfer,
	IconUserCircle,
} from '@tabler/icons-react'
import { type CSSProperties, type ReactNode, type RefObject, useRef, useState } from 'react'
import { Link, Outlet, matchPath, useLocation, useOutletContext } from 'react-router-dom'
import { LibraryRefreshControls, LibraryRefreshIndicators } from './LibraryRefreshControls.tsx'
import { useLibraryConnection } from './useLibraryConnection.ts'

const discoverSection = { label: 'Discover', path: '/library/discover', icon: IconCompass }
const youtubeSection = { label: 'YouTube', path: '/library/youtube', icon: IconBrandYoutube }
const librarySections = [
	{ label: 'Files', path: '/library/files', icon: IconFolders },
	{ label: 'TV Shows', path: '/library/tv', icon: IconDeviceTv },
	{ label: 'Movies', path: '/library/movies', icon: IconMovie },
	{ label: 'Calendar', path: '/library/calendar', icon: IconCalendar },
	discoverSection,
	{ label: 'Watchlist', path: '/library/watchlist', icon: IconBookmark },
	youtubeSection,
]
const addHistorySection = { label: 'Add history', path: '/library/add-history', icon: IconHistory }
const libraryViews = [...librarySections, addHistorySection]
const torrentSection = { label: 'Torrents', path: '/', icon: IconTransfer }
const monitoringSection = { label: 'Monitoring', path: '/monitoring', icon: IconActivity }
const activitySection = { label: 'Activity', path: '/activity', icon: IconActivity }
const librarySection = { label: 'Library', path: '/library', icon: IconBooks }
const aboutSection = { label: 'About', path: '/about', icon: IconInfoCircle }
const accountSection = { label: 'Account', path: '/account', icon: IconUserCircle }
const trailingSlashes = /\/+$/

interface LibraryCapabilities {
	status?: LibraryStatus
	sharedClient: boolean
	trackers: boolean
	tmdb: boolean
	tvdb: boolean
}

interface LibraryOutletContext extends LibraryCapabilities {
	revision: number
	activity: TransferActivityState
}

const unavailableCapabilities: LibraryCapabilities = { sharedClient: false, trackers: false, tmdb: false, tvdb: false }

function LibraryHeader({
	libraryAvailable,
	isTorrentPage,
	refreshMenu,
	search,
	searchOpen,
	onSearchOpenChange,
	mobile,
	section,
	title,
	mobileToolbarRef,
}: {
	libraryAvailable: boolean
	isTorrentPage: boolean
	refreshMenu?: ReactNode
	search: RefObject<GlobalSearchHandle>
	searchOpen: boolean
	onSearchOpenChange: (open: boolean) => void
	mobile: boolean
	section?: string
	title?: string
	mobileToolbarRef: (element: HTMLDivElement | null) => void
}) {
	const groups = [
		{
			label: 'qBittorrent',
			links: libraryAvailable
				? [torrentSection, activitySection, monitoringSection, addHistorySection]
				: [torrentSection, activitySection, monitoringSection],
		},
		{
			label: 'Media library',
			links: libraryAvailable ? [librarySection, ...librarySections] : [librarySection, discoverSection, youtubeSection],
		},
		{ label: 'QWB', links: [accountSection, aboutSection] },
	]
	return (
		<header
			className="qwb-shell-bar relative z-30 min-w-0 border-b border-divider text-small"
			data-mobile-search={mobile && searchOpen ? '' : undefined}
		>
			<div className="qwb-shell-leading">
				<PageNavigation groups={groups} />
				{title && <span className="qwb-shell-title truncate">{title}</span>}
			</div>
			<nav aria-label="Primary sections" className="qwb-glass-control qwb-primary-navigation">
				{[librarySection, torrentSection, activitySection].map(({ path, label, icon: Icon }) => (
					<Link key={path} to={path} aria-current={section === label ? 'page' : undefined}>
						<Icon size={16} aria-hidden={true} />
						{label}
					</Link>
				))}
			</nav>
			<GlobalSearch ref={search} mobile={mobile} onOpenChange={onSearchOpenChange} />
			{(refreshMenu || isTorrentPage) && (
				<div className="qwb-shell-trailing flex shrink-0 items-center gap-2">
					{refreshMenu}
					{isTorrentPage && <AppAndServerSettingsButton className="qwb-glass-control qwb-shell-settings shrink-0" />}
				</div>
			)}
			{mobile && <div ref={mobileToolbarRef} className="qwb-shell-context" />}
		</header>
	)
}

function getCapabilities(status: LibraryStatus | undefined): LibraryCapabilities {
	return {
		status,
		sharedClient: Boolean(status),
		trackers: status?.trackerSearchAvailable ?? status?.crossSeedAvailable ?? false,
		tmdb: status?.providers?.tmdb ?? false,
		tvdb: status?.providers?.tvdb ?? false,
	}
}

const detailTitles = [
	['/library/tv/:key/episodes/:episodeId', 'Episode'],
	['/library/tv/:key', 'TV show detail'],
	['/library/movies/:key', 'Movie detail'],
	['/library/youtube/:id', 'YouTube source'],
	['/library/to-acquire', 'To acquire'],
] as const
const titledViews = [...libraryViews, librarySection, torrentSection, monitoringSection, activitySection, aboutSection, accountSection]

function getPageLayout(pathname: string) {
	const path = pathname.replace(trailingSlashes, '').toLowerCase() || '/'
	const isLibraryPage = Boolean(matchPath('/library/*', path))
	const independentLibraryViews = [discoverSection.path, '/library/trending', '/library/youtube/*']
	const isActivityPage = path === activitySection.path
	const isTorrentPage = path === torrentSection.path
	const isLibraryHome = path === librarySection.path || path === '/library/to-acquire'
	const isLibraryTablePage = libraryViews.some((view) => view.path === path)
	const section = isTorrentPage
		? torrentSection.label
		: [activitySection.path, monitoringSection.path, addHistorySection.path].includes(path)
			? activitySection.label
			: isLibraryPage
				? librarySection.label
				: undefined
	return {
		isActivityPage,
		isTorrentPage,
		isLibraryHome,
		isLibraryTablePage,
		contentClass: `min-h-0 min-w-0 flex-1 ${isTorrentPage ? '' : 'overflow-auto'} ${isLibraryTablePage ? 'flex flex-col' : ''}`,
		needsLibrary: isLibraryPage && !independentLibraryViews.some((pattern) => matchPath(pattern, path)),
		showTorrentInventory: path !== '/library/files',
		section,
		title: titledViews.find((view) => view.path === path)?.label ?? detailTitles.find(([pattern]) => matchPath(pattern, path))?.[1],
	}
}

export function LibraryLayout() {
	const { pathname } = useLocation()
	const mobile = useMobileLayout()
	const main = useRef<HTMLElement>(null)
	const search = useRef<GlobalSearchHandle>(null)
	const [searchOpen, setSearchOpen] = useState(false)
	const [mobileToolbar, setMobileToolbar] = useState<HTMLDivElement | null>(null)
	const [artworkHue, setArtworkHue] = useState<number>()
	const layout = getPageLayout(pathname)
	const { isTorrentPage, isLibraryTablePage } = layout
	const activity = useTransferActivity(mobile || layout.isActivityPage)
	const { status, revision, readError, actions, refresh, retry } = useLibraryConnection(layout.needsLibrary || layout.isActivityPage)
	const context = { ...getCapabilities(status), revision, activity } satisfies LibraryOutletContext
	const connecting = layout.needsLibrary && !status && !layout.isLibraryHome
	const refreshStatus = layout.needsLibrary ? status : undefined
	const mobileSearch = mobile && searchOpen

	return (
		<ContextualHeaderContext.Provider value={{ mobileToolbar, setArtworkHue }}>
			<div
				className="qwb-workspace"
				data-search-active={mobileSearch || undefined}
				data-artwork-theme={artworkHue !== undefined && !mobileSearch}
				style={{ '--qwb-page-hue': artworkHue } as CSSProperties}
			>
				<LibraryHeader
					libraryAvailable={Boolean(status)}
					isTorrentPage={isTorrentPage}
					mobile={mobile}
					section={layout.section}
					title={layout.title}
					mobileToolbarRef={setMobileToolbar}
					search={search}
					searchOpen={searchOpen}
					onSearchOpenChange={setSearchOpen}
					refreshMenu={refreshStatus && <LibraryRefreshControls status={refreshStatus} actions={actions} onRefresh={refresh} />}
				/>
				{refreshStatus && !mobileSearch && (
					<LibraryRefreshIndicators status={refreshStatus} actions={actions} showTorrentInventory={layout.showTorrentInventory} />
				)}
				<main
					ref={main}
					hidden={mobileSearch}
					data-torrents-view={isTorrentPage || undefined}
					data-library-root-table={isLibraryTablePage || undefined}
					className={layout.contentClass}
				>
					{refreshStatus && readError && (
						<Alert
							color="warning"
							variant="flat"
							hideIcon={true}
							radius="none"
							className="shrink-0"
							description={`${readError} Showing the last loaded data.`}
						/>
					)}
					{connecting ? <LibraryConnection loading={!readError} retry={retry} /> : <Outlet context={context} />}
				</main>
				{mobile && (
					<MobileNavigation
						mainRef={main}
						onSearch={(trigger) => search.current?.show(trigger)}
						searchOpen={searchOpen}
						transfer={activity.data?.downloads[0]}
					/>
				)}
			</div>
		</ContextualHeaderContext.Provider>
	)
}

export function LibraryTablePage({
	label,
	title,
	description,
	titleAction,
	children,
}: { label: string; title: string; description?: string; titleAction?: ReactNode; children: ReactNode }) {
	return (
		<section className="qwb-library-list-page qwb-page-gutter flex min-h-0 min-w-0 flex-1 flex-col gap-3" aria-label={label}>
			<header className="qwb-library-collection-heading">
				<div className="min-w-0">
					<h1 className="qwb-page-title text-foreground">{title}</h1>
					{description && <p>{description}</p>}
				</div>
				{titleAction}
			</header>
			{children}
		</section>
	)
}

function LibraryConnection({ loading, retry }: { loading: boolean; retry: () => void }) {
	return loading ? (
		<Spinner className="p-5" label="Connecting to the library" />
	) : (
		<section className="mx-auto flex w-full max-w-7xl flex-col items-start gap-3 p-5">
			<p>The library API is unavailable. The Torrents view can still connect to qBittorrent.</p>
			<Button variant="flat" onPress={retry}>
				Retry connection
			</Button>
		</section>
	)
}

export function useLibraryCapabilities(): LibraryCapabilities {
	return useOutletContext<LibraryOutletContext | null>() ?? unavailableCapabilities
}

export function useLibraryRefreshes() {
	const context = useOutletContext<LibraryOutletContext | null>()
	return { status: context?.status, revision: context?.revision ?? 0 }
}

export function useLibraryActivity(): TransferActivityState {
	return useOutletContext<LibraryOutletContext | null>()?.activity ?? {}
}
