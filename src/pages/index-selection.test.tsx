import { SettingsProvider } from '@/contexts/SettingsProvider'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { IndexPage } from './index.tsx'

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function torrent(name: string, added_on: number) {
	return { name, added_on, progress: 1, total_size: 4_096 }
}

function press(element: HTMLElement, shiftKey = false) {
	const pointer = { pointerType: 'mouse', pointerId: 1, button: 0, shiftKey }
	fireEvent.pointerDown(element, pointer)
	fireEvent.pointerUp(element, pointer)
	fireEvent.click(element, { shiftKey, detail: 1 })
}

it('extends and shrinks Shift selection in displayed order across filtered and expanded torrent rows', async () => {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name']))
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				Response.json({
					rid: 1,
					full_update: true,
					torrents: {
						first: torrent('Fixture First', 6),
						original: torrent('Fixture Release', 5),
						hidden: torrent('Unrelated', 4),
						bridge: torrent('Fixture Bridge', 3),
						last: torrent('Fixture Last', 2),
						copy: torrent('Fixture Release', 1),
					},
				})
			)
		)
	)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<IndexPage />
			</SettingsProvider>
		</MemoryRouter>
	)
	const table = within(screen.getByRole('grid', { name: 'Torrent list' }))
	await table.findByRole('row', { name: 'Unrelated' })
	fireEvent.change(screen.getByRole('textbox', { name: 'Search torrents' }), { target: { value: 'Fixture' } })
	await waitFor(() => expect(table.queryByRole('row', { name: 'Unrelated' })).toBeNull())
	press(table.getByRole('button', { name: 'Show copies of Fixture Release' }))
	const visible = table.getAllByRole('row', { selected: false })
	expect(visible.map((row) => row.dataset.key)).toEqual(['first', 'original', 'copy', 'bridge', 'last'])
	const [first, original, , , last] = visible
	const selectedKeys = () => table.getAllByRole('row', { selected: true }).map((row) => row.dataset.key)

	press(first)
	expect(selectedKeys()).toEqual(['first'])
	press(last, true)
	expect(selectedKeys()).toEqual(['first', 'original', 'copy', 'bridge', 'last'])
	press(original, true)
	expect(selectedKeys()).toEqual(['first', 'original'])

	press(table.getByRole('button', { name: 'Hide copies of Fixture Release' }))
	press(last, true)
	expect(selectedKeys()).toEqual(['first', 'original', 'bridge', 'last'])
})

it('keeps the Torrents view available when qBittorrent rejects the server token and offers a retry', async () => {
	localStorage.setItem('autoRefresh', 'false')
	localStorage.setItem('qwbVisibleColumns', JSON.stringify(['name']))
	const fetchMaindata = vi.fn<typeof fetch>()
	fetchMaindata
		.mockResolvedValueOnce(new Response(null, { status: 403 }))
		.mockResolvedValueOnce(Response.json({ rid: 1, full_update: true, torrents: { recovered: torrent('Recovered torrent', 1) } }))
	vi.stubGlobal('fetch', fetchMaindata)
	render(
		<MemoryRouter>
			<SettingsProvider>
				<IndexPage />
			</SettingsProvider>
		</MemoryRouter>
	)
	const alert = await screen.findByRole('alert')
	expect(alert.textContent).toContain('qBittorrent API token configured on the QWB server')
	expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }))
	await screen.findByText('Recovered torrent')
	expect(screen.queryByRole('alert')).toBeNull()
	expect(fetchMaindata).toHaveBeenLastCalledWith('/api/v2/sync/maindata?rid=0', { credentials: 'include', method: 'GET' })
})
