import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { YouTubeDownloadSettingsButton, YouTubeDownloadSettingsDialog } from './YouTubeDownloadSettingsDialog.tsx'
import type { YouTubeDownloadSettings, YouTubeDownloadSettingsResponse, YouTubeSource } from './api.ts'

const globalSettings: YouTubeDownloadSettings = {
	maxHeight: 0,
	container: 'auto',
	subtitles: 'off',
	subtitleLanguages: [],
	embedMetadata: false,
	embedThumbnail: false,
}
const source: YouTubeSource = {
	id: 9,
	url: 'https://www.youtube.com/@Fixture/videos',
	kind: 'channel',
	label: 'Fixture source',
	paused: true,
	limit: 3,
	intervalSeconds: 0,
	videoCount: 0,
}

const globalPath = '/api/youtube/v1/download-settings'
const sourcePath = '/api/youtube/v1/sources/9/download-settings'
const resolutionButton = /Maximum resolution/
const subtitleButton = /Subtitles/

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

function mockSettings(path: string, initial: YouTubeDownloadSettingsResponse) {
	const requests: { method: string; settings?: YouTubeDownloadSettings | null }[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn((input: URL, init: RequestInit) => {
			const url = new URL(input)
			if (url.pathname !== path) {
				return Promise.resolve(Response.json({ error: `Unexpected settings path ${url.pathname}` }, { status: 404 }))
			}
			if (init.method === 'GET') {
				requests.push({ method: 'GET' })
				return Promise.resolve(Response.json(initial))
			}
			const { settings } = JSON.parse(String(init.body)) as { settings: YouTubeDownloadSettings | null }
			requests.push({ method: String(init.method), settings })
			return Promise.resolve(Response.json({ inherited: settings === null, settings: settings ?? globalSettings }))
		})
	)
	return requests
}

async function chooseOption(button: RegExp, option: string) {
	fireEvent.click(await screen.findByRole('button', { name: button }))
	fireEvent.click(await screen.findByRole('option', { name: option }))
	await screen.findByRole('button', { name: 'Save settings' })
}

test('opens the global settings and saves typed download options', async () => {
	const requests = mockSettings(globalPath, { settings: globalSettings, inherited: false })
	render(<YouTubeDownloadSettingsButton />)
	expect(requests).toEqual([])
	fireEvent.click(screen.getByRole('button', { name: 'Download settings' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Global YouTube download settings' }))
	await chooseOption(resolutionButton, '1080p')
	await chooseOption(subtitleButton, 'Uploaded and automatic subtitles')
	const languages = dialog.getByLabelText('Subtitle languages')
	fireEvent.change(languages, { target: { value: 'en.*' } })
	expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save settings' }).disabled).toBe(true)
	fireEvent.change(languages, { target: { value: 'en, fr-CA' } })
	fireEvent.click(dialog.getByRole('switch', { name: 'Embed thumbnail' }))
	expect(dialog.getByText('Automatic container selection uses MKV when embedding a thumbnail.')).toBeTruthy()
	fireEvent.click(dialog.getByRole('button', { name: 'Save settings' }))
	await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	expect(requests).toEqual([
		{ method: 'GET' },
		{
			method: 'PUT',
			settings: { ...globalSettings, maxHeight: 1080, subtitles: 'auto', subtitleLanguages: ['en', 'fr-CA'], embedThumbnail: true },
		},
	])
})

test('creates a source override from the inherited profile', async () => {
	const inheritedSettings = { ...globalSettings, maxHeight: 720 }
	const requests = mockSettings(sourcePath, { settings: inheritedSettings, inherited: true })
	const onClose = vi.fn()
	render(<YouTubeDownloadSettingsDialog source={source} onClose={onClose} />)
	const dialog = within(await screen.findByRole('dialog', { name: 'YouTube source download settings' }))
	const inherit = await dialog.findByRole<HTMLInputElement>('switch', { name: 'Use global settings' })
	expect(inherit.checked).toBe(true)
	const resolution = dialog.getByRole('button', { name: resolutionButton })
	expect(resolution.textContent).toContain('720p')
	fireEvent.click(inherit)
	fireEvent.click(dialog.getByRole('switch', { name: 'Embed metadata and chapters' }))
	fireEvent.click(dialog.getByRole('button', { name: 'Save settings' }))
	await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
	expect(requests).toEqual([{ method: 'GET' }, { method: 'PUT', settings: { ...inheritedSettings, embedMetadata: true } }])
})

test('removes a source override to restore global settings', async () => {
	const requests = mockSettings(sourcePath, { settings: { ...globalSettings, container: 'mkv' }, inherited: false })
	const onClose = vi.fn()
	render(<YouTubeDownloadSettingsDialog source={source} onClose={onClose} />)
	const dialog = within(await screen.findByRole('dialog'))
	const inherit = await dialog.findByRole<HTMLInputElement>('switch', { name: 'Use global settings' })
	expect(inherit.checked).toBe(false)
	fireEvent.click(inherit)
	expect(dialog.getByText('This source will use the global download settings after saving.')).toBeTruthy()
	fireEvent.click(dialog.getByRole('button', { name: 'Save settings' }))
	await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
	expect(requests).toEqual([{ method: 'GET' }, { method: 'PUT', settings: null }])
})
