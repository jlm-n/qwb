import { LibraryLayout } from '@/components/library/LibraryLayout'
import { TrackerSearchDialog } from '@/components/library/TrackerSearchButton'
import { SettingsProvider } from '@/contexts/SettingsProvider'
import type { QBittorrentTorrent } from '@/types/QBittorrentTorrent'
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within, act } from '@testing-library/react'
import { useServerBaseUrl } from '@/hooks/useServerBaseUrl'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { TorrentContextMenu } from './TorrentContextMenu.tsx'

const completedHash = 'a'.repeat(40)
const incompleteHash = 'b'.repeat(40)
const torrents = new Map([
	[completedHash, { hash: completedHash, name: 'Completed release', progress: 1 } as QBittorrentTorrent],
	[incompleteHash, { hash: incompleteHash, name: 'Incomplete release', progress: 0.5 } as QBittorrentTorrent],
])

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

async function openActions(hashes: string[], crossSeedAvailable?: boolean, serverBaseUrl = '') {
	localStorage.setItem('serverBaseUrl', JSON.stringify(serverBaseUrl))
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) => {
		const path = new URL(String(input)).pathname
		if (path === '/api/library/v1/status') {
			return Promise.resolve(Response.json({ roots: [], scanning: false, torrentInventory: 'ready', crossSeedAvailable }))
		}
		if (path === '/api/library/v1/media/tracker-search') {
			return Promise.resolve(Response.json({ targetLabel: 'Completed release', releases: [], errors: [] }))
		}
		return Promise.reject(new Error(`Unexpected request for ${path}`))
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<SettingsProvider>
			<MemoryRouter>
				<Routes>
					<Route element={<LibraryLayout />}>
						<Route index={true} element={<TorrentContextMenu torrentHashes={hashes} torrents={torrents} tags={[]} />} />
					</Route>
				</Routes>
			</MemoryRouter>
		</SettingsProvider>
	)
	const logo = screen.getByRole('button', { name: 'QWB navigation' })
	fireEvent.click(logo)
	await screen.findByRole('link', { name: 'Files' })
	fireEvent.click(logo)
	fireEvent.keyDown(screen.getByRole('button', { name: 'Torrent actions' }), { key: 'ArrowDown' })
	await screen.findByRole('menuitem', { name: 'Start' })
	return fetchRequest
}

test('opens the shared cross-seed search for the selected completed torrent hash', async () => {
	const fetchRequest = await openActions([completedHash], true)
	expect(fetchRequest).toHaveBeenCalledTimes(1)

	fireEvent.click(screen.getByRole('menuitem', { name: 'Cross-seed search' }))
	await screen.findByRole('dialog')
	await screen.findByText('Find cross-seed candidates')
	await screen.findByText('No releases found.')

	expect(fetchRequest.mock.calls).toHaveLength(2)
	expect(new URL(String(fetchRequest.mock.calls[1][0])).pathname).toBe('/api/library/v1/media/tracker-search')
	expect(JSON.parse(String(fetchRequest.mock.calls[1][1]?.body))).toEqual({ target: { kind: 'cross-seed', hash: completedHash } })
})

test('filters loaded tracker releases with a regex without starting a new tracker request', async () => {
	const release = { tracker: 'Tracker', size: null, seeders: null, completed: null, detailsUrl: null }
	const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(
		Response.json({
			targetLabel: 'Fixture',
			releases: [
				{ ...release, id: 'one', name: 'Fixture.1080p' },
				{ ...release, id: 'two', name: 'Fixture.2160p' },
			],
			errors: [],
		})
	)
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter>
			<TrackerSearchDialog target={{ kind: 'cross-seed', hash: completedHash }} label="Fixture" onClose={() => undefined} />
		</MemoryRouter>
	)
	await screen.findByText('Fixture.1080p')
	fireEvent.change(screen.getByLabelText('Tracker search query'), { target: { value: '/2160p$' } })
	expect(screen.getByText('Fixture.2160p')).toBeTruthy()
	expect(screen.queryByText('Fixture.1080p')).toBeNull()
	expect(fetchRequest).toHaveBeenCalledTimes(1)
})

test.each([
	{ case: 'an incomplete torrent', hashes: [incompleteHash], crossSeedAvailable: true },
	{ case: 'multiple selected hashes', hashes: [completedHash, incompleteHash], crossSeedAvailable: true },
	{ case: 'a library without tracker search', hashes: [completedHash], crossSeedAvailable: undefined },
	{ case: 'a custom qBittorrent URL', hashes: [completedHash], crossSeedAvailable: true, serverBaseUrl: 'https://remote.example' },
])('hides cross-seed search for $case', async ({ hashes, crossSeedAvailable, serverBaseUrl }) => {
	const fetchRequest = await openActions(hashes, crossSeedAvailable, serverBaseUrl)
	expect(screen.queryByRole('menuitem', { name: 'Cross-seed search' })).toBeNull()
	expect(fetchRequest).toHaveBeenCalledTimes(1)
})

test('removes only the hashes confirmed before the selection changed', async () => {
	const deleteRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }))
	vi.stubGlobal('fetch', deleteRequest)
	const menu = (hashes: string[]) => (
		<MemoryRouter>
			<TorrentContextMenu torrentHashes={hashes} torrents={torrents} tags={[]} />
		</MemoryRouter>
	)
	const { rerender } = render(menu([completedHash]))
	fireEvent.keyDown(screen.getByRole('button', { name: 'Torrent actions' }), { key: 'ArrowDown' })
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove w. Files' }))
	const dialog = await screen.findByRole('dialog')
	expect(within(dialog).getByText('Completed release')).toBeTruthy()
	rerender(menu([incompleteHash]))
	expect(within(dialog).queryByText('Incomplete release')).toBeNull()
	fireEvent.click(within(dialog).getByRole('button', { name: 'Remove torrent & files' }))
	await waitFor(() => expect(deleteRequest).toHaveBeenCalledTimes(1))
	expect(deleteRequest.mock.calls[0][0]).toBe('/api/v2/torrents/delete')
	expect(String(deleteRequest.mock.calls[0][1]?.body)).toBe(`deleteFiles=true&hashes=${completedHash}`)
})

test('invalidates an open torrent confirmation when the active client changes', async () => {
	const request = vi.fn<typeof fetch>()
	vi.stubGlobal('fetch', request)
	const { result } = renderHook(useServerBaseUrl)
	render(
		<MemoryRouter>
			<TorrentContextMenu torrentHashes={[completedHash]} torrents={torrents} tags={[]} />
		</MemoryRouter>
	)
	fireEvent.keyDown(screen.getByRole('button', { name: 'Torrent actions' }), { key: 'ArrowDown' })
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }))
	await screen.findByRole('dialog')
	act(() => result.current[1]('https://other.example'))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	expect(request).not.toHaveBeenCalled()
})
