import { RequireSession } from '@/components/layout/RequireSession'
import { LibraryLayout } from '@/components/library/LibraryLayout'
import { AboutPage } from '@/pages/about'
import { ActivityPage } from '@/pages/activity'
import { AccountPage, EnrollPage, LoginPage } from '@/pages/auth'
import { IndexPage } from '@/pages/index'
import { LibraryAddHistoryPage } from '@/pages/library-add-history'
import { LibraryCalendarPage } from '@/pages/library-calendar'
import { LibraryDiscoverPage } from '@/pages/library-discover'
import { LibraryEpisodePage } from '@/pages/library-episode'
import { LibraryFilesPage } from '@/pages/library-files'
import { LibraryAcquirePage, LibraryHomePage } from '@/pages/library-home'
import { LibraryMediaPage, LibraryMediaTitlePage } from '@/pages/library-media'
import { LibraryWatchlistPage } from '@/pages/library-watchlist'
import { LibraryYouTubePage } from '@/pages/library-youtube'
import { LibraryYouTubeSourcePage } from '@/pages/library-youtube-source'
import { MonitoringPage } from '@/pages/monitoring'
import { Navigate, Route, Routes } from 'react-router-dom'

function App() {
	return (
		<Routes>
			<Route element={<LoginPage />} path="/login" />
			<Route element={<EnrollPage />} path="/enroll" />
			<Route element={<RequireSession />}>
				<Route element={<LibraryLayout />}>
					<Route element={<IndexPage />} path="/" />
					<Route element={<ActivityPage />} path="/activity" />
					<Route element={<MonitoringPage />} path="/monitoring" />
					<Route element={<AboutPage />} path="/about" />
					<Route element={<AccountPage />} path="/account" />
					<Route element={<LibraryHomePage />} path="/library" />
					<Route element={<LibraryAcquirePage />} path="/library/to-acquire" />
					<Route element={<LibraryFilesPage />} path="/library/files" />
					<Route element={<LibraryMediaPage key="movies" kind="movie" />} path="/library/movies" />
					<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
					<Route element={<LibraryMediaPage key="shows" kind="show" />} path="/library/tv" />
					<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
					<Route element={<LibraryEpisodePage />} path="/library/tv/:key/episodes/:episodeId" />
					<Route element={<LibraryCalendarPage />} path="/library/calendar" />
					<Route element={<LibraryDiscoverPage />} path="/library/discover" />
					<Route element={<Navigate to="/library/discover" replace={true} />} path="/library/trending" />
					<Route element={<LibraryWatchlistPage />} path="/library/watchlist" />
					<Route element={<LibraryYouTubePage />} path="/library/youtube" />
					<Route element={<LibraryYouTubeSourcePage />} path="/library/youtube/:id" />
					<Route element={<LibraryAddHistoryPage />} path="/library/add-history" />
				</Route>
			</Route>
			<Route element={<Navigate to="/" replace={true} />} path="*" />
		</Routes>
	)
}

// biome-ignore lint/style/noDefaultExport: <explanation>
export default App
