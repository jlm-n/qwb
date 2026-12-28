import type { YouTubeImportPreview, YouTubeSource } from '@/components/youtube/api'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryYouTubePage } from './library-youtube.tsx'

const apiPrefix = '/api/youtube/v1/'
const automaticCadence = /Every 5 min/
const automaticIntervalPrefix = /Every/
const channelRow = /Fixture channel/
const pausedRow = /Paused fixture/
const unmappedRow = /Unmapped fixture/
const channelThumbnail = 'https://yt3.ggpht.com/fixture-photo=s88-c-k-c0x00ffffff-no-rj'
const source: YouTubeSource = {
	id: 1,
	url: 'https://www.youtube.com/@fixture',
	kind: 'channel',
	label: 'Fixture channel',
	paused: true,
	limit: 3,
	intervalSeconds: 0,
	videoCount: 0,
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

function youtubeApi(handle: (path: string, method: string, init?: RequestInit) => Response) {
	const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
		const url = new URL(String(input))
		const path = url.pathname.replace(apiPrefix, '')
		const method = init?.method ?? 'GET'
		if (path === 'status') {
			return Promise.resolve(
				Response.json({ available: true, verificationAvailable: true, tvdbAvailable: true, automaticDownloadAvailable: true })
			)
		}
		if (path === 'refresh' && method === 'GET') {
			return Promise.resolve(new Response(null, { status: 204 }))
		}
		return Promise.resolve(handle(path, method, init))
	})
	vi.stubGlobal('fetch', fetch)
	return fetch
}

test('shows the configured interval only for an active YouTube source with a local folder', async () => {
	youtubeApi(() =>
		Response.json({
			sources: [
				{ ...source, paused: false, intervalSeconds: 300, localFolder: 'Fixture' },
				{ ...source, id: 2, label: 'Paused fixture', intervalSeconds: 300, localFolder: 'Paused' },
				{ ...source, id: 3, label: 'Unmapped fixture', paused: false, intervalSeconds: 300 },
			],
		})
	)
	renderSources()
	const scheduled = await screen.findByText(automaticCadence)
	expect(scheduled.closest('tr')?.textContent).toContain(source.label)
	expect(within(screen.getByRole('row', { name: pausedRow })).queryByText(automaticIntervalPrefix)).toBeNull()
	expect(within(screen.getByRole('row', { name: unmappedRow })).getByText('Needs folder')).toBeTruthy()
})

