import { RequireSession } from '@/components/layout/RequireSession'
import { LibraryLayout } from '@/components/library/LibraryLayout'
import { AboutPage } from '@/pages/about'
import { AccountPage, EnrollPage, LoginPage } from '@/pages/auth'
import { IndexPage } from '@/pages/index'
import { LibraryAddHistoryPage } from '@/pages/library-add-history'
import { LibraryCalendarPage } from '@/pages/library-calendar'
import { LibraryCrossSeedPage } from '@/pages/library-cross-seed'
import { LibraryFilesPage } from '@/pages/library-files'
import { LibraryMediaPage, LibraryMediaTitlePage } from '@/pages/library-media'
import { LibraryWatchlistPage } from '@/pages/library-watchlist'
import { MonitoringPage } from '@/pages/monitoring'
import { StorageTieringPage } from '@/pages/storage-tiering'
import { Navigate, Route, Routes } from 'react-router-dom'

function App() {
	return (
		<Routes>
			<Route element={<LoginPage />} path="/login" />
			<Route element={<EnrollPage />} path="/enroll" />
			<Route element={<RequireSession />}>
				<Route element={<LibraryLayout />}>
					<Route element={<IndexPage />} path="/" />
					<Route element={<MonitoringPage />} path="/monitoring" />
					<Route element={<StorageTieringPage />} path="/storage-tiering" />
					<Route element={<AboutPage />} path="/about" />
					<Route element={<AccountPage />} path="/account" />
					<Route element={<Navigate to="/library/files" replace={true} />} path="/library" />
					<Route element={<LibraryFilesPage />} path="/library/files" />
					<Route element={<LibraryMediaPage key="movies" kind="movie" />} path="/library/movies" />
					<Route element={<LibraryMediaTitlePage />} path="/library/movies/:key" />
					<Route element={<LibraryMediaPage key="shows" kind="show" />} path="/library/tv" />
					<Route element={<LibraryMediaTitlePage />} path="/library/tv/:key" />
					<Route element={<LibraryCalendarPage />} path="/library/calendar" />
					<Route element={<LibraryWatchlistPage />} path="/library/watchlist" />
					<Route element={<LibraryAddHistoryPage />} path="/library/add-history" />
					<Route element={<LibraryCrossSeedPage />} path="/library/cross-seed" />
				</Route>
			</Route>
			<Route element={<Navigate to="/" replace={true} />} path="*" />
		</Routes>
	)
}

// biome-ignore lint/style/noDefaultExport: <explanation>
export default App
