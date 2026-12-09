import type { MediaTitle, ShowRelocationProgress } from '@/types/library-media'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { PreferredMediaFolder } from './PreferredMediaFolder.tsx'

const fixtureShow: MediaTitle = {
	key: 'tvdb_47',
	kind: 'show',
	title: 'Test Series',
	year: null,
	folder: 'Test Series',
	observedFolders: ['Test Series'],
	matchStatus: 'matched',
	metadata: { id: 47, title: 'Test Series', year: null, slug: null, aliases: [] },
	localStatus: 'present',
	torrentStatus: 'complete',
	fileCount: 2,
}
const endpoint = '/api/library/v1/media/titles/tvdb_47/preferred-folder'
const previewEndpoint = `${endpoint}-preview`
const root = '/data/series'
const seasonOne = 'Test Series S01'
const currentSavePath = `${root}/Test Series/Season 1`

function previewResponse(folder: string, token: string) {
	return Response.json({
		token,
		torrents: [
			{
				hash: 'a'.repeat(40),
				name: seasonOne,
				currentPath: currentSavePath,
				newPath: `${root}/${folder}/Season 1`,
				state: 'move',
			},
			{
				hash: 'b'.repeat(40),
				name: 'Test Series Extras',
				currentPath: `${root}/Extras`,
				newPath: null,
				state: 'skip',
				reason: 'Save path is outside the show folder.',
			},
		],
	})
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

test('accepts a custom destination with one observed folder without moving torrents by default', async () => {
	let folder: string | null = null
	const onSaved = vi.fn()
	const onClose = vi.fn()
	const save = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			expect(new URL(String(input)).pathname).toBe(endpoint)
			if (init?.method === 'PUT') {
				const update = JSON.parse(String(init.body))
				save(update)
				folder = update.folder
				return Promise.resolve(Response.json({ title: { ...fixtureShow, preferredFolder: folder }, files: [], episodes: [] }))
			}
			return Promise.resolve(Response.json({ root, folder, relocation: null, refreshing: false }))
		})
	)
	render(<PreferredMediaFolder title={fixtureShow} isOpen={true} onSaved={onSaved} onClose={onClose} />)

	await screen.findByRole('dialog', { name: 'Download folder' })
	await screen.findByText(`Choose a path under ${root}.`)
	const input = screen.getByLabelText('Save path')
	expect(document.getElementById(input.getAttribute('list') ?? '')?.querySelector('option')?.value).toBe('Test Series')
	fireEvent.change(input, { target: { value: `${root}/New Layout/Test Series` } })
	fireEvent.click(screen.getByRole('button', { name: 'Save folder' }))
	await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
	expect(save).toHaveBeenCalledExactlyOnceWith({ folder: `${root}/New Layout/Test Series`, relocate: false })
})

test('requires a current relocation preview and ignores late responses for previous destinations', async () => {
	const firstFolder = 'First destination'
	const pendingFolder = 'Second destination'
	const lastFolder = 'Final destination'
	let resolvePending: (response: Response) => void = () => undefined
	const pending = new Promise<Response>((resolve) => {
		resolvePending = resolve
	})
	const onSaved = vi.fn()
	const requestPreview = vi.fn()
	const save = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			if (pathname === previewEndpoint) {
				expect(init?.method).toBe('POST')
				const body = JSON.parse(String(init?.body))
				requestPreview(body)
				return body.folder === pendingFolder ? pending : Promise.resolve(previewResponse(body.folder, `preview:${body.folder}`))
			}
			expect(pathname).toBe(endpoint)
			if (init?.method === 'PUT') {
				save(JSON.parse(String(init.body)))
				return Promise.resolve(Response.json({ title: { ...fixtureShow, preferredFolder: lastFolder }, files: [], episodes: [] }))
			}
			return Promise.resolve(Response.json({ root, folder: null, relocation: null, refreshing: false }))
		})
	)
	render(<PreferredMediaFolder title={fixtureShow} isOpen={true} onSaved={onSaved} onClose={vi.fn()} />)
	await screen.findByText(`Choose a path under ${root}.`)
	const input = screen.getByLabelText('Save path')
	const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save folder' })
	const tableName = 'Torrent relocation preview'
	const changeFolder = (value: string) => fireEvent.change(input, { target: { value } })
	changeFolder(firstFolder)
	fireEvent.click(screen.getByRole('checkbox', { name: 'Relocate linked torrents' }))
	expect(saveButton.disabled).toBe(true)
	const table = within(await screen.findByRole('table', { name: tableName }))
	expect(table.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(
		expect.arrayContaining(['Torrent', 'Current save path', 'New save path'])
	)
	const moving = within(table.getByText(seasonOne).closest('tr') as HTMLTableRowElement)
	expect(moving.getByText(currentSavePath)).toBeTruthy()
	expect(moving.getByText(`${root}/${firstFolder}/Season 1`)).toBeTruthy()
	const skipped = within(table.getByText('Test Series Extras').closest('tr') as HTMLTableRowElement)
	expect(skipped.getByText(`${root}/Extras`)).toBeTruthy()
	expect(skipped.getByText('Save path is outside the show folder.')).toBeTruthy()
	expect(saveButton.disabled).toBe(false)

	changeFolder(pendingFolder)
	expect(saveButton.disabled).toBe(true)
	expect(screen.queryByRole('table', { name: tableName })).toBeNull()
	await waitFor(() => expect(requestPreview).toHaveBeenLastCalledWith({ folder: pendingFolder }))
	changeFolder(lastFolder)
	const finalPath = `${root}/${lastFolder}/Season 1`
	await screen.findByText(finalPath)
	await act(async () => resolvePending(previewResponse(pendingFolder, `preview:${pendingFolder}`)))
	expect(screen.getByText(finalPath)).toBeTruthy()
	expect(screen.queryByText(`${root}/${pendingFolder}/Season 1`)).toBeNull()
	expect(save).not.toHaveBeenCalled()
	fireEvent.click(saveButton)
	await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
	expect(save).toHaveBeenCalledExactlyOnceWith({ folder: lastFolder, relocate: true, previewToken: `preview:${lastFolder}` })
})

