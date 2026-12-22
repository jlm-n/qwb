import { PageNavigation } from '@/components/layout/PageNavigation'
import type { LibraryStatus } from '@/types/library-inventory'
import { Button, Spinner } from '@heroui/react'
import { type ReactNode, useState } from 'react'
import { createPortal } from 'react-dom'
import { Outlet, useLocation, useMatch, useOutletContext } from 'react-router-dom'
import { LibraryRefreshControls } from './LibraryRefreshControls.tsx'
import { useLibraryConnection } from './useLibraryConnection.ts'

const librarySections = [
	{ label: 'Files', path: '/library/files' },
	{ label: 'TV Shows', path: '/library/tv' },
	{ label: 'Movies', path: '/library/movies' },
	{ label: 'Calendar', path: '/library/calendar' },
	{ label: 'Watchlist', path: '/library/watchlist' },
]
const libraryTools = [
	{ label: 'Cross-seed', path: '/library/cross-seed' },
	{ label: 'Add history', path: '/library/add-history' },
]
const libraryViews = [...librarySections, ...libraryTools]
const torrentSection = { label: 'Torrents', path: '/' }
const monitoringSection = { label: 'Monitoring', path: '/monitoring' }
const storageTieringSection = { label: 'Storage tiering', path: '/storage-tiering' }
const librarySection = { label: 'Library', path: '/library' }
const aboutSection = { label: 'About', path: '/about' }
const accountSection = { label: 'Account', path: '/account' }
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
	searchTarget: HTMLDivElement | null
}

const unavailableCapabilities: LibraryCapabilities = { sharedClient: false, trackers: false, tmdb: false, tvdb: false }

function LibraryHeader({
	title,
	libraryAvailable,
	isLibraryPage,
	refreshMenu,
	setSearchTarget,
}: {
	title?: string
	libraryAvailable: boolean
	isLibraryPage: boolean
	refreshMenu?: ReactNode
	setSearchTarget: (target: HTMLDivElement | null) => void
}) {
	const groups = [
		{ label: 'qBittorrent', links: [torrentSection, monitoringSection] },
		{ label: 'Media library', links: libraryAvailable ? librarySections : [librarySection] },
		{ label: 'Torrent tools', links: [...(libraryAvailable ? libraryTools : []), storageTieringSection] },
		{ label: 'QWB', links: [accountSection, aboutSection] },
	]
	return (
		<header className="relative z-30 flex shrink-0 items-start gap-2 border-b border-divider bg-content1 px-3 py-2 text-small">
			{title && <h1 className="sr-only">{title}</h1>}
			<PageNavigation groups={groups} />
			<div ref={setSearchTarget} className={`min-w-0 flex-1 empty:hidden ${isLibraryPage ? 'max-w-sm' : ''}`} />
			{refreshMenu}
		</header>
	)
}

function getPageTitle(pathname: string, isLibraryPage: boolean) {
	const section = libraryViews.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`))
	return section?.label ?? (isLibraryPage ? 'Library' : 'Torrents')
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
	const pagePath = pathname.replace(trailingSlashes, '').toLowerCase()
	const isLibraryTablePage = libraryViews.some(({ path }) => path === pagePath)
	const isAboutPage = Boolean(useMatch(aboutSection.path))
	const isAccountPage = Boolean(useMatch(accountSection.path))
	const isMonitoringPage = Boolean(useMatch(monitoringSection.path))
	const isStorageTieringPage = Boolean(useMatch(storageTieringSection.path))
	const isTvShowDetail = Boolean(useMatch('/library/tv/:key'))
	const isMovieDetail = Boolean(useMatch('/library/movies/:key'))
	const [searchTarget, setSearchTarget] = useState<HTMLDivElement | null>(null)
	const { status, revision, readError, actions, refresh, retry } = useLibraryConnection(isLibraryPage)
	const context = { ...getCapabilities(status), revision, searchTarget } satisfies LibraryOutletContext
	const hasContentHeading = isAboutPage || isAccountPage || isMonitoringPage || isStorageTieringPage || isTvShowDetail || isMovieDetail
	const pageTitle = hasContentHeading ? undefined : getPageTitle(pathname, isLibraryPage)
	const scrolls = isLibraryPage || isAboutPage || isAccountPage || isMonitoringPage || isStorageTieringPage

	return (
		<>
			<LibraryHeader
				title={pageTitle}
				libraryAvailable={Boolean(status)}
				isLibraryPage={isLibraryPage}
				refreshMenu={isLibraryPage && status && <LibraryRefreshControls status={status} actions={actions} onRefresh={refresh} />}
				setSearchTarget={setSearchTarget}
			/>
			<main
				data-library-root-table={isLibraryTablePage ? '' : undefined}
				className={`min-h-0 flex-1 ${scrolls ? 'overflow-auto' : ''} ${isLibraryTablePage ? 'flex flex-col' : ''}`}
			>
				{isLibraryPage && status && readError && (
					<p role="alert" className="border-b border-divider bg-warning-50 px-3 py-2 text-small text-warning-700">
						{readError} Showing the last loaded data.
					</p>
				)}
				{!isLibraryPage || status ? <Outlet context={context} /> : <LibraryConnection loading={!readError} retry={retry} />}
			</main>
		</>
	)
}

export function LibraryTablePage({ label, children }: { label: string; children: ReactNode }) {
	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-5" aria-label={label}>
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

export function PageSearch({ children }: { children: ReactNode }) {
	const target = useOutletContext<LibraryOutletContext | null>()?.searchTarget
	return target ? createPortal(children, target) : children
}

export function useLibraryRefreshes() {
	const context = useOutletContext<LibraryOutletContext | null>()
	return { status: context?.status, revision: context?.revision ?? 0 }
}
