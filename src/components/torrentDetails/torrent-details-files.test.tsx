import { LibraryLayout } from '@/components/library/LibraryLayout'
import { SettingsProvider } from '@/contexts/SettingsProvider'
import { QBittorrentFilePriority, type QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { TorrentDetailsFiles } from './TorrentDetailsFiles.tsx'

afterEach(() => {
	cleanup()
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	localStorage.clear()
})

function file(name: string, index = 0): QBittorrentTorrentFile {
	return {
		availability: 1,
		index,
		is_seed: true,
		name,
		piece_range: [0, 0],
		priority: QBittorrentFilePriority.NORMAL,
		progress: 1,
		size: 1024,
	}
}

test('reserves the same MediaInfo cell for complete and incomplete files without using the name column', async () => {
	const completeName = 'Complete.2026.With.A.Long.Original.Filename.1080p.mkv'
	const partialName = 'Download-in-progress.mkv'
	const fetch = vi.fn<typeof globalThis.fetch>((url) => {
		switch (new URL(String(url), 'http://localhost').pathname) {
			case '/api/library/v1/status':
				return Promise.resolve(Response.json({ scanning: false, lastScanAt: null, roots: [], torrentInventory: 'ready' }))
			case '/api/v2/torrents/files':
				return Promise.resolve(Response.json([file(`Folder/${completeName}`), { ...file(partialName, 1), progress: 0.4 }]))
			case '/api/library/v1/mediainfo':
				return Promise.resolve(Response.json({ name: completeName, text: 'Completed file report' }))
			default:
				throw new Error(`Unexpected fixture request: ${url}`)
		}
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter>
			<Routes>
				<Route element={<LibraryLayout />}>
					<Route index={true} element={<TorrentDetailsFiles torrentHash="fixture" />} />
				</Route>
			</Routes>
		</MemoryRouter>,
		{ wrapper: SettingsProvider }
	)

	const button = await screen.findByRole('button', { name: `MediaInfo for ${completeName}` })
	const completeCell = screen.getByText(completeName).closest('td')
	const partialCell = screen.getByText(partialName).closest('td')
	expect(completeCell?.contains(button)).toBe(false)
	expect(completeCell?.querySelector('ol')?.classList.contains('flex-nowrap')).toBe(true)
	expect(completeCell?.firstElementChild?.classList.contains('overflow-clip')).toBe(true)
	expect(completeCell?.firstElementChild?.getAttribute('title')).toBe(`Folder/${completeName}`)
	expect(screen.getByText(completeName).classList.contains('truncate')).toBe(true)
	expect(button.closest('td')).toBe(completeCell?.parentElement?.lastElementChild)
	expect(button.parentElement?.className).toBe('size-6')
	expect(partialCell?.parentElement?.lastElementChild?.firstElementChild?.className).toBe('size-6')
	expect(screen.queryByRole('button', { name: `MediaInfo for ${partialName}` })).toBeNull()
	const headers = within(screen.getByRole('grid', { name: 'Files information' }))
	expect(headers.getByRole('link', { name: completeName }).getAttribute('aria-disabled')).not.toBe('true')
	expect(headers.getAllByRole('columnheader')[0].classList.contains('first:w-px')).toBe(true)
	expect(headers.getByRole('columnheader', { name: 'MediaInfo' })).toBeTruthy()
	expect(headers.getByRole('columnheader', { name: 'NAME' }).classList.contains('w-full')).toBe(true)
	for (const name of ['INDEX', 'SIZE', 'PROGRESS', 'AVAIL.', 'PRIORITY']) {
		expect(headers.getByRole('columnheader', { name }).classList.contains('w-px')).toBe(true)
	}
	fireEvent.click(button)
	const dialog = within(await screen.findByRole('dialog'))
	expect(await dialog.findByText('Completed file report')).toBeTruthy()
	const [request] = fetch.mock.calls.filter(([url]) => String(url).endsWith('/mediainfo'))
	expect(JSON.parse(String(request?.[1]?.body))).toEqual({ kind: 'torrent', hash: 'fixture', index: 0, preferSaved: true })
})

test('opens the priority editor from a native button', async () => {
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json([file('episode.mkv')])))
	render(<TorrentDetailsFiles torrentHash="fixture" />, { wrapper: SettingsProvider })

	const priority = await screen.findByRole('button', { name: 'Normal' })
	expect(priority.tagName).toBe('BUTTON')
	fireEvent.click(priority)

	expect(await screen.findByRole('button', { name: 'Save new priority' })).toBeTruthy()
})

