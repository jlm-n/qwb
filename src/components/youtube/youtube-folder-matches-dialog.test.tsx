import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { YouTubeFolderMatchesDialog } from './YouTubeFolderMatchesDialog.tsx'
import type { YouTubeSource } from './api.ts'

const previewPath = '/api/youtube/v1/folder-matches/preview'
const applyPath = '/api/youtube/v1/folder-matches/apply'
const scanButton = 'Scan YouTube folders'
const originalSelection = 'Link selected folders'
const choosePlaylistButton = /Choose folder for Fixture playlist/
const channelChoice = /Link folder for Fixture channel/
const otherChannelChoice = /Link folder for Other channel/

const preview = {
	previewId: 'preview-1',
	scannedFolders: 5,
	skippedFolders: 1,
	matches: [
		{
			sourceId: 1,
			sourceName: 'Fixture channel',
			sourceUrl: 'https://www.youtube.com/@Fixture/videos',
			kind: 'channel',
			status: 'suggested',
			candidates: [{ folder: 'Fixture', matchedBy: 'name' }],
		},
		{
			sourceId: 2,
			sourceName: 'Fixture playlist',
			sourceUrl: 'https://www.youtube.com/playlist?list=fixture',
			kind: 'playlist',
			status: 'ambiguous',
			candidates: [
				{ folder: 'Fixture playlist A', matchedBy: 'video-id', videoMatches: 2 },
				{ folder: 'Fixture playlist B', matchedBy: 'video-id', videoMatches: 2 },
			],
		},
		{
			sourceId: 3,
			sourceName: 'Other channel',
			sourceUrl: 'https://www.youtube.com/@other/videos',
			kind: 'channel',
			status: 'suggested',
			candidates: [{ folder: 'fixture/2026', matchedBy: 'video-id', videoMatches: 1 }],
		},
		{
			sourceId: 4,
			sourceName: 'Existing channel',
			sourceUrl: 'https://www.youtube.com/@existing/videos',
			kind: 'channel',
			status: 'assigned',
			currentFolder: 'Existing',
			candidates: [],
		},
		{
			sourceId: 5,
			sourceName: 'Missing channel',
			sourceUrl: 'https://www.youtube.com/@missing/videos',
			kind: 'channel',
			status: 'unmatched',
			candidates: [],
		},
	],
}

const appliedSources: YouTubeSource[] = [
	{
		id: 1,
		url: preview.matches[0].sourceUrl,
		kind: 'channel',
		label: 'Fixture channel',
		paused: true,
		limit: 3,
		intervalSeconds: 0,
		videoCount: 0,
	},
	{
		id: 2,
		url: preview.matches[1].sourceUrl,
		kind: 'playlist',
		label: 'Fixture playlist',
		paused: true,
		limit: 3,
		intervalSeconds: 0,
		videoCount: 0,
	},
]

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

function mockFolderRequests({ stale = false }: { stale?: boolean } = {}) {
	const requests: { method: string | undefined; path: string; body?: unknown }[] = []
	let scans = 0
	vi.stubGlobal(
		'fetch',
		vi.fn((input: URL, init: RequestInit) => {
			const path = input.pathname
			requests.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : undefined })
			switch (path) {
				case previewPath: {
					scans++
					return Promise.resolve(Response.json({ ...preview, previewId: `preview-${scans}` }))
				}
				case applyPath:
					return Promise.resolve(
						stale
							? Response.json({ error: 'Folder scan has expired. Scan again.' }, { status: 409 })
							: Response.json({ sources: appliedSources })
					)
				default:
					return Promise.resolve(Response.json({ error: `Unexpected request ${path}` }, { status: 404 }))
			}
		})
	)
	return requests
}

test('requires a configured YouTube media root for folder matching', () => {
	const requests = mockFolderRequests()
	render(<YouTubeFolderMatchesDialog enabled={false} onApplied={vi.fn()} />)
	const button = screen.getByRole<HTMLButtonElement>('button', { name: scanButton })
	expect(button.disabled).toBe(true)
	fireEvent.click(button)
	expect(requests).toEqual([])
})

test('scans folders and links only the confirmed matches', async () => {
	const requests = mockFolderRequests()
	const onApplied = vi.fn()
	render(<YouTubeFolderMatchesDialog enabled={true} onApplied={onApplied} />)
	expect(requests).toEqual([])
	fireEvent.click(screen.getByRole('button', { name: scanButton }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Review YouTube folder matches' }))
	const channel = await dialog.findByRole<HTMLInputElement>('checkbox', { name: channelChoice })
	const otherChannel = dialog.getByRole<HTMLInputElement>('checkbox', { name: otherChannelChoice })
	expect(channel.checked).toBe(false)
	expect(otherChannel.disabled).toBe(false)
	expect(dialog.getByText('5 folders scanned · 1 unreadable folder')).toBeTruthy()
	expect(dialog.getByText('Already assigned (1)')).toBeTruthy()
	expect(dialog.getByText('No folder found (1)')).toBeTruthy()
	expect(dialog.getByRole<HTMLButtonElement>('button', { name: originalSelection }).disabled).toBe(true)
	fireEvent.click(channel)
	expect(otherChannel.disabled).toBe(true)
	fireEvent.click(dialog.getByRole('button', { name: choosePlaylistButton }))
	const folder = await screen.findByRole('option', { name: 'Fixture playlist A' })
	expect(within(folder).getByText('2 matching video IDs')).toBeTruthy()
	fireEvent.click(folder)
	const confirm = await screen.findByRole('button', { name: 'Link 2 folders' })
	expect(requests).toEqual([{ method: 'POST', path: previewPath }])
	fireEvent.click(confirm)
	expect(await dialog.findByRole('status')).toHaveProperty('textContent', '2 folders linked.')
	expect(onApplied).toHaveBeenCalledExactlyOnceWith(appliedSources)
	expect(requests).toEqual([
		{ method: 'POST', path: previewPath },
		{
			method: 'POST',
			path: applyPath,
			body: {
				previewId: 'preview-1',
				matches: [
					{ sourceId: 1, folder: 'Fixture' },
					{ sourceId: 2, folder: 'Fixture playlist A' },
				],
			},
		},
	])
})

test('keeps scan errors visible and resets selections when rescanning', async () => {
	const requests = mockFolderRequests({ stale: true })
	const onApplied = vi.fn()
	render(<YouTubeFolderMatchesDialog enabled={true} onApplied={onApplied} />)
	fireEvent.click(screen.getByRole('button', { name: scanButton }))
	const channelRole = { name: channelChoice }
	fireEvent.click(await screen.findByRole('checkbox', channelRole))
	fireEvent.click(screen.getByRole('button', { name: 'Link 1 folder' }))
	expect(await screen.findByText('Folder scan has expired. Scan again.')).toBeTruthy()
	expect(screen.getByRole<HTMLInputElement>('checkbox', channelRole).checked).toBe(true)
	expect(onApplied).not.toHaveBeenCalled()
	fireEvent.click(screen.getByRole('button', { name: 'Scan again' }))
	expect((await screen.findByRole<HTMLInputElement>('checkbox', channelRole)).checked).toBe(false)
	expect(screen.queryByText('Folder scan has expired. Scan again.')).toBeNull()
	expect(requests.map(({ path }) => path)).toEqual([previewPath, applyPath, previewPath])
})
