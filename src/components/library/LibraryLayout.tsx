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
import { type ReactNode, type RefObject, useRef, useState } from 'react'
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
}: {
	libraryAvailable: boolean
	isTorrentPage: boolean
	refreshMenu?: ReactNode
	search: RefObject<GlobalSearchHandle>
	searchOpen: boolean
	onSearchOpenChange: (open: boolean) => void
	mobile: boolean
	section?: string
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
			className="qwb-shell-bar relative z-30 flex min-w-0 shrink-0 items-center gap-2 border-b border-divider px-3 py-2 text-small"
			data-mobile-search={mobile && searchOpen ? '' : undefined}
		>
			<div className="qwb-shell-leading flex shrink-0 items-center gap-2">
				<PageNavigation groups={groups} />
				<nav
					aria-label="Primary sections"
					className="qwb-glass-control qwb-primary-navigation hidden items-center gap-0.5 p-0.5 md:flex"
				>
					{[librarySection, torrentSection, activitySection].map(({ path, label, icon: Icon }) => (
						<Link key={path} to={path} aria-current={section === label ? 'page' : undefined}>
							<Icon size={16} aria-hidden={true} />
							{label}
						</Link>
					))}
				</nav>
			</div>
			{mobile && (
				<span className="qwb-mobile-title min-w-0 flex-1 truncate px-1 text-small font-semibold" aria-hidden={true}>
					{section ?? 'QWB'}
				</span>
			)}
			<GlobalSearch ref={search} mobile={mobile} onOpenChange={onSearchOpenChange} />
			{(refreshMenu || isTorrentPage) && (
				<div className="qwb-shell-trailing flex shrink-0 items-center gap-2">
					{refreshMenu}
					{isTorrentPage && <AppAndServerSettingsButton className="qwb-glass-control shrink-0" />}
				</div>
			)}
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

function getPageLayout(pathname: string) {
	const path = pathname.replace(trailingSlashes, '').toLowerCase() || '/'
	const isLibraryPage = Boolean(matchPath('/library/*', path))
	const independentLibraryViews = [discoverSection.path, '/library/trending', '/library/youtube/*']
	const isActivityPage = path === activitySection.path
	const isTorrentPage = path === torrentSection.path
	const isLibraryHome = path === librarySection.path || path === '/library/to-acquire'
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
		isLibraryTablePage: libraryViews.some((view) => view.path === path),
		needsLibrary: isLibraryPage && !independentLibraryViews.some((pattern) => matchPath(pattern, path)),
		showTorrentInventory: path !== '/library/files',
		section,
	}
}

export function LibraryLayout() {
	const { pathname } = useLocation()
	const mobile = useMobileLayout()
	const main = useRef<HTMLElement>(null)
	const search = useRef<GlobalSearchHandle>(null)
	const [searchOpen, setSearchOpen] = useState(false)
	const layout = getPageLayout(pathname)
	const { isTorrentPage, isLibraryTablePage } = layout
	const activity = useTransferActivity(mobile || layout.isActivityPage)
	const { status, revision, readError, actions, refresh, retry } = useLibraryConnection(layout.needsLibrary)
	const context = { ...getCapabilities(status), revision, activity } satisfies LibraryOutletContext
	const connecting = layout.needsLibrary && !status && !layout.isLibraryHome
	const refreshStatus = layout.needsLibrary ? status : undefined

	return (
		<>
			<LibraryHeader
				libraryAvailable={Boolean(status)}
				isTorrentPage={isTorrentPage}
				mobile={mobile}
				section={layout.section}
				search={search}
				searchOpen={searchOpen}
				onSearchOpenChange={setSearchOpen}
				refreshMenu={refreshStatus && <LibraryRefreshControls status={refreshStatus} actions={actions} onRefresh={refresh} />}
			/>
			{refreshStatus && (
				<LibraryRefreshIndicators status={refreshStatus} actions={actions} showTorrentInventory={layout.showTorrentInventory} />
			)}
			<main
				ref={main}
				data-library-root-table={isLibraryTablePage ? '' : undefined}
				className={`min-h-0 min-w-0 flex-1 ${isTorrentPage ? '' : 'overflow-auto'} ${isLibraryTablePage ? 'flex flex-col' : ''}`}
			>
				{isTorrentPage && <h1 className="sr-only">Torrents</h1>}
				{connecting && <h1 className="sr-only">Library</h1>}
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
		</>
	)
}

export function LibraryTablePage({ label, title, children }: { label: string; title: string; children: ReactNode }) {
	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-5" aria-label={label}>
			<h1 className="qwb-page-title shrink-0 text-xl font-semibold text-foreground sm:text-2xl">{title}</h1>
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