test('ignores stale responses after a selection change and stops polling after unmount', async () => {
	vi.useFakeTimers()
	const refreshRate = 250
	localStorage.setItem('torrentFilesRefreshRate', String(refreshRate))

	let resolvePreviousRequest: (response: Response) => void
	const previousRequest = new Promise<Response>((resolve) => {
		resolvePreviousRequest = resolve
	})
	const fetchFiles = vi.fn<typeof fetch>()
	fetchFiles.mockReturnValueOnce(previousRequest)
	fetchFiles.mockResolvedValueOnce(Response.json([file('current.mkv')]))
	fetchFiles.mockResolvedValueOnce(Response.json([file('refreshed.mkv')]))
	vi.stubGlobal('fetch', fetchFiles)

	const { rerender, unmount } = render(<TorrentDetailsFiles torrentHash="previous" />, { wrapper: SettingsProvider })
	await act(async () => {
		await vi.advanceTimersByTimeAsync(refreshRate * 2)
	})
	expect(fetchFiles).toHaveBeenCalledTimes(1)

	rerender(<TorrentDetailsFiles torrentHash="current" />)
	await act(async () => {
		await vi.advanceTimersByTimeAsync(0)
	})
	expect(screen.getByText('current.mkv')).toBeTruthy()

	await act(async () => {
		resolvePreviousRequest(Response.json([file('stale.mkv')]))
		await previousRequest
	})
	expect(screen.queryByText('stale.mkv')).toBeNull()
	expect(screen.getByText('current.mkv')).toBeTruthy()

	await act(async () => {
		await vi.advanceTimersByTimeAsync(refreshRate)
	})
	expect(screen.getByText('refreshed.mkv')).toBeTruthy()
	const requestBodies = fetchFiles.mock.calls.map(([, options]) => options?.body?.toString())
	expect(requestBodies).toEqual(['hash=previous', 'hash=current', 'hash=current'])

	unmount()
	await vi.advanceTimersByTimeAsync(refreshRate * 2)
	expect(fetchFiles).toHaveBeenCalledTimes(3)
})

test('normalizes a bracketed file name without making it hidden', async () => {
	const name = '[Baws] Violet Evergarden The Movie v2 (BD 4K HEVC TrueHD) [04D69662].mkv'
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json([file(name)])))
	render(<TorrentDetailsFiles torrentHash="fixture" />, { wrapper: SettingsProvider })

	fireEvent.click(await screen.findByText(name))
	const input = await screen.findByLabelText<HTMLInputElement>('New name')
	fireEvent.click(screen.getByTitle('Normalize name'))
	expect(input.value).toBe('Baws.Violet.Evergarden.The.Movie.v2.BD.4K.HEVC.TrueHD.04D69662.mkv')
})

