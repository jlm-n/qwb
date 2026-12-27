import type { YouTubeSource, YouTubeVideo } from '@/components/youtube/api'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { LibraryYouTubeSourcePage } from './library-youtube-source.tsx'

const source: YouTubeSource = {
	id: 42,
	url: 'https://www.youtube.com/@demo/videos',
	kind: 'channel',
	label: '',
	title: 'Demo Channel',
	paused: true,
	limit: 3,
	intervalSeconds: 0,
	videoCount: 0,
}

const episode: YouTubeVideo = {
	id: 'episode0001',
	url: 'https://www.youtube.com/watch?v=episode0001',
	title: 'An archived episode',
	thumbnailUrl: 'https://i.ytimg.com/vi/episode0001/mqdefault.jpg',
	archived: true,
	airDate: '2026-03-04',
	duration: 200,
}
const paginationLabel = /pagination/i
const automaticDownloadFrequencyLabel = /Automatic download frequency/
const frequencyUnitLabel = /Frequency unit/

function renderSourcePage(
	handle: (path: string, method: string, init?: RequestInit) => Response | Promise<Response>,
	storageAvailable = false
) {
	const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
		const { pathname, search } = new URL(String(input))
		const path = pathname.replace('/api/youtube/v1/', '') + search
		return Promise.resolve(
			path === 'status'
				? Response.json({
						available: true,
						verificationAvailable: true,
						tvdbAvailable: true,
						storageAvailable,
						downloadAvailable: storageAvailable,
						automaticDownloadAvailable: storageAvailable,
					})
				: handle(path, init?.method ?? 'GET', init)
		)
	})
	vi.stubGlobal('fetch', fetch)
	render(
		<MemoryRouter initialEntries={['/library/youtube/42']}>
			<Routes>
				<Route path="/library/youtube/:id" element={<LibraryYouTubeSourcePage />} />
			</Routes>
		</MemoryRouter>
	)
	return fetch
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
	localStorage.clear()
})