test('refreshes all eligible sources and shows progress before reloading the library', async () => {
	let finished = false
	youtubeApi((path, method) => {
		if (path === 'refresh' && method === 'POST') {
			return Response.json({ id: 11, status: 'running', total: 3, completed: 1, failed: 0 }, { status: 202 })
		}
		if (path === 'refresh-jobs/11') {
			finished = true
			return Response.json({ id: 11, status: 'succeeded', total: 3, completed: 3, skipped: 1, failed: 0 })
		}
		if (path === 'sources') {
			return Response.json({ sources: [finished ? { ...source, label: 'Refreshed channel' } : source] })
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	fireEvent.click(await screen.findByRole('button', { name: 'Refresh YouTube' }))
	const progress = await screen.findByRole('progressbar', { name: 'Refreshing YouTube' })
	expect(progress.getAttribute('aria-valuenow')).toBe('1')
	expect(progress.getAttribute('aria-valuemax')).toBe('3')
	expect(await screen.findByRole('link', { name: 'Refreshed channel' }, { timeout: 3_000 })).toBeTruthy()
	expect(screen.getByText('YouTube refresh · 3 / 3 sources · 1 skipped')).toBeTruthy()
})

function renderSources() {
	return render(
		<MemoryRouter initialEntries={['/library/youtube']}>
			<LibraryYouTubePage />
		</MemoryRouter>
	)
}

async function openSourceAction(label: string, action: string) {
	fireEvent.click(await screen.findByRole('button', { name: `Actions for ${label}` }))
	fireEvent.click(await screen.findByRole('menuitem', { name: action }))
}

test('adds, edits, changes pause state and confirms removal of a YouTube source', async () => {
	let current: YouTubeSource | undefined
	const requests: string[] = []
	youtubeApi((path, method, init) => {
		if (path === 'sources' && method === 'GET') {
			return Response.json({ sources: current ? [current] : [] })
		}
		requests.push(`${method} ${path}`)
		if (method === 'POST' || method === 'PATCH') {
			current = { ...source, ...JSON.parse(String(init?.body)) }
			return Response.json(current)
		}
		if (method === 'DELETE') {
			current = undefined
			return new Response(null, { status: 204 })
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
	const add = within(await screen.findByRole('dialog', { name: 'Add YouTube source' }))
	fireEvent.change(add.getByLabelText('YouTube URL'), { target: { value: source.url } })
	fireEvent.change(add.getByLabelText('Label'), { target: { value: source.label } })
	expect(add.getByRole<HTMLInputElement>('switch', { name: 'Paused' }).checked).toBe(true)
	fireEvent.click(add.getByRole('button', { name: 'Add source' }))
	expect(await screen.findByRole('link', { name: source.label })).toBeTruthy()
	expect(await screen.findByText('Paused')).toBeTruthy()

	await openSourceAction(source.label, 'Enable')
	expect(await screen.findByText('Enabled')).toBeTruthy()
	await openSourceAction(source.label, 'Edit')
	const edit = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	fireEvent.change(edit.getByLabelText('Label'), { target: { value: 'New label' } })
	fireEvent.change(edit.getByLabelText('Video discovery limit'), { target: { value: 7 } })
	fireEvent.click(edit.getByRole('button', { name: 'Save changes' }))
	expect(await screen.findByRole('link', { name: 'New label' })).toBeTruthy()
	expect(current?.limit).toBe(7)

	await openSourceAction('New label', 'Remove')
	const remove = within(await screen.findByRole('dialog', { name: 'Remove YouTube source' }))
	expect(requests).toEqual(['POST sources', 'PATCH sources/1', 'PATCH sources/1'])
	fireEvent.click(remove.getByRole('button', { name: 'Remove source' }))
	expect(await screen.findByText('No YouTube sources.')).toBeTruthy()
	expect(requests).toEqual(['POST sources', 'PATCH sources/1', 'PATCH sources/1', 'DELETE sources/1'])
})

test('creates one channel that syncs both selected and manually entered playlists', async () => {
	const discovered = 'https://www.youtube.com/playlist?list=PL_sample'
	const manual = 'https://www.youtube.com/playlist?list=PL_manual'
	const another = 'https://www.youtube.com/playlist?list=PL_other'
	let current: YouTubeSource | undefined
	youtubeApi((path, method, init) => {
		if (path === 'sources' && method === 'GET') {
			return Response.json({ sources: current ? [current] : [] })
		}
		if (path === 'playlists' && method === 'POST') {
			expect(JSON.parse(String(init?.body))).toEqual({ url: source.url })
			return Response.json({
				playlists: [
					{ url: another, title: 'Another playlist' },
					{ url: discovered, title: 'From the channel' },
				],
			})
		}
		if (path === 'sources' && method === 'POST') {
			current = { ...source, ...JSON.parse(String(init?.body)) }
			return Response.json(current)
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
	const add = within(await screen.findByRole('dialog', { name: 'Add YouTube source' }))
	expect(add.getByRole<HTMLInputElement>('radio', { name: 'All channel videos' }).checked).toBe(true)
	fireEvent.change(add.getByLabelText('YouTube URL'), { target: { value: discovered } })
	expect(add.getByRole<HTMLButtonElement>('button', { name: 'Add source' }).disabled).toBe(true)
	fireEvent.change(add.getByLabelText('YouTube URL'), { target: { value: source.url } })
	fireEvent.change(add.getByLabelText('Label'), { target: { value: source.label } })
	fireEvent.click(add.getByRole('radio', { name: 'Selected playlists' }))
	expect(add.getByRole<HTMLButtonElement>('button', { name: 'Add source' }).disabled).toBe(true)
	fireEvent.change(add.getByLabelText('Playlist URLs'), {
		target: { value: `${discovered}\nhttps://m.youtube.com/watch?v=example&list=PL_manual` },
	})
	fireEvent.click(add.getByRole('button', { name: 'Load channel playlists' }))
	expect((await add.findByRole<HTMLInputElement>('checkbox', { name: 'From the channel' })).checked).toBe(true)
	fireEvent.click(await add.findByRole('checkbox', { name: 'Another playlist' }))
	fireEvent.click(add.getByRole('button', { name: 'Add source' }))
	expect(await screen.findByRole('link', { name: source.label })).toBeTruthy()
	expect(await screen.findByText('3 playlists')).toBeTruthy()
	expect(current).toMatchObject({ syncMode: 'playlists', playlistUrls: [discovered, manual, another] })
})

test('converts an existing playlist to a channel while retaining its playlist and folder', async () => {
	const originalUrl = 'https://www.youtube.com/playlist?list=PL_existing'
	let current: YouTubeSource = { ...source, kind: 'playlist', url: originalUrl, localFolder: 'Existing downloads' }
	youtubeApi((path, method, init) => {
		if (path === 'sources' && method === 'GET') {
			return Response.json({ sources: [current] })
		}
		if (path === 'sources/1' && method === 'PATCH') {
			const converted = JSON.parse(String(init?.body))
			expect(converted).toMatchObject({ url: source.url, syncMode: 'playlists', playlistUrls: [originalUrl] })
			current = { ...current, ...converted, kind: 'channel' }
			return Response.json(current)
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	expect(await screen.findByText('Standalone playlist')).toBeTruthy()
	await openSourceAction(source.label, 'Edit')
	const edit = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	fireEvent.click(edit.getByRole('switch', { name: 'Use this playlist under a channel' }))
	expect(edit.getByLabelText<HTMLTextAreaElement>('Playlist URLs').value).toBe(originalUrl)
	fireEvent.change(edit.getByLabelText('YouTube URL'), { target: { value: source.url } })
	fireEvent.click(edit.getByRole('button', { name: 'Save changes' }))
	expect(await screen.findByText('1 playlist')).toBeTruthy()
	expect(current.localFolder).toBe('Existing downloads')
})

test('confirms deletion of the assigned YouTube folder and sends its exact path', async () => {
	const localFolder = 'Channels/Épisodes 100% & extras'
	let removed = false
	const fetch = youtubeApi((path, method) => {
		if (path === 'sources' && method === 'GET') {
			return Response.json({ sources: removed ? [] : [{ ...source, localFolder }] })
		}
		if (path === 'sources/1' && method === 'DELETE') {
			removed = true
			return new Response(null, { status: 204 })
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	await openSourceAction(source.label, 'Remove')
	const dialog = within(await screen.findByRole('dialog', { name: 'Remove YouTube source' }))
	expect(dialog.getByText(localFolder).closest('p')?.textContent).toContain('permanently deletes')
	expect(removed).toBe(false)
	fireEvent.click(dialog.getByRole('button', { name: 'Delete source and files' }))
	expect(await screen.findByText('No YouTube sources.')).toBeTruthy()
	const deletes = fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')
	expect(deletes.map(([input]) => new URL(String(input)).searchParams.get('folder'))).toEqual([localFolder])
})

test('shows progress for a manual check and links to the channel episodes', async () => {
	let checked = false
	const requests: string[] = []
	youtubeApi((path, method) => {
		requests.push(`${method} ${path}`)
		switch (path) {
			case 'sources':
				return Response.json({
					sources: [
						checked
							? {
									...source,
									thumbnailUrl: channelThumbnail,
									title: 'Official title',
									videoCount: 2,
									lastSuccessfulAt: '2026-01-01T04:05:06Z',
								}
							: source,
					],
				})
			case 'sources/1/verify':
				return Response.json({ id: 8, sourceId: 1, status: 'queued' }, { status: 202 })
			case 'jobs/8': {
				checked = true
				return Response.json({ id: 8, sourceId: 1, status: 'succeeded' })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	renderSources()
	const sourceRow = await screen.findByRole('row', { name: channelRow })
	expect(sourceRow.querySelector('img')).toBeNull()
	fireEvent.click(await screen.findByRole('button', { name: 'Verify Fixture channel' }))
	expect(await screen.findByRole('progressbar', { name: 'Verifying Fixture channel' })).toBeTruthy()
	expect(await screen.findByText('Verified', {}, { timeout: 3_000 })).toBeTruthy()
	expect(screen.queryByRole('progressbar', { name: 'Verifying Fixture channel' })).toBeNull()
	expect(screen.getByText('Paused')).toBeTruthy()
	expect(requests).toContain('POST sources/1/verify')
	expect(requests).toContain('GET jobs/8')
	expect(requests).not.toContain('GET sources/1/videos')
	const openVideos = await screen.findByRole('link', { name: 'View episodes for Fixture channel' })
	const avatar = openVideos.closest('tr')?.querySelector('img')
	expect(avatar?.getAttribute('src')).toBe(channelThumbnail)
	expect(avatar?.getAttribute('referrerpolicy')).toBe('no-referrer')
	expect(openVideos.getAttribute('href')).toBe('/library/youtube/1')
	expect(openVideos.textContent).toBe('2')
})

test('uses the fetched title for an unlabeled source and handles a missing preview', async () => {
	youtubeApi(() => Response.json({ sources: [{ ...source, label: '', title: 'Official title', thumbnailUrl: channelThumbnail }] }))
	renderSources()
	const sourceLink = await screen.findByRole('link', { name: 'Official title' })
	const sourceRow = sourceLink.closest('tr')
	const preview = sourceRow?.querySelector('img')
	expect(preview).toBeTruthy()
	if (preview) {
		fireEvent.error(preview)
	}
	expect(sourceRow?.querySelector('img')).toBeNull()
	expect(sourceLink.getAttribute('href')).toBe('/library/youtube/1')
})

test('shows the TVDB title and poster in the library and keeps the source details link in poster view', async () => {
	const tvdbMatch = { id: 33, title: 'TVDB series', slug: 'fixture-series', posterUrl: 'https://artworks.thetvdb.com/fixture.jpg' }
	youtubeApi(() => Response.json({ sources: [{ ...source, label: '', title: 'Official title', tvdbMatch }] }))
	renderSources()
	const title = await screen.findByRole('link', { name: tvdbMatch.title })
	expect(title.getAttribute('href')).toBe('/library/youtube/1')
	expect(title.closest('tr')?.querySelector('img')?.getAttribute('src')).toBe(tvdbMatch.posterUrl)
	expect(screen.getByRole('link', { name: 'View TVDB series on TVDB' }).getAttribute('href')).toBe(
		'https://www.thetvdb.com/series/fixture-series'
	)
	fireEvent.click(screen.getByRole('button', { name: 'Posters' }))
	const poster = await screen.findByRole('link', { name: tvdbMatch.title })
	expect(poster.getAttribute('href')).toBe('/library/youtube/1')
	expect(poster.querySelector('img')?.getAttribute('src')).toBe(tvdbMatch.posterUrl)
})

test('previews script and archive before applying import and reports a paused source', async () => {
	const script = '# yt-dlp --playlist-end 3 https://www.youtube.com/@fixture'
	const archive = 'youtube archived123'
	const preview: YouTubeImportPreview = {
		sources: [{ ...source, line: 1, status: 'ready' }],
		archive: { valid: 1, existing: 0, duplicates: 0, ignored: 0 },
	}
	const requests: { path: string; input: object }[] = []
	youtubeApi((path, method, init) => {
		if (path === 'sources') {
			return Response.json({ sources: requests.some((request) => request.path === 'import/apply') ? [source] : [] })
		}
		requests.push({ path, input: JSON.parse(String(init?.body)) })
		if (method === 'POST' && path === 'import/preview') {
			return Response.json(preview)
		}
		if (method === 'POST' && path === 'import/apply') {
			return Response.json({ sourcesAdded: 1, archiveAdded: 1 })
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	renderSources()
	fireEvent.click(await screen.findByRole('button', { name: 'Import' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'Import YouTube sources and archive' }))
	const importButton = dialog.getByRole<HTMLButtonElement>('button', { name: 'Import' })
	fireEvent.change(dialog.getByLabelText('Source script'), { target: { value: script } })
	fireEvent.change(dialog.getByLabelText('yt-dlp download archive'), { target: { value: archive } })
	expect(importButton.disabled).toBe(true)
	fireEvent.click(dialog.getByRole('button', { name: 'Preview import' }))
	expect(await dialog.findByText('Ready to import')).toBeTruthy()
	expect(dialog.getByText('Line 1 · Commented out in script · 3 videos per check')).toBeTruthy()
	expect(dialog.getByText('New sources start paused.')).toBeTruthy()
	expect(requests).toEqual([{ path: 'import/preview', input: { script, archive } }])
	const revisedArchive = `${archive}\n`
	fireEvent.change(dialog.getByLabelText('yt-dlp download archive'), { target: { value: revisedArchive } })
	expect(importButton.disabled).toBe(true)
	fireEvent.click(dialog.getByRole('button', { name: 'Preview import' }))
	expect(await dialog.findByText('Ready to import')).toBeTruthy()
	fireEvent.click(importButton)
	expect(await screen.findByRole('link', { name: source.label })).toBeTruthy()
	expect(screen.getByText('1 source imported · 1 archive ID imported')).toBeTruthy()
	expect(requests).toHaveLength(3)
	expect(requests.at(-1)).toEqual({ path: 'import/apply', input: { script, archive: revisedArchive } })
})