test('renames a nested file or folder from a focused dialog without changing its parent path', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>((url) =>
		Promise.resolve(String(url).endsWith('/files') ? Response.json([file('Series/Season/Episode.mkv')]) : new Response())
	)
	vi.stubGlobal('fetch', fetch)
	render(<TorrentDetailsFiles torrentHash="fixture" />, { wrapper: SettingsProvider })

	const fileLink = await screen.findByRole('link', { name: 'Episode.mkv' })
	fileLink.focus()
	fireEvent.keyDown(fileLink, { key: 'Enter', code: 'Enter' })
	fireEvent.keyUp(fileLink, { key: 'Enter', code: 'Enter' })
	const dialog = within(await screen.findByRole('dialog', { name: 'Rename file' }))
	const name = dialog.getByLabelText('New name')
	await waitFor(() => expect(document.activeElement).toBe(name))
	fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
	await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename file' })).toBeNull())
	await waitFor(() => expect(fileLink.closest('tr')?.contains(document.activeElement)).toBe(true))

	const rename = async (target: string, type: 'file' | 'folder', oldPath: string, newPath: string) => {
		fireEvent.click(screen.getByRole('link', { name: target }))
		const modal = within(await screen.findByRole('dialog', { name: `Rename ${type}` }))
		fireEvent.change(modal.getByLabelText('New name'), { target: { value: newPath.split('/').at(-1) } })
		fireEvent.click(modal.getByRole('button', { name: 'Save changes' }))
		await waitFor(() => expect(screen.queryByRole('dialog', { name: `Rename ${type}` })).toBeNull())
		const request = fetch.mock.calls.at(-2)
		expect(String(request?.[0])).toBe(type === 'file' ? '/api/v2/torrents/renameFile' : '/api/v2/torrents/renameFolder')
		expect(Object.fromEntries(new URLSearchParams(String(request?.[1]?.body)))).toEqual({ hash: 'fixture', oldPath, newPath })
	}
	await rename('Episode.mkv', 'file', 'Series/Season/Episode.mkv', 'Series/Season/Renamed.mkv')
	await rename('Season', 'folder', 'Series/Season', 'Series/Renamed')
})

test('clears the previous torrent’s files and rename dialog while the newly selected files load', async () => {
	const firstName = 'first.mkv'
	const secondName = 'second.mkv'
	let sendNewFiles: (response: Response) => void
	const pendingFiles = new Promise<Response>((resolve) => {
		sendNewFiles = resolve
	})
	const fetchFiles = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json([file(firstName)]))
		.mockReturnValueOnce(pendingFiles)
	vi.stubGlobal('fetch', fetchFiles)

	const { rerender } = render(<TorrentDetailsFiles torrentHash="first" />, { wrapper: SettingsProvider })
	fireEvent.click(await screen.findByText(firstName))
	await screen.findByLabelText('New name')
	rerender(<TorrentDetailsFiles torrentHash="second" />)

	expect(screen.queryByText(firstName)).toBeNull()
	expect(screen.queryByLabelText('New name')).toBeNull()
	expect(fetchFiles).toHaveBeenCalledTimes(2)

	await act(async () => sendNewFiles(Response.json([file(secondName)])))
	expect(screen.getByText(secondName)).toBeTruthy()
	expect(screen.queryByText(firstName)).toBeNull()
})

test('replaces breadcrumbs when a polled file with repeated path segments changes name', async () => {
	vi.useFakeTimers()
	const refreshRate = 250
	localStorage.setItem('torrentFilesRefreshRate', String(refreshRate))
	const fetchFiles = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json([file('old.mkv/old.mkv')]))
		.mockResolvedValueOnce(Response.json([file('new.mkv')]))
	vi.stubGlobal('fetch', fetchFiles)

	render(<TorrentDetailsFiles torrentHash="selected" />, { wrapper: SettingsProvider })
	await act(async () => vi.advanceTimersByTimeAsync(0))
	expect(screen.getAllByText('old.mkv')).toHaveLength(2)
	await act(async () => vi.advanceTimersByTimeAsync(refreshRate))

	expect(screen.getByText('new.mkv')).toBeTruthy()
	expect(screen.queryByText('old.mkv')).toBeNull()
})

const firstEpisode = 'Season 1/Episode.S01E02.mkv'
const secondEpisode = 'Season 2/Episode.S02E03.mkv'
const episodePattern = '^Episode\\.S(\\d+)E(\\d+)\\.mkv$'
const episodeReplacement = 'Episode $1-$2.mkv'
const batchRenameLabel = /Batch rename/
const fileMatchMethodLabel = /Match files by/
const targetHash = 'fixture-torrent'
const sourceHash = 'reference-torrent'
const sourceTorrentName = 'Reference release'