test('opens the source download settings from the source actions', async () => {
	renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(source)
			case 'GET sources/42/videos':
				return Response.json({ videos: [] })
			case 'GET sources/42/download-settings':
				return Response.json({
					inherited: true,
					settings: {
						maxHeight: 0,
						container: 'auto',
						subtitles: 'off',
						subtitleLanguages: [],
						embedMetadata: false,
						embedThumbnail: false,
					},
				})
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	fireEvent.click(await screen.findByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Download settings' }))
	const dialog = within(await screen.findByRole('dialog', { name: 'YouTube source download settings' }))
	expect((await dialog.findByRole<HTMLInputElement>('switch', { name: 'Use global settings' })).checked).toBe(true)
})

test('edits the automatic download frequency without enabling a paused source', async () => {
	let current = { ...source, intervalSeconds: 14_400 }
	let saved: Partial<YouTubeSource> = {}
	renderSourcePage((path, method, init) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/videos':
				return Response.json({ videos: [] })
			case 'PATCH sources/42': {
				saved = JSON.parse(String(init?.body))
				current = { ...current, ...saved }
				return Response.json(current)
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	expect(await screen.findByText('Paused · Every 4 hr')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit source' }))
	const edit = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	const frequency = edit.getByRole<HTMLInputElement>('spinbutton', { name: automaticDownloadFrequencyLabel })
	expect(frequency.value).toBe('4')
	expect(edit.getByRole<HTMLInputElement>('switch', { name: 'Paused' }).checked).toBe(true)
	fireEvent.click(edit.getByRole('button', { name: frequencyUnitLabel }))
	fireEvent.click(await screen.findByRole('option', { name: 'Minutes' }))
	const save = await edit.findByRole('button', { name: 'Save changes' })
	fireEvent.change(frequency, { target: { value: '45' } })
	fireEvent.click(save)
	expect(await screen.findByText('Paused · Every 45 min')).toBeTruthy()
	expect(saved).toMatchObject({ intervalSeconds: 2_700, paused: true })

	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit source' }))
	const reopened = within(await screen.findByRole('dialog', { name: 'Edit YouTube source' }))
	fireEvent.change(reopened.getByRole('spinbutton', { name: automaticDownloadFrequencyLabel }), { target: { value: '0' } })
	fireEvent.click(reopened.getByRole('button', { name: 'Save changes' }))
	expect(await screen.findByText('Off')).toBeTruthy()
	expect(saved).toMatchObject({ intervalSeconds: 0, paused: true })
})

test('shows schedule timing and discovers an automatic download without posting a manual request', { timeout: 10_000 }, async () => {
	const current = {
		...source,
		paused: false,
		localFolder: 'Demo Channel',
		intervalSeconds: 3_600,
		nextAutomaticCheckAt: '2099-03-04T15:00:00Z',
		videoCount: 1,
	}
	let discoveries = 0
	const job = { id: 21, sourceId: 42, videoId: episode.id, automatic: true }
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'GET sources/42/downloads': {
				discoveries += 1
				return Response.json({ jobs: discoveries > 1 ? [{ ...job, status: 'running', progress: 20 }] : [] })
			}
			case 'GET download-jobs/21':
				return Response.json({ ...job, status: 'succeeded', skipped: true })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Every 1 hr')).toBeTruthy()
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(current.nextAutomaticCheckAt)
	expect(await screen.findByText('Automatic · Downloading', {}, { timeout: 7_000 })).toBeTruthy()
	expect(await screen.findByRole('button', { name: `Download ${episode.title}` })).toBeTruthy()
	expect(screen.queryByText('Downloaded')).toBeNull()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('refreshes the schedule and episodes while visible even without a download job', async () => {
	const originalNext = '2099-03-04T15:00:00Z'
	const updatedNext = '2099-03-04T16:00:00Z'
	let current = { ...source, paused: false, localFolder: 'Demo Channel', intervalSeconds: 3_600, nextAutomaticCheckAt: originalNext }
	let videos: YouTubeVideo[] = []
	const fetch = renderSourcePage((path) => {
		switch (path) {
			case 'sources/42':
				return Response.json(current)
			case 'sources/42/scan':
				return new Response(null, { status: 204 })
			case 'sources/42/downloads':
				return Response.json({ jobs: [] })
			case 'sources/42/videos':
				return Response.json({ videos })
			default:
				throw new Error(`Unexpected request ${path}`)
		}
	}, true)
	await screen.findByText('Every 1 hr')
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(originalNext)
	current = { ...current, nextAutomaticCheckAt: updatedNext, videoCount: 1 }
	videos = [episode]
	fireEvent(document, new Event('visibilitychange'))
	expect(await screen.findByRole('link', { name: episode.title })).toBeTruthy()
	expect(screen.getByText('Next check', { exact: false }).querySelector('time')?.dateTime).toBe(updatedNext)
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('opens a matched source through its own route with a searchable episode table', async () => {
	const match = {
		id: 502,
		title: 'Demo show',
		year: 2023,
		slug: 'demo-show',
		posterUrl: 'https://artworks.thetvdb.com/banners/demo-poster.jpg',
	}
	let current: YouTubeSource = {
		...source,
		videoCount: 2,
		tvdbMatch: match,
		lastSuccessfulAt: '2026-03-04T15:00:00Z',
	}
	const newer = { ...episode, id: 'episode0002', title: 'The newest episode', airDate: '2026-07-07' }
	const fetch = renderSourcePage((path, method, init) => {
		if (path === 'sources/42' && method === 'GET') {
			return Response.json(current)
		}
		if (path === 'sources/42/videos' && method === 'GET') {
			return Response.json({ videos: [episode, newer] })
		}
		if (path === 'sources/42/tvdb-match' && method === 'PUT') {
			expect(JSON.parse(String(init?.body))).toEqual({ id: null })
			current = { ...current, tvdbMatch: undefined }
			return Response.json(current)
		}
		throw new Error(`Unexpected request ${method} ${path}`)
	})
	const heading = await screen.findByRole('heading', { name: 'Demo show' })
	const header = within(heading.closest('header') as HTMLElement)
	expect(header.getByRole('img', { name: 'Demo show poster' }).getAttribute('src')).toBe(match.posterUrl)
	expect(header.getByRole('link', { name: 'View Demo show on TVDB' }).getAttribute('href')).toBe(
		'https://www.thetvdb.com/series/demo-show'
	)
	expect(header.getByRole('link', { name: 'Back to YouTube' }).getAttribute('href')).toBe('/library/youtube')
	const table = within(await screen.findByRole('grid', { name: 'Season 2026' }))
	expect(table.getAllByRole('link').map((link) => link.textContent)).toEqual([newer.title, episode.title])
	expect(table.getByRole('link', { name: episode.title }).closest('tr')?.querySelector('img')?.getAttribute('src')).toBe(
		episode.thumbnailUrl
	)
	const filter = screen.getByRole('textbox', { name: 'Search YouTube episodes' })
	fireEvent.change(filter, { target: { value: 'archived' } })
	expect(table.getByRole('link', { name: episode.title })).toBeTruthy()
	expect(table.queryByRole('link', { name: newer.title })).toBeNull()
	fireEvent.click(header.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove TVDB match' }))
	expect(await screen.findByRole('heading', { name: source.title })).toBeTruthy()
	expect(screen.queryByRole('link', { name: 'View Demo show on TVDB' })).toBeNull()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('groups dated and imported episodes into years and keeps undated episodes separate', async () => {
	const imported = { ...episode, id: 'episode0003', title: 'Imported episode', airDate: undefined, seasonYear: 2023 }
	const approximate = { ...episode, id: 'episode0004', title: 'A prior episode', airDate: '2024-01-03', dateApproximate: true }
	const undated = { ...episode, id: 'episode0005', title: 'Undated episode', airDate: undefined }
	renderSourcePage((path) => {
		if (path === 'sources/42') {
			return Response.json({ ...source, videoCount: 4 })
		}
		if (path === 'sources/42/videos') {
			return Response.json({ videos: [imported, approximate, undated, episode] })
		}
		throw new Error(`Unexpected request ${path}`)
	})
	await screen.findByRole('grid', { name: 'Season 2026' })
	expect(screen.getAllByRole('grid').map((table) => table.getAttribute('aria-label'))).toEqual([
		'Season 2026',
		'Season 2024',
		'Season 2023',
		'Undated',
	])
	const date = screen.getByTitle('Approximate publication date')
	expect(date.getAttribute('datetime')).toBe('2024-01-03')
	expect(date.textContent?.startsWith('≈ ')).toBe(true)
	fireEvent.change(screen.getByRole('textbox', { name: 'Search YouTube episodes' }), { target: { value: '2023' } })
	expect(screen.getAllByRole('grid').map((table) => table.getAttribute('aria-label'))).toEqual(['Season 2023'])
	expect(screen.queryByRole('navigation', { name: paginationLabel })).toBeNull()
})

test('assigns a source folder then scans it and displays indexed local files', async () => {
	const local = 'Demo Channel/Season.2026/An episode-[episode0001].mp4'
	let current = { ...source, localFileCount: 0, videoCount: 1 }
	let scanJob: 'running' | 'succeeded' | undefined
	let videos = [episode]
	const fetch = renderSourcePage((path, method, init) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/videos':
				return Response.json({ videos })
			case 'GET folders':
				return Response.json({ folders: ['Demo Channel'] })
			case 'PUT sources/42/folder': {
				const { folder } = JSON.parse(String(init?.body))
				expect(folder).toBe('Demo Channel')
				current = { ...current, localFolder: folder }
				return Response.json(current)
			}
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/downloads':
				return Response.json({ jobs: [] })
			case 'POST sources/42/scan': {
				scanJob = 'running'
				return Response.json({ id: 11, status: scanJob, completed: 0, total: 1, failed: 0 }, { status: 202 })
			}
			case 'GET refresh-jobs/11': {
				scanJob = 'succeeded'
				current = { ...current, localFileCount: 1, lastScanAt: '2026-03-04T15:00:00Z' }
				videos = [{ ...episode, localFiles: [{ path: local, size: 2_000 }] }]
				return Response.json({ id: 11, status: scanJob, completed: 1, total: 1, failed: 0 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	const download = (await screen.findByRole('button', { name: `Download ${episode.title}` })) as HTMLButtonElement
	expect(download.disabled).toBe(true)
	fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose local folder' }))
	const folderModal = within(await screen.findByRole('dialog', { name: 'YouTube folder' }))
	fireEvent.change(folderModal.getByLabelText('Local folder'), { target: { value: 'Demo Channel' } })
	fireEvent.click(folderModal.getByRole('button', { name: 'Save folder' }))
	const scan = await screen.findByRole('button', { name: 'Scan folder' })
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(scan)
	expect(await screen.findByRole('progressbar')).toBeTruthy()
	const fileButton = await screen.findByRole('button', { name: `Local files for ${episode.title}` }, { timeout: 3_000 })
	expect(screen.getByText('On disk')).toBeTruthy()
	fireEvent.click(fileButton)
	expect(within(screen.getByRole('list', { name: 'Episode files' })).getByText(local)).toBeTruthy()
	expect(scanJob).toBe('succeeded')
})

test('queues an individual archived episode without a local file and displays download progress', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	let downloadPolls = 0
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/downloads':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'POST sources/42/videos/episode0001/download':
				return Response.json({ id: 5, sourceId: 42, videoId: episode.id, status: 'queued' }, { status: 202 })
			case 'GET download-jobs/5': {
				downloadPolls += 1
				return Response.json({
					id: 5,
					sourceId: 42,
					videoId: episode.id,
					status: downloadPolls === 1 ? 'running' : 'failed',
					progress: 35,
					error: downloadPolls > 1 ? 'Could not download the episode.' : undefined,
				})
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Archived')).toBeTruthy()
	const button = screen.getByRole('button', { name: `Download ${episode.title}` })
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(button)
	expect(await screen.findByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeTruthy()
	expect(await screen.findByText('35%', {}, { timeout: 3_000 })).toBeTruthy()
	expect(await screen.findByText('Could not download the episode.', {}, { timeout: 3_000 })).toBeTruthy()
	expect(screen.getByRole('button', { name: `Download ${episode.title}` }).textContent).toContain('Retry download')
})

test('resumes an active download on the episode page and reloads the file inventory on completion', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	const job = { id: 8, sourceId: 42, videoId: episode.id }
	let downloaded = false
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({
					videos: downloaded
						? [
								{
									...episode,
									localFiles: [{ path: 'Demo Channel/episode-[episode0001].mp4', size: 2_000 }],
								},
							]
						: [episode],
				})
			case 'GET sources/42/downloads':
				return Response.json({ jobs: [{ ...job, status: 'running', phase: 'postprocess' }] })
			case 'GET download-jobs/8': {
				downloaded = true
				return Response.json({ ...job, status: 'succeeded', progress: 100 })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	expect(await screen.findByText('Processing')).toBeTruthy()
	expect(screen.getByRole('progressbar', { name: `Downloading ${episode.title}` })).toBeTruthy()
	expect(await screen.findByText('On disk', {}, { timeout: 3_000 })).toBeTruthy()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('ignores a stale resume result after a newer manual download finishes', async () => {
	const current = { ...source, localFolder: 'Demo Channel', localFileCount: 0, videoCount: 1 }
	let resume: ((response: Response) => void) | undefined
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(current)
			case 'GET sources/42/scan':
				return new Response(null, { status: 204 })
			case 'GET sources/42/videos':
				return Response.json({ videos: [episode] })
			case 'GET sources/42/downloads':
				return new Promise((resolve) => {
					resume = resolve
				})
			case 'POST sources/42/videos/episode0001/download':
				return Response.json({ id: 9, sourceId: 42, videoId: episode.id, status: 'succeeded', progress: 100 }, { status: 202 })
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	}, true)
	fireEvent.click(await screen.findByRole('button', { name: `Download ${episode.title}` }))
	expect(await screen.findByText('Downloaded')).toBeTruthy()
	expect(resume).toBeTypeOf('function')
	await act(() => {
		resume?.(Response.json({ jobs: [{ id: 8, sourceId: 42, videoId: episode.id, status: 'running', progress: 31 }] }))
		return Promise.resolve()
	})
	expect(screen.getByText('Downloaded')).toBeTruthy()
	expect(screen.queryByRole('progressbar')).toBeNull()
	expect(fetch.mock.calls.some(([input]) => String(input).includes('download-jobs/8'))).toBe(false)
})

test('verifies a paused source on demand and reloads the episode table when it finishes', async () => {
	let checked = false
	const fetch = renderSourcePage((path, method) => {
		switch (`${method} ${path}`) {
			case 'GET sources/42':
				return Response.json(checked ? { ...source, lastSuccessfulAt: '2026-03-04T15:00:00Z', videoCount: 1 } : source)
			case 'GET sources/42/videos':
				return Response.json({ videos: checked ? [episode] : [] })
			case 'POST sources/42/verify':
				return Response.json({ id: 8, sourceId: 42, status: 'queued' }, { status: 202 })
			case 'GET jobs/8': {
				checked = true
				return Response.json({ id: 8, sourceId: 42, status: 'succeeded' })
			}
			default:
				throw new Error(`Unexpected request ${method} ${path}`)
		}
	})
	expect(await screen.findByText('Verify this source to discover episodes.')).toBeTruthy()
	expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
	fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
	expect(await screen.findByRole('progressbar', { name: 'Verification queued' })).toBeTruthy()
	expect(await screen.findByRole('link', { name: episode.title }, { timeout: 3_000 })).toBeTruthy()
	expect(screen.queryByRole('progressbar')).toBeNull()
	expect(screen.getByText('Paused')).toBeTruthy()
	expect(screen.getByText('Archived')).toBeTruthy()
})