test('allows retrying a failed relocation preview and keeps save disabled until a plan is available', async () => {
	const folder = 'New Test Series'
	const error = 'qBittorrent is unavailable.'
	const requestPreview = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			if (pathname === previewEndpoint) {
				expect(init?.method).toBe('POST')
				requestPreview(JSON.parse(String(init?.body)))
				return Promise.resolve(
					requestPreview.mock.calls.length === 1
						? Response.json({ error }, { status: 503 })
						: previewResponse(folder, 'retry-token')
				)
			}
			expect(pathname).toBe(endpoint)
			expect(init?.method).toBe('GET')
			return Promise.resolve(Response.json({ root, folder: null, relocation: null, refreshing: false }))
		})
	)
	render(<PreferredMediaFolder title={fixtureShow} isOpen={true} onSaved={vi.fn()} onClose={vi.fn()} />)
	await screen.findByText(`Choose a path under ${root}.`)
	fireEvent.change(screen.getByLabelText('Save path'), { target: { value: folder } })
	fireEvent.click(screen.getByRole('checkbox', { name: 'Relocate linked torrents' }))
	await screen.findByText(error)
	const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save folder' })
	expect(saveButton.disabled).toBe(true)

	fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
	await screen.findByRole('table', { name: 'Torrent relocation preview' })
	expect(screen.queryByText(error)).toBeNull()
	expect(saveButton.disabled).toBe(false)
	expect(requestPreview.mock.calls).toEqual([[{ folder }], [{ folder }]])
})

test('tracks relocation while the dialog is closed and displays failed calls when reopened', async () => {
	let folder: string | null = null
	let relocation: ShowRelocationProgress | null = null
	const running: ShowRelocationProgress = {
		id: 'relocation-1',
		state: 'running',
		total: 2,
		completed: 1,
		moved: 1,
		skipped: 0,
		failed: [],
		current: 'Test Series S02',
	}
	const onSaved = vi.fn()
	const onClose = vi.fn()
	const save = vi.fn()
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>().mockImplementation((input, init) => {
			const { pathname } = new URL(String(input))
			if (pathname === previewEndpoint) {
				expect(init?.method).toBe('POST')
				const body = JSON.parse(String(init?.body))
				return Promise.resolve(previewResponse(body.folder, 'progress-token'))
			}
			expect(pathname).toBe(endpoint)
			if (init?.method === 'PUT') {
				const update = JSON.parse(String(init.body))
				save(update)
				folder = update.folder
				relocation = running
				return Promise.resolve(
					Response.json({ title: { ...fixtureShow, preferredFolder: folder }, files: [], episodes: [], relocation })
				)
			}
			return Promise.resolve(Response.json({ root, folder, relocation, refreshing: relocation?.state === 'running' }))
		})
	)
	const dialog = (isOpen: boolean) => <PreferredMediaFolder title={fixtureShow} isOpen={isOpen} onSaved={onSaved} onClose={onClose} />
	const view = render(dialog(true))
	await screen.findByText(`Choose a path under ${root}.`)
	fireEvent.change(screen.getByLabelText('Save path'), { target: { value: 'New Test Series' } })
	fireEvent.click(screen.getByRole('checkbox', { name: 'Relocate linked torrents' }))
	await screen.findByRole('table', { name: 'Torrent relocation preview' })
	fireEvent.click(screen.getByRole('button', { name: 'Save folder' }))
	expect((await screen.findByRole('progressbar', { name: 'Torrent relocation' })).getAttribute('aria-valuenow')).toBe('1')
	expect(save).toHaveBeenCalledExactlyOnceWith({ folder: 'New Test Series', relocate: true, previewToken: 'progress-token' })
	expect(screen.getByText('Test Series S02')).toBeTruthy()
	expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save folder' }).disabled).toBe(true)

	fireEvent.click(screen.getByRole('button', { name: 'Close' }))
	expect(onClose).toHaveBeenCalledOnce()
	view.rerender(dialog(false))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	relocation = {
		...running,
		current: undefined,
		state: 'complete',
		completed: 2,
		failed: [{ name: 'Test Series S02', message: 'qBittorrent request failed.' }],
	}
	fireEvent(document, new Event('visibilitychange'))
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2))
	view.rerender(dialog(true))
	await screen.findByText('1 moved, 0 skipped, 1 failed.')
	expect(screen.getByText('Test Series S02 · qBittorrent request failed.')).toBeTruthy()
	expect(screen.getByLabelText<HTMLInputElement>('Save path').value).toBe('New Test Series')
	expect(onSaved).toHaveBeenCalledTimes(2)
})