function batchRenameFixture(episodeFiles: QBittorrentTorrentFile[], referenceFiles: QBittorrentTorrentFile[] = []) {
	localStorage.setItem('torrentFilesRefreshRate', '60000')
	let files = episodeFiles
	let sourceFiles = referenceFiles
	const rename = vi.fn((_fields: Record<string, string>) => Promise.resolve(new Response()))
	const load = vi.fn((fields: Record<string, string>) => Response.json(fields.hash === sourceHash ? sourceFiles : files))
	const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
		const fields = Object.fromEntries(new URLSearchParams(init?.body?.toString()))
		if (String(url).endsWith('/torrents/files')) {
			return load(fields)
		}
		if (String(url).endsWith('/torrents/renameFile')) {
			const response = await rename(fields)
			if (response.ok) {
				files = files.map((entry) => (entry.name === fields.oldPath ? { ...entry, name: fields.newPath } : entry))
			}
			return response
		}
		throw new Error(`Unexpected fixture endpoint: ${url}`)
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<TorrentDetailsFiles
			torrentHash={targetHash}
			torrents={[
				{ hash: targetHash, name: 'Target torrent' },
				{ hash: sourceHash, name: sourceTorrentName },
			]}
		/>,
		{ wrapper: SettingsProvider }
	)
	return {
		rename,
		load,
		updateFiles(next: QBittorrentTorrentFile[]) {
			files = next
		},
		updateSourceFiles(next: QBittorrentTorrentFile[]) {
			sourceFiles = next
		},
	}
}

