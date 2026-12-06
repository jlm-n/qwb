import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { TorrentAddModal } from './TorrentAddModal.tsx'
import { LibraryLayout } from './library/LibraryLayout.tsx'

const previewId = '13638867-b49e-4695-a2d9-112704d5064c'
const savePath = '/remote/movies/Fixture'
const torrent = new File(['d4:infodee'], 'fixture.torrent', { type: 'application/x-bittorrent' })

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function showAdd(library: boolean, customUrl = '') {
	localStorage.setItem('serverBaseUrl', JSON.stringify(customUrl))
	const fetchRequest = vi.fn<typeof fetch>().mockImplementation((input) => {
		const { pathname } = new URL(String(input), document.baseURI)
		switch (pathname) {
			case '/api/library/v1/status':
				return Promise.resolve(
					library ? Response.json({ roots: [], scanning: false, torrentInventory: 'ready' }) : new Response(null, { status: 404 })
				)
			case '/api/v2/torrents/categories':
				return Promise.resolve(Response.json({}))
			case '/api/v2/torrents/tags':
				return Promise.resolve(Response.json([]))
			case '/api/v2/torrents/add':
				return Promise.resolve(new Response('Ok.'))
			case '/api/library/v1/media/manual-add-preview':
				return Promise.resolve(
					Response.json({
						id: previewId,
						release: { name: torrent.name },
						savePath,
						paths: [`${savePath}/fixture.mkv`],
						warnings: [],
						existing: false,
					})
				)
			case '/api/library/v1/media/adds':
				return Promise.resolve(Response.json({ status: 'pending', savePath, message: 'Waiting for qBittorrent.' }))
			default:
				return Promise.reject(new Error(`Unexpected fixture endpoint: ${pathname}`))
		}
	})
	vi.stubGlobal('fetch', fetchRequest)
	render(
		<MemoryRouter>
			<Routes>
				<Route element={<LibraryLayout />}>
					<Route index={true} element={<TorrentAddModal isOpen={true} onOpenChange={vi.fn()} />} />
				</Route>
			</Routes>
		</MemoryRouter>
	)
	return fetchRequest
}

function chooseFile() {
	const input = screen.getByLabelText('Torrent file(s)')
	fireEvent.change(input, { target: { files: [torrent] } })
	const form = input.closest('form')
	if (!form) {
		throw new Error('The torrent file input is outside the add form.')
	}
	return form
}

it.each([
	{ case: 'the library service is absent', library: false, custom: '' },
	{ case: 'a custom qBittorrent client is active', library: true, custom: 'https://qb-test.example' },
])('uses the direct file add when $case', async ({ library, custom }) => {
	const fetchRequest = showAdd(library, custom)
	await screen.findByRole('button', { name: 'Add torrent(s)' })
	expect(screen.queryByRole('checkbox', { name: 'Verify the save path' })).toBeNull()
	fireEvent.submit(chooseFile())
	await waitFor(() => {
		expect(fetchRequest.mock.calls.some(([url]) => url === `${custom}/api/v2/torrents/add`)).toBe(true)
	})
	expect(fetchRequest.mock.calls.some(([url]) => String(url).includes('manual-add-preview'))).toBe(false)
})

it('previews one file and confirms only through the durable add on a shared client', async () => {
	const fetchRequest = showAdd(true)
	const verify = await screen.findByRole('checkbox', { name: 'Verify the save path' })
	fireEvent.click(verify)
	fireEvent.change(screen.getByLabelText('Save files to location'), { target: { value: savePath } })
	fireEvent.submit(chooseFile())
	await screen.findByText(savePath)
	const preview = fetchRequest.mock.calls.find(([url]) => String(url).includes('manual-add-preview'))
	expect(new URL(String(preview?.[0])).searchParams.get('savePath')).toBe(savePath)
	expect(preview?.[1]).toMatchObject({ method: 'POST', body: torrent, headers: { 'Content-Type': 'application/x-bittorrent' } })
	expect(fetchRequest.mock.calls.some(([url]) => String(url).endsWith('/media/adds'))).toBe(false)

	fireEvent.click(screen.getByRole('button', { name: 'Confirm add' }))
	const history = await screen.findByRole('link', { name: 'Add history' })
	expect(history.getAttribute('href')).toBe(`/library/add-history?job=${previewId}`)
	expect(fetchRequest.mock.calls.find(([url]) => String(url).endsWith('/media/adds'))?.[1]?.body).toBe(JSON.stringify({ previewId }))
	expect(fetchRequest.mock.calls.some(([url]) => String(url).endsWith('/api/v2/torrents/add'))).toBe(false)
})
