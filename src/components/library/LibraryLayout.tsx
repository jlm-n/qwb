import { GlobalSearch } from '@/components/layout/GlobalSearch'
import { PageNavigation } from '@/components/layout/PageNavigation'
import { AppAndServerSettingsButton } from '@/components/torrentTable/top/AppAndServerSettingsButton'
import type { LibraryStatus } from '@/types/library-inventory'
import { Alert, Button, Spinner } from '@heroui/react'
import {
	IconActivity,
	IconBookmark,
	IconBooks,
	IconBrandPatreon,
	IconBrandYoutube,
	IconCalendar,
	IconCompass,
	IconDeviceTv,
	IconDownload,
	IconFolders,
	IconHistory,
	IconInfoCircle,
	IconMovie,
	IconTransfer,
	IconUserCircle,
} from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { Outlet, useLocation, useMatch, useOutletContext } from 'react-router-dom'
import { LibraryRefreshControls, LibraryRefreshIndicators } from './LibraryRefreshControls.tsx'
import { useLibraryConnection } from './useLibraryConnection.ts'

const discoverSection = { label: 'Discover', path: '/library/discover', icon: IconCompass }
const youtubeSection = { label: 'YouTube', path: '/library/youtube', icon: IconBrandYoutube }
const patreonSection = { label: 'Patreon', path: '/library/patreon', icon: IconBrandPatreon }
const downloadsSection = { label: 'Downloads', path: '/downloads', icon: IconDownload }
const librarySections = [
	{ label: 'Files', path: '/library/files', icon: IconFolders },
	{ label: 'TV Shows', path: '/library/tv', icon: IconDeviceTv },
	{ label: 'Movies', path: '/library/movies', icon: IconMovie },
	{ label: 'Calendar', path: '/library/calendar', icon: IconCalendar },
	discoverSection,
	{ label: 'Watchlist', path: '/library/watchlist', icon: IconBookmark },
	youtubeSection,
	patreonSection,
	downloadsSection,
]
const addHistorySection = { label: 'Add history', path: '/library/add-history', icon: IconHistory }
const libraryViews = [...librarySections, addHistorySection]
const torrentSection = { label: 'Torrents', path: '/', icon: IconTransfer }
const monitoringSection = { label: 'Monitoring', path: '/monitoring', icon: IconActivity }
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
}

const unavailableCapabilities: LibraryCapabilities = { sharedClient: false, trackers: false, tmdb: false, tvdb: false }

function LibraryHeader({
	libraryAvailable,
	isTorrentPage,
	refreshMenu,
}: {
	libraryAvailable: boolean
	isTorrentPage: boolean
	refreshMenu?: ReactNode
}) {
	const groups = [
		{
			label: 'qBittorrent',
			links: libraryAvailable ? [torrentSection, monitoringSection, addHistorySection] : [torrentSection, monitoringSection],
		},
		{
			label: 'Media library',
			links: libraryAvailable ? librarySections : [librarySection, discoverSection, youtubeSection, patreonSection, downloadsSection],
		},
		{ label: 'QWB', links: [accountSection, aboutSection] },
	]
	return (
		<header className="relative z-30 flex min-w-0 shrink-0 items-center gap-2 border-b border-divider bg-content1 px-3 py-2 text-small">
			<PageNavigation groups={groups} />
			<GlobalSearch />
			{refreshMenu}
			{isTorrentPage && <AppAndServerSettingsButton className="shrink-0" />}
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

export function LibraryLayout() {
	const { pathname } = useLocation()
	const isLibraryPage = Boolean(useMatch('/library/*'))
	const isDiscoverPage = Boolean(useMatch(discoverSection.path))
	const isOldDiscoverPage = Boolean(useMatch('/library/trending'))
	const isYouTubePage = Boolean(useMatch('/library/youtube/*'))
	const isPatreonPage = Boolean(useMatch('/library/patreon/*'))
	const isDownloadsPage = Boolean(useMatch(downloadsSection.path))
	const needsLibrary = isLibraryPage && !(isDiscoverPage || isOldDiscoverPage || isYouTubePage || isPatreonPage)
	const isTorrentPage = Boolean(useMatch('/'))
	const pagePath = pathname.replace(trailingSlashes, '').toLowerCase()
	const isLibraryTablePage = libraryViews.some(({ path }) => path === pagePath)
	const isAboutPage = Boolean(useMatch(aboutSection.path))
	const isAccountPage = Boolean(useMatch(accountSection.path))
	const isMonitoringPage = Boolean(useMatch(monitoringSection.path))
	const isTvShowDetail = Boolean(useMatch('/library/tv/:key'))
	const isMovieDetail = Boolean(useMatch('/library/movies/:key'))
	const { status, revision, readError, actions, refresh, retry } = useLibraryConnection(needsLibrary)
	const context = { ...getCapabilities(status), revision } satisfies LibraryOutletContext
	const hasContentHeading =
		isAboutPage ||
		isAccountPage ||
		isMonitoringPage ||
		isTvShowDetail ||
		isMovieDetail ||
		isDiscoverPage ||
		isYouTubePage ||
		isPatreonPage ||
		isDownloadsPage
	const scrolls = isLibraryPage || isAboutPage || isAccountPage || isMonitoringPage || isDownloadsPage

	return (
		<>
			<LibraryHeader
				libraryAvailable={Boolean(status)}
				isTorrentPage={isTorrentPage}
				refreshMenu={needsLibrary && status && <LibraryRefreshControls status={status} actions={actions} onRefresh={refresh} />}
			/>
			{needsLibrary && status && (
				<LibraryRefreshIndicators status={status} actions={actions} showTorrentInventory={pagePath !== '/library/files'} />
			)}
			<main
				data-library-root-table={isLibraryTablePage ? '' : undefined}
				className={`min-h-0 flex-1 ${scrolls ? 'overflow-auto' : ''} ${isLibraryTablePage ? 'flex flex-col' : ''}`}
			>
				{!hasContentHeading &&
					(isLibraryPage ? !status && <h1 className="sr-only">Library</h1> : <h1 className="sr-only">Torrents</h1>)}
				{needsLibrary && status && readError && (
					<Alert
						color="warning"
						variant="flat"
						hideIcon={true}
						radius="none"
						className="shrink-0"
						description={`${readError} Showing the last loaded data.`}
					/>
				)}
				{!needsLibrary || status ? <Outlet context={context} /> : <LibraryConnection loading={!readError} retry={retry} />}
			</main>
		</>
	)
}

export function LibraryTablePage({ label, title, children }: { label: string; title: string; children: ReactNode }) {
	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-5" aria-label={label}>
			<h1 className="shrink-0 text-xl font-semibold text-foreground sm:text-2xl">{title}</h1>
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