async function openBatchRename() {
	fireEvent.click(screen.getByRole('button', { name: batchRenameLabel }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Batch rename files' }))
	fireEvent.change(dialog.getByLabelText('Regex pattern'), { target: { value: episodePattern } })
	fireEvent.change(dialog.getByLabelText('Replacement'), { target: { value: episodeReplacement } })
	return dialog
}

test('previews regex capture-group replacements and renames files in their original folders one at a time', async () => {
	const initialFiles = [file(firstEpisode), file(secondEpisode, 1)]
	const { rename, load } = batchRenameFixture(initialFiles)
	let finishFirstRename: (response: Response) => void = () => undefined
	rename.mockReturnValueOnce(
		new Promise((resolve) => {
			finishFirstRename = resolve
		})
	)
	await screen.findByText('Episode.S02E03.mkv')
	const grid = within(screen.getByRole('grid', { name: 'Files information' }))
	const dialog = await openBatchRename()

	expect(dialog.getByText('Season 1/Episode 01-02.mkv')).toBeTruthy()
	expect(dialog.getByText('Season 2/Episode 02-03.mkv')).toBeTruthy()
	expect(rename).not.toHaveBeenCalled()

	const apply = dialog.getByRole('button', { name: 'Rename files' })
	fireEvent.click(apply)
	await waitFor(() =>
		expect(rename).toHaveBeenCalledExactlyOnceWith({
			hash: 'fixture-torrent',
			oldPath: firstEpisode,
			newPath: 'Season 1/Episode 01-02.mkv',
		})
	)
	expect(load.mock.calls.length).toBeGreaterThanOrEqual(2)
	fireEvent.click(apply)
	expect(rename).toHaveBeenCalledTimes(1)

	// qBittorrent can accept the rename before it reports the new path.
	load.mockReturnValueOnce(Response.json(initialFiles))
	await act(async () => finishFirstRename(new Response()))
	await dialog.findByText('2 of 2 files renamed.')
	await grid.findByText('Episode 02-03.mkv')
	expect(rename).toHaveBeenNthCalledWith(2, {
		hash: 'fixture-torrent',
		oldPath: secondEpisode,
		newPath: 'Season 2/Episode 02-03.mkv',
	})
	const verifications = load.mock.calls.flatMap(([fields], index) =>
		fields.indexes === '0' ? [load.mock.invocationCallOrder[index]] : []
	)
	expect(verifications).toHaveLength(2)
	expect(verifications[0]).toBeGreaterThan(rename.mock.invocationCallOrder[0])
	expect(verifications[1]).toBeLessThan(rename.mock.invocationCallOrder[1])
	expect(grid.getByText('Episode 01-02.mkv')).toBeTruthy()
})

test('limits the preview and rename request to selected file rows', async () => {
	const { rename } = batchRenameFixture([file(firstEpisode), file(secondEpisode, 1)])
	const selected = (await screen.findByText('Episode.S01E02.mkv')).closest('tr')
	if (!selected) {
		throw new Error('Expected the file name inside a table row.')
	}
	fireEvent.click(within(selected).getByText('0'))
	expect(selected.getAttribute('aria-selected')).toBe('true')

	const dialog = await openBatchRename()
	expect(dialog.getByText('Season 1/Episode 01-02.mkv')).toBeTruthy()
	expect(dialog.queryByText('Season 2/Episode 02-03.mkv')).toBeNull()
	fireEvent.click(dialog.getByRole('button', { name: 'Rename files' }))
	await waitFor(() =>
		expect(rename).toHaveBeenCalledExactlyOnceWith({
			hash: 'fixture-torrent',
			oldPath: firstEpisode,
			newPath: 'Season 1/Episode 01-02.mkv',
		})
	)
})

test('requires a new confirmation when qBittorrent reports that a file changed after the preview', async () => {
	const { rename, updateFiles } = batchRenameFixture([file(firstEpisode), file(secondEpisode, 1)])
	await screen.findByText('Episode.S01E02.mkv')
	const dialog = await openBatchRename()
	expect(dialog.getByText('Season 1/Episode 01-02.mkv')).toBeTruthy()
	updateFiles([file('Season 1/Episode.S01E04.mkv'), file(secondEpisode, 1)])
	fireEvent.click(dialog.getByRole('button', { name: 'Rename files' }))

	await dialog.findByText('The file list changed. Review the updated preview before renaming.')
	expect(dialog.getByText('Season 1/Episode 01-04.mkv')).toBeTruthy()
	expect(rename).not.toHaveBeenCalled()

	fireEvent.click(dialog.getByRole('button', { name: 'Rename files' }))
	await dialog.findByText('2 of 2 files renamed.')
	expect(rename).toHaveBeenNthCalledWith(1, expect.objectContaining({ oldPath: 'Season 1/Episode.S01E04.mkv' }))
})

test('stops after a rejected rename request and refreshes the files already renamed', async () => {
	const thirdEpisode = 'Season 2/Episode.S02E04.mkv'
	const { rename } = batchRenameFixture([file(firstEpisode), file(secondEpisode, 1), file(thirdEpisode, 2)])
	rename.mockResolvedValueOnce(new Response()).mockResolvedValueOnce(new Response(null, { status: 409 }))
	await screen.findByText('Episode.S01E02.mkv')
	const grid = within(screen.getByRole('grid', { name: 'Files information' }))
	const dialog = await openBatchRename()
	fireEvent.click(dialog.getByRole('button', { name: 'Rename files' }))

	await dialog.findByText('1 of 3 files renamed.')
	expect(dialog.getByRole('alert').textContent).toContain(secondEpisode)
	await grid.findByText('Episode 01-02.mkv')
	expect(grid.getByText('Episode.S02E03.mkv')).toBeTruthy()
	expect(grid.getByText('Episode.S02E04.mkv')).toBeTruthy()
	expect(rename).toHaveBeenCalledTimes(2)
	expect(rename).toHaveBeenNthCalledWith(2, expect.objectContaining({ oldPath: secondEpisode }))
})

const firstReference = 'Reference folder/Episode 1.mkv'
const secondReference = 'Reference folder/Episode 2.mkv'
const referenceFiles = [file(firstReference, 7), { ...file(secondReference, 4), size: 2048 }]
const destinationFiles = [file(firstEpisode), { ...file(secondEpisode, 1), size: 2048 }]

async function openCopyFilenames() {
	fireEvent.click(await screen.findByRole('button', { name: batchRenameLabel }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Batch rename files' }))
	fireEvent.click(dialog.getByRole('tab', { name: 'Copy from torrent' }))
	const picker = dialog.getByRole('combobox', { name: 'Source torrent' })
	fireEvent.change(picker, { target: { value: 'reference' } })
	fireEvent.keyDown(picker, { key: 'ArrowDown' })
	fireEvent.click(await screen.findByRole('option', { name: new RegExp(sourceTorrentName) }))
	await dialog.findByRole('grid', { name: 'File mappings' })
	return dialog
}

async function chooseSourceFile(dialog: Awaited<ReturnType<typeof openCopyFilenames>>, target: string, search: string) {
	fireEvent.click(await dialog.findByRole('button', { name: `Choose source for ${target}` }))
	const picker = dialog.getByRole('combobox', { name: 'Source file' })
	fireEvent.change(picker, { target: { value: search } })
	fireEvent.keyDown(picker, { key: 'ArrowDown' })
	fireEvent.click(await screen.findByRole('option', { name: new RegExp(search) }))
}

test('copies filenames by unique file sizes without requiring AbortSignal.any', async () => {
	vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
		throw new Error('AbortSignal.any is unavailable in this browser')
	})
	const { rename, load } = batchRenameFixture(destinationFiles, referenceFiles)
	const dialog = await openCopyFilenames()
	const preview = within(dialog.getByRole('grid', { name: 'Rename preview' }))
	expect(preview.getByText('Season 1/Episode 1.mkv')).toBeTruthy()
	expect(preview.getByText('Season 2/Episode 2.mkv')).toBeTruthy()
	expect(rename).not.toHaveBeenCalled()

	fireEvent.click(dialog.getByRole('button', { name: 'Copy filenames' }))
	await dialog.findByText('2 of 2 files renamed.')
	expect(load.mock.calls.filter(([fields]) => fields.hash === sourceHash)).toHaveLength(2)
	expect(rename.mock.calls.map(([fields]) => fields)).toEqual([
		{ hash: targetHash, oldPath: firstEpisode, newPath: 'Season 1/Episode 1.mkv' },
		{ hash: targetHash, oldPath: secondEpisode, newPath: 'Season 2/Episode 2.mkv' },
	])
})

test('supports manual mappings and skips an unassigned target when copying filenames', async () => {
	const { rename } = batchRenameFixture(destinationFiles, referenceFiles)
	const dialog = await openCopyFilenames()
	fireEvent.click(dialog.getByRole('button', { name: fileMatchMethodLabel }))
	fireEvent.click(await screen.findByRole('option', { name: 'Manual' }))
	await dialog.findByText('0 mapped · 2 unmapped')
	await chooseSourceFile(dialog, firstEpisode, 'Episode 2')
	await chooseSourceFile(dialog, secondEpisode, 'Episode 1')
	fireEvent.click(dialog.getByRole('button', { name: `Skip ${firstEpisode}` }))
	await dialog.findByText('1 mapped · 1 unmapped')
	const preview = within(dialog.getByRole('grid', { name: 'Rename preview' }))
	expect(preview.queryByText(firstEpisode)).toBeNull()
	expect(preview.getByText('Season 2/Episode 1.mkv')).toBeTruthy()

	fireEvent.click(dialog.getByRole('button', { name: 'Copy filenames' }))
	await dialog.findByText('1 of 1 files renamed.')
	expect(rename).toHaveBeenCalledExactlyOnceWith({ hash: targetHash, oldPath: secondEpisode, newPath: 'Season 2/Episode 1.mkv' })
})

test('requires a new confirmation when a source torrent filename changes after preview', async () => {
	const { rename, updateSourceFiles } = batchRenameFixture([destinationFiles[0]], referenceFiles)
	const dialog = await openCopyFilenames()
	expect(dialog.getByText('Season 1/Episode 1.mkv')).toBeTruthy()
	updateSourceFiles([file('Reference folder/Updated episode.mkv', 7), referenceFiles[1]])
	fireEvent.click(dialog.getByRole('button', { name: 'Copy filenames' }))

	await dialog.findByText('The file list changed. Review the updated preview before renaming.')
	expect(dialog.getByText('Season 1/Updated episode.mkv')).toBeTruthy()
	expect(rename).not.toHaveBeenCalled()

	fireEvent.click(dialog.getByRole('button', { name: 'Copy filenames' }))
	await dialog.findByText('1 of 1 files renamed.')
	expect(rename).toHaveBeenCalledExactlyOnceWith({
		hash: targetHash,
		oldPath: firstEpisode,
		newPath: 'Season 1/Updated episode.mkv',
	})
})
