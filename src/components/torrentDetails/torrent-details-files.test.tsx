import { SettingsProvider } from '@/contexts/SettingsProvider'
import { QBittorrentFilePriority, type QBittorrentTorrentFile } from '@/types/QBittorrentTorrentFile'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { TorrentDetailsFiles } from './TorrentDetailsFiles.tsx'

afterEach(() => {
	cleanup()
	vi.useRealTimers()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function file(name: string): QBittorrentTorrentFile {
	return {
		availability: 1,
		index: 0,
		is_seed: true,
		name,
		piece_range: [0, 0],
		priority: QBittorrentFilePriority.NORMAL,
		progress: 1,
		size: 1024,
	}
}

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
